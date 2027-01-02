"""Wyjazd pojedynczych sztuk (właściciel 31.12.2026).

Biuro zapowiada wyjazd (kebab ze stanu, inne towary, towar klienta), magazyn dostaje dzwonek,
skanuje sztuki albo wybiera partię i klika „Załadowane”. Dopiero wtedy — w jednej transakcji —
powstaje zamówienie `rodzaj='sztuki'` z kursem, a z kursu istniejącym potokiem WM i HDI.
Do tego momentu planowanie, palety i pokrycie zamówień nie widzą wyjazdu, a stan się nie zmienia.
"""
from __future__ import annotations

from datetime import date
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import (atomic_operation, cx_execute, cx_execute_returning, cx_query_all, cx_query_one, query_all,
                    query_one, transaction)
from app.logging_config import get_logger
from app.services import towary_service
from app.utils.ids import cuid, format_carton_no, now_iso
from app.utils.product_key import kandydaci, klucz_wyrobu
from app.utils.unit_codes import SHIPPED, parse_unit_qr

logger = get_logger(__name__)

_ZAMKNIETE = ("done", "cancelled")


def _klucz(r: Dict[str, Any]):
    return klucz_wyrobu(r.get("recipe_id"), r.get("kg_per_unit"), r.get("product_type_id"), r.get("packaging_id"))


def _pasuje(poz: Dict[str, Any], r: Dict[str, Any]) -> bool:
    """Tuleja nie ma znaczenia: sztuka jedzie luzem. Rodzaj, receptura i waga muszą się zgadzać."""
    return bool(kandydaci([_klucz(r)], klucz_wyrobu(poz["recipe_id"], poz["kg_per_unit"], poz["product_type_id"])))


def _pula(conn, client_id: str) -> str:
    r = cx_query_one(conn, "SELECT COALESCE(NULLIF(group_id,''), id) AS p FROM clients WHERE id=%s", (client_id or "",))
    if not r:
        raise HTTPException(400, "Wybierz klienta z kartoteki")
    return r["p"]


def _blokada(conn) -> None:
    """Jeden zapis naraz: dwa wyjazdy nie mogą wziąć tej samej sztuki."""
    cx_execute(conn, "SELECT pg_advisory_xact_lock(202612310001)")


# ── Skąd można wziąć sztuki ────────────────────────────────────────────

def _zajete(conn, pomin_wyjazd: str = "") -> Dict[tuple, int]:
    """Sztuki, które stoją jeszcze na stanie, ale już pojechały (kurs bez WM) albo wybrał je inny wyjazd."""
    out: Dict[tuple, int] = {}
    for r in cx_query_all(conn, """
            SELECT p->>'stock_id' AS g, NULL AS pal, SUM((p->>'szt')::int) AS n
              FROM loading_orders lo CROSS JOIN LATERAL jsonb_array_elements(lo.pozycje) p
             WHERE lo.wz_status='do_wystawienia' GROUP BY 1
            UNION ALL
            SELECT c.goods_id, c.pallet_id, SUM(c.qty) FROM wyjazdy_sztuk_partie c
              JOIN wyjazdy_sztuk_pozycje z ON z.id=c.pozycja_id JOIN wyjazdy_sztuk w ON w.id=z.wyjazd_id
             WHERE w.status IN ('wyslany','zaladowany') AND w.order_id IS NULL AND w.id<>%s GROUP BY 1, 2""", (pomin_wyjazd,)):
        out[(r["g"], r["pal"])] = out.get((r["g"], r["pal"]), 0) + int(r["n"] or 0)
    return out


def _zrodla(conn, pula: str, cudze: bool, poz: Dict[str, Any], pomin_wyjazd: str = "") -> List[Dict[str, Any]]:
    """Partie do wzięcia, najstarsze pierwsze: luzem albo z kartonu zamówienia. Cudze na końcu."""
    wiersze = [r for r in cx_query_all(conn, """
        SELECT fg.*, COALESCE(NULLIF(c.group_id,''), c.id, '') AS pula, COALESCE(NULLIF(c.display_name,''), c.name, fg.client_name, '') AS klient,
               o.id AS order_id, o.status AS order_status
          FROM finished_goods fg
          LEFT JOIN client_orders o ON o.order_no = NULLIF(fg.client_order_no,'')
          LEFT JOIN clients c ON c.id = COALESCE(o.client_id, NULLIF(fg.client_id,''),
               (SELECT k.id FROM clients k WHERE k.name=fg.client_name OR k.display_name=fg.client_name ORDER BY k.id LIMIT 1))
         WHERE COALESCE(fg.qty_available,0) > 0 AND fg.recipe_id=%s AND fg.kg_per_unit=%s
         ORDER BY fg.produced_date NULLS LAST, fg.created_at, fg.id""", (poz["recipe_id"], poz["kg_per_unit"])) if _pasuje(poz, r)]
    zajete = _zajete(conn, pomin_wyjazd)
    wolne = {r["id"]: max(0, int(r["qty_available"]) - sum(n for (g, _), n in zajete.items() if g == r["id"])) for r in wiersze}
    czynne = sorted({r["order_id"] for r in wiersze if r["order_id"] and (r["order_status"] or "") not in _ZAMKNIETE})
    palety: Dict[tuple, Dict[str, Any]] = {}
    for i in cx_query_all(conn, """
            SELECT p.id, p.order_id, p.carton_no, p.pallet_no, p.status, p.loaded_vehicle_id, p.wspolny_id, i.qty,
                   l.recipe_id, l.kg_per_unit, l.product_type_id, l.packaging_id,
                   EXISTS (SELECT 1 FROM finished_units u WHERE u.pallet_id=p.id) AS skanowane
              FROM order_pallets p JOIN order_pallet_items i ON i.pallet_id=p.id JOIN client_order_lines l ON l.id=i.order_line_id
             WHERE p.order_id = ANY(%s) AND p.status<>'shipped' ORDER BY p.pallet_no, p.id""", (czynne,)) if czynne else []:
        if _pasuje(poz, i):
            p = palety.setdefault((i["order_id"], i["id"]), {**i, "szt": 0})
            p["szt"] += int(i["qty"])
    if palety:
        for u in cx_query_all(conn, "SELECT * FROM carton_ujecia WHERE pallet_id = ANY(%s) AND settled_at IS NULL AND tryb='dorob'",
                              ([p for _, p in palety],)):
            if _pasuje(poz, u):
                next(p for (_, pid), p in palety.items() if pid == u["pallet_id"])["szt"] -= int(u["qty"])
    for (_, pid), p in palety.items():
        p["szt"] -= sum(n for (_, zp), n in zajete.items() if zp == pid)
    out: List[Dict[str, Any]] = []
    for r in wiersze:
        obcy = r["pula"] not in ("", pula)
        if wolne[r["id"]] <= 0 or (obcy and not cudze):
            continue
        wspolne = {"goods_id": r["id"], "partia": r["batch_no"], "produkcja": r["produced_date"], "tuleja": r["packaging_name"] or "",
                   "obcy": r["klient"] if obcy else ""}
        if r["order_id"] not in czynne:
            out.append({**wspolne, "pallet_id": None, "karton": "", "szt": wolne[r["id"]]})
            continue
        moje = [p for (oid, _), p in palety.items() if oid == r["order_id"]]
        razem = sum(wolne[x["id"]] for x in wiersze if x["order_id"] == r["order_id"])
        luzem = razem - sum(max(0, p["szt"]) for p in moje)
        if luzem > 0:
            out.append({**wspolne, "pallet_id": None, "karton": "", "szt": min(luzem, wolne[r["id"]])})
        for p in moje:
            # Wspólny karton i karton ze sztukami QR: tylko skanem albo po decyzji biura.
            if p["szt"] > 0 and p["status"] != "loaded" and not p["loaded_vehicle_id"] and not p["wspolny_id"] and not p["skanowane"]:
                out.append({**wspolne, "pallet_id": p["id"], "karton": format_carton_no(p["carton_no"]) if p["carton_no"] else f"P{p['pallet_no']}",
                            "szt": min(p["szt"], wolne[r["id"]], razem)})
    return sorted(out, key=lambda z: bool(z["obcy"]))


def sprawdz_stan(client_id: str, pozycje: List[Dict[str, Any]], wyjazd_id: str = "") -> List[Dict[str, int]]:
    """Dla formularza: ile sztuk leży dla tego klienta i ile u innych."""
    with transaction() as conn:
        pula = _pula(conn, client_id)
        out = []
        for p in pozycje:
            swoje = _na_stanie(conn, pula, False, p, wyjazd_id)
            out.append({"na_stanie": swoje, "u_innych": _na_stanie(conn, pula, True, p, wyjazd_id) - swoje})
        return out


def _na_stanie(conn, pula: str, cudze: bool, poz: Dict[str, Any], wyjazd_id: str) -> int:
    z = _zrodla(conn, pula, cudze, poz, wyjazd_id)
    wolne = {r["id"]: int(r["qty_available"]) for r in cx_query_all(
        conn, "SELECT id, qty_available FROM finished_goods WHERE id = ANY(%s)", ([x["goods_id"] for x in z],))} if z else {}
    return sum(min(wolne[g], sum(x["szt"] for x in z if x["goods_id"] == g)) for g in wolne)


# ── Odczyt ─────────────────────────────────────────────────────────────

_SQL = """SELECT w.*, COALESCE(NULLIF(c.display_name,''), c.name) AS klient, o.order_no
            FROM wyjazdy_sztuk w JOIN clients c ON c.id=w.client_id LEFT JOIN client_orders o ON o.id=w.order_id"""


def _iso(v: Any) -> Any:
    return v.isoformat() if hasattr(v, "isoformat") else v


def _pelny(conn, r: Dict[str, Any], zrodla: bool) -> Dict[str, Any]:
    otwarty = r["order_id"] is None and r["status"] != "anulowany"
    pula = _pula(conn, r["client_id"]) if otwarty and zrodla else ""
    pozycje = []
    for p in cx_query_all(conn, """SELECT p.*, t.name AS rodzaj, rc.name AS receptura FROM wyjazdy_sztuk_pozycje p
                                     LEFT JOIN product_types t ON t.id=p.product_type_id LEFT JOIN recipes rc ON rc.id=p.recipe_id
                                    WHERE p.wyjazd_id=%s ORDER BY p.position, p.id""", (r["id"],)):
        wybrane = [{**x, "qty": int(x["qty"]), "karton": format_carton_no(x["carton_no"]) if x["carton_no"] else ""} for x in cx_query_all(
            conn, """SELECT c.id, c.goods_id, c.pallet_id, c.unit_id, c.qty, fg.batch_no AS partia, op.carton_no
                       FROM wyjazdy_sztuk_partie c LEFT JOIN finished_goods fg ON fg.id=c.goods_id
                       LEFT JOIN order_pallets op ON op.id=c.pallet_id WHERE c.pozycja_id=%s ORDER BY c.id""", (p["id"],))]
        poz = {**p, "kg_per_unit": float(p["kg_per_unit"]), "wybrane": wybrane, "gotowe": sum(x["qty"] for x in wybrane) + p["bez_partii"]}
        poz.pop("wyjazd_id")
        if otwarty and zrodla:
            z = _zrodla(conn, pula, r["cudze"], poz, r["id"])
            # Zeskanowane sztuki też zajmują partię; ręczny wybór pokazujemy przy swoim kafelku.
            for x in z:
                x["szt"] -= sum(s["qty"] for s in wybrane if s["unit_id"] and s["goods_id"] == x["goods_id"] and s["pallet_id"] == x["pallet_id"])
            poz["zrodla"] = [{**x, "produkcja": _iso(x["produkcja"])} for x in z if x["szt"] > 0]
            poz["na_stanie"] = _na_stanie(conn, pula, r["cudze"], poz, r["id"])
        pozycje.append(poz)
    towary = cx_query_all(conn, """SELECT x.id, x.towar_id, x.ilosc::float, x.jest, t.nazwa, t.jednostka, t.wlasciciel IS NOT NULL AS klienta
                                     FROM wyjazdy_sztuk_towary x JOIN towary t ON t.id=x.towar_id
                                    WHERE x.wyjazd_id=%s ORDER BY t.wlasciciel IS NOT NULL, x.position, x.id""", (r["id"],))
    zmiany = [{**z, "kiedy": _iso(z["kiedy"])} for z in cx_query_all(
        conn, "SELECT id, skad, kto, opis, kiedy FROM wyjazdy_sztuk_zmiany WHERE wyjazd_id=%s ORDER BY id DESC LIMIT 20", (r["id"],))]
    papiery = cx_query_one(conn, """SELECT (SELECT number FROM wz_documents WHERE loading_id=%s AND doc_series='WM' AND COALESCE(status,'')<>'anulowany' LIMIT 1) AS wm,
                                           (SELECT number FROM hdi_documents WHERE loading_id=%s AND COALESCE(status,'')<>'anulowany' ORDER BY number LIMIT 1) AS hdi""",
                           (r["loading_id"], r["loading_id"])) if r["loading_id"] else None
    return {**{k: _iso(v) for k, v in r.items()}, "faktury": _faktury(conn, r), "pozycje": pozycje, "towary": towary, "zmiany": zmiany,
            # Nowy numer = HMI dzwoni jeszcze raz.
            "dzwonek": f"{r['id']}:{max((z['id'] for z in zmiany if z['skad'] == 'biuro'), default=0)}",
            "szt": sum(p["qty"] for p in pozycje), "kg": round(sum(p["qty"] * p["kg_per_unit"] for p in pozycje), 3),
            "czeka_na_partie": r["status"] == "zaladowany" and r["order_id"] is None,
            "dokumenty": papiery if papiery and papiery["wm"] else None}


def _faktury(conn, r: Dict[str, Any]) -> List[str]:
    """Numery faktur z tym wyjazdem; faktura bez numeru jeszcze powstaje w Subiekcie."""
    if not r["loading_id"]:
        return []
    from app.services.faktury_subiekt_service import _ZAJMUJE
    para = (r["loading_id"], r["order_id"])
    return [x["nr"] or "w trakcie" for x in cx_query_all(conn, """
        SELECT f.invoice_no AS nr, f.created_at FROM faktury_subiekt f WHERE f.status = ANY(%s) AND ((f.loading_id=%s AND f.order_id=%s)
               OR EXISTS (SELECT 1 FROM faktury_dostawy d WHERE d.faktura_id=f.id AND d.loading_id=%s AND d.order_id=%s))
        UNION ALL SELECT lo.faktura_nr, now() FROM loading_orders lo WHERE lo.loading_id=%s AND lo.order_id=%s AND COALESCE(lo.faktura_nr,'')<>''
               AND NOT EXISTS (SELECT 1 FROM faktury_subiekt f WHERE f.invoice_no=lo.faktura_nr OR (f.loading_id=lo.loading_id AND f.order_id=lo.order_id AND f.czesc>0 AND f.status='wystawiona'))
        ORDER BY 2""", (list(_ZAJMUJE), *para, *para, *para))]


def szczegoly(wyjazd_id: str) -> Dict[str, Any]:
    with transaction() as conn:
        r = cx_query_one(conn, _SQL + " WHERE w.id=%s", (wyjazd_id,))
        if not r:
            raise HTTPException(404, "Nie ma takiego wyjazdu")
        return _pelny(conn, r, True)


def lista(limit: int = 200) -> List[Dict[str, Any]]:
    """Dla biura: czynne na górze, potem ostatnie."""
    with transaction() as conn:
        return [_pelny(conn, r, False) for r in cx_query_all(conn, _SQL + """ WHERE w.status<>'anulowany'
            ORDER BY (w.status='zaladowany' AND w.order_id IS NOT NULL), CASE WHEN w.order_id IS NULL THEN w.data END,
                     w.data DESC, w.created_at DESC LIMIT %s""", (limit,))]


def na_hale() -> List[Dict[str, Any]]:
    with transaction() as conn:
        return [_pelny(conn, r, True) for r in cx_query_all(conn, _SQL + " WHERE w.status='wyslany' ORDER BY w.data, w.wyslany_at")]


def firmy(client_id: str) -> List[Dict[str, Any]]:
    """Firmy tego klienta z miejscem rozładunku, jakie trafiłoby na HDI."""
    with transaction() as conn:
        return firmy_cx(conn, _pula(conn, client_id))


def firmy_cx(conn, pula: str) -> List[Dict[str, Any]]:
    from app.services.hdi_service import CLIENT_COLS, miejsce_rozladunku
    return [{"id": c["id"], "nazwa": c["name"], "miasto": c["city"] or "", "nip": c["nip"] or "", "rozladunek": miejsce_rozladunku(c)}
            for c in cx_query_all(conn, f"SELECT {CLIENT_COLS} FROM clients WHERE COALESCE(NULLIF(group_id,''), id)=%s ORDER BY name, id", (pula,))]


def ostatni(client_id: str) -> Optional[Dict[str, Any]]:
    """„Powtórz ostatni wyjazd” — tego klienta albo jego grupy."""
    with transaction() as conn:
        r = cx_query_one(conn, _SQL + """ WHERE COALESCE(NULLIF(c.group_id,''), c.id)=%s AND w.status IN ('wyslany','zaladowany')
                                       ORDER BY w.client_id=%s DESC, w.data DESC, w.created_at DESC LIMIT 1""", (_pula(conn, client_id), client_id))
        return _pelny(conn, r, False) if r else None


# ── Biuro ──────────────────────────────────────────────────────────────

def _otwarty(conn, wyjazd_id: str, statusy=("wyslany",)) -> Dict[str, Any]:
    _blokada(conn)
    r = cx_query_one(conn, "SELECT * FROM wyjazdy_sztuk WHERE id=%s FOR UPDATE", (wyjazd_id,))
    if not r:
        raise HTTPException(404, "Nie ma takiego wyjazdu")
    if r["order_id"] or r["status"] not in statusy:
        raise HTTPException(409, "Ten wyjazd jest anulowany" if r["status"] == "anulowany" else
                            "Biuro nie wysłało jeszcze tego wyjazdu na magazyn" if r["status"] == "szkic" else "Ten wyjazd jest już załadowany")
    return r


def zapisz(dto: Dict[str, Any], kto: str, wyjazd_id: Optional[str] = None) -> Dict[str, Any]:
    pozycje, towary = dto.get("pozycje") or [], dto.get("towary") or []
    if not pozycje:
        raise HTTPException(400, "Dodaj przynajmniej jedną pozycję kebabu")
    try:
        dzien = date.fromisoformat(str(dto.get("data") or ""))
    except ValueError:
        raise HTTPException(400, "Podaj datę wyjazdu")
    if dto.get("faktura") not in ("pozniej", "od_razu"):
        raise HTTPException(400, "Wybierz, kiedy będzie faktura")
    with transaction() as conn:
        pula = _pula(conn, dto.get("client_id") or "")
        if wyjazd_id:
            _otwarty(conn, wyjazd_id, ("szkic", "wyslany"))
        uzyte = set()
        for p in pozycje:
            k = (p.get("product_type_id"), p.get("recipe_id"), round(float(p.get("kg_per_unit") or 0), 3))
            if not cx_query_one(conn, "SELECT 1 AS x FROM recipes WHERE id=%s", (k[1],)) or not cx_query_one(conn, "SELECT 1 AS x FROM product_types WHERE id=%s", (k[0],)):
                raise HTTPException(400, "Wybierz rodzaj i recepturę z listy")
            if k[2] <= 0 or int(p.get("qty") or 0) <= 0:
                raise HTTPException(400, "Wpisz liczbę sztuk i wagę jednej sztuki")
            if k in uzyte:
                raise HTTPException(400, "Ta sama pozycja jest na liście dwa razy — wpisz jedną z sumą sztuk")
            uzyte.add(k)
        ilosci = []
        for t in towary:
            r = cx_query_one(conn, "SELECT * FROM towary WHERE id=%s", (t.get("towar_id"),))
            if not r or not r["aktywny"]:
                raise HTTPException(400, "Wybierz towar z listy innych towarów")
            if r["wlasciciel"] and r["wlasciciel"] != pula:
                raise HTTPException(400, f"{r['nazwa']}: ten towar należy do innego klienta")
            if r["id"] in uzyte:
                raise HTTPException(400, f"{r['nazwa']} jest na liście dwa razy — wpisz jedną pozycję z sumą")
            uzyte.add(r["id"])
            ilosci.append((r["id"], towary_service._ilosc(t.get("ilosc"), r["jednostka"])))
        pola = (dto["client_id"], dzien, str(dto.get("plate") or "").strip().upper()[:20], str(dto.get("uwagi") or "").strip()[:200], dto["faktura"])
        if wyjazd_id:
            stary = cx_query_one(conn, _SQL + " WHERE w.id=%s", (wyjazd_id,))
            cx_execute(conn, "UPDATE wyjazdy_sztuk SET client_id=%s, data=%s, plate=%s, uwagi=%s, faktura=%s WHERE id=%s", (*pola, wyjazd_id))
        else:
            stary, wyjazd_id = None, cuid()
            cx_execute(conn, "INSERT INTO wyjazdy_sztuk (client_id, data, plate, uwagi, faktura, id, utworzyl) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                       (*pola, wyjazd_id, kto))
        if dto.get("rozladunek") is not None:
            cx_execute(conn, "UPDATE wyjazdy_sztuk SET rozladunek=%s WHERE id=%s", (str(dto["rozladunek"]).strip()[:200], wyjazd_id))
        zmiany = _uzgodnij(conn, wyjazd_id, pozycje, ilosci)
        if stary and stary["status"] == "wyslany":
            if stary["client_id"] != dto["client_id"]:
                nowy = cx_query_one(conn, "SELECT COALESCE(NULLIF(display_name,''), name) AS n FROM clients WHERE id=%s", (dto["client_id"],))["n"]
                zmiany.insert(0, f"klient: {stary['klient']} → {nowy}")
            zmiany += [f"{co}: {st or 'brak'} → {nw or 'brak'}" for co, st, nw in (
                ("wyjazd", stary["data"].strftime("%d.%m"), dzien.strftime("%d.%m")), ("auto", stary["plate"], pola[2]), ("uwagi", stary["uwagi"], pola[3])) if st != nw]
            if zmiany:
                _wpisz_zmiane(conn, wyjazd_id, "biuro", kto, "; ".join(zmiany))
    logger.info("wyjazd_sztuk.zapisany", extra={"wyjazd_id": wyjazd_id})
    return szczegoly(wyjazd_id)


def _wpisz_zmiane(conn, wyjazd_id: str, skad: str, kto: str, opis: str) -> None:
    cx_execute(conn, "INSERT INTO wyjazdy_sztuk_zmiany (wyjazd_id, skad, kto, opis) VALUES (%s,%s,%s,%s)", (wyjazd_id, skad, kto or "", opis))


def _uzgodnij(conn, wyjazd_id: str, pozycje: List[Dict[str, Any]], towary: List[tuple]) -> List[str]:
    """Nowa lista na starą: niezmieniona pozycja trzyma to, co magazyn już przygotował. Zwraca opis zmian."""
    zmiany: List[str] = []
    k = lambda p: (p["product_type_id"], p["recipe_id"], round(float(p["kg_per_unit"]), 3))
    byly = {k(p): p for p in cx_query_all(conn, "SELECT p.*, r.name AS receptura FROM wyjazdy_sztuk_pozycje p LEFT JOIN recipes r ON r.id=p.recipe_id WHERE wyjazd_id=%s", (wyjazd_id,))}
    for i, p in enumerate(pozycje):
        st = byly.pop(k(p), None)
        nazwa = f"{(st or cx_query_one(conn, 'SELECT name AS receptura FROM recipes WHERE id=%s', (p['recipe_id'],)))['receptura']} {float(p['kg_per_unit']):g} kg"
        if st:
            cx_execute(conn, "UPDATE wyjazdy_sztuk_pozycje SET position=%s WHERE id=%s", (i, st["id"]))
            if _nowa_ilosc(conn, st, int(p["qty"])):
                zmiany.append(f"{nazwa}: {st['qty']} → {int(p['qty'])} szt.")
        else:
            cx_execute(conn, "INSERT INTO wyjazdy_sztuk_pozycje (id, wyjazd_id, position, product_type_id, recipe_id, kg_per_unit, qty) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                       (cuid(), wyjazd_id, i, p["product_type_id"], p["recipe_id"], p["kg_per_unit"], int(p["qty"])))
            zmiany.append(f"dodane {nazwa}: {int(p['qty'])} szt.")
    for (_, _, kg), st in byly.items():
        cx_execute(conn, "DELETE FROM wyjazdy_sztuk_pozycje WHERE id=%s", (st["id"],))
        zmiany.append(f"bez {st['receptura']} {kg:g} kg")
    stare = {t["towar_id"]: t for t in cx_query_all(conn, "SELECT x.*, t.nazwa FROM wyjazdy_sztuk_towary x JOIN towary t ON t.id=x.towar_id WHERE x.wyjazd_id=%s", (wyjazd_id,))}
    for i, (tid, ile) in enumerate(towary):
        st = stare.pop(tid, None)
        if st:
            cx_execute(conn, "UPDATE wyjazdy_sztuk_towary SET position=%s, ilosc=%s, jest=jest AND ilosc=%s WHERE id=%s", (i, ile, ile, st["id"]))
            if st["ilosc"] != ile:
                zmiany.append(f"{st['nazwa']}: {towary_service.liczba(st['ilosc'])} → {towary_service.liczba(ile)}")
        else:
            cx_execute(conn, "INSERT INTO wyjazdy_sztuk_towary (id, wyjazd_id, position, towar_id, ilosc) VALUES (%s,%s,%s,%s,%s)", (cuid(), wyjazd_id, i, tid, ile))
            zmiany.append(f"dodane {cx_query_one(conn, 'SELECT nazwa FROM towary WHERE id=%s', (tid,))['nazwa']}: {towary_service.liczba(ile)}")
    for st in stare.values():
        cx_execute(conn, "DELETE FROM wyjazdy_sztuk_towary WHERE id=%s", (st["id"],))
        zmiany.append(f"bez {st['nazwa']}")
    return zmiany


def _nowa_ilosc(conn, p: Dict[str, Any], ile: int) -> bool:
    """Mniej, niż już wybrano: ta pozycja zaczyna wybór od nowa — nie zgadujemy, którą sztukę odłożyć."""
    if int(p["qty"]) == ile:
        return False
    wybrane = cx_query_one(conn, "SELECT COALESCE(SUM(qty),0)::int AS n FROM wyjazdy_sztuk_partie WHERE pozycja_id=%s", (p["id"],))["n"]
    za_duzo = wybrane + int(p["bez_partii"]) > ile
    if za_duzo:
        cx_execute(conn, "DELETE FROM wyjazdy_sztuk_partie WHERE pozycja_id=%s", (p["id"],))
    cx_execute(conn, "UPDATE wyjazdy_sztuk_pozycje SET qty=%s, bez_partii=CASE WHEN %s THEN 0 ELSE bez_partii END WHERE id=%s", (ile, za_duzo, p["id"]))
    return True


def wyslij(wyjazd_id: str) -> Dict[str, Any]:
    with transaction() as conn:
        _otwarty(conn, wyjazd_id, ("szkic", "wyslany"))
        cx_execute(conn, "UPDATE wyjazdy_sztuk SET status='wyslany', wyslany_at=COALESCE(wyslany_at, now()) WHERE id=%s", (wyjazd_id,))
    return szczegoly(wyjazd_id)


def anuluj(wyjazd_id: str) -> Dict[str, Any]:
    with transaction() as conn:
        _otwarty(conn, wyjazd_id, ("szkic", "wyslany"))
        cx_execute(conn, "UPDATE wyjazdy_sztuk SET status='anulowany' WHERE id=%s", (wyjazd_id,))
    return {"ok": True}


def zgoda_na_cudze(wyjazd_id: str, zgoda: bool) -> Dict[str, Any]:
    with transaction() as conn:
        _otwarty(conn, wyjazd_id, ("szkic", "wyslany", "zaladowany"))
        cx_execute(conn, "UPDATE wyjazdy_sztuk SET cudze=%s WHERE id=%s", (bool(zgoda), wyjazd_id))
    return szczegoly(wyjazd_id)


# ── Magazyn ────────────────────────────────────────────────────────────

def _pozycja(conn, wyjazd_id: str, pozycja_id: str) -> Dict[str, Any]:
    p = cx_query_one(conn, """SELECT p.*, COALESCE((SELECT SUM(qty) FROM wyjazdy_sztuk_partie c WHERE c.pozycja_id=p.id),0)::int AS wybrane
                                FROM wyjazdy_sztuk_pozycje p WHERE p.id=%s AND p.wyjazd_id=%s FOR UPDATE OF p""", (pozycja_id, wyjazd_id))
    if not p:
        raise HTTPException(409, "Biuro zmieniło ten wyjazd — sprawdź listę jeszcze raz")
    return p


def _sprawdz_karton(conn, pallet_id: Optional[str]) -> Optional[Dict[str, Any]]:
    """Zamówienie z wystawionymi papierami trzyma swoją ilość — karton zmienia wtedy tylko biuro."""
    if not pallet_id:
        return None
    from app.services.ujecie_kartonu_service import _sprawdz_papiery_cx
    p = cx_query_one(conn, "SELECT p.*, o.order_no FROM order_pallets p JOIN client_orders o ON o.id=p.order_id WHERE p.id=%s FOR UPDATE OF p", (pallet_id,))
    if not p or p["status"] in ("loaded", "shipped") or p["loaded_vehicle_id"]:
        raise HTTPException(409, "Tego kartonu nie ma już w magazynie — wybierz inną partię")
    _sprawdz_papiery_cx(conn, {"id": p["order_id"], "order_no": p["order_no"]})
    return p


def wybierz(wyjazd_id: str, pozycja_id: str, goods_id: str, pallet_id: Optional[str], ile: int) -> Dict[str, Any]:
    """Ustaw, ile sztuk z tej partii (i tego kartonu) jedzie; 0 zdejmuje wybór."""
    ile = int(ile)
    with transaction() as conn:
        r = _otwarty(conn, wyjazd_id, ("wyslany", "zaladowany"))
        p = _pozycja(conn, wyjazd_id, pozycja_id)
        gdzie = "pozycja_id=%s AND goods_id=%s AND pallet_id IS NOT DISTINCT FROM %s AND unit_id IS NULL"
        jest = cx_query_one(conn, f"SELECT COALESCE(SUM(qty),0)::int AS n FROM wyjazdy_sztuk_partie WHERE {gdzie}", (pozycja_id, goods_id, pallet_id))["n"]
        if ile < 0:
            raise HTTPException(400, "Podaj liczbę sztuk")
        if ile:
            z = next((x for x in _zrodla(conn, _pula(conn, r["client_id"]), r["cudze"], p, wyjazd_id)
                      if x["goods_id"] == goods_id and x["pallet_id"] == pallet_id), None)
            inne = cx_query_one(conn, "SELECT COALESCE(SUM(qty),0)::int AS n FROM wyjazdy_sztuk_partie WHERE pozycja_id=%s AND goods_id=%s "
                                      "AND NOT (pallet_id IS NOT DISTINCT FROM %s AND unit_id IS NULL)", (pozycja_id, goods_id, pallet_id))["n"]
            wolne = min(z["szt"], cx_query_one(conn, "SELECT qty_available AS n FROM finished_goods WHERE id=%s", (goods_id,))["n"] - inne) if z else 0
            if ile > wolne:
                raise HTTPException(409, f"Z tej partii można wziąć {max(0, wolne)} szt. — odśwież listę")
            # Po załadunku biuro podaje partie zamiast „bez partii”, nie obok.
            if p["wybrane"] - jest + ile + (0 if r["status"] == "zaladowany" else p["bez_partii"]) > p["qty"]:
                raise HTTPException(409, "To więcej sztuk, niż jest w tym wyjeździe")
            _sprawdz_karton(conn, pallet_id)
        cx_execute(conn, f"DELETE FROM wyjazdy_sztuk_partie WHERE {gdzie}", (pozycja_id, goods_id, pallet_id))
        if ile:
            cx_execute(conn, "INSERT INTO wyjazdy_sztuk_partie (id, pozycja_id, goods_id, pallet_id, qty) VALUES (%s,%s,%s,%s,%s)",
                       (cuid(), pozycja_id, goods_id, pallet_id, ile))
    return szczegoly(wyjazd_id)


def bez_partii(wyjazd_id: str, pozycja_id: str, ile: int) -> Dict[str, Any]:
    """„Nie wiem, partię poda biuro” — sztuki jadą, papiery poczekają."""
    with transaction() as conn:
        _otwarty(conn, wyjazd_id)
        p = _pozycja(conn, wyjazd_id, pozycja_id)
        if ile < 0 or ile + p["wybrane"] > p["qty"]:
            raise HTTPException(409, "To więcej sztuk, niż jest w tym wyjeździe")
        cx_execute(conn, "UPDATE wyjazdy_sztuk_pozycje SET bez_partii=%s WHERE id=%s", (int(ile), pozycja_id))
    return szczegoly(wyjazd_id)


def ustaw_towar(wyjazd_id: str, wiersz_id: str, jest: bool) -> Dict[str, Any]:
    with transaction() as conn:
        _otwarty(conn, wyjazd_id)
        cx_execute(conn, "UPDATE wyjazdy_sztuk_towary SET jest=%s WHERE id=%s AND wyjazd_id=%s", (bool(jest), wiersz_id, wyjazd_id))
    return szczegoly(wyjazd_id)


def zmien_ilosc(wyjazd_id: str, wiersz_id: str, ile: Any, powod: str, kto: str) -> Dict[str, Any]:
    """Magazyn zmienia ilość (nie ma sztuki, klient zmienił zdanie). Biuro widzi, co, kto i dlaczego."""
    powod = str(powod or "").strip()[:120]
    if not powod:
        raise HTTPException(400, "Wybierz powód zmiany")
    with transaction() as conn:
        _otwarty(conn, wyjazd_id)
        t = cx_query_one(conn, "SELECT x.*, t.nazwa, t.jednostka FROM wyjazdy_sztuk_towary x JOIN towary t ON t.id=x.towar_id WHERE x.id=%s AND x.wyjazd_id=%s", (wiersz_id, wyjazd_id))
        if t:
            nowa = towary_service._ilosc(ile, t["jednostka"], zero=True)
            opis = f"{t['nazwa']}: {towary_service.liczba(t['ilosc'])} → {towary_service.liczba(nowa)} {t['jednostka']}"
            zmiana = nowa != t["ilosc"]
            cx_execute(conn, "UPDATE wyjazdy_sztuk_towary SET ilosc=%s, jest=jest AND NOT %s WHERE id=%s", (nowa, zmiana, wiersz_id))
        else:
            p = _pozycja(conn, wyjazd_id, wiersz_id)
            try:
                nowa = int(ile)
            except (TypeError, ValueError):
                nowa = -1
            if not 0 <= nowa <= 999:
                raise HTTPException(400, "Podaj liczbę sztuk")
            receptura = (cx_query_one(conn, "SELECT name FROM recipes WHERE id=%s", (p["recipe_id"],)) or {}).get("name") or ""
            opis = f"{receptura} {float(p['kg_per_unit']):g} kg: {p['qty']} → {nowa} szt."
            zmiana = _nowa_ilosc(conn, p, nowa)
        if zmiana:
            _wpisz_zmiane(conn, wyjazd_id, "magazyn", kto, f"{opis} ({powod})")
    return szczegoly(wyjazd_id)


def skanuj(wyjazd_id: str, kod: str, karton: Optional[str] = None) -> Dict[str, Any]:
    """Skan sztuki. Odmowa to zwykła odpowiedź (`result`), nie błąd — HMI pokazuje alarm.
    Sztuka bez zapisanego kartonu: KTORY_KARTON i lista miejsc; HMI skanuje ponownie z `karton` ('' = luzem)."""
    uid = parse_unit_qr(kod or "")
    with transaction() as conn:
        r = _otwarty(conn, wyjazd_id)
        u = cx_query_one(conn, "SELECT * FROM finished_units WHERE id=%s FOR UPDATE", (uid,)) if uid else None
        if not u:
            return {"result": "NIEZNANA"}
        opis = {"kg": float(u["weight_kg"] or 0), "partia": u["batch_no"] or "", "klient": u["client_name"] or ""}
        juz = cx_query_one(conn, """SELECT p.wyjazd_id FROM wyjazdy_sztuk_partie c JOIN wyjazdy_sztuk_pozycje p ON p.id=c.pozycja_id
                                      JOIN wyjazdy_sztuk w ON w.id=p.wyjazd_id WHERE c.unit_id=%s AND w.status<>'anulowany' LIMIT 1""", (uid,))
        if juz:
            return {"result": "JUZ_JEST" if juz["wyjazd_id"] == wyjazd_id else "INNY_WYJAZD", **opis}
        if u["status"] == SHIPPED or u["dispatch_id"]:
            return {"result": "WYDANA", **opis}
        fg = cx_query_one(conn, "SELECT * FROM finished_goods WHERE id=%s", (u["source_finished_goods_id"],))
        if u["status"] not in ("produced", "packed") or not fg:
            return {"result": "BEZ_PRODUKCJI", **opis}
        pozycje = [p for p in cx_query_all(conn, """SELECT p.*, COALESCE((SELECT SUM(qty) FROM wyjazdy_sztuk_partie c WHERE c.pozycja_id=p.id),0)::int AS wybrane
                                                     FROM wyjazdy_sztuk_pozycje p WHERE p.wyjazd_id=%s""", (wyjazd_id,)) if _pasuje(p, fg)]
        if not pozycje:
            return {"result": "INNY_WYROB", **opis}
        p = pozycje[0]
        if p["wybrane"] + p["bez_partii"] >= p["qty"]:
            return {"result": "NADMIAR", **opis}
        zrodla = [z for z in _zrodla(conn, _pula(conn, r["client_id"]), r["cudze"], p, wyjazd_id) if z["goods_id"] == fg["id"]]
        if not zrodla \
                and (not u["pallet_id"] or _cudza(conn, r, fg)):
            return {"result": "CUDZA" if _cudza(conn, r, fg) else "BRAK_NA_STANIE", **opis}
        skad = u["pallet_id"]
        if not skad and not u["carton_id"]:
            wziete = {x["pallet_id"]: int(x["n"]) for x in cx_query_all(
                conn, "SELECT c.pallet_id, SUM(c.qty) AS n FROM wyjazdy_sztuk_partie c JOIN wyjazdy_sztuk_pozycje z ON z.id=c.pozycja_id "
                      "WHERE z.wyjazd_id=%s AND c.goods_id=%s GROUP BY 1", (wyjazd_id, fg["id"]))}
            miejsca = [z for z in zrodla if z["szt"] > wziete.get(z["pallet_id"], 0)]
            if not miejsca:
                return {"result": "BRAK_NA_STANIE", **opis}
            wybor = next((z for z in miejsca if karton is not None and (z["pallet_id"] or "") == karton), miejsca[0] if len(miejsca) == 1 else None)
            if not wybor:
                return {"result": "KTORY_KARTON", **opis, "miejsca": [{"pallet_id": z["pallet_id"] or "", "karton": z["karton"],
                                                                         "szt": z["szt"] - wziete.get(z["pallet_id"], 0)} for z in miejsca]}
            skad = wybor["pallet_id"]
        _sprawdz_karton(conn, skad)
        cx_execute(conn, "INSERT INTO wyjazdy_sztuk_partie (id, pozycja_id, goods_id, pallet_id, unit_id, qty) VALUES (%s,%s,%s,%s,%s,1)",
                   (cuid(), p["id"], fg["id"], skad, uid))
    return {"result": "OK", **opis, "wyjazd": szczegoly(wyjazd_id)}


def _cudza(conn, r: Dict[str, Any], fg: Dict[str, Any]) -> bool:
    k = cx_query_one(conn, """SELECT COALESCE(NULLIF(c.group_id,''), c.id) AS p FROM clients c
                               WHERE c.id=COALESCE((SELECT client_id FROM client_orders WHERE order_no=%s), NULLIF(%s,''))""",
                     (fg["client_order_no"] or "", fg["client_id"] or ""))
    return bool(k) and k["p"] != _pula(conn, r["client_id"]) and not r["cudze"]


def cofnij(wyjazd_id: str, wiersz_id: str) -> Dict[str, Any]:
    with transaction() as conn:
        _otwarty(conn, wyjazd_id, ("wyslany", "zaladowany"))
        cx_execute(conn, "DELETE FROM wyjazdy_sztuk_partie c USING wyjazdy_sztuk_pozycje p WHERE c.id=%s AND p.id=c.pozycja_id AND p.wyjazd_id=%s",
                   (wiersz_id, wyjazd_id))
    return szczegoly(wyjazd_id)


# ── Załadowane ─────────────────────────────────────────────────────────

def zaladuj(wyjazd_id: str, niepelny: bool, kto: str) -> Dict[str, Any]:
    """Auto odjeżdża. Drugie kliknięcie oddaje ten sam wyjazd."""
    r = query_one("SELECT status FROM wyjazdy_sztuk WHERE id=%s", (wyjazd_id,))
    if (r or {}).get("status") != "zaladowany":
        _zaladuj(wyjazd_id, niepelny, kto)
    return _papiery(wyjazd_id, kto)


@atomic_operation
def _zaladuj(wyjazd_id: str, niepelny: bool, kto: str) -> None:
    with transaction() as conn:
        _blokada(conn)
        if (cx_query_one(conn, "SELECT status FROM wyjazdy_sztuk WHERE id=%s FOR UPDATE", (wyjazd_id,)) or {}).get("status") == "zaladowany":
            return
        _otwarty(conn, wyjazd_id)
        poz = cx_query_all(conn, """SELECT p.*, COALESCE((SELECT SUM(qty) FROM wyjazdy_sztuk_partie c WHERE c.pozycja_id=p.id),0)::int AS wybrane
                                      FROM wyjazdy_sztuk_pozycje p WHERE p.wyjazd_id=%s ORDER BY p.position""", (wyjazd_id,))
        jedzie = sum(p["wybrane"] + p["bez_partii"] for p in poz)
        if not jedzie:
            raise HTTPException(409, "Nie wybrano żadnej sztuki kebabu — zeskanuj sztuki albo wybierz partię")
        brak = sum(p["qty"] for p in poz) - jedzie
        nie_ma = cx_query_all(conn, "SELECT t.nazwa FROM wyjazdy_sztuk_towary x JOIN towary t ON t.id=x.towar_id WHERE x.wyjazd_id=%s AND NOT x.jest AND x.ilosc>0", (wyjazd_id,))
        if (brak or nie_ma) and not niepelny:
            raise HTTPException(409, "Brakuje: " + ", ".join(([f"{brak} szt. kebabu"] if brak else []) + [t["nazwa"] for t in nie_ma])
                                + ". Potwierdź, że auto jedzie bez tego.")
        cx_execute(conn, "UPDATE wyjazdy_sztuk SET status='zaladowany', zaladowany_at=now(), zaladowal=%s WHERE id=%s", (kto or "", wyjazd_id))
        # Od tej chwili `qty` to fakt: ile pojechało. Różnicę biuro widzi w zmianach.
        for p in poz:
            cx_execute(conn, "UPDATE wyjazdy_sztuk_pozycje SET qty=%s WHERE id=%s", (p["wybrane"] + p["bez_partii"], p["id"]))
        if brak or nie_ma:
            _wpisz_zmiane(conn, wyjazd_id, "magazyn", kto, "pojechało bez: " + ", ".join(
                [f"{p['qty'] - p['wybrane'] - p['bez_partii']} szt. {float(p['kg_per_unit']):g} kg" for p in poz if p["qty"] > p["wybrane"] + p["bez_partii"]]
                + [t["nazwa"] for t in nie_ma]))
        if not any(p["bez_partii"] for p in poz):
            _zapisz_kurs(conn, wyjazd_id, kto)


def dokoncz(wyjazd_id: str, kto: str) -> Dict[str, Any]:
    """Biuro wpisało brakujące partie — teraz mogą powstać WM i HDI."""
    _dokoncz(wyjazd_id, kto)
    return _papiery(wyjazd_id, kto)


@atomic_operation
def _dokoncz(wyjazd_id: str, kto: str) -> None:
    with transaction() as conn:
        _blokada(conn)
        r = cx_query_one(conn, "SELECT * FROM wyjazdy_sztuk WHERE id=%s FOR UPDATE", (wyjazd_id,))
        if not r or r["status"] != "zaladowany":
            raise HTTPException(409, "Ten wyjazd nie jest jeszcze załadowany")
        if r["order_id"]:
            return
        for p in cx_query_all(conn, """SELECT p.*, COALESCE((SELECT SUM(qty) FROM wyjazdy_sztuk_partie c WHERE c.pozycja_id=p.id),0)::int AS wybrane
                                         FROM wyjazdy_sztuk_pozycje p WHERE p.wyjazd_id=%s""", (wyjazd_id,)):
            if p["bez_partii"] and p["wybrane"] < p["qty"]:
                raise HTTPException(409, f"Podaj partię dla wszystkich sztuk {float(p['kg_per_unit']):g} kg — brakuje {p['qty'] - p['wybrane']} szt.")
        cx_execute(conn, "UPDATE wyjazdy_sztuk_pozycje SET bez_partii=0 WHERE wyjazd_id=%s", (wyjazd_id,))
        _zapisz_kurs(conn, wyjazd_id, r["zaladowal"] or kto)


def _przejmij_wyrob(conn, goods_id: str, ile: int, order_no: str, client_id: str, klient: str) -> Dict[str, Any]:
    """Zabierane sztuki dostają stempel tego wyjazdu. Bez tego zamówienie, z którego je wzięto,
    liczyłoby je dalej jako swoje i plan nie pokazałby, że trzeba dorobić."""
    from app.services.finished_goods_service import _odetnij_czesc_wiersza_cx
    w = cx_query_one(conn, "SELECT * FROM finished_goods WHERE id=%s FOR UPDATE", (goods_id,))
    if not w or int(w["qty_available"] or 0) < ile:
        raise HTTPException(409, f"Partia {(w or {}).get('batch_no') or ''}: na stanie nie ma już {ile} szt. — wybierz inną")
    nowy = goods_id if ile == int(w["qty"]) and not int(w["qty_shipped"] or 0) else _odetnij_czesc_wiersza_cx(conn, w, ile, order_no)
    return cx_execute_returning(conn, "UPDATE finished_goods SET client_order_no=%s, client_id=%s, client_name=%s WHERE id=%s RETURNING *",
                                (order_no, client_id, klient, nowy))


def _zdejmij_z_kartonu(conn, pallet_id: str, fg: Dict[str, Any], ile: int, obcy: bool, cel: Dict[str, Any], kto: str) -> None:
    """Karton trzyma numer i miejsce, ale traci ważenie i trafia do poprawy (właściciel 31.12.2026): magazyn
    dokłada sztuki albo zmniejsza karton, w obu razach waży. Własny karton opróżniony do zera znika."""
    from app.services.ujecie_kartonu_service import _zmniejsz_cx
    p = _sprawdz_karton(conn, pallet_id)
    w_nim = cx_query_one(conn, "SELECT COALESCE((SELECT SUM(qty) FROM order_pallet_items WHERE pallet_id=%s),0)::int AS n, "
                               "EXISTS (SELECT 1 FROM carton_ujecia WHERE pallet_id=%s AND settled_at IS NULL AND tryb='dorob') AS brak", (pallet_id, pallet_id))
    dorob = obcy or w_nim["brak"] or ile < w_nim["n"]
    zostalo = ile
    for l in cx_query_all(conn, "SELECT l.*, i.qty AS na_palecie FROM order_pallet_items i JOIN client_order_lines l ON l.id=i.order_line_id "
                                "WHERE i.pallet_id=%s ORDER BY l.position, l.id", (pallet_id,)):
        if zostalo <= 0 or not kandydaci([_klucz(l)], _klucz(fg)):
            continue
        n = min(zostalo, int(l["na_palecie"]))
        zostalo -= n
        # Kolejne skany z tego samego kartonu to jeden wpis „brakuje 2 szt.”, nie dwa po jednej.
        if dorob and cx_query_one(conn, "UPDATE carton_ujecia SET qty=qty+%s WHERE pallet_id=%s AND order_line_id=%s AND target_order_id=%s "
                                        "AND tryb='dorob' AND settled_at IS NULL RETURNING id", (n, pallet_id, l["id"], cel["id"])):
            continue
        cx_execute(conn, """INSERT INTO carton_ujecia (id, pallet_id, carton_no, order_line_id, recipe_id, recipe_name, product_type_id, product_type_name,
                                packaging_id, packaging_name, kg_per_unit, qty, tryb, target_order_id, target_order_no, target_client_name, operator, reduced_at)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,CASE WHEN %s THEN NULL ELSE now() END)""",
                   (cuid(), pallet_id, format_carton_no(p["carton_no"]) if p["carton_no"] else f"P{p['pallet_no']}", l["id"], l["recipe_id"], l["recipe_name"],
                    l["product_type_id"], l["product_type_name"], l["packaging_id"], l["packaging_name"], l["kg_per_unit"], n,
                    "dorob" if dorob else "mniejszy", cel["id"], cel["order_no"], cel["client_name"], kto, dorob))
        if not dorob:
            _zmniejsz_cx(conn, pallet_id, p["order_id"], {**l, "order_line_id": l["id"]}, n)
    if zostalo:
        raise HTTPException(409, "Zawartość kartonu się zmieniła — wybierz partię jeszcze raz")
    cx_execute(conn, "UPDATE cold_storage_weighings SET invalid_at=now() WHERE container_id=%s AND invalid_at IS NULL", (pallet_id,))
    if not cx_query_one(conn, "SELECT 1 AS x FROM order_pallet_items WHERE pallet_id=%s LIMIT 1", (pallet_id,)):
        cx_execute(conn, "DELETE FROM order_pallets WHERE id=%s", (pallet_id,))     # pusty karton; jego numer nie wraca do użycia


def _zapisz_kurs(conn, wyjazd_id: str, kto: str) -> None:
    from app.services.loading_service import _zapisz_kurs as zapisz_kurs
    from app.services.orders_service import _next_client_order_no
    from app.services.wydanie_sztuk_service import _wyjmij_z_kartonu
    w = cx_query_one(conn, _SQL + " WHERE w.id=%s", (wyjazd_id,))
    dzis = date.today().isoformat()
    o = {"id": cuid(), "order_no": _next_client_order_no(conn, w["klient"], dzis), "client_name": w["klient"]}
    cx_execute(conn, """INSERT INTO client_orders (id, order_no, client_id, client_name, order_date, delivery_date, status, notes, created_at, rodzaj)
                        VALUES (%s,%s,%s,%s,%s,%s,'confirmed',%s,%s,'sztuki')""",
               (o["id"], o["order_no"], w["client_id"], w["klient"], dzis, dzis, w["uwagi"] or None, now_iso()))
    pula, porcje = _pula(conn, w["client_id"]), {}
    for c in cx_query_all(conn, "SELECT c.*, p.position FROM wyjazdy_sztuk_partie c JOIN wyjazdy_sztuk_pozycje p ON p.id=c.pozycja_id "
                                "WHERE p.wyjazd_id=%s ORDER BY c.goods_id, c.pallet_id NULLS FIRST, c.id", (wyjazd_id,)):
        fg = cx_query_one(conn, "SELECT * FROM finished_goods WHERE id=%s FOR UPDATE", (c["goods_id"],))
        if not fg:
            raise HTTPException(409, "Wybrana partia zniknęła ze stanu — wybierz ją jeszcze raz")
        obcy = bool(c["pallet_id"]) and _pula(conn, cx_query_one(
            conn, "SELECT o.client_id FROM order_pallets p JOIN client_orders o ON o.id=p.order_id WHERE p.id=%s", (c["pallet_id"],))["client_id"]) != pula
        if c["unit_id"]:
            u = cx_query_one(conn, "SELECT * FROM finished_units WHERE id=%s FOR UPDATE", (c["unit_id"],))
            if not u or u["status"] not in ("produced", "packed") or u["dispatch_id"]:
                raise HTTPException(409, "Jedna z zeskanowanych sztuk już wyjechała — zeskanuj wyjazd jeszcze raz")
            _wyjmij_z_kartonu(conn, u)
        if c["pallet_id"] and not (c["unit_id"] and u["pallet_id"]):
            _zdejmij_z_kartonu(conn, c["pallet_id"], fg, int(c["qty"]), obcy, o, kto)
        nowy = _przejmij_wyrob(conn, c["goods_id"], int(c["qty"]), o["order_no"], w["client_id"], w["klient"])
        if c["unit_id"]:
            cx_execute(conn, "UPDATE finished_units SET status='shipped', pallet_id=NULL, carton_id=NULL, order_id=%s, source_finished_goods_id=%s WHERE id=%s",
                       (o["id"], nowy["id"], c["unit_id"]))
        porcje.setdefault((c["position"], _klucz(nowy)), []).append((nowy, int(c["qty"])))
    # Zabranie całego wiersza zmienia id przy podziale, więc kolejne porcje z tej samej partii idą z reszty wiersza źródłowego.
    for i, ((_, k), lista_) in enumerate(sorted(porcje.items(), key=lambda x: (x[0][0], x[0][1]))):
        fg, szt = lista_[0][0], sum(n for _, n in lista_)
        cx_execute(conn, """INSERT INTO client_order_lines (id, order_id, position, qty, kg_per_unit, total_kg, product_type_id, product_type_name,
                                recipe_id, recipe_name, packaging_id, packaging_name) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                   (cuid(), o["id"], i, szt, fg["kg_per_unit"], round(szt * float(fg["kg_per_unit"]), 3), fg["product_type_id"], fg["product_type_name"],
                    fg["recipe_id"], fg["recipe_name"], fg["packaging_id"] or None, fg["packaging_name"] or None))
    cx_execute(conn, "UPDATE client_orders SET total_units=s.n, total_kg=s.kg FROM (SELECT SUM(qty) AS n, SUM(total_kg) AS kg FROM client_order_lines "
                     "WHERE order_id=%s) s WHERE id=%s", (o["id"], o["id"]))
    from app.services.do_przodu_service import przejmij_cx
    przejmij_cx(conn, o["id"])
    towary_service.zapisz_w_zamowieniu_cx(conn, o["id"], cx_query_all(
        conn, "SELECT towar_id, ilosc FROM wyjazdy_sztuk_towary WHERE wyjazd_id=%s AND jest AND ilosc>0 ORDER BY position", (wyjazd_id,)))
    pozycje = [{"stock_id": fg["id"], "batch_no": fg["batch_no"], "szt": n, "kg_per_unit": float(fg["kg_per_unit"]), "goods": fg}
               for lista_ in porcje.values() for fg, n in lista_]
    auto = cx_query_one(conn, "SELECT id FROM vehicles WHERE upper(replace(plate,' ',''))=%s AND active ORDER BY id LIMIT 1", (w["plate"].replace(" ", ""),)) if w["plate"] else None
    kurs = zapisz_kurs(conn, (auto or {}).get("id"), w["plate"], kto, [{"order_id": o["id"], "wz_id": None, "wz_status": "do_wystawienia", "pozycje": pozycje}],
                       f"wyjazd-sztuk:{wyjazd_id}")
    cx_execute(conn, "UPDATE wyjazdy_sztuk SET order_id=%s, loading_id=%s WHERE id=%s", (o["id"], kurs, wyjazd_id))
    logger.info("wyjazd_sztuk.zaladowany", extra={"wyjazd_id": wyjazd_id, "order_id": o["id"], "loading_id": kurs})


def _papiery(wyjazd_id: str, kto: str) -> Dict[str, Any]:
    """WM i HDI zaraz po załadunku. Gdy się nie uda, kurs czeka w biurze jak każdy inny — auto i tak pojechało."""
    x = szczegoly(wyjazd_id)
    if x["czeka_na_partie"] or x["dokumenty"]:
        return x
    from app.services.cmr_service import pytanie_o_cmr
    from app.services.loading_service import wystaw_z_kursu
    if pytanie_o_cmr(x["client_id"]) is None:
        return {**x, "powod": "Klient zagraniczny: biuro wystawi dokumenty razem z CMR"}
    kg = query_one("SELECT total_kg::float AS kg FROM client_orders WHERE id=%s", (x["order_id"],))["kg"]
    try:
        # Całość „na fakturę”: powstaje tylko WM i HDI, bez WZ do zapłaty. Fakturę biuro robi później z kilku dostaw.
        wystaw_z_kursu(x["loading_id"], [{"order_id": x["order_id"], "cel_kg": kg, "cmr": False}], {}, operator=kto)
    except HTTPException as e:
        logger.warning("wyjazd_sztuk.papiery", extra={"wyjazd_id": wyjazd_id, "powod": str(e.detail)})
        return {**x, "powod": str(e.detail)}
    return szczegoly(wyjazd_id)
