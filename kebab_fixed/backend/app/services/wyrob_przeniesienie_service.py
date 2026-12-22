"""Przeniesienie sztuk wyrobu gotowego do innego zamówienia — bez kartonów.

Właściciel 22.12.2026 (pilne zamówienie, a towar leży pod innym klientem):
„chcę po prostu przenieść pojedyncze sztuki z wyrobu gotowego i nie tworzyć
kartonu". Zmienia się wyłącznie PRZYDZIAŁ wiersza magazynu (numer zamówienia
i klient). Partia, produkcja, ilości zamówień, rozpis palet i kartony zostają
— brak w zamówieniu źródłowym pokaże pokrycie i plan produkcji.

Sztuk, które stoją już w spakowanym kartonie źródła, ta droga nie rusza: kartka
i ważenie kłamałyby. Do nich służy „Przenieś sztuki…” na palecie
(`biuro_zamowienia_service.przenies_sztuki`).
"""
import logging
from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, transaction
from app.services.biuro_zamowienia_service import ZAMKNIETE, _dokumenty
from app.services.finished_goods_service import _odetnij_czesc_wiersza_cx
from app.services.order_stock_service import compute_shortfalls
from app.utils.product_key import Klucz, kandydaci, klucz_wyrobu

logger = logging.getLogger(__name__)


def _klucz(r: Dict[str, Any]) -> Klucz:
    return klucz_wyrobu(r.get("recipe_id"), r.get("kg_per_unit"), r.get("product_type_id"), r.get("packaging_id"))


def _suma(rows: List[Dict[str, Any]]) -> Dict[Klucz, int]:
    out: Dict[Klucz, int] = {}
    for r in rows:
        out[_klucz(r)] = out.get(_klucz(r), 0) + int(r["n"] or 0)
    return out


def _opis(w: Dict[str, Any]) -> str:
    return f"{w.get('recipe_name') or 'Wyrób'} {float(w['kg_per_unit'] or 0):g} kg"


def _sprawdz_dokumenty(conn, zam: Dict[str, Any]) -> None:
    docs = _dokumenty(conn, zam["id"])
    if docs:
        raise HTTPException(409, f"Zamówienie {zam['order_no']} ma wystawione dokumenty "
                                 f"({', '.join(docs)}) — najpierw je anuluj")


def _wolne_poza_kartonami(conn, zam: Dict[str, Any]) -> Dict[Klucz, int]:
    """Sztuki na stanie ze stemplem zamówienia minus te w spakowanych kartonach."""
    spakowane = _suma(cx_query_all(conn,
        """SELECT l.recipe_id, l.kg_per_unit, l.product_type_id, l.packaging_id, SUM(i.qty) AS n
             FROM order_pallet_items i
             JOIN order_pallets p ON p.id = i.pallet_id
             JOIN client_order_lines l ON l.id = i.order_line_id
            WHERE p.order_id = %s AND COALESCE(p.status, 'created') <> 'created'
            GROUP BY 1, 2, 3, 4""", (zam["id"],)))
    wolne = _suma(cx_query_all(conn,
        """SELECT recipe_id, kg_per_unit, product_type_id, packaging_id, SUM(qty_available) AS n
             FROM finished_goods WHERE client_order_no = %s GROUP BY 1, 2, 3, 4""", (zam["order_no"],)))
    for k, ile in spakowane.items():
        for cel in kandydaci(wolne, k):
            bierz = min(ile, wolne[cel])
            wolne[cel] -= bierz
            ile -= bierz
    return wolne


def przenies_wyrob(target_order_id: str, items: List[Dict[str, Any]], operator: str = "") -> Dict[str, Any]:
    """Przenieś `items` ([{goods_id, qty}]) do zamówienia `target_order_id`."""
    ile_wg: Dict[str, int] = {}
    for it in items or []:
        if int(it.get("qty") or 0) > 0:
            ile_wg[it["goods_id"]] = ile_wg.get(it["goods_id"], 0) + int(it["qty"])
    if not ile_wg:
        raise HTTPException(400, "Wpisz, ile sztuk przenieść")

    with transaction() as conn:
        # Najpierw zamówienia (stała kolejność po id), potem wiersze magazynu.
        numery = [r["client_order_no"] for r in cx_query_all(
            conn, "SELECT DISTINCT client_order_no FROM finished_goods WHERE id = ANY(%s) "
                  "AND COALESCE(client_order_no,'') <> ''", (list(ile_wg),))]
        zam = {z["id"]: z for z in cx_query_all(
            conn, "SELECT * FROM client_orders WHERE id = %s OR order_no = ANY(%s) ORDER BY id FOR UPDATE",
            (target_order_id, numery))}
        dst = zam.get(target_order_id)
        if not dst:
            raise HTTPException(404, "Zamówienie docelowe nie istnieje")
        if (dst.get("status") or "") in ZAMKNIETE:
            raise HTTPException(409, f"Zamówienie {dst['order_no']} jest zakończone lub anulowane")
        _sprawdz_dokumenty(conn, dst)
        wiersze = {w["id"]: w for w in cx_query_all(
            conn, "SELECT * FROM finished_goods WHERE id = ANY(%s) ORDER BY id FOR UPDATE", (list(ile_wg),))}
        if len(wiersze) != len(ile_wg):
            raise HTTPException(404, "Tej partii nie ma już na magazynie — odśwież listę")

        linie = cx_query_all(conn, "SELECT * FROM client_order_lines WHERE order_id=%s", (dst["id"],))
        przypisane = _suma(cx_query_all(conn,
            """SELECT recipe_id, kg_per_unit, product_type_id, packaging_id, SUM(qty) AS n
                 FROM finished_goods WHERE client_order_no=%s GROUP BY 1, 2, 3, 4""", (dst["order_no"],)))
        braki = compute_shortfalls(linie, przypisane)

        otwarte = {z["order_no"]: z for z in zam.values() if (z.get("status") or "") not in ZAMKNIETE}
        wolne: Dict[str, Dict[Klucz, int]] = {}
        opis = []
        for gid, ile in sorted(ile_wg.items()):
            w = wiersze[gid]
            nr = w.get("client_order_no") or ""
            if nr == dst["order_no"]:
                raise HTTPException(400, f"Partia {w['batch_no']} jest już w zamówieniu {nr}")
            if ile > int(w["qty_available"] or 0):
                raise HTTPException(409, f"{_opis(w)}, partia {w['batch_no']}: na stanie jest "
                                         f"tylko {int(w['qty_available'] or 0)} szt.")
            src = otwarte.get(nr)
            if src:
                if nr not in wolne:
                    _sprawdz_dokumenty(conn, src)
                    wolne[nr] = _wolne_poza_kartonami(conn, src)
                k = _klucz(w)
                if ile > wolne[nr].get(k, 0):
                    raise HTTPException(409, f"{_opis(w)}: poza spakowanymi kartonami zamówienia {nr} jest "
                                             f"{wolne[nr].get(k, 0)} szt. — resztę przenieś z palety tego zamówienia")
                wolne[nr][k] -= ile
            pasuje = kandydaci(braki, _klucz(w))
            potrzeba = sum(braki[k] for k in pasuje)
            if ile > potrzeba:
                raise HTTPException(409, _za_duzo(w, dst["order_no"], linie, potrzeba))
            zostalo = ile
            for k in pasuje:
                bierz = min(zostalo, braki[k])
                braki[k] -= bierz
                zostalo -= bierz

            if ile == int(w["qty"] or 0):
                cx_execute(conn, "UPDATE finished_goods SET client_order_no=%s, client_id=%s, client_name=%s "
                                 "WHERE id=%s", (dst["order_no"], dst.get("client_id"), dst.get("client_name"), gid))
            else:
                nowy = _odetnij_czesc_wiersza_cx(conn, w, ile, dst["order_no"])
                cx_execute(conn, "UPDATE finished_goods SET client_id=%s, client_name=%s WHERE id=%s",
                           (dst.get("client_id"), dst.get("client_name"), nowy))
            opis.append(f"{ile}×{_opis(w)} partia {w['batch_no']} z {nr or 'wolnych'}")

    logger.info("biuro.przeniesienie_wyrobu", extra={
        "do_zamowienia": dst["order_no"], "sztuki": "; ".join(opis), "operator": operator or "biuro"})
    return {"ok": True, "targetOrderId": dst["id"], "targetOrderNo": dst["order_no"], "qty": sum(ile_wg.values())}


def _za_duzo(w: Dict[str, Any], nr: str, linie: List[Dict[str, Any]], potrzeba: int) -> str:
    """Dlaczego tyle nie wejdzie: inna tuleja, brak takiej pozycji albo zamówienie już ma swoje."""
    if potrzeba <= 0:
        ta_waga = [l for l in linie if klucz_wyrobu(l.get("recipe_id"), l.get("kg_per_unit"))
                   == klucz_wyrobu(w.get("recipe_id"), w.get("kg_per_unit"))]
        if not ta_waga:
            return f"W zamówieniu {nr} nie ma pozycji {_opis(w)}"
        if not kandydaci([_klucz(l) for l in ta_waga], _klucz(w)):
            tuleje = ", ".join(sorted({l.get("packaging_name") or "—" for l in ta_waga}))
            return (f"{_opis(w)}: rodzaj albo tuleja się różni (na magazynie {w.get('packaging_name') or '—'}, "
                    f"w zamówieniu {nr} {tuleje}) — popraw pozycję w zamówieniu")
    return f"{_opis(w)}: zamówienie {nr} potrzebuje jeszcze tylko {potrzeba} szt."
