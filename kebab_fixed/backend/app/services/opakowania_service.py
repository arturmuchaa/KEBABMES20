"""Opakowania i przyprawy: stan z tempem zużycia, nowe pozycje, poprawka i cofnięcie dostawy DF.

Samo przyjęcie (karta 1.3.1) zapisuje `ingredients_service.create_ingredient_reception`.
"""
import json
from datetime import date
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_execute_returning, cx_query_all, cx_query_one, query_all, transaction
from app.logging_config import get_logger
from app.models.ingredients import IngredientCreate, PoprawkaPrzyjecia, PozycjaMagazynu
from app.services import ingredients_service as df
from app.services.packaging_service import receive_packaging_cx
from app.utils.batch_numbers import delivery_period
from app.utils.ids import now_iso
from app.utils.stock import create_stock_movement

logger = get_logger(__name__)

OKNO_DNI = 28
#: Poniżej tylu dni zapasu ekran prosi o zamówienie.
MALO_DNI = 14
#: Ruchy, które nie są zużyciem: dostawy i poprawki po spisie.
NIE_ZUZYCIE = ("ingredient_reception", "ingredient_receipt", "supplier", "inwentaryzacja")
DOKUMENT = "ingredient_reception"


def _dzien(v: Any) -> Optional[str]:
    return str(v)[:10] if v else None


def _tempo(rodzaj: str) -> Dict[str, Dict[str, float]]:
    """Zużycie z ostatnich 28 dni na pozycję i liczba dni, z których je liczymy.

    Cofnięcia wchodzą z plusem, więc same się odejmują. Pozycja używana od kilku dni
    liczy się z tych dni (co najmniej tygodnia), inaczej tempo wyszłoby zaniżone.
    """
    pozycja = "m.batch_id" if rodzaj == "packaging" else "s.ingredient_id"
    zlacz = "" if rodzaj == "packaging" else "JOIN ingredient_stock s ON s.id = m.batch_id"
    rows = query_all(
        f"""SELECT {pozycja} AS id,
                   -SUM(m.qty) FILTER (WHERE m.created_at > now() - make_interval(days => %s)) AS zuzyte,
                   CEIL(EXTRACT(EPOCH FROM now() - MIN(m.created_at)) / 86400) AS wiek
              FROM stock_movements m {zlacz}
             WHERE m.product_type = %s AND NOT m.source_type = ANY(%s)
             GROUP BY 1""",
        (OKNO_DNI, rodzaj, list(NIE_ZUZYCIE)))
    return {r["id"]: {"zuzyte": max(0.0, float(r["zuzyte"] or 0)),
                      "dni": min(OKNO_DNI, max(7, int(r["wiek"] or 0)))} for r in rows}


def _zapas(stan: float, t: Optional[Dict[str, float]]) -> Dict[str, Any]:
    zuzyte = round(t["zuzyte"], 3) if t else 0.0
    na_dni = int(max(0.0, stan) / (zuzyte / t["dni"])) if t and zuzyte > 0 else None
    poziom = ""
    if na_dni is not None:
        poziom = "brak" if stan <= 0 else "malo" if na_dni < MALO_DNI else ""
    return {"stan": round(stan, 3), "zuzycie28": zuzyte, "naDni": na_dni, "poziom": poziom}


def stan() -> Dict[str, List[Dict[str, Any]]]:
    dostawy = query_all(
        """SELECT l.poz, l.qty, l.cena, r.received_date, r.supplier_id, r.supplier_name, r.reception_no
             FROM (SELECT reception_id, packaging_id AS poz, qty::numeric AS qty, price_per_unit::numeric AS cena
                     FROM ingredient_reception_packaging
                   UNION ALL
                   SELECT reception_id, ingredient_id, qty_initial, price_per_unit
                     FROM ingredient_stock WHERE reception_id IS NOT NULL) l
             JOIN ingredient_receptions r ON r.id = l.reception_id
            ORDER BY r.received_date DESC NULLS LAST, r.reception_seq DESC""")
    ostatnia: Dict[str, Dict[str, Any]] = {}
    zwykle: Dict[str, Dict[str, int]] = {}
    for d in dostawy:
        ostatnia.setdefault(d["poz"], {
            "data": _dzien(d["received_date"]), "ilosc": float(d["qty"] or 0), "cena": float(d["cena"] or 0) or None,
            "dostawca": d["supplier_name"] or "", "numer": d["reception_no"]})
        wg = zwykle.setdefault(d["supplier_id"], {})
        wg[d["poz"]] = wg.get(d["poz"], 0) + 1
    ile_dostaw = {r["supplier_id"]: int(r["n"]) for r in query_all(
        "SELECT supplier_id, COUNT(*) AS n FROM ingredient_receptions WHERE cancelled_at IS NULL GROUP BY 1")}

    tempo = _tempo("packaging")
    opakowania = [{
        "id": p["id"], "kod": p["code"] or "", "nazwa": p["name"], "jednostka": p["unit"] or "szt",
        "grupa": "tuleje" if p["type"] == "tuleja" else "opakowania",
        **_zapas(float(p["kg_available"] or 0), tempo.get(p["id"])), "ostatnia": ostatnia.get(p["id"]),
    } for p in query_all("SELECT * FROM packaging ORDER BY name")]

    partie: Dict[str, List[Dict[str, Any]]] = {}
    for s in query_all(
        """SELECT s.id, s.ingredient_id, s.qty_available, s.batch_no, s.expiry_date, r.reception_no,
                  COALESCE(s.received_date, s.created_at::date) AS d
             FROM ingredient_stock s LEFT JOIN ingredient_receptions r ON r.id = s.reception_id
            WHERE s.qty_available > 0.0005
            ORDER BY s.expiry_date NULLS LAST, d, s.id"""):
        partie.setdefault(s["ingredient_id"], []).append({
            "id": s["id"], "partia": s["batch_no"] or "", "termin": _dzien(s["expiry_date"]),
            "ilosc": float(s["qty_available"]), "data": _dzien(s["d"]), "numer": s["reception_no"] or ""})
    tempo = _tempo("ingredient")
    przyprawy = []
    # Woda i podobne (bez limitu) nie mają stanu ani dostaw.
    for i in query_all("SELECT * FROM ingredients WHERE NOT COALESCE(is_unlimited, false) ORDER BY name"):
        pp = partie.get(i["id"], [])
        if not i["active"] and not pp:
            continue
        przyprawy.append({
            "id": i["id"], "kod": i["code"] or "", "nazwa": i["name"], "jednostka": i["unit"] or "kg",
            "kategoria": i["category"] or "other", "aktywna": bool(i["active"]),
            **_zapas(sum(x["ilosc"] for x in pp), tempo.get(i["id"])),
            "termin": next((x["termin"] for x in pp if x["termin"]), None),
            "partie": pp, "ostatnia": ostatnia.get(i["id"])})

    dostawcy = [{
        "id": s["id"], "nazwa": s["name"], "skrot": s["display_name"] or "", "zakres": s["supply_scope"] or "",
        "dostaw": ile_dostaw.get(s["id"], 0),
        "pozycje": [k for k, _ in sorted(zwykle.get(s["id"], {}).items(), key=lambda kv: -kv[1])][:12],
    } for s in query_all("SELECT * FROM suppliers WHERE active ORDER BY name")]
    dostawcy.sort(key=lambda d: -d["dostaw"])
    return {"opakowania": opakowania, "przyprawy": przyprawy, "dostawcy": dostawcy}


def dodaj_pozycje(dto: PozycjaMagazynu) -> Dict[str, Any]:
    nazwa = " ".join(dto.nazwa.split())
    if not nazwa:
        raise HTTPException(400, "Wpisz nazwę")
    opakowanie = dto.rodzaj in ("tuleja", "opakowanie")
    tabela = "packaging" if opakowanie else "ingredients"
    with transaction() as conn:
        cx_execute(conn, "SELECT pg_advisory_xact_lock(hashtext('opakowania_pozycje'))")
        jest = cx_query_one(conn, f"SELECT name FROM {tabela} WHERE LOWER(regexp_replace(TRIM(name), '\\s+', ' ', 'g')) = LOWER(%s)"
                                  + ("" if opakowanie else " AND active"), (nazwa,))
        if jest:
            raise HTTPException(409, f"Pozycja {jest['name']} już jest na liście")
        if opakowanie:
            r = receive_packaging_cx(conn, name=nazwa, qty=0, packaging_type=dto.rodzaj, unit=dto.jednostka)
    if not opakowanie:
        r = df.create_ingredient(IngredientCreate(
            name=nazwa, unit=dto.jednostka, category="spice_mix" if dto.rodzaj == "przyprawa" else "functional"))
    return {"id": r["id"], "nazwa": r["name"], "jednostka": r["unit"]}


# ── Poprawka i cofnięcie dostawy ─────────────────────────────────────────

def _przyjecie_cx(conn, reception_id: str) -> Dict[str, Any]:
    rec = cx_query_one(conn, "SELECT * FROM ingredient_receptions WHERE id=%s FOR UPDATE", (reception_id,))
    if not rec:
        raise HTTPException(404, "Nie ma takiego przyjęcia")
    if rec.get("cancelled_at"):
        raise HTTPException(409, "Ta dostawa jest już cofnięta")
    return rec


def _na_kartach_cx(conn, lot_kind: str, lot_ref: str) -> float:
    r = cx_query_one(conn, """SELECT COALESCE(SUM(qty), 0) AS q FROM production_card_allocations
                               WHERE status='zatwierdzona' AND lot_kind=%s AND lot_ref=%s""", (lot_kind, lot_ref))
    return float(r["q"])


def _g(n: float) -> str:
    return f"{n:,.3f}".rstrip("0").rstrip(".").replace(",", " ").replace(".", ",")


def _popraw_linie_cx(conn, rec: Dict[str, Any], linia) -> None:
    lot = cx_query_one(conn, "SELECT * FROM ingredient_stock WHERE id=%s AND reception_id=%s FOR UPDATE", (linia.id, rec["id"]))
    if lot:
        nazwa, bylo, dostepne, kind, ptype, stock_id = (
            lot["ingredient_name"] or "", float(lot["qty_initial"]), float(lot["qty_available"]),
            "ingredient_stock", "ingredient", lot["id"])
    else:
        w = cx_query_one(conn, "SELECT * FROM ingredient_reception_packaging WHERE id=%s AND reception_id=%s FOR UPDATE",
                         (linia.id, rec["id"]))
        if not w:
            raise HTTPException(404, "Ta pozycja nie należy do tej dostawy")
        p = cx_query_one(conn, "SELECT * FROM packaging WHERE id=%s FOR UPDATE", (w["packaging_id"],))
        nazwa, bylo, dostepne, kind, ptype, stock_id = (
            w["packaging_name"], float(w["qty"]), float((p or {}).get("kg_available") or 0),
            "reception_packaging", "packaging", w["packaging_id"])
    zmiana = round(linia.qty - bylo, 3)
    if dostepne + zmiana < -0.0005:
        raise HTTPException(409, f"{nazwa}: na stanie zostało {_g(dostepne)}, więc tej dostawy nie da się zmniejszyć do {_g(linia.qty)}")
    if zmiana < 0 and linia.qty + 0.0005 < _na_kartach_cx(conn, kind, linia.id):
        raise HTTPException(409, f"{nazwa}: zatwierdzone Karty PK rozpisują z tej dostawy więcej niż {_g(linia.qty)}")
    if lot:
        cx_execute(conn, """UPDATE ingredient_stock SET qty_available=qty_available+%s, qty_initial=%s,
                                   batch_no=%s, expiry_date=%s, price_per_unit=%s WHERE id=%s""",
                   (zmiana, linia.qty, linia.batch_no.strip() or None, linia.expiry_date or None, linia.price_per_unit, lot["id"]))
    else:
        cx_execute(conn, "UPDATE packaging SET kg_available=kg_available+%s, kg_initial=kg_initial+%s WHERE id=%s",
                   (zmiana, zmiana, stock_id))
        cx_execute(conn, """UPDATE ingredient_reception_packaging SET qty=%s, batch_no=%s, expiry_date=%s,
                                   price_per_unit=%s WHERE id=%s""",
                   (linia.qty, linia.batch_no.strip() or None, linia.expiry_date or None, linia.price_per_unit, linia.id))
    if zmiana:
        create_stock_movement(conn, product_type=ptype, batch_id=stock_id, qty=zmiana,
                              movement_type="ADJUST", source_type=DOKUMENT, source_id=rec["id"])


def popraw_przyjecie(reception_id: str, dto: PoprawkaPrzyjecia) -> Dict[str, Any]:
    with transaction() as conn:
        rec = _przyjecie_cx(conn, reception_id)
        zm: Dict[str, Any] = {k: getattr(dto, k).strip() for k in (
            "document_no", "visual_check", "compliance_check", "notes", "done_by", "checked_by")
            if getattr(dto, k) is not None}
        if dto.received_date:
            try:
                dzien = date.fromisoformat(dto.received_date[:10]).isoformat()
            except ValueError:
                raise HTTPException(400, "Nieprawidłowa data")
            if delivery_period(dzien) != rec["reception_period"]:
                raise HTTPException(400, "Numer dostawy należy do swojego miesiąca. Datę można zmienić tylko w tym samym miesiącu")
            zm["received_date"] = dzien
        if dto.supplier_id and dto.supplier_id != rec["supplier_id"]:
            sup = cx_query_one(conn, "SELECT id, name FROM suppliers WHERE id=%s", (dto.supplier_id,))
            if not sup:
                raise HTTPException(400, "Nie ma takiego dostawcy w kartotece")
            zm.update(supplier_id=sup["id"], supplier_name=sup["name"])
        for linia in dto.lines:
            _popraw_linie_cx(conn, rec, linia)
        if zm:
            cx_execute(conn, f"UPDATE ingredient_receptions SET {', '.join(f'{k}=%s' for k in zm)} WHERE id=%s",
                       (*zm.values(), reception_id))
        # Partie przypraw noszą kopię nagłówka (karta PK i śledzenie czytają z partii).
        cx_execute(conn, """UPDATE ingredient_stock s SET received_date=r.received_date, supplier_id=r.supplier_id,
                                   invoice_no=NULLIF(r.document_no, '')
                              FROM ingredient_receptions r WHERE r.id=%s AND s.reception_id=r.id""", (reception_id,))
    from app.services.signatures_service import current_hash, supersede_if_changed
    supersede_if_changed(DOKUMENT, reception_id, current_hash(reception_id, DOKUMENT))
    logger.info("ingredient_reception.corrected", extra={"reception_no": rec["reception_no"], "pola": sorted(zm), "pozycji": len(dto.lines)})
    return df.get_ingredient_reception(reception_id)


def cofnij_przyjecie(reception_id: str, powod: str) -> Dict[str, Any]:
    """Zdejmuje dostawę ze stanu. Dokument zostaje z powodem, żeby numeracja karty 1.3.1 miała wyjaśnienie."""
    with transaction() as conn:
        rec = _przyjecie_cx(conn, reception_id)
        loty = cx_query_all(conn, """SELECT s.*, i.unit FROM ingredient_stock s LEFT JOIN ingredients i ON i.id=s.ingredient_id
                                      WHERE s.reception_id=%s ORDER BY s.created_at FOR UPDATE OF s""", (reception_id,))
        opak = cx_query_all(conn, "SELECT * FROM ingredient_reception_packaging WHERE reception_id=%s ORDER BY created_at", (reception_id,))
        for lot_kind, ref in [("ingredient_stock", x["id"]) for x in loty] + [("reception_packaging", x["id"]) for x in opak]:
            if _na_kartach_cx(conn, lot_kind, ref) or cx_query_one(
                    conn, "SELECT 1 FROM production_card_opening WHERE lot_kind=%s AND lot_ref=%s", (lot_kind, ref)):
                raise HTTPException(409, "Ta dostawa jest już wpisana na Karty PK, więc nie można jej cofnąć. Popraw ją zamiast cofać")
        for x in loty:
            if abs(float(x["qty_available"]) - float(x["qty_initial"])) > 0.0005:
                raise HTTPException(409, f"{x['ingredient_name']}: z tej dostawy już brano, więc nie można jej cofnąć. Popraw ilość")
        for x in opak:
            r = cx_execute_returning(conn, """UPDATE packaging SET kg_available=kg_available-%s, kg_initial=kg_initial-%s
                                               WHERE id=%s AND kg_available >= %s RETURNING id""",
                                     (x["qty"], x["qty"], x["packaging_id"], x["qty"]))
            if not r:
                raise HTTPException(409, f"{x['packaging_name']}: na stanie jest mniej, niż przyszło w tej dostawie. Popraw ilość")
        linie = [{"id": x["id"], "kind": "packaging", "packaging_id": x["packaging_id"], "ingredient_name": x["packaging_name"],
                  "unit": x["unit"], "qty": float(x["qty"]), "batch_no": x["batch_no"], "expiry_date": _dzien(x["expiry_date"])} for x in opak]
        linie += [{"id": x["id"], "kind": "ingredient", "ingredient_id": x["ingredient_id"], "ingredient_name": x["ingredient_name"],
                   "unit": x["unit"], "qty": float(x["qty_initial"]), "batch_no": x["batch_no"], "expiry_date": _dzien(x["expiry_date"])} for x in loty]
        cx_execute(conn, "DELETE FROM stock_movements WHERE source_type=%s AND source_id=%s", (DOKUMENT, reception_id))
        cx_execute(conn, "DELETE FROM ingredient_stock WHERE reception_id=%s", (reception_id,))
        cx_execute(conn, "DELETE FROM ingredient_reception_packaging WHERE reception_id=%s", (reception_id,))
        cx_execute(conn, "UPDATE document_signatures SET superseded_at=%s WHERE doc_type=%s AND doc_id=%s AND superseded_at IS NULL",
                   (now_iso(), DOKUMENT, reception_id))
        cx_execute(conn, "UPDATE ingredient_receptions SET cancelled_at=%s, cancel_reason=%s, lines_snapshot=COALESCE(lines_snapshot, %s::jsonb) WHERE id=%s",
                   (now_iso(), powod.strip(), json.dumps(linie), reception_id))
    logger.info("ingredient_reception.cancelled", extra={"reception_no": rec["reception_no"], "powod": powod})
    return {"ok": True, "receptionNo": rec["reception_no"]}
