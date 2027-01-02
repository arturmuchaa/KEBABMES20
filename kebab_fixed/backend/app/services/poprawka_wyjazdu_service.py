"""Poprawka wyjazdu sztuk PO załadunku (właściciel 2.01.2027).

Magazyn się pomylił: wpisał inną partię, inną liczbę sztuk, inną ilość bułek albo wyjazd poszedł na inną firmę. Biuro wpisuje,
jak było naprawdę, a program poprawia naraz stan magazynu, zamówienie, zapis załadunku, WM i HDI.
Numery dokumentów zostają te same, a w zmianach wyjazdu widać, co i kto poprawił.
"""
import json
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.db import atomic_operation, cx_execute, cx_query_all, cx_query_one, transaction
from app.logging_config import get_logger
from app.services import shipment_documents as shipment, towary_service, wyjazd_sztuk_service as w
from app.utils.ids import cuid
from app.utils.stock import create_stock_movement

logger = get_logger(__name__)
Skad = Tuple[str, Optional[str]]                    # wiersz stanu i karton, z którego wzięto sztuki


def _json(v: Any) -> Any:
    return json.loads(v) if isinstance(v, str) else v


def _przeszkoda(conn, r: Dict[str, Any]) -> str:
    """Dlaczego tego wyjazdu nie można już poprawić; '' = można."""
    from app.services.faktury_subiekt_service import _ZAJMUJE
    if not r["order_id"] or not r["loading_id"]:
        return "Ten wyjazd nie jest jeszcze załadowany"
    para = (r["loading_id"], r["order_id"])
    f = cx_query_one(conn, """SELECT f.invoice_no FROM faktury_subiekt f WHERE f.status = ANY(%s) AND ((f.loading_id=%s AND f.order_id=%s)
                                  OR EXISTS (SELECT 1 FROM faktury_dostawy d WHERE d.faktura_id=f.id AND d.loading_id=%s AND d.order_id=%s)) LIMIT 1""",
                     (list(_ZAJMUJE), *para, *para))
    reczna = (cx_query_one(conn, "SELECT faktura_nr FROM loading_orders WHERE loading_id=%s AND order_id=%s", para) or {}).get("faktura_nr")
    if f or reczna:
        nr = (f or {}).get("invoice_no") or reczna
        return f"Ten wyjazd jest już na fakturze {nr}. Najpierw skoryguj ją w Subiekcie" if nr else "Faktura za ten wyjazd jest w trakcie wystawiania"
    inne = cx_query_all(conn, """SELECT number FROM wz_documents WHERE loading_id=%s AND source_id=%s AND doc_series<>'WM' AND COALESCE(status,'')<>'anulowany'
                                  UNION ALL SELECT 'CMR '||number FROM cmr_documents WHERE loading_id=%s AND order_id=%s AND COALESCE(status,'')<>'anulowany'
                                  UNION ALL SELECT 'HDI '||number FROM hdi_documents WHERE loading_id=%s AND order_id=%s AND COALESCE(scope,'calosc')<>'calosc'
                                                   AND COALESCE(status,'')<>'anulowany'""", para * 3)
    if inne:
        return f"Do tego wyjazdu jest też {', '.join(x['number'] for x in inne)}. Poprawić można wyjazd, który ma tylko WM i HDI"
    return ""


def _wyjazd(conn, wyjazd_id: str) -> Dict[str, Any]:
    r = cx_query_one(conn, w._SQL + " WHERE w.id=%s", (wyjazd_id,))
    if not r:
        raise HTTPException(404, "Nie ma takiego wyjazdu")
    return r


def _pozycje(conn, wyjazd_id: str) -> List[Dict[str, Any]]:
    return cx_query_all(conn, "SELECT p.*, rc.name AS receptura FROM wyjazdy_sztuk_pozycje p LEFT JOIN recipes rc ON rc.id=p.recipe_id "
                              "WHERE p.wyjazd_id=%s ORDER BY p.position, p.id", (wyjazd_id,))


def _wybrane(conn, pozycja_id: str) -> Dict[Skad, int]:
    return {(x["goods_id"], x["pallet_id"]): int(x["n"]) for x in cx_query_all(
        conn, "SELECT goods_id, pallet_id, SUM(qty) AS n FROM wyjazdy_sztuk_partie WHERE pozycja_id=%s GROUP BY 1, 2", (pozycja_id,))}


def okno(wyjazd_id: str) -> Dict[str, Any]:
    """Co pojechało według programu i z czego można to poprawić. Nic nie zapisuje."""
    with transaction() as conn:
        r = _wyjazd(conn, wyjazd_id)
        pelny = w._pelny(conn, r, False)
        pula, pozycje = w._pula(conn, r["client_id"]), []
        for p in pelny["pozycje"]:
            partie: Dict[Skad, Dict[str, Any]] = {}
            for x in p["wybrane"]:
                z = partie.setdefault((x["goods_id"], x["pallet_id"]), {
                    "goods_id": x["goods_id"], "pallet_id": x["pallet_id"], "partia": x["partia"] or "", "karton": x["karton"], "obcy": "", "szt": 0, "max": 0})
                z["szt"] += x["qty"]
                z["max"] += x["qty"]
            for x in w._zrodla(conn, pula, r["cudze"], p):
                z = partie.setdefault((x["goods_id"], x["pallet_id"]), {
                    **{k: x[k] for k in ("goods_id", "pallet_id", "partia", "karton", "obcy")}, "szt": 0, "max": 0})
                z["max"] += x["szt"]
            pozycje.append({**{k: p[k] for k in ("id", "rodzaj", "receptura", "kg_per_unit", "qty")}, "partie": list(partie.values())})
        return {"przeszkoda": _przeszkoda(conn, r), "pula": pula, "client_id": r["client_id"], "firmy": w.firmy_cx(conn, pula), "rozladunek": r["rozladunek"], "pozycje": pozycje,
                "mozna_dodac": _mozna_dodac(conn, pula, r["cudze"], pelny["pozycje"]), "towary": [t for t in pelny["towary"] if t["ilosc"]]}


def _mozna_dodac(conn, pula: str, cudze: bool, pozycje: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Kebab z magazynu, którego w wyjeździe nie ma: rodzaj, receptura i waga, z partiami do wzięcia."""
    out = []
    for g in cx_query_all(conn, """SELECT fg.product_type_id, fg.recipe_id, fg.kg_per_unit, COALESCE(MAX(t.name),'') AS rodzaj, MAX(rc.name) AS receptura
                                     FROM finished_goods fg JOIN recipes rc ON rc.id=fg.recipe_id JOIN product_types t ON t.id=fg.product_type_id
                                    WHERE COALESCE(fg.qty_available,0) > 0 GROUP BY 1, 2, 3 ORDER BY 5, 4, 3"""):
        if any(w._pasuje(p, g) for p in pozycje):
            continue
        partie = [{**{k: z[k] for k in ("goods_id", "pallet_id", "partia", "karton", "obcy")}, "szt": 0, "max": z["szt"]}
                  for z in w._zrodla(conn, pula, cudze, g)]
        if partie:
            out.append({**g, "kg_per_unit": float(g["kg_per_unit"]), "partie": partie})
    return out


def _nowe_pozycje(conn, wyjazd_id: str, pozycje: List[Dict[str, Any]]) -> None:
    """Dopisany kebab staje się zwykłą pozycją wyjazdu, na razie z zerem sztuk; sztuki dobierze `_kebab`."""
    for p in (x for x in pozycje if x.get("nowy")):
        n, sa = p["nowy"], _pozycje(conn, wyjazd_id)
        if not sum(int(z["qty"]) for z in p["partie"]):
            raise HTTPException(400, "Wpisz, ile sztuk dodanego kebabu pojechało")
        if any(w._pasuje(s, n) for s in sa):
            raise HTTPException(400, "Ten kebab już jest w wyjeździe. Zmień jego liczbę sztuk")
        p["id"] = cuid()
        cx_execute(conn, "INSERT INTO wyjazdy_sztuk_pozycje (id, wyjazd_id, position, product_type_id, recipe_id, kg_per_unit, qty) VALUES (%s,%s,%s,%s,%s,%s,0)",
                   (p["id"], wyjazd_id, max((s["position"] for s in sa), default=0) + 1, n["product_type_id"], n["recipe_id"], n["kg_per_unit"]))


def _firma(conn, r: Dict[str, Any], client_id: str) -> List[str]:
    """Inna firma tego samego klienta: zamówienie, wydany towar i papiery idą na nią. Numer zamówienia zostaje."""
    if not client_id or client_id == r["client_id"]:
        return []
    nowa = cx_query_one(conn, "SELECT id, name, COALESCE(NULLIF(display_name,''), name) AS klient FROM clients WHERE id=%s", (client_id,))
    if not nowa or w._pula(conn, client_id) != w._pula(conn, r["client_id"]):
        raise HTTPException(400, "Wybierz firmę z listy firm tego klienta")
    stara = cx_query_one(conn, "SELECT name FROM clients WHERE id=%s", (r["client_id"],))["name"]
    cx_execute(conn, "UPDATE wyjazdy_sztuk SET client_id=%s WHERE id=%s", (client_id, r["id"]))
    cx_execute(conn, "UPDATE client_orders SET client_id=%s, client_name=%s WHERE id=%s", (client_id, nowa["klient"], r["order_id"]))
    cx_execute(conn, "UPDATE finished_goods SET client_id=%s, client_name=%s WHERE client_order_no=%s", (client_id, nowa["klient"], r["order_no"]))
    r.update(client_id=client_id, klient=nowa["klient"])
    return [f"firma: {stara} → {nowa['name']}"]


@atomic_operation
def _popraw(wyjazd_id: str, dto: Dict[str, Any], kto: str) -> None:
    with transaction() as conn:
        w._blokada(conn)
        cx_query_one(conn, "SELECT id FROM wyjazdy_sztuk WHERE id=%s FOR UPDATE", (wyjazd_id,))
        r = _wyjazd(conn, wyjazd_id)
        # Ten sam zamek bierze wystawianie faktury: albo poprawka, albo faktura.
        cx_query_one(conn, "SELECT id FROM client_orders WHERE id=%s FOR UPDATE", (r["order_id"],))
        powod = _przeszkoda(conn, r)
        if powod:
            raise HTTPException(409, powod)
        kurs = cx_query_one(conn, "SELECT * FROM loading_orders WHERE loading_id=%s AND order_id=%s FOR UPDATE", (r["loading_id"], r["order_id"]))
        if cx_query_one(conn, "SELECT 1 AS x FROM client_order_lines WHERE order_id=%s AND qty_invoice IS NOT NULL AND qty_invoice<>qty LIMIT 1", (r["order_id"],)):
            raise HTTPException(409, "Część tego wyjazdu idzie na WZ, więc nie można go tutaj poprawić")
        wm = cx_query_one(conn, "SELECT id, lines FROM wz_documents WHERE loading_id=%s AND source_id=%s AND doc_series='WM' "
                                "AND COALESCE(status,'')<>'anulowany' FOR UPDATE", (r["loading_id"], r["order_id"]))
        ruch = _Ruch(conn, r, wm["id"] if wm and kurs["wz_status"] == "wystawiony" else None, kto)
        firma = _firma(conn, r, dto.get("client_id") or "")
        firma += _rozladunek(conn, r, dto.get("rozladunek"))
        _nowe_pozycje(conn, wyjazd_id, dto["pozycje"])
        zmiany = firma + _kebab(conn, r, dto["pozycje"], ruch) + _towary(conn, r, dto["towary"])
        if not zmiany:
            raise HTTPException(409, "Nic się nie zmieniło")
        wiersze = ruch.wiersze()
        if not wiersze:
            raise HTTPException(400, "W wyjeździe musi zostać przynajmniej jedna sztuka kebabu")
        _zamowienie(conn, r["order_id"], wiersze)
        pozycje = [{"stock_id": g["id"], "batch_no": g["batch_no"], "szt": int(g["qty"]), "kg_per_unit": float(g["kg_per_unit"]), "goods": g} for g in wiersze]
        cx_execute(conn, "UPDATE loading_orders SET pozycje=%s::jsonb, document_snapshot=NULL WHERE loading_id=%s AND order_id=%s",
                   (json.dumps(pozycje, default=str), r["loading_id"], r["order_id"]))
        w._wpisz_zmiane(conn, wyjazd_id, "biuro", kto, "poprawka po załadunku: " + "; ".join(zmiany))
        if wm:
            _dokumenty(conn, r, wm)
    logger.info("wyjazd_sztuk.poprawiony", extra={"wyjazd_id": wyjazd_id, "zmiany": len(zmiany)})


def popraw(wyjazd_id: str, dto: Dict[str, Any], kto: str) -> Dict[str, Any]:
    _popraw(wyjazd_id, dto, kto)
    return w.szczegoly(wyjazd_id)


def _rozladunek(conn, r: Dict[str, Any], miejsce: Optional[str]) -> List[str]:
    """Miejsce rozładunku na HDI: None = bez zmiany, '' = z kartoteki firmy."""
    nowe = (miejsce or "").strip()[:200]
    if miejsce is None or nowe == r["rozladunek"]:
        return []
    cx_execute(conn, "UPDATE wyjazdy_sztuk SET rozladunek=%s WHERE id=%s", (nowe, r["id"]))
    return [f"rozładunek: {nowe or 'adres firmy z kartoteki'}"]


class _Ruch:
    """Przenosi sztuki między stanem a tym wyjazdem. `wm` = dokument, który zdjął je ze stanu (None: WM jeszcze nie ma)."""

    def __init__(self, conn, r: Dict[str, Any], wm: Optional[str], kto: str):
        self.conn, self.r, self.wm, self.kto = conn, r, wm, kto

    def wiersze(self) -> List[Dict[str, Any]]:
        return cx_query_all(self.conn, "SELECT * FROM finished_goods WHERE client_order_no=%s AND qty>0 ORDER BY kg_per_unit, batch_no, id FOR UPDATE",
                            (self.r["order_no"],))

    def _wiersz(self, gid: str) -> Optional[Dict[str, Any]]:
        return cx_query_one(self.conn, "SELECT * FROM finished_goods WHERE id=%s FOR UPDATE", (gid,))

    def _zapisz(self, typ: str, gid: str, ile: int, g: Dict[str, Any]) -> None:
        if self.wm:
            create_stock_movement(self.conn, product_type="finished_goods", batch_id=gid, qty=ile * float(g["kg_per_unit"]),
                                  movement_type=typ, source_type="wz", source_id=self.wm)

    def _dodaj(self, gid: str, ile: int, kg: float, wydane: bool) -> None:
        """Dopisz (albo odejmij) sztuki w wierszu: wolne na stanie albo już wydane."""
        cx_execute(self.conn, f"UPDATE finished_goods SET qty=qty+%s, {'qty_shipped=qty_shipped' if wydane else 'qty_available=qty_available'}+%s, "
                              "total_kg=GREATEST(0, total_kg+%s) WHERE id=%s", (ile, ile, round(ile * kg, 3), gid))

    def oddaj(self, zrodlo_id: str, ile: int, jednostki: List[str]) -> None:
        """Te sztuki nie pojechały: wracają do partii, z której je zdjęto."""
        for u in jednostki:                                         # zeskanowana wraca ze swojego wiersza, a nie z cudzego
            g = cx_query_one(self.conn, "SELECT g.* FROM finished_units u JOIN finished_goods g ON g.id=u.source_finished_goods_id "
                                        "WHERE u.id=%s AND g.client_order_no=%s FOR UPDATE", (u, self.r["order_no"]))
            if g:
                self._zwrot(g, zrodlo_id, 1, u)
                ile -= 1
        for g in sorted(self.wiersze(), key=lambda g: g["id"] != zrodlo_id):
            zeskanowane = cx_query_one(self.conn, "SELECT count(*) AS n FROM finished_units WHERE source_finished_goods_id=%s AND order_id=%s",
                                       (g["id"], self.r["order_id"]))["n"]
            n = min(ile, int(g["qty"]) - int(zeskanowane))
            if n > 0 and self._ta_sama(g, zrodlo_id):
                self._zwrot(g, zrodlo_id, n)
                ile -= n
        if ile:
            raise HTTPException(409, "Stan magazynu nie zgadza się z tym wyjazdem, więc program niczego nie zmienił")

    def _ta_sama(self, g: Dict[str, Any], zrodlo_id: str) -> bool:
        z = self._wiersz(zrodlo_id)
        return g["id"] == zrodlo_id or bool(z and z["batch_no"] == g["batch_no"] and w._klucz(z) == w._klucz(g))

    def _zwrot(self, g: Dict[str, Any], zrodlo_id: str, n: int, jednostka: Optional[str] = None) -> None:
        sam, kg = g["id"] == zrodlo_id or not self._ta_sama(g, zrodlo_id), float(g["kg_per_unit"])
        cel = self._na_wolne(g, n) if sam else zrodlo_id
        if not sam:
            self._dodaj(g["id"], -n, kg, bool(self.wm))
            self._dodaj(zrodlo_id, n, kg, False)
        if jednostka:
            cx_execute(self.conn, "UPDATE finished_units SET status='produced', order_id=NULL, source_finished_goods_id=%s WHERE id=%s", (cel, jednostka))
        if not sam and n == int(g["qty"]):
            cx_execute(self.conn, "UPDATE stock_movements SET batch_id=%s WHERE product_type='finished_goods' AND batch_id=%s", (zrodlo_id, g["id"]))
            cx_execute(self.conn, "DELETE FROM finished_goods WHERE id=%s", (g["id"],))
        self._zapisz("CANCEL", cel, n, g)

    def _na_wolne(self, g: Dict[str, Any], n: int) -> str:
        """Wyjazd zabrał cały wiersz stanu: oddawane sztuki znów są wolnym towarem tego klienta."""
        from app.services.finished_goods_service import _odetnij_czesc_wiersza_cx
        if self.wm:
            cx_execute(self.conn, "UPDATE finished_goods SET qty_available=qty_available+%s, qty_shipped=qty_shipped-%s WHERE id=%s", (n, n, g["id"]))
        if n < int(g["qty"]):
            return _odetnij_czesc_wiersza_cx(self.conn, g, n, None)
        cx_execute(self.conn, "UPDATE finished_goods SET client_order_no=NULL WHERE id=%s", (g["id"],))
        return g["id"]

    def wez(self, skad: Skad, ile: int) -> None:
        gid, karton = skad
        z = self._wiersz(gid)
        if karton:
            obcy = w._pula(self.conn, cx_query_one(self.conn, "SELECT o.client_id FROM order_pallets p JOIN client_orders o ON o.id=p.order_id WHERE p.id=%s",
                                                   (karton,))["client_id"]) != w._pula(self.conn, self.r["client_id"])
            w._zdejmij_z_kartonu(self.conn, karton, z, ile, obcy, {"id": self.r["order_id"], "order_no": self.r["order_no"], "client_name": self.r["klient"]}, self.kto)
        ta_sama = next((g for g in self.wiersze() if g["id"] != gid and g["batch_no"] == z["batch_no"] and g["produced_date"] == z["produced_date"]
                        and w._klucz(g) == w._klucz(z)), None)
        if ta_sama and ile < int(z["qty"]):
            kg = float(z["kg_per_unit"])
            self._dodaj(gid, -ile, kg, False)
            self._dodaj(ta_sama["id"], ile, kg, bool(self.wm))
            self._zapisz("OUT", ta_sama["id"], ile, z)
            return
        g = w._przejmij_wyrob(self.conn, gid, ile, self.r["order_no"], self.r["client_id"], self.r["klient"])
        if self.wm:
            cx_execute(self.conn, "UPDATE finished_goods SET qty_available=qty_available-%s, qty_shipped=qty_shipped+%s WHERE id=%s", (ile, ile, g["id"]))
        self._zapisz("OUT", g["id"], ile, g)


def _nazwa_partii(conn, gid: str) -> str:
    return (cx_query_one(conn, "SELECT batch_no FROM finished_goods WHERE id=%s", (gid,)) or {}).get("batch_no") or "bez partii"


def _kebab(conn, r: Dict[str, Any], pozycje: List[Dict[str, Any]], ruch: _Ruch) -> List[str]:
    jest = {p["id"]: p for p in _pozycje(conn, r["id"])}
    if {p["id"] for p in pozycje} != set(jest) or len(pozycje) != len(jest):
        raise HTTPException(409, "Ten wyjazd zmienił się w międzyczasie. Otwórz poprawkę jeszcze raz")
    zwroty, pobrania, zmiany = [], [], []
    for p in pozycje:
        poz, teraz, ma_byc = jest[p["id"]], _wybrane(conn, p["id"]), {}
        for z in p["partie"]:
            k = (z["goods_id"], z.get("pallet_id") or None)
            if int(z["qty"]) < 0 or k in ma_byc:
                raise HTTPException(400, "Nieprawidłowa liczba sztuk")
            ma_byc[k] = int(z["qty"])
        roznica = {k: ma_byc.get(k, 0) - teraz.get(k, 0) for k in {*teraz, *ma_byc}}
        if not any(roznica.values()):
            continue
        opis = lambda wybor: " + ".join(f"{n} szt. z partii {_nazwa_partii(conn, g)}" for (g, _), n in sorted(wybor.items(), key=lambda x: (x[0][0], x[0][1] or "")) if n) or "0 szt."
        zmiany.append(f"{poz['receptura']} {float(poz['kg_per_unit']):g} kg: {opis(teraz)} → {opis(ma_byc)}")
        wolne = {(z["goods_id"], z["pallet_id"]): z for z in w._zrodla(conn, w._pula(conn, r["client_id"]), r["cudze"], poz)}
        for k, n in roznica.items():
            if n > (wolne.get(k) or {}).get("szt", 0):
                raise HTTPException(409, f"Z partii {_nazwa_partii(conn, k[0])} można wziąć jeszcze {(wolne.get(k) or {}).get('szt', 0)} szt.")
            (pobrania if n > 0 else zwroty).append((poz["id"], k, abs(n))) if n else None
    for pid, (gid, karton), n in zwroty:
        ruch.oddaj(gid, n, _zdejmij_wybor(conn, pid, gid, karton, n))
    for pid, k, n in sorted(pobrania, key=lambda x: (x[1][0], x[1][1] or "")):
        ruch.wez(k, n)
        if not cx_query_one(conn, "UPDATE wyjazdy_sztuk_partie SET qty=qty+%s WHERE id=(SELECT id FROM wyjazdy_sztuk_partie WHERE pozycja_id=%s AND goods_id=%s "
                                  "AND pallet_id IS NOT DISTINCT FROM %s AND unit_id IS NULL LIMIT 1) RETURNING id", (n, pid, *k)):
            cx_execute(conn, "INSERT INTO wyjazdy_sztuk_partie (id, pozycja_id, goods_id, pallet_id, qty) VALUES (%s,%s,%s,%s,%s)", (cuid(), pid, *k, n))
    cx_execute(conn, "UPDATE wyjazdy_sztuk_pozycje p SET qty=COALESCE((SELECT SUM(qty) FROM wyjazdy_sztuk_partie c WHERE c.pozycja_id=p.id),0) WHERE p.wyjazd_id=%s", (r["id"],))
    return zmiany


def _zdejmij_wybor(conn, pozycja_id: str, gid: str, karton: Optional[str], ile: int) -> List[str]:
    """Najpierw sztuki wybrane z ręki, potem zeskanowane. Zwraca zeskanowane, które wracają na stan."""
    jednostki = []
    for c in cx_query_all(conn, "SELECT * FROM wyjazdy_sztuk_partie WHERE pozycja_id=%s AND goods_id=%s AND pallet_id IS NOT DISTINCT FROM %s "
                                "ORDER BY unit_id IS NOT NULL, id", (pozycja_id, gid, karton)):
        n = min(ile, int(c["qty"]))
        if n <= 0:
            break
        ile -= n
        if n < int(c["qty"]):
            cx_execute(conn, "UPDATE wyjazdy_sztuk_partie SET qty=qty-%s WHERE id=%s", (n, c["id"]))
            continue
        cx_execute(conn, "DELETE FROM wyjazdy_sztuk_partie WHERE id=%s", (c["id"],))
        if c["unit_id"]:
            jednostki.append(c["unit_id"])
    return jednostki


def _towary(conn, r: Dict[str, Any], towary: List[Dict[str, Any]]) -> List[str]:
    """Inne towary i towar klienta: ten sam ruch magazynowy dostaje prawdziwą ilość."""
    pula, zmiany, uzyte = w._pula(conn, r["client_id"]), [], set()
    jest = {t["towar_id"]: t for t in cx_query_all(conn, "SELECT z.*, t.nazwa FROM zamowienie_towary z JOIN towary t ON t.id=z.towar_id "
                                                         "WHERE z.order_id=%s AND z.loading_id=%s FOR UPDATE OF z", (r["order_id"], r["loading_id"]))}
    for i, x in enumerate(towary):
        t = cx_query_one(conn, "SELECT * FROM towary WHERE id=%s", (x["towar_id"],))
        if not t or (t["wlasciciel"] and t["wlasciciel"] != pula) or t["id"] in uzyte:
            raise HTTPException(400, "Wybierz towar z listy, każdy tylko raz")
        uzyte.add(t["id"])
        ile, stary = towary_service._ilosc(x["ilosc"], t["jednostka"]), jest.pop(t["id"], None)
        if stary and stary["ilosc"] == ile:
            continue
        zmiany.append(f"{t['nazwa']}: {towary_service.liczba(stary['ilosc']) if stary else 0} → {towary_service.liczba(ile)} {t['jednostka']}")
        if stary:
            cx_execute(conn, "UPDATE zamowienie_towary SET ilosc=%s WHERE id=%s", (ile, stary["id"]))
            cx_execute(conn, "UPDATE towary_ruchy SET ilosc=%s WHERE pozycja_id=%s AND rodzaj='wydanie'", (-ile, stary["id"]))
        else:
            zid = cuid()
            cx_execute(conn, "INSERT INTO zamowienie_towary (id, order_id, towar_id, ilosc, position, loading_id) VALUES (%s,%s,%s,%s,%s,%s)",
                       (zid, r["order_id"], t["id"], ile, i, r["loading_id"]))
            cx_execute(conn, "INSERT INTO towary_ruchy (id, towar_id, rodzaj, ilosc, pozycja_id) VALUES (%s,%s,'wydanie',%s,%s)", (cuid(), t["id"], -ile, zid))
        if not cx_query_one(conn, "UPDATE wyjazdy_sztuk_towary SET ilosc=%s, jest=true WHERE wyjazd_id=%s AND towar_id=%s RETURNING id", (ile, r["id"], t["id"])):
            cx_execute(conn, "INSERT INTO wyjazdy_sztuk_towary (id, wyjazd_id, position, towar_id, ilosc, jest) VALUES (%s,%s,%s,%s,%s,true)",
                       (cuid(), r["id"], i, t["id"], ile))
    for t in jest.values():
        zmiany.append(f"bez {t['nazwa']}")
        cx_execute(conn, "DELETE FROM towary_ruchy WHERE pozycja_id=%s AND rodzaj='wydanie'", (t["id"],))
        cx_execute(conn, "DELETE FROM zamowienie_towary WHERE id=%s", (t["id"],))
        cx_execute(conn, "UPDATE wyjazdy_sztuk_towary SET ilosc=0, jest=false WHERE wyjazd_id=%s AND towar_id=%s", (r["id"], t["towar_id"]))
    return zmiany


def _zamowienie(conn, order_id: str, wiersze: List[Dict[str, Any]]) -> None:
    """Zamówienie wyjazdu mówi to samo co auto."""
    ma_byc: Dict[tuple, List[Dict[str, Any]]] = {}
    for g in wiersze:
        ma_byc.setdefault(w._klucz(g), []).append(g)
    linie = cx_query_all(conn, "SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY position, id FOR UPDATE", (order_id,))
    na_fakture = any(l["qty_invoice"] is not None for l in linie)
    for l in linie:
        g = ma_byc.pop(w._klucz(l), None)
        if not g:
            cx_execute(conn, "DELETE FROM client_order_lines WHERE id=%s", (l["id"],))
            continue
        n = sum(int(x["qty"]) for x in g)
        cx_execute(conn, "UPDATE client_order_lines SET qty=%s, total_kg=%s, qty_invoice=CASE WHEN qty_invoice IS NULL THEN NULL ELSE %s END WHERE id=%s",
                   (n, round(n * float(l["kg_per_unit"]), 3), n, l["id"]))
    for i, g in enumerate(ma_byc.values(), len(linie)):
        n, x = sum(int(y["qty"]) for y in g), g[0]
        cx_execute(conn, """INSERT INTO client_order_lines (id, order_id, position, qty, kg_per_unit, total_kg, product_type_id, product_type_name,
                                recipe_id, recipe_name, packaging_id, packaging_name, qty_invoice) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                   (cuid(), order_id, i, n, x["kg_per_unit"], round(n * float(x["kg_per_unit"]), 3), x["product_type_id"], x["product_type_name"],
                    x["recipe_id"], x["recipe_name"], x["packaging_id"] or None, x["packaging_name"] or None, n if na_fakture else None))
    cx_execute(conn, "UPDATE client_orders SET total_units=s.n, total_kg=s.kg FROM (SELECT SUM(qty) AS n, SUM(total_kg) AS kg FROM client_order_lines "
                     "WHERE order_id=%s) s WHERE id=%s", (order_id, order_id))


def _dokumenty(conn, r: Dict[str, Any], wm: Dict[str, Any]) -> None:
    """WM i HDI pod tymi samymi numerami, z treścią policzoną od nowa z poprawionego załadunku."""
    from app.services import hdi_service
    from app.services.loading_service import _order_buyer, _potwierdz_zaladunek_na_dokumencie as sprawdz_wm
    from app.services.wz_service import build_goods_wz_lines, naming_context
    with shipment.shipment_context(r["order_id"], r["loading_id"]) as wysylka:
        linie = build_goods_wz_lines([{"goods": p["fg"], "count": p["take"]} for p in wysylka["portions"]], *naming_context(r["client_id"], r["klient"]))
        linie += towary_service.linie_wm(r["order_id"], r["loading_id"])
        linie += [l for l in _json(wm["lines"]) or [] if l.get("stock_type") == "reczna" and not l.get("z_zamowienia")]
        nabywca = _order_buyer(conn, cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s", (r["order_id"],)))
        cx_execute(conn, "UPDATE wz_documents SET lines=%s::jsonb, buyer_name=%s, buyer_address=%s, buyer_nip=%s WHERE id=%s",
                   (json.dumps(linie, default=str), nabywca["name"], nabywca["address"], nabywca["nip"], wm["id"]))
        h = cx_query_one(conn, "SELECT id, header FROM hdi_documents WHERE loading_id=%s AND order_id=%s AND COALESCE(status,'')<>'anulowany' FOR UPDATE",
                         (r["loading_id"], r["order_id"]))
        if h:
            d, stary = hdi_service.build_hdi(r["order_id"]), _json(h["header"]) or {}
            naglowek = {**hdi_service._zachowaj_numer_auta(d["header"], stary), **({"shipment_date": stary["shipment_date"]} if stary.get("shipment_date") else {})}
            cx_execute(conn, "UPDATE hdi_documents SET client_name=%s, language=%s, header=%s::jsonb, items=%s::jsonb, totals=%s::jsonb, incomplete=%s WHERE id=%s",
                       (d["client_name"], d["language"], json.dumps(naglowek), json.dumps(d["items"]), json.dumps(d["totals"]), d["incomplete"], h["id"]))
    sprawdz_wm(r["loading_id"], r["order_id"], wm["id"])
