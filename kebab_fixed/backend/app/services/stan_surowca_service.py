"""Stan surowca — zwykły magazyn dla biura (PROTRIMA).

Jedna lista pozycji magazynowych: ćwiartka, mięso, przyprawione, grzbiety i kości,
z przychodem, stanem, terminem i ceną. Kilogramy bierze z tego samego miejsca co
wydanie na WZ (`wz_service.stock_raw`), więc ekran i dokument zawsze mówią to samo.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from app.db import query_all
from app.services.rozbior_historia_service import koszt_miesa_partii
from app.services.wz_service import stock_raw

ZUZYTE_DNI = 60
_POCZATEK = {"Ćwiartka z kurczaka": 0, "Mięso z/s": 1, "Mięso b/s": 2}
_KONIEC = {"Mięso przyprawione": 7, "Grzbiety": 8, "Kości": 9}


def _d(v: Any) -> Optional[str]:
    return str(v)[:10] if v else None


def _kg(v: Any) -> Optional[float]:
    return None if v is None else round(float(v), 3)


def _uzupelnij(poz: List[Dict[str, Any]]) -> None:
    """Dostawca (nazwa krótka), przychód i cena — z partii przyjęcia."""
    raw = [p["id"] for p in poz if p["typ"] == "raw"]
    meat = [p["id"] for p in poz if p["typ"] == "meat"]
    byp = [i for p in poz if p["typ"] == "byproduct" for i in p["ids"]]
    kol = ("b.price_per_kg, b.kg_received, b.received_date, b.material_type_id, b.internal_batch_no, "
           "COALESCE(NULLIF(s.display_name, ''), b.supplier_name) AS dostawca")
    dane: Dict[str, Dict] = {}
    for tabela, lucz, ids in (("raw_batches", "x.id", raw), ("meat_stock", "x.raw_batch_id", meat),
                              ("byproduct_lots", "x.raw_batch_id", byp)):
        if ids:
            dane.update({r["pid"]: r for r in query_all(
                f"SELECT x.id AS pid, {kol} FROM {tabela} x JOIN raw_batches b ON b.id = {lucz} "
                "LEFT JOIN suppliers s ON s.id = b.supplier_id WHERE x.id = ANY(%s)", (ids,))})
    z_rozbioru = {p["id"] for p in poz if p["typ"] == "meat"
                  and (dane.get(p["id"]) or {}).get("material_type_id") == "mat-cwiartka"}
    koszt = koszt_miesa_partii(dane[i]["internal_batch_no"] for i in z_rozbioru)
    for p in poz:
        b = dane.get(p["id"])
        if not b:
            continue
        p["dostawca"] = b["dostawca"] or p["dostawca"]
        if p["typ"] == "raw":
            p["przychodKg"] = _kg(b["kg_received"])
        if p["id"] in z_rozbioru:
            p["cena"], p["cenaZRozbioru"] = koszt.get(b["internal_batch_no"]), True
        elif p["typ"] != "byproduct":
            p["cena"] = None if b["price_per_kg"] is None else float(b["price_per_kg"])


def _pozycja(typ: str, r: Dict[str, Any], **k) -> Dict[str, Any]:
    return {"id": r["id"], "ids": [r["id"]], "typ": typ, "dostawca": "", "przyjeto": None, "termin": None,
            "przychodKg": None, "zarezerwowanoKg": 0, "pojemniki": None, "cena": None, "cenaZRozbioru": False,
            "mrozone": False, **k}


def _na_stanie() -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    uboczne: Dict[tuple, Dict[str, Any]] = {}
    for r in stock_raw():
        typ, kg = r["stock_type"], float(r["kg_available"] or 0)
        p = _pozycja(typ, r, towar=r["name"], partia=r["internal_batch_no"], dostawca=r.get("supplier_name") or "",
                     przyjeto=r.get("production_date"), termin=r.get("expiry_date"), stanKg=_kg(kg),
                     przychodKg=_kg(r.get("kg_initial")), zarezerwowanoKg=_kg(r.get("kg_reserved") or 0),
                     pojemniki=r.get("containers"), mrozone=r.get("storage_state") == "mrozony")
        if typ != "byproduct":
            out.append(p)
            continue
        # Partia bywa ważona na raty — w magazynie to jedna pozycja; kartoteka z największego lotu.
        p["termin"], p["_max"] = None, kg
        u = uboczne.get((r["name"], r["internal_batch_no"]))
        if not u:
            uboczne[(r["name"], r["internal_batch_no"])] = p
            continue
        u["ids"].append(r["id"])
        u["stanKg"] = _kg(u["stanKg"] + kg)
        u["pojemniki"] = (u["pojemniki"] or 0) + (p["pojemniki"] or 0) or None
        u["przyjeto"] = min(filter(None, (u["przyjeto"], p["przyjeto"])), default=None)
        if kg > u["_max"]:
            u["id"], u["_max"] = r["id"], kg
    for u in uboczne.values():
        u.pop("_max")
        out.append(u)
    return out


def _zuzyte(od: date) -> List[Dict[str, Any]]:
    out = [_pozycja("raw", r, towar=r["material_name"] or "Ćwiartka z kurczaka", partia=r["internal_batch_no"],
                    przyjeto=_d(r["received_date"]), termin=_d(r["expiry_date"]), stanKg=0.0,
                    mrozone=r["storage_state"] == "mrozony")
           for r in query_all(
               "SELECT id, internal_batch_no, material_name, received_date, expiry_date, storage_state FROM raw_batches "
               "WHERE COALESCE(kg_available,0) <= 0 AND COALESCE(status,'active') <> 'cancelled' AND received_date >= %s", (od,))]
    out += [_pozycja("meat", r, towar=r["material_name"] or "Mięso z/s", partia=r["lot_no"],
                     przyjeto=_d(r["production_date"]), termin=_d(r["expiry_date"]), stanKg=0.0,
                     przychodKg=_kg(r["kg_initial"]), mrozone=r["storage_state"] == "mrozony")
            for r in query_all(
                "SELECT id, lot_no, material_name, production_date, expiry_date, kg_initial, storage_state FROM meat_stock "
                "WHERE COALESCE(kg_available,0) <= 0 AND COALESCE(status,'') <> 'CANCELLED' AND production_date >= %s", (od,))]
    return out


def _przyprawione(zuzyte: bool, od: date) -> List[Dict[str, Any]]:
    warunek = ("COALESCE(kg_available,0) <= 0 AND production_day >= %s", (od,)) if zuzyte else ("COALESCE(kg_available,0) > 0", ())
    return [_pozycja("seasoned", r, towar="Mięso przyprawione", partia=r["batch_no"], dostawca=r["recipe_name"] or "",
                     przyjeto=_d(r["production_day"]), termin=_d(r["expiry_date"]), stanKg=_kg(r["kg_available"] or 0),
                     przychodKg=_kg(r["kg_produced"]), zarezerwowanoKg=_kg(r["kg_reserved"] or 0))
            for r in query_all(
                "SELECT id, batch_no, recipe_name, production_day, expiry_date, kg_available, kg_produced, kg_reserved "
                f"FROM seasoned_meat WHERE {warunek[0]}", warunek[1])]


def stan_surowca(dzis: Optional[date] = None, zuzyte: bool = False) -> Dict[str, Any]:
    dzis = dzis or datetime.now(ZoneInfo("Europe/Warsaw")).date()
    od = dzis - timedelta(days=ZUZYTE_DNI)
    poz = _zuzyte(od) if zuzyte else _na_stanie()
    _uzupelnij(poz)
    poz += _przyprawione(zuzyte, od)
    for p in poz:
        p["poTerminie"] = bool(p["termin"]) and p["termin"] < dzis.isoformat()

    def klucz(p):
        t = p["towar"]
        return (_POCZATEK.get(t, _KONIEC.get(t, 5)), t, p["termin"] or "9999", p["przyjeto"] or "", str(p["partia"]))

    poz.sort(key=klucz)
    return {"dzis": dzis.isoformat(), "zuzyteDni": ZUZYTE_DNI, "pozycje": poz}
