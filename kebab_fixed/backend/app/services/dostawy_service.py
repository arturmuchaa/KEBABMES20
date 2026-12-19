"""Dostawy (część D, właściciel 18–19.12.2026).

Jedno zamówienie nie zawsze jedzie jednym autem. Każda dostawa to osobne
zamówienie — WZ, kursy, rozrachunki i HDI zostają bez zmian. Tu jest wspólny
podział: biuro dzieli zamówienie z wyprzedzeniem („Podziel na dostawy”),
a zapis niepełnego kursu z kiosku odkłada resztę do szkicu następnej dostawy.

Palety przechodzą tym samym wierszem (`przepnij_palete_cx`): karton trzyma
numer, miejsce w mroźni i ważenie, stara kartka dalej się skanuje.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, transaction
from app.logging_config import get_logger
from app.services.order_pallet_move_service import (
    ZAMKNIETE, _dokumenty, _nowe_zamowienie_cx, _spec, przepnij_palete_cx)
from app.utils.ids import cuid

logger = get_logger(__name__)


def _rozpisane(conn, order_id: str) -> Dict[str, int]:
    return {r["order_line_id"]: int(r["n"]) for r in cx_query_all(
        conn, """SELECT i.order_line_id, SUM(i.qty) AS n FROM order_pallet_items i
                   JOIN order_pallets p ON p.id=i.pallet_id WHERE p.order_id=%s
                  GROUP BY i.order_line_id""", (order_id,))}


def podziel_na_dostawy_cx(conn, src: Dict[str, Any], pallet_ids: List[str], sztuki: Dict[str, int], *,
                          delivery_date: Optional[str], status: str, notatka: str,
                          dopuszczaj_dokumenty: bool = False) -> Dict[str, Any]:
    """Nowe zamówienie tego klienta z paletami `pallet_ids` i sztukami `sztuki`
    (id pozycji źródła → ile sztuk NIEROZPISANYCH na palety przechodzi).

    Źródło maleje o to, co przeszło (pusta pozycja znika, chyba że trzyma ją
    plan produkcji). Nierozpoczęte plany produkcji przenoszonych sztuk idą za
    nimi. Zwraca wiersz nowego zamówienia z `pallets` i `units`."""
    from app.services import rozpis_palet_limit
    from app.services.biuro_zamowienia_service import _przelicz_sumy, przestempluj_wyrob_cx
    from app.services.stock_carton_link_service import check_order_reservations_cx

    ids = list(dict.fromkeys(pallet_ids or []))
    sztuki = {lid: int(q) for lid, q in (sztuki or {}).items() if int(q or 0) > 0}
    palety = cx_query_all(
        conn, "SELECT * FROM order_pallets WHERE id = ANY(%s) ORDER BY pallet_no FOR UPDATE", (ids,)) if ids else []
    if len(palety) != len(ids) or any(p["order_id"] != src["id"] for p in palety):
        raise HTTPException(400, "Palety nie należą do tego zamówienia — odśwież okno")
    ruch = [p for p in palety if (p.get("status") or "") in ("loaded", "shipped") or p.get("loaded_vehicle_id")]
    if ruch:
        nry = ", ".join(f"P{p['pallet_no']}" for p in ruch)
        raise HTTPException(409, f"Palety {nry} są na aucie albo wydane — najpierw cofnij ich skan")
    if not dopuszczaj_dokumenty:
        docs = _dokumenty(conn, src["id"])
        if docs:
            raise HTTPException(409, f"Zamówienie {src['order_no']} ma wystawione dokumenty "
                                     f"({', '.join(docs)}) — najpierw je anuluj")
        if any(r.get("qty_invoice") is not None for r in cx_query_all(
                conn, "SELECT qty_invoice FROM client_order_lines WHERE order_id=%s", (src["id"],))):
            raise HTTPException(409, f"Zamówienie {src['order_no']} ma zapisany podział WZ/faktura — "
                                     "usuń podział, podziel zamówienie i podziel WZ ponownie")

    linie_src = {r["id"]: r for r in cx_query_all(
        conn, "SELECT * FROM client_order_lines WHERE order_id=%s FOR UPDATE", (src["id"],))}
    rozpisane = _rozpisane(conn, src["id"])
    for lid, q in sztuki.items():
        l = linie_src.get(lid)
        if not l:
            raise HTTPException(400, "Pozycja nie należy do tego zamówienia — odśwież okno")
        wolne = int(l["qty"] or 0) - rozpisane.get(lid, 0)
        if q > wolne:
            raise HTTPException(409, f"{l.get('recipe_name') or 'Pozycja'} {float(l['kg_per_unit']):g} kg: "
                                     f"można przenieść najwyżej {max(0, wolne)} szt. nierozpisanych — "
                                     "resztę przenieś razem z paletami")

    pozycje = cx_query_all(
        conn, "SELECT * FROM order_pallet_items WHERE pallet_id = ANY(%s) ORDER BY id", (ids,)) if ids else []
    na_paletach: Dict[str, int] = {}
    for it in pozycje:
        na_paletach[it["order_line_id"]] = na_paletach.get(it["order_line_id"], 0) + int(it["qty"] or 0)
    wyjezdza = {lid: na_paletach.get(lid, 0) + sztuki.get(lid, 0) for lid in set(na_paletach) | set(sztuki)}
    wyjezdza = {lid: q for lid, q in wyjezdza.items() if q > 0}
    if not wyjezdza:
        raise HTTPException(400, "Zaznacz palety albo wpisz sztuki na następną dostawę")
    if all(wyjezdza.get(lid, 0) >= int(l["qty"] or 0) for lid, l in linie_src.items()):
        raise HTTPException(409, "To całe zamówienie — zmień datę wyjazdu zamiast dzielić")

    przed = (rozpis_palet_limit.nadmiar_cx(conn, src["id"]), check_order_reservations_cx(conn, src["id"]))
    dst = _nowe_zamowienie_cx(conn, src, delivery_date, status=status, notes=notatka)

    # Jedna pozycja celu na specyfikację; usługa idzie za pozycją.
    kolejnosc = sorted(wyjezdza, key=lambda lid: (int(linie_src[lid].get("position") or 0), lid))
    cel_linii: Dict[str, str] = {}
    po_spec: Dict[tuple, Dict[str, Any]] = {}
    for lid in kolejnosc:
        l, ile = linie_src[lid], wyjezdza[lid]
        klucz = _spec(l) + (bool(l.get("usluga")),)
        t = po_spec.get(klucz)
        if t:
            t["qty"] += ile
            cx_execute(conn, "UPDATE client_order_lines SET qty=%s, total_kg=%s WHERE id=%s",
                       (t["qty"], round(t["qty"] * float(l["kg_per_unit"] or 0), 3), t["id"]))
        else:
            t = {"id": cuid(), "qty": ile}
            cx_execute(conn,
                """INSERT INTO client_order_lines (id, order_id, position, qty, kg_per_unit, total_kg,
                       product_type_id, product_type_name, recipe_id, recipe_name,
                       packaging_id, packaging_name, notes, usluga)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (t["id"], dst["id"], len(po_spec), ile, l["kg_per_unit"], round(ile * float(l["kg_per_unit"] or 0), 3),
                 l.get("product_type_id"), l.get("product_type_name"), l.get("recipe_id"), l.get("recipe_name"),
                 l.get("packaging_id"), l.get("packaging_name"), l.get("notes") or "", bool(l.get("usluga"))))
            po_spec[klucz] = t
        cel_linii[lid] = t["id"]
        przestempluj_wyrob_cx(conn, src["order_no"], dst["order_no"], l, ile)

    przeniesione = []
    for p in palety:
        nr = przepnij_palete_cx(conn, p, src, dst)
        przeniesione.append({"palletId": p["id"], "fromPalletNo": p["pallet_no"], "palletNo": nr,
                             "cartonNo": p.get("carton_no")})
    for it in pozycje:
        cx_execute(conn, "UPDATE order_pallet_items SET order_line_id=%s WHERE id=%s",
                   (cel_linii[it["order_line_id"]], it["id"]))

    # Nierozpoczęte plany przenoszonych sztuk (bez palet) idą za nimi — nowych planów nie zakładamy.
    for lid, q in sztuki.items():
        zostalo = q
        for pl in cx_query_all(conn,
                "SELECT id, qty FROM production_plan_lines WHERE client_order_line_id=%s "
                "AND COALESCE(qty_done,0)=0 ORDER BY qty DESC, id FOR UPDATE", (lid,)):
            if int(pl["qty"] or 0) <= zostalo:
                cx_execute(conn, "UPDATE production_plan_lines SET client_order_id=%s, client_order_no=%s, "
                                 "client_order_line_id=%s WHERE id=%s",
                           (dst["id"], dst["order_no"], cel_linii[lid], pl["id"]))
                zostalo -= int(pl["qty"] or 0)

    for lid, ile in wyjezdza.items():
        l = linie_src[lid]
        q = max(0, int(l["qty"] or 0) - ile)
        w_planie = cx_query_one(conn, "SELECT 1 AS x FROM production_plan_lines WHERE client_order_line_id=%s LIMIT 1", (lid,))
        if q == 0 and not w_planie:
            cx_execute(conn, "DELETE FROM client_order_lines WHERE id=%s", (lid,))
        else:
            cx_execute(conn, "UPDATE client_order_lines SET qty=%s, total_kg=%s WHERE id=%s",
                       (q, round(q * float(l["kg_per_unit"] or 0), 3), lid))

    _przelicz_sumy(conn, src["id"])
    _przelicz_sumy(conn, dst["id"])
    rozpis_palet_limit.pilnuj_cx(conn, src["id"], przed[0], "Nie można podzielić zamówienia")
    check_order_reservations_cx(conn, src["id"], przed[1])
    return {**dst, "pallets": przeniesione, "units": sum(wyjezdza.values())}


def podziel_zamowienie(order_id: str, pallet_ids: List[str], sztuki: Dict[str, int],
                       delivery_date: str, operator: str = "") -> Dict[str, Any]:
    """„Podziel na dostawy” z biura: nowe, potwierdzone zamówienie z datą."""
    if not (delivery_date or "").strip():
        raise HTTPException(400, "Podaj datę wyjazdu następnej dostawy")
    with transaction() as conn:
        src = cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
        if not src:
            raise HTTPException(404, "Zamówienie nie istnieje")
        if (src.get("status") or "") in ZAMKNIETE:
            raise HTTPException(409, f"Zamówienie {src['order_no']} jest zakończone lub anulowane")
        dst = podziel_na_dostawy_cx(
            conn, src, pallet_ids, sztuki, delivery_date=delivery_date.strip(),
            status="confirmed", notatka=f"Dostawa wydzielona z {src['order_no']}")
    logger.info("zamowienie.podzial_dostaw", extra={
        "z_zamowienia": src["order_no"], "do_zamowienia": dst["order_no"], "palety": len(dst["pallets"]),
        "sztuki": dst["units"], "operator": operator or "biuro"})
    return {"ok": True, "targetOrderId": dst["id"], "targetOrderNo": dst["order_no"],
            "pallets": dst["pallets"], "units": dst["units"]}
