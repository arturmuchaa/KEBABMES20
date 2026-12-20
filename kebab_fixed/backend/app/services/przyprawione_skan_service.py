"""Mięso przyprawione schodzi przy skanie sztuki — z partii z etykiety (20.12.2026).

Partię przyprawionego sztuka dostaje w planowaniu (`finished_units.batch_no` = klucz
`batch_allocation` linii) i ma ją wydrukowaną na etykiecie; kierownik pilnuje, jakie
mięso idzie do pozycji. Skan zdejmuje wagę sztuki tylko z tej partii — sztuka mieszana
(PM) z partii źródłowych wg `parts`. Brak kg NIE blokuje hali: zdejmujemy, ile jest,
a brak zapisujemy przy sztuce (ostrzeżenie w Planowaniu, wyjaśnienie w zamknięciu dnia).

Rezerwacja: skan zjada rezerwację linii o tyle, ile zszedł, i zapisuje to w
`production_plan_lines.seasoned_taken` — zwolnienie planu oddaje tylko resztę,
a `finish_day` zdejmuje tylko to, czego skany nie zdjęły.
"""
from __future__ import annotations

import json
from typing import Any, Dict, List, Tuple

from app.db import cx_execute, cx_query_one
from app.utils.stock import create_stock_movement

EPS = 0.001


def _json(v: Any) -> Dict[str, Any]:
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except Exception:
            return {}
    return v if isinstance(v, dict) else {}


def taken_map(line: Dict[str, Any]) -> Dict[str, float]:
    return {k: float(x or 0) for k, x in _json(line.get("seasoned_taken")).items()}


def _cele(conn, line: Dict[str, Any], batch_no: str, waga: float) -> List[Tuple[str | None, str, float, float]]:
    """[(seasoned_id | None, numer partii, kg do zdjęcia, kg zarezerwowane przez linię)]."""
    ba = _json(line.get("batch_allocation"))
    a = ba.get(batch_no) if batch_no else None
    if isinstance(a, dict) and isinstance(a.get("parts"), dict) and a["parts"]:
        parts = {no: p for no, p in a["parts"].items() if isinstance(p, dict)}
        suma = sum(float(p.get("kg") or 0) for p in parts.values())
        out = []
        for no, p in parts.items():
            udzial = float(p.get("kg") or 0) / suma if suma > 0 else 1 / len(parts)
            out.append((p.get("batch_id"), no, round(waga * udzial, 3), float(p.get("kg") or 0)))
        return out
    if isinstance(a, dict) and a.get("batch_id"):
        return [(a["batch_id"], batch_no, waga, float(a.get("kg") or 0))]
    # Bez alokacji: partia po numerze z etykiety (otwarta, tej receptury, najnowsza).
    sm = cx_query_one(conn, """SELECT id FROM seasoned_meat WHERE batch_no=%s AND COALESCE(status,'')<>'closed'
                               ORDER BY (recipe_id IS NOT DISTINCT FROM %s) DESC, production_day DESC NULLS LAST LIMIT 1""",
                      (batch_no, line.get("recipe_id"))) if batch_no else None
    return [((sm or {}).get("id"), batch_no, waga, 0.0)]


def zdejmij_za_sztuke(conn, unit: Dict[str, Any]) -> float:
    """Zdejmij przyprawione za jedną zeskanowaną sztukę. Zwraca kg braku (0 gdy zeszło całe)."""
    if not unit.get("plan_line_id") or unit.get("seasoned_alloc"):
        return 0.0
    line = cx_query_one(conn, "SELECT * FROM production_plan_lines WHERE id=%s FOR UPDATE", (unit["plan_line_id"],))
    if not line:
        return 0.0
    plan = cx_query_one(conn, "SELECT status FROM production_plans WHERE id=%s", (line.get("plan_id"),)) or {}
    if plan.get("status") == "done":
        return 0.0   # dzień potwierdzony — mięso zeszło w finish_day
    waga = float(unit.get("weight_kg") or line.get("kg_per_unit") or 0)
    if waga <= 0:
        return 0.0
    taken = taken_map(line)
    alloc: Dict[str, float] = {}
    brak = 0.0
    for sid, _no, kg, kg_linii in _cele(conn, line, (unit.get("batch_no") or "").strip(), waga):
        row = cx_query_one(conn, "SELECT id, kg_available, kg_reserved FROM seasoned_meat WHERE id=%s FOR UPDATE",
                           (sid,)) if sid else None
        if not row:
            brak += kg
            continue
        bierz = round(min(kg, max(0.0, float(row["kg_available"] or 0))), 3)
        brak += kg - bierz
        if bierz <= EPS:
            continue
        # Rezerwacja tej linii na tej partii, której skany jeszcze nie zjadły.
        rez_linii = max(0.0, kg_linii - taken.get(sid, 0.0))
        zjedz = round(min(bierz, rez_linii, float(row["kg_reserved"] or 0)), 3)
        create_stock_movement(conn, product_type="seasoned", batch_id=sid, qty=bierz, movement_type="OUT",
                              source_type="produkcja", source_id=unit["id"])
        cx_execute(conn, """UPDATE seasoned_meat SET kg_available=GREATEST(0, kg_available-%s),
                            kg_reserved=GREATEST(0, COALESCE(kg_reserved,0)-%s), kg_used=COALESCE(kg_used,0)+%s
                            WHERE id=%s""", (bierz, zjedz, bierz, sid))
        alloc[sid] = round(alloc.get(sid, 0.0) + bierz, 3)
        if zjedz > 0:
            taken[sid] = round(taken.get(sid, 0.0) + zjedz, 3)
        # finish_day liczy resztę od całej konsumpcji, nie tylko rezerwacji:
        taken[f"used:{sid}"] = round(taken.get(f"used:{sid}", 0.0) + bierz, 3)
    brak = round(max(0.0, brak), 3)
    cx_execute(conn, "UPDATE finished_units SET seasoned_alloc=%s::jsonb, seasoned_brak_kg=%s WHERE id=%s",
               (json.dumps(alloc or {"_": 0}), brak, unit["id"]))
    cx_execute(conn, "UPDATE production_plan_lines SET seasoned_taken=%s::jsonb WHERE id=%s",
               (json.dumps(taken), line["id"]))
    return brak


def zjedzona_rezerwacja(line: Dict[str, Any]) -> Dict[str, float]:
    """Ile rezerwacji linii zjadły skany — per seasoned_id."""
    return {k: v for k, v in taken_map(line).items() if not k.startswith("used:")}


def zdjete_skanami(line: Dict[str, Any]) -> Dict[str, float]:
    """Ile kg zdjęły skany — per seasoned_id (do odjęcia w finish_day)."""
    return {k[5:]: v for k, v in taken_map(line).items() if k.startswith("used:")}
