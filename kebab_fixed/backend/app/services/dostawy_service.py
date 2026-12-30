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


def _ostemplowane_cx(conn, order_no: str, l: Dict[str, Any], pomin: Optional[Dict[str, int]] = None) -> tuple:
    """(dostępne, pominięte): nieruszony wyrób ze stemplem zamówienia tej specyfikacji
    (filtr jak `przestempluj_wyrob_cx`) bez sztuk `pomin` i ile z nich pominięto."""
    rows = cx_query_all(conn,
        """SELECT id, qty FROM finished_goods
            WHERE client_order_no=%s AND recipe_id=%s AND kg_per_unit=%s
              AND (%s='' OR COALESCE(product_type_id,'')='' OR product_type_id=%s)
              AND (%s='' OR COALESCE(packaging_id,'')='' OR packaging_id=%s)
              AND COALESCE(qty_shipped,0)=0 AND qty_available=qty AND qty>0""",
        (order_no, l.get("recipe_id"), l["kg_per_unit"], l.get("product_type_id") or "", l.get("product_type_id") or "",
         l.get("packaging_id") or "", l.get("packaging_id") or ""))
    pominiete = sum(min(int(r["qty"]), int((pomin or {}).get(r["id"], 0))) for r in rows)
    return sum(int(r["qty"]) for r in rows) - pominiete, pominiete


def podziel_na_dostawy_cx(conn, src: Dict[str, Any], pallet_ids: List[str], sztuki: Dict[str, int], *,
                          delivery_date: Optional[str], status: str, notatka: str,
                          z_kursu: bool = False, wydane: Optional[Dict[str, int]] = None) -> Dict[str, Any]:
    """Nowe zamówienie tego klienta z paletami `pallet_ids` i sztukami `sztuki`
    (id pozycji źródła → ile sztuk NIEROZPISANYCH na palety przechodzi).

    Źródło maleje o to, co przeszło (pusta pozycja znika, chyba że trzyma ją
    plan produkcji). Nierozpoczęte plany produkcji przenoszonych sztuk idą za
    nimi. Zwraca wiersz nowego zamówienia z `pallets` i `units`.

    `z_kursu` — reszta zapisywana razem z kursem kiosku: dokumenty źródła nie
    blokują (wystawi je biuro z kursu), a kontrole, które mogłyby zatrzymać
    wyjazd auta, są pominięte — kiosk nie może znów „odmawiać” zakończenia."""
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
    if not z_kursu:
        from app.services.wspolny_karton_service import odmow_wspolny
        odmow_wspolny(ids, conn)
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
    if not z_kursu and all(wyjezdza.get(lid, 0) >= int(l["qty"] or 0) for lid, l in linie_src.items()):
        raise HTTPException(409, "To całe zamówienie — zmień datę wyjazdu zamiast dzielić")

    przed = (None, None) if z_kursu else (
        rozpis_palet_limit.nadmiar_cx(conn, src["id"]), check_order_reservations_cx(conn, src["id"]))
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
        # Stempel wyrobu idzie za towarem: za paletami w całości, za sztukami bez palet
        # tylko z nadwyżki ponad to, co zostaje w źródle. Po kursie wydany towar wciąż
        # leży na stanie ze stemplem źródła (zdejmie go WZ z biura) — nie może przejść
        # do szkicu reszty, bo pokrycie źródła pokazałoby brak (zrzut 19.12.2026).
        # `wydane` — wiersze wyrobu, które ten kurs wywiózł (stan zdejmie WZ z biura): ich
        # stempel zostaje przy źródle, nawet gdy to najstarsza partia (review 19.12.2026).
        if na_paletach.get(lid):
            przestempluj_wyrob_cx(conn, src["order_no"], dst["order_no"], l, na_paletach[lid], pomin=wydane)
        if sztuki.get(lid):
            dostepne, pominiete = _ostemplowane_cx(conn, src["order_no"], l, wydane)
            zostaje = max(0, int(l["qty"] or 0) - ile - pominiete)
            nadwyzka = max(0, dostepne - zostaje)
            if min(sztuki[lid], nadwyzka):
                przestempluj_wyrob_cx(conn, src["order_no"], dst["order_no"], l, min(sztuki[lid], nadwyzka), pomin=wydane)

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
    if not z_kursu:
        rozpis_palet_limit.pilnuj_cx(conn, src["id"], przed[0], "Nie można podzielić zamówienia")
        check_order_reservations_cx(conn, src["id"], przed[1])
    return {**dst, "pallets": przeniesione, "units": sum(wyjezdza.values())}


POMINIETA = "WZ była wystawiona na całość, a pojechała część — popraw WZ i podziel zamówienie w biurze"


NIE_WYDZIELONO = "Reszty nie udało się wydzielić automatycznie — podziel zamówienie w biurze"


def dopisz_uwage_cx(conn, order_id: str, tekst: str) -> None:
    cx_execute(conn, "UPDATE client_orders SET notes = CASE WHEN COALESCE(notes,'')='' THEN %s "
                     "ELSE notes || ' · ' || %s END WHERE id=%s", (tekst, tekst, order_id))


def reszta_po_kursie_cx(conn, order_id: str, plate: str,
                        wydane: Optional[Dict[str, int]] = None) -> Optional[Dict[str, str]]:
    """Po potwierdzonym niepełnym kursie: reszta zamówienia → szkic następnej dostawy.

    Reszta pozycji = to, czego nie ma ani w wydanym, ani na innym aucie w trakcie
    załadunku. Spakowane palety, które nie pojechały, przechodzą tym samym
    wierszem; niewyprodukowana reszta — jako sztuki. Niezaładowany karton
    magazynowy wraca na magazyn. Zwraca `{orderId, orderNo}` albo None."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from app.services.dispatch_completeness import dispatch_contents_cx
    from app.utils.paleta_z_towarem import sql_paleta_z_towarem

    src = cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
    cx_execute(conn, "UPDATE stock_cartons SET linked_order_id=NULL, linked_order_no=NULL "
                     "WHERE linked_order_id=%s AND shipped_at IS NULL AND loaded_vehicle_id IS NULL", (order_id,))
    _, pokrycie = dispatch_contents_cx(conn, order_id)
    brak = {m["order_line_id"]: int(m["missing_qty"]) for m in pokrycie["missing"] if int(m["missing_qty"]) > 0}
    if not src or not brak:
        return None
    palety = cx_query_all(conn,
        f"""SELECT p.id FROM order_pallets p WHERE p.order_id=%s
              AND COALESCE(p.status,'') NOT IN ('loaded','shipped') AND p.loaded_vehicle_id IS NULL
              AND {sql_paleta_z_towarem('p')} ORDER BY p.pallet_no""", (order_id,))
    ids = [p["id"] for p in palety]
    na_paletach: Dict[str, int] = {}
    for it in (cx_query_all(conn, "SELECT order_line_id, qty FROM order_pallet_items WHERE pallet_id = ANY(%s)", (ids,))
               if ids else []):
        na_paletach[it["order_line_id"]] = na_paletach.get(it["order_line_id"], 0) + int(it["qty"] or 0)
    rozpisane = _rozpisane(conn, order_id)
    linie = {r["id"]: r for r in cx_query_all(conn, "SELECT id, qty FROM client_order_lines WHERE order_id=%s", (order_id,))}
    sztuki = {lid: min(q - na_paletach.get(lid, 0), int(linie[lid]["qty"] or 0) - rozpisane.get(lid, 0))
              for lid, q in brak.items() if lid in linie}
    sztuki = {lid: q for lid, q in sztuki.items() if q > 0}
    if not ids and not sztuki:
        return None
    dzis = datetime.now(ZoneInfo("Europe/Warsaw")).strftime("%d.%m.%Y")
    import app.services.dostawy_service as _ja  # przez moduł — test podmienia funkcję
    dst = _ja.podziel_na_dostawy_cx(conn, src, ids, sztuki, delivery_date=None, status="draft",
                                notatka=f"Reszta z {src['order_no']} (kurs {plate or 'bez numeru'}, {dzis})",
                                z_kursu=True, wydane=wydane)
    dopisz_uwage_cx(conn, order_id, f"Reszta przeszła do {dst['order_no']}")
    logger.info("zamowienie.reszta_po_kursie", extra={
        "z_zamowienia": src["order_no"], "do_zamowienia": dst["order_no"],
        "palety": len(dst["pallets"]), "sztuki": dst["units"]})
    return {"orderId": dst["id"], "orderNo": dst["order_no"]}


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


# ── Na magazyn i karton z magazynu z inną tuleją ─────────────────────────────

def odloz_na_magazyn(order_id: str, pallet_ids: List[str], zrodlo: str, operator: str = "") -> Dict[str, Any]:
    """Palety zamówienia → poczekalnia (`orphan_pallets`): ten sam karton i miejsce
    w mroźni. `zrodlo`: „zmniejsz” — zamówienie maleje o te sztuki; „dorob” —
    zostaje, sztuki się dorobi. Odłożona paleta sama dołącza do zamówienia tej
    puli klienta, do którego ściśle pasuje (istniejące przypinanie)."""
    from app.services.biuro_zamowienia_service import _przelicz_sumy
    from app.services.pallet_transfer_service import _park, _refuse_moving, _snapshot, attach_to_pool_cx

    if zrodlo not in ("zmniejsz", "dorob"):
        raise HTTPException(400, "Wybierz: zmniejszyć zamówienie o te sztuki czy zostawić je do dorobienia")
    ids = list(dict.fromkeys(pallet_ids or []))
    if not ids:
        raise HTTPException(400, "Zaznacz palety do odłożenia")
    with transaction() as conn:
        order = cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
        if not order:
            raise HTTPException(404, "Zamówienie nie istnieje")
        if (order.get("status") or "") in ZAMKNIETE:
            raise HTTPException(409, f"Zamówienie {order['order_no']} jest zakończone lub anulowane")
        docs = _dokumenty(conn, order_id)
        if docs:
            raise HTTPException(409, f"Zamówienie {order['order_no']} ma wystawione dokumenty "
                                     f"({', '.join(docs)}) — najpierw je anuluj")
        palety = _snapshot(conn, order_id, ids)
        if len(palety) != len(ids):
            raise HTTPException(400, "Palety nie należą do tego zamówienia — odśwież okno")
        _refuse_moving(palety, "Nie można odłożyć na magazyn")
        if zrodlo == "zmniejsz":
            ile: Dict[str, int] = {}
            for p in palety:
                for it in p["items"]:
                    ile[it["order_line_id"]] = ile.get(it["order_line_id"], 0) + int(it["qty"] or 0)
        n = _park(conn, order, palety, "odłożona na magazyn")
        if zrodlo == "zmniejsz":
            for lid, q in ile.items():
                l = cx_query_one(conn, "SELECT qty, kg_per_unit FROM client_order_lines WHERE id=%s FOR UPDATE", (lid,))
                if not l:
                    continue
                zostaje = max(0, int(l["qty"] or 0) - q)
                w_planie = cx_query_one(conn, "SELECT 1 AS x FROM production_plan_lines "
                                              "WHERE client_order_line_id=%s LIMIT 1", (lid,))
                if zostaje == 0 and not w_planie:
                    cx_execute(conn, "DELETE FROM client_order_lines WHERE id=%s", (lid,))
                else:
                    cx_execute(conn, "UPDATE client_order_lines SET qty=%s, total_kg=%s WHERE id=%s",
                               (zostaje, round(zostaje * float(l["kg_per_unit"] or 0), 3), lid))
            _przelicz_sumy(conn, order_id)
        attach_to_pool_cx(conn, order.get("client_id") or "", exclude_order_id=order_id)
    logger.info("zamowienie.na_magazyn", extra={"zamowienie": order["order_no"], "palety": n,
                                               "zrodlo": zrodlo, "operator": operator or "biuro"})
    return {"ok": True, "parked": n}


def _sieroty_puli(conn, order: Dict[str, Any]) -> List[Dict[str, Any]]:
    import json
    from app.services.pallet_transfer_service import _pool_of_client
    pula = _pool_of_client(conn, order.get("client_id") or "")
    if not pula:
        return []
    out = []
    for o in cx_query_all(conn, "SELECT * FROM orphan_pallets ORDER BY detached_at, source_order_no, pallet_no"):
        if _pool_of_client(conn, o.get("client_id") or "") != pula:
            continue
        o["items"] = o["items"] if isinstance(o["items"], list) else json.loads(o["items"] or "[]")
        out.append(o)
    return out


def _jedna_spec(items: List[Dict[str, Any]]) -> Optional[tuple]:
    spec = {_spec(it) for it in items if int(it.get("qty") or 0) > 0}
    return spec.pop() if len(spec) == 1 else None


def _bez_tulei(spec: tuple) -> tuple:
    return (spec[0], spec[1], spec[3])


def propozycje_z_magazynu(order_id: str) -> List[Dict[str, Any]]:
    """Kartony z poczekalni tej puli klienta, które różnią się od pozycji
    zamówienia WYŁĄCZNIE tuleją (receptura, rodzaj i kg/szt zgodne) — do
    pytania „tuleje się różnią — przypisać?”. Ścisłe dopasowania przypina
    automat, więc tu ich nie ma."""
    with transaction() as conn:
        order = cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s", (order_id,))
        if not order or (order.get("status") or "") in ZAMKNIETE:
            return []
        linie = cx_query_all(conn, "SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY position", (order_id,))
        out = []
        for o in _sieroty_puli(conn, order):
            spec = _jedna_spec(o["items"])
            if not spec:
                continue
            l = next((x for x in linie if _spec(x) != spec and _bez_tulei(_spec(x)) == _bez_tulei(spec)
                      and not any(_spec(y) == spec for y in linie)), None)
            if not l:
                continue
            out.append({
                "orphanId": o["id"], "cartonNo": o.get("carton_no"), "palletNo": o["pallet_no"],
                "sourceOrderNo": o.get("source_order_no") or "",
                "items": [{"recipeName": it.get("recipe_name") or "", "kgPerUnit": float(it.get("kg_per_unit") or 0),
                           "qty": int(it.get("qty") or 0), "packagingName": it.get("packaging_name") or ""}
                          for it in o["items"]],
                "lineId": l["id"], "linePackaging": l.get("packaging_name") or ""})
        return out


def przypisz_z_magazynu(order_id: str, orphan_id: str, line_id: str, operator: str = "") -> Dict[str, Any]:
    """„Tak, przypisz” — karton z inną tuleją dołącza do pozycji `line_id`.

    Reguła tulei z części A: gdy karton pokrywa całą nierozpisaną ilość pozycji
    (i pozycja nie ma palet), pozycja przyjmuje tuleję kartonu i rośnie do jego
    ilości; inaczej pozycja się rozdziela — część z tuleją kartonu, reszta
    zostaje. Karton trzyma numer i miejsce w mroźni."""
    from app.services.biuro_zamowienia_service import _przelicz_sumy
    from app.services.pallet_transfer_service import przypnij_sierote_cx
    with transaction() as conn:
        order = cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
        if not order:
            raise HTTPException(404, "Zamówienie nie istnieje")
        if (order.get("status") or "") in ZAMKNIETE:
            raise HTTPException(409, f"Zamówienie {order['order_no']} jest zakończone lub anulowane")
        o = next((x for x in _sieroty_puli(conn, order) if x["id"] == orphan_id), None)
        if not o:
            raise HTTPException(409, "Tego kartonu nie ma już na magazynie — odśwież zamówienie")
        cx_query_one(conn, "SELECT id FROM orphan_pallets WHERE id=%s FOR UPDATE", (orphan_id,))
        l = cx_query_one(conn, "SELECT * FROM client_order_lines WHERE id=%s AND order_id=%s FOR UPDATE",
                         (line_id, order_id))
        spec = _jedna_spec(o["items"])
        if not l or not spec or _bez_tulei(_spec(l)) != _bez_tulei(spec):
            raise HTTPException(409, "Karton nie pasuje do tej pozycji (receptura, rodzaj albo waga sztuki)")
        it0 = next(it for it in o["items"] if int(it.get("qty") or 0) > 0)
        q = sum(int(it.get("qty") or 0) for it in o["items"])
        kg = float(l["kg_per_unit"] or 0)
        rozpisane = _rozpisane(conn, order_id).get(line_id, 0)
        wolne = int(l["qty"] or 0) - rozpisane
        if rozpisane == 0 and q >= wolne:
            cx_execute(conn, "UPDATE client_order_lines SET packaging_id=%s, packaging_name=%s, qty=%s, total_kg=%s "
                             "WHERE id=%s",
                       (it0.get("packaging_id"), it0.get("packaging_name"), q, round(q * kg, 3), line_id))
            cel = line_id
        else:
            zostaje = max(0, int(l["qty"] or 0) - min(q, max(0, wolne)))
            cx_execute(conn, "UPDATE client_order_lines SET qty=%s, total_kg=%s WHERE id=%s",
                       (zostaje, round(zostaje * kg, 3), line_id))
            poz = cx_query_one(conn, "SELECT COALESCE(MAX(position),0)+1 AS n FROM client_order_lines "
                                     "WHERE order_id=%s", (order_id,))["n"]
            cel = cuid()
            cx_execute(conn,
                """INSERT INTO client_order_lines (id, order_id, position, qty, kg_per_unit, total_kg,
                       product_type_id, product_type_name, recipe_id, recipe_name,
                       packaging_id, packaging_name, notes, usluga)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (cel, order_id, poz, q, l["kg_per_unit"], round(q * kg, 3), l.get("product_type_id"),
                 l.get("product_type_name"), l.get("recipe_id"), l.get("recipe_name"),
                 it0.get("packaging_id"), it0.get("packaging_name"), l.get("notes") or "", bool(l.get("usluga"))))
        nr = przypnij_sierote_cx(conn, o, order_id, [(cel, q)])
        _przelicz_sumy(conn, order_id)
    logger.info("zamowienie.przypisanie_z_magazynu", extra={
        "zamowienie": order["order_no"], "karton": o.get("carton_no"), "operator": operator or "biuro"})
    return {"ok": True, "palletNo": nr, "cartonNo": o.get("carton_no")}
