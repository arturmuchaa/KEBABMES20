"""Dział Faktury: jedna faktura z kilku dostaw sztuk, także podzielona na firmy z grupy (31.12.2026).

Liczy się każda sztuka: `faktury_dostawy` mówi, ile z którego wydania jest na której fakturze.
Do wystawienia zostaje to, co wydane, minus to, co na fakturach zajmujących miejsce. Samo wystawienie
w Subiekcie, kontrola wątpliwych faktur i PDF idą tą samą drogą co faktury z kursu.
"""
import json
from collections import OrderedDict
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.services import faktury_subiekt_service as svc, towary_service
from app.utils.ids import cuid

logger = get_logger(__name__)

Klucz = Tuple[str, str, float]      # rodzaj, receptura (albo id innego towaru), waga sztuki

_DOSTAWY = """
SELECT w.id AS wyjazd_id, w.order_id, w.loading_id, w.data, w.plate, w.faktura, c.id AS client_id, COALESCE(NULLIF(c.display_name,''), c.name) AS klient,
       COALESCE(NULLIF(c.group_id,''), c.id) AS pula, g.name AS grupa, lo.wz_status, lo.document_snapshot, lo.faktura_nr,
       d.number AS wm, left(COALESCE(NULLIF(d.release_date,''), d.issued_date), 10) AS wm_data,
       EXISTS (SELECT 1 FROM faktury_subiekt f WHERE f.loading_id=w.loading_id AND f.order_id=w.order_id AND f.status = ANY(%s)) AS osobna
  FROM wyjazdy_sztuk w JOIN clients c ON c.id=w.client_id LEFT JOIN client_groups g ON g.id=c.group_id
  LEFT JOIN loading_orders lo ON lo.loading_id=w.loading_id AND lo.order_id=w.order_id
  LEFT JOIN LATERAL (SELECT number, release_date, issued_date FROM wz_documents x WHERE x.loading_id=w.loading_id AND x.source_id=w.order_id
         AND x.doc_series='WM' AND COALESCE(x.status,'')<>'anulowany' LIMIT 1) d ON true
 WHERE w.status='zaladowany'"""


def _klucz(r: Dict[str, Any]) -> Klucz:
    return str(r["product_type_id"] or ""), str(r["recipe_id"] or ""), round(float(r["kg_per_unit"] or 0), 3)


def _zajete(order_ids: List[str]) -> Dict[tuple, Decimal]:
    return {(r["order_id"], *_klucz(r)): r["ile"] for r in query_all(
        """SELECT d.order_id, d.product_type_id, d.recipe_id, d.kg_per_unit, sum(d.ilosc) AS ile FROM faktury_dostawy d
             JOIN faktury_subiekt f ON f.id=d.faktura_id WHERE d.order_id = ANY(%s) AND f.status = ANY(%s)
            GROUP BY 1,2,3,4""", (order_ids, list(svc._ZAJMUJE)))}


def na_fakturach(loading_id: str, order_id: str) -> str:
    """Numer (albo „w trakcie”) faktury zbiorczej z tą dostawą; '' = dostawy nie ma na żadnej."""
    r = query_one("SELECT f.invoice_no FROM faktury_dostawy d JOIN faktury_subiekt f ON f.id=d.faktura_id "
                  "WHERE d.loading_id=%s AND d.order_id=%s AND f.status = ANY(%s) LIMIT 1", (loading_id, order_id, list(svc._ZAJMUJE)))
    return (r["invoice_no"] or "w trakcie wystawiania") if r else ""


def _dostawy(order_ids: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    """Dostawy od najstarszej z tym, co zostało na fakturę. Towar klienta i sztuki z WZ nie wchodzą."""
    wiersze = query_all(_DOSTAWY + (" AND w.order_id = ANY(%s)" if order_ids is not None else "") + " ORDER BY w.data, w.zaladowany_at, w.id",
                        (list(svc._ZAJMUJE), *([order_ids] if order_ids is not None else [])))
    ids = [r["order_id"] for r in wiersze if r["order_id"]]
    zajete, inne = _zajete(ids), towary_service.dla_zamowien(ids) if ids else {}
    out = []
    for r in wiersze:
        if r["osobna"] or r["faktura_nr"]:
            continue                                            # ma już własną fakturę z papierów
        poz: "OrderedDict[Klucz, Dict[str, Any]]" = OrderedDict()
        gotowa = bool(r["wm"]) and r["wz_status"] == "wystawiony"
        linie = (svc._json(r["document_snapshot"]) or {}).get("lines") or [] if gotowa else []
        for l in sorted(linie, key=lambda x: (x.get("position") or 0, str(x["id"]))):
            szt = int(l["qty"] or 0) if l.get("qty_invoice") is None else int(l["qty_invoice"])
            if l.get("usluga") or szt <= 0:
                continue
            p = poz.setdefault(_klucz(l), {"nazwa": f"{l.get('product_type_name') or ''} {l.get('recipe_name') or ''}".strip(), "jm": "", "wydane": 0})
            p["wydane"] += szt
        for t in inne.get(r["order_id"], []) if gotowa else []:
            if t["loading_id"] == r["loading_id"] and not t["wlasciciel"] and t["strona"] != "wz":
                poz[(towary_service.RODZAJ, t["towar_id"], 0.0)] = {"nazwa": t["nazwa"], "jm": t["jednostka"], "wydane": t["ilosc"], "towar": t}
        for k, p in poz.items():
            zostalo = Decimal(str(p["wydane"])) - zajete.get((r["order_id"], *k), Decimal(0))
            p["zostalo"] = float(max(zostalo, Decimal(0)))
        out.append({**r, "poz": poz, "blokada": "" if gotowa else "Podaj partię" if not r["order_id"] else "Wystaw dokumenty"})
    return out


def do_wystawienia() -> List[Dict[str, Any]]:
    """Klienci (grupy) z dostawami, które czekają na fakturę."""
    grupy: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
    for d in _dostawy():
        zostalo = [(k, p) for k, p in d["poz"].items() if p["zostalo"] > 0]
        if not zostalo and not d["blokada"]:
            continue
        g = grupy.setdefault(d["pula"], {"id": d["pula"], "nazwa": d["grupa"] or d["klient"], "dostawy": []})
        g["dostawy"].append({"wyjazd_id": d["wyjazd_id"], "order_id": d["order_id"], "loading_id": d["loading_id"], "data": d["data"].isoformat(), "plate": d["plate"], "wm": d["wm"], "wm_data": d["wm_data"],
                             "client_id": d["client_id"], "klient": d["klient"], "od_razu": d["faktura"] == "od_razu", "blokada": d["blokada"],
                             "pozycje": [{"product_type_id": k[0], "recipe_id": k[1], "kg_per_unit": k[2], "nazwa": p["nazwa"], "jm": p["jm"],
                                          "wydane": float(p["wydane"]), "zostalo": p["zostalo"]} for k, p in zostalo]})
    firmy: Dict[str, List[Dict[str, Any]]] = {}
    for f in query_all("""SELECT id, COALESCE(NULLIF(display_name,''), name) AS nazwa, COALESCE(NULLIF(group_id,''), id) AS pula, nip FROM clients
                           WHERE COALESCE(NULLIF(group_id,''), id) = ANY(%s) ORDER BY 2, id""", (list(grupy),)):
        firmy.setdefault(f.pop("pula"), []).append(f)
    return sorted(({**g, "firmy": firmy.get(k, [])} for k, g in grupy.items()), key=lambda g: g["nazwa"])


# ── Wystawienie ────────────────────────────────────────────────────────

def _wybrane(order_ids: List[str]) -> List[Dict[str, Any]]:
    dostawy = _dostawy(order_ids)
    if not order_ids or len(set(order_ids)) != len(dostawy) or any(d["blokada"] for d in dostawy):
        raise HTTPException(409, "Lista dostaw się zmieniła. Odśwież i zaznacz je jeszcze raz")
    if len({d["pula"] for d in dostawy}) > 1:
        raise HTTPException(400, "Na jednej fakturze mogą być tylko dostawy jednego klienta")
    return dostawy


def _firma(client_id: str, pula: str) -> Dict[str, Any]:
    r = query_one("""SELECT id AS client_id, COALESCE(NULLIF(display_name,''), name) AS client_name, country, vat_ue_status, rozl_termin_fv,
                            COALESCE(NULLIF(group_id,''), id) AS pula FROM clients WHERE id=%s""", (client_id,))
    if not r or r["pula"] != pula:
        raise HTTPException(400, "Fakturę można podzielić tylko między firmy tego samego klienta")
    return r


def _ilosci(f: Dict[str, Any], opisy: Dict[Klucz, Dict[str, Any]]) -> "OrderedDict[Klucz, Decimal]":
    out: "OrderedDict[Klucz, Decimal]" = OrderedDict()
    for i in f["ilosci"]:
        k, ile = _klucz(i), Decimal(str(i["ilosc"]))
        if not ile.is_finite() or ile < 0 or k not in opisy or (k[0] != towary_service.RODZAJ and ile != int(ile)):
            raise HTTPException(400, "Nieprawidłowa ilość na fakturze")
        if ile:
            out[k] = out.get(k, Decimal(0)) + ile
    return out


def _wycena(firma: Dict[str, Any], ilosci: Dict[Klucz, Decimal], opisy: Dict[Klucz, Dict[str, Any]]) -> Dict[str, Any]:
    kg: "OrderedDict[tuple, Decimal]" = OrderedDict()
    inne = []
    for k, ile in ilosci.items():
        if k[0] == towary_service.RODZAJ:
            inne.append({**opisy[k]["towar"], "ilosc": float(ile)})
        else:
            kg[k[:2]] = kg.get(k[:2], Decimal(0)) + ile * Decimal(str(k[2]))
    return svc._wycena(firma, kg, {k[:2]: o["nazwa"] for k, o in opisy.items()}, inne)


def _wolne(dostawy: List[Dict[str, Any]]) -> Dict[tuple, Decimal]:
    return {(d["order_id"], k): Decimal(str(p["zostalo"])) for d in dostawy for k, p in d["poz"].items()}


def _przydziel(client_id: str, ilosci: Dict[Klucz, Decimal], dostawy: List[Dict[str, Any]], wolne: Dict[tuple, Decimal],
               opisy: Dict[Klucz, Dict[str, Any]]) -> List[tuple]:
    """Z których dostaw są sztuki tej faktury: najpierw z wysłanych na tę firmę, potem od najstarszej. Zmniejsza `wolne`."""
    przydzial = []
    for k, ile in ilosci.items():
        brak = ile
        for d in sorted(dostawy, key=lambda d: d["client_id"] != client_id):
            biore = min(brak, wolne.get((d["order_id"], k), Decimal(0)))
            if biore > 0:
                wolne[(d["order_id"], k)] -= biore
                brak -= biore
                przydzial.append((d["order_id"], d["loading_id"], k, biore))
        if brak > 0:
            waga = f" {k[2]:g} kg" if k[2] else ""
            raise HTTPException(409, f"{opisy[k]['nazwa']}{waga}: w zaznaczonych dostawach zostało {float(ile - brak):g}, a na fakturze jest {float(ile):g}")
    return przydzial


def _z_dostaw(przydzial: List[tuple], dostawy: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Właściciel 31.12.2026: data zakończenia dostawy to data ostatniej WM z tej faktury."""
    uzyte = {p[0] for p in przydzial}
    z = [d for d in dostawy if d["order_id"] in uzyte]
    return {"wm": [d["wm"] for d in z], "data_dostawy": max((d["wm_data"] for d in z if d["wm_data"]), default=None)}


def propozycje(order_ids: List[str], faktury: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Ceny i zasady VAT dla każdej firmy. Kłopot jednej firmy (np. niesprawdzony VAT UE) nie zasłania pozostałych."""
    dostawy = _wybrane(order_ids)
    opisy, wolne = {k: p for d in dostawy for k, p in d["poz"].items()}, _wolne(dostawy)
    out = []
    for f in faktury:
        firma = _firma(f["client_id"], dostawy[0]["pula"])
        try:
            ilosci = _ilosci(f, opisy)
            z = _z_dostaw(_przydziel(f["client_id"], ilosci, dostawy, wolne, opisy), dostawy)
            out.append({**_wycena(firma, ilosci, opisy), **z, "blad": ""})
        except HTTPException as e:
            out.append({"client_id": f["client_id"], "client_name": firma["client_name"], "lines": [], "blad": str(e.detail)})
    return out


def _uwagi(kraj: str, wm: List[str]) -> str:
    tekst = ("Dotyczy: " if (kraj or "PL").upper() == "PL" else "Dotyczy / Refers to: ") + ", ".join(wm)
    return tekst if len(tekst) <= 500 else tekst[:tekst.rfind(",", 0, 495)] + " i in."


def _blokada(conn, order_ids: List[str]) -> None:
    """Dwa kliknięcia albo dwa komputery: drugie zobaczy już sztuki zajęte przez pierwsze."""
    cx_query_all(conn, "SELECT id FROM client_orders WHERE id = ANY(%s) ORDER BY id FOR UPDATE", (sorted(order_ids),))


# clock_timestamp: faktury z jednego zlecenia dostają numery w kolejności z ekranu (now() jest w transakcji jedno).
def _zapisz(conn, f: Dict[str, Any], przydzial: List[tuple], operator: str) -> str:
    fid = cuid()
    cx_execute(conn, """INSERT INTO faktury_subiekt (id, loading_id, order_id, client_id, client_name, currency, wdt, cel_kg, kg, lines, net_value,
                            status, created_by, gotowka, termin_dni, uwagi, data_dostawy, created_at) VALUES (%s,%s,'',%s,%s,%s,%s,%s,%s,%s::jsonb,%s,'czeka',%s,%s,%s,%s,%s,clock_timestamp())""",
               (fid, svc.ZBIORCZA + fid, f["client_id"], f["client_name"], f["currency"], f["wdt"], f["kg"], f["kg"], json.dumps(f["lines"]),
                f["net_value"], operator, f["gotowka"], f["termin_dni"], f["uwagi"], f["data_dostawy"]))
    for order_id, loading_id, k, ile in przydzial:
        cx_execute(conn, "INSERT INTO faktury_dostawy (faktura_id, order_id, loading_id, product_type_id, recipe_id, kg_per_unit, ilosc) "
                         "VALUES (%s,%s,%s,%s,%s,%s,%s)", (fid, order_id, loading_id, *k, ile))
    return fid


def _program_zna_uwagi() -> None:
    if not query_one("SELECT 1 AS ok FROM subiekt_polaczenie WHERE id=1 AND uwagi"):
        raise HTTPException(409, "Zaktualizuj PROTRIMĘ na komputerze z Subiektem: starsza nie wpisze na fakturę numerów WM")


def zlec(order_ids: List[str], faktury: List[Dict[str, Any]], operator: str) -> List[Dict[str, Any]]:
    """Po jednej fakturze na firmę, wszystkie naraz albo żadna. Sztuki schodzą najpierw z dostaw tej firmy, potem od najstarszej."""
    if not faktury or len({f["client_id"] for f in faktury}) != len(faktury):
        raise HTTPException(400, "Wybierz firmy, na które ma być faktura")
    svc._oznacz_przerwane()
    for f in faktury:
        svc.sprawdz_platnosc(f["currency"], f.get("gotowka", False), f.get("termin_dni"))
    _program_zna_uwagi()
    nowe = []
    with transaction() as conn:
        _blokada(conn, order_ids)
        dostawy = _wybrane(order_ids)
        opisy = {k: p for d in dostawy for k, p in d["poz"].items()}
        wolne = _wolne(dostawy)
        for f in faktury:
            firma, ilosci = _firma(f["client_id"], dostawy[0]["pula"]), _ilosci(f, opisy)
            if not ilosci:
                raise HTTPException(400, f"{firma['client_name']}: wpisz, ile idzie na fakturę")
            przydzial = _przydziel(f["client_id"], ilosci, dostawy, wolne, opisy)
            w = _wycena(firma, ilosci, opisy)
            pozycje, netto = svc.z_cenami(w["lines"], f["lines"])
            z = _z_dostaw(przydzial, dostawy)
            nowe.append((_zapisz(conn, {**w, "currency": f["currency"], "lines": pozycje, "net_value": netto, "gotowka": f.get("gotowka", False),
                                        "termin_dni": 0 if f.get("gotowka") else w["termin_dni"] if f.get("termin_dni") is None else f["termin_dni"],
                                        "uwagi": _uwagi(firma["country"], z["wm"]), "data_dostawy": z["data_dostawy"]}, przydzial, operator),
                         f, pozycje))
    for fid, f, pozycje in nowe:
        svc.zapamietaj_ceny(f["client_id"], f["currency"], pozycje, f["lines"], operator)
        logger.info("faktura_zbiorcza.zlecona", extra={"faktura_id": fid, "dostawy": len(order_ids)})
    return [svc._faktura(fid) for fid, _, _ in nowe]


def ponow(faktura_id: str, operator: str, zaloz: Optional[Dict[str, int]] = None) -> Dict[str, Any]:
    """Faktura nie powstała (Subiekt odmówił): to samo zlecenie jeszcze raz, na te same sztuki."""
    svc._oznacz_przerwane()
    with transaction() as conn:
        dost = cx_query_all(conn, "SELECT * FROM faktury_dostawy WHERE faktura_id=%s", (faktura_id,))
        ids = sorted({d["order_id"] for d in dost})
        _blokada(conn, ids)
        r = cx_query_one(conn, "SELECT * FROM faktury_subiekt WHERE id=%s FOR UPDATE", (faktura_id,))
        if not r or not dost:
            raise HTTPException(404, "Nie ma takiego zlecenia faktury")
        if r["status"] != "blad":
            raise HTTPException(409, "Tej faktury nie trzeba ponawiać, odśwież listę")
        svc.sprawdz_platnosc(r["currency"], r["gotowka"], r["termin_dni"])
        _program_zna_uwagi()
        wolne = {(d["order_id"], k): p["zostalo"] for d in _wybrane(ids) for k, p in d["poz"].items()}
        if any(float(d["ilosc"]) > wolne.get((d["order_id"], _klucz(d)), 0) for d in dost):
            raise HTTPException(409, "Część tych sztuk jest już na innej fakturze. Wystaw nową z listy „Do wyfakturowania”")
        pozycje, netto = svc.z_cenami(svc._json(r["lines"]), svc._json(r["lines"]), zaloz)
        cx_execute(conn, "UPDATE faktury_subiekt SET status='anulowana' WHERE id=%s", (faktura_id,))
        fid = _zapisz(conn, {**r, "lines": pozycje, "net_value": netto},
                      [(d["order_id"], d["loading_id"], _klucz(d), d["ilosc"]) for d in dost], operator)
    return svc._faktura(fid)


# ── Wystawione ─────────────────────────────────────────────────────────

def wystawione(limit: int = 500) -> List[Dict[str, Any]]:
    """Wszystkie nasze faktury: z PROTRIMY (kursy i dostawy) oraz wpisane z numerem ręcznie."""
    svc._oznacz_przerwane()
    z_programu = query_all(f"""SELECT f.*, COALESCE(z.wm, k.wm, '{{}}') AS wm, COALESCE(z.szt, 0)::float AS szt_dostaw FROM (
            SELECT {svc._POLA}, left(loading_id, {len(svc.ZBIORCZA)})='{svc.ZBIORCZA}' AS zbiorcza FROM faktury_subiekt WHERE status<>'anulowana'
             ORDER BY COALESCE(issued_at, created_at) DESC LIMIT %s) f
          LEFT JOIN LATERAL (SELECT array_agg(DISTINCT d.number ORDER BY d.number) AS wm, count(*) AS szt FROM faktury_dostawy x JOIN wz_documents d
                 ON d.loading_id=x.loading_id AND d.source_id=x.order_id AND d.doc_series='WM' AND COALESCE(d.status,'')<>'anulowany'
                WHERE x.faktura_id=f.id) z ON true
          LEFT JOIN LATERAL (SELECT array_agg(d.number ORDER BY d.number) AS wm FROM wz_documents d WHERE d.loading_id=f.loading_id
                 AND d.source_id=f.order_id AND d.doc_series='WM' AND COALESCE(d.status,'')<>'anulowany') k ON true""", (limit,))
    reczne = query_all("""SELECT r.id, r.client_id, COALESCE(NULLIF(c.display_name,''), c.name, '') AS client_name, r.numer AS invoice_no, r.data_dok, r.termin AS due_date,
                                 r.kwota::float AS invoice_gross, r.waluta AS currency, r.kg::float AS kg FROM rozl_dokumenty r LEFT JOIN clients c ON c.id=r.client_id
                           WHERE r.ksiega='fv' AND r.usuniety_at IS NULL AND r.stan_zrodla<>'anulowany' AND r.zrodlo<>'otwarcie'
                             AND NOT EXISTS (SELECT 1 FROM faktury_subiekt f WHERE f.client_id=r.client_id AND f.invoice_no=r.numer AND f.status<>'anulowana')
                           ORDER BY r.data_dok DESC, r.id LIMIT %s""", (limit,))
    out = [{**f, "data": (f["issued_at"] or f["created_at"]).isoformat(), "zrodlo": "zbiorcza" if f["zbiorcza"] else "kurs"} for f in z_programu]
    out += [{**r, "data": r["data_dok"].isoformat(), "zrodlo": "reczna", "status": "wystawiona", "has_pdf": False, "wm": [], "error": ""} for r in reczne]
    return sorted(out, key=lambda f: f["data"], reverse=True)[:limit]


_USUNIETA = "Faktura usunięta w Subiekcie"


def odlacz(faktura_id: str) -> None:
    """Biuro usunęło fakturę w Subiekcie: sztuki wracają do wyfakturowania, a z salda znika kwota.
    Subiekt może dać następnej fakturze ten sam numer, dlatego powód usunięcia jest stały."""
    from app.services.rozliczenia_service import historia, zablokuj_ksiege_wz
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        f = cx_query_one(conn, "UPDATE faktury_subiekt SET status='anulowana' WHERE id=%s AND status='wystawiona' RETURNING client_id, invoice_no", (faktura_id,))
        if not f:
            raise HTTPException(409, "Tej faktury nie można odłączyć, odśwież listę")
        for d in cx_query_all(conn, "UPDATE rozl_dokumenty SET usuniety_at=now(), usuniety_przez='biuro', powod_usuniecia=%s WHERE client_id=%s "
                                    "AND ksiega='fv' AND numer=%s AND utworzyl='Subiekt' AND usuniety_at IS NULL RETURNING id, kwota",
                              (_USUNIETA, f["client_id"], f["invoice_no"])):
            historia(conn, client_id=f["client_id"], obiekt="dokument", obiekt_id=d["id"], akcja="usunieto", opis=f"usunięto {f['invoice_no']}",
                     przed={"kwota": float(d["kwota"])}, powod=_USUNIETA, kto="biuro")
    logger.info("faktura_zbiorcza.odlaczona", extra={"faktura_id": faktura_id})


def do_rozrachunkow(faktura_id: str) -> None:
    """Numer i kwota z Subiekta od razu do salda klienta. Faktura wpisana wcześniej ręcznie zostaje bez zmian."""
    from app.services.rozliczenia_service import zablokuj_ksiege_wz
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        f = cx_query_one(conn, "SELECT * FROM faktury_subiekt WHERE id=%s AND status='wystawiona'", (faktura_id,))
        if not f or f["invoice_gross"] is None or cx_query_one(
                conn, "SELECT 1 FROM rozl_dokumenty WHERE client_id=%s AND ksiega='fv' AND numer=%s "
                      "AND (usuniety_at IS NULL OR powod_usuniecia<>%s)", (f["client_id"], f["invoice_no"], _USUNIETA)):
            return                                              # już jest albo biuro ją usunęło
        cx_execute(conn, """INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, numer, data_dok, kwota, waluta, termin, forma, uwagi, utworzyl, kg)
                            SELECT %s, client_id, 'fv', 'reczna', invoice_no, (issued_at AT TIME ZONE 'Europe/Warsaw')::date, invoice_gross, currency,
                                   GREATEST(COALESCE(due_date, (issued_at AT TIME ZONE 'Europe/Warsaw')::date), (issued_at AT TIME ZONE 'Europe/Warsaw')::date),
                                   CASE WHEN gotowka THEN 'gotowka' ELSE 'przelew' END, uwagi, 'Subiekt', kg FROM faktury_subiekt WHERE id=%s""",
                   (cuid(), faktura_id))
