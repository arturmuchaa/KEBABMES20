"""Bilans dnia — ile kg przeszło przez każdy etap i gdzie ubyło (spec 2026-12-21-bilans-dnia).

Tylko czyta. Ubytek liczony na każdym etapie osobno (mięso z/s leży w mroźni i
przechodzi między dniami), a stan między etapami pokazany obok.
Dzień = dzień produkcji w strefie Europe/Warsaw.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from typing import Any, Dict, List, Optional

from app.db import query_all
from app.services.karta_pk.obliczenia import udzial_miesa

PROGI = {"rozbior": 2.0, "masowanie": 2.0, "produkcja": 3.0}
PROG_NADWYZKI = -1.0
DNI_STRATY = 30
MIN_DNI_STRATY = 10
_PL = "AT TIME ZONE 'Europe/Warsaw')::date"


def _f(x: Any) -> float:
    return round(float(x or 0), 3)


def _proc(ubytek: float, baza: float) -> Optional[float]:
    return round(ubytek / baza * 100, 2) if baza > 0 else None


def _czerwony(klucz: str, proc: Optional[float]) -> bool:
    return proc is not None and (proc > PROGI[klucz] or proc < PROG_NADWYZKI)


def _wiersz(batch_no: str, we: float, wy: float, ub: float) -> Dict[str, Any]:
    return {"batchNo": batch_no, "wejscieKg": _f(we), "wyjscieKg": _f(wy), "ubytekKg": _f(ub),
            "ubytekProc": _proc(ub, we)}


def _etap(klucz: str, partie: List[Dict[str, Any]]) -> Dict[str, Any]:
    we = _f(sum(p["wejscieKg"] for p in partie))
    wy = _f(sum(p["wyjscieKg"] for p in partie))
    ub = _f(sum(p["ubytekKg"] for p in partie))
    proc = _proc(ub, we)
    return {"klucz": klucz, "wejscieKg": we, "wyjscieKg": wy, "ubytekKg": ub, "ubytekProc": proc,
            "czerwony": _czerwony(klucz, proc), "brakDanych": not partie, "staraDroga": False, "partie": partie}


def rozbior(dzien: date) -> Dict[str, Any]:
    rows = query_all(
        f"""
        SELECT COALESCE(raw_batch_no, '') AS nr, SUM(kg_quarter) AS we,
               SUM(COALESCE(kg_meat,0) + COALESCE(kg_backs,0) + COALESCE(kg_bones,0) + COALESCE(kg_remainder,0)) AS wy,
               SUM(COALESCE(kg_meat,0)) AS mieso
          FROM deboning_entries
         WHERE status = 'complete' AND (COALESCE(completed_at, created_at) {_PL} = %s
         GROUP BY 1 ORDER BY 1
        """, (dzien,))
    partie = [_wiersz(r["nr"], float(r["we"] or 0), float(r["wy"] or 0), float(r["we"] or 0) - float(r["wy"] or 0))
              for r in rows]
    e = _etap("rozbior", partie)
    e["miesoZsKg"] = _f(sum(float(r["mieso"] or 0) for r in rows)) if rows else None
    return e


def _udzialy() -> Dict[str, float]:
    sk: Dict[str, List[float]] = defaultdict(list)
    for r in query_all("SELECT recipe_id, qty_per_100kg FROM recipe_ingredients"):
        sk[r["recipe_id"]].append(float(r["qty_per_100kg"] or 0))
    return {rid: udzial_miesa(v) for rid, v in sk.items()}


def masowanie(dzien: date) -> Dict[str, Any]:
    rows = query_all(
        """
        SELECT s.batch_no AS nr, COALESCE(sm.recipe_id, mo.recipe_id) AS rid,
               SUM(s.kg_meat) AS we, SUM(s.kg_output) AS wy
          FROM mixing_sessions s
          JOIN mixing_orders mo ON mo.id = s.order_id
          JOIN seasoned_meat sm ON sm.batch_no = s.batch_no
                               AND sm.recipe_id IS NOT DISTINCT FROM mo.recipe_id
         WHERE sm.production_day = %s
         GROUP BY 1, 2 ORDER BY 1
        """, (dzien,))
    udz = _udzialy()
    partie = []
    for r in rows:
        we, wy = float(r["we"] or 0), float(r["wy"] or 0)
        oczekiwane = we / udz.get(r["rid"], 1.0)
        p = _wiersz(r["nr"], we, wy, oczekiwane - wy)
        p["oczekiwaneKg"] = _f(oczekiwane)
        p["ubytekProc"] = _proc(p["ubytekKg"], oczekiwane)
        partie.append(p)
    e = _etap("masowanie", partie)
    # Masowanie: % od tego, co powinno wyjść wg receptury (mięso + przyprawy i woda), nie od samego mięsa.
    e["oczekiwaneKg"] = _f(sum(p["oczekiwaneKg"] for p in partie))
    e["ubytekProc"] = _proc(e["ubytekKg"], e["oczekiwaneKg"])
    e["czerwony"] = _czerwony("masowanie", e["ubytekProc"])
    return e


def _zuzycie_dnia(dzien: date) -> List[Dict[str, Any]]:
    return query_all(
        f"""
        SELECT sm.id, sm.batch_no AS nr, SUM(-m.qty) AS kg
          FROM stock_movements m
          JOIN seasoned_meat sm ON sm.id = m.batch_id
          LEFT JOIN finished_units fu ON m.source_type = 'produkcja' AND fu.id = m.source_id
          LEFT JOIN production_plans pp ON m.source_type = 'plan' AND pp.id = m.source_id
         WHERE m.product_type = 'seasoned' AND m.movement_type = 'OUT'
           AND m.source_type IN ('produkcja', 'plan')
           AND COALESCE(CASE WHEN m.source_type = 'plan' THEN pp.plan_date END,
                        (COALESCE(fu.produced_at, m.created_at) {_PL}) = %s
         GROUP BY 1, 2 ORDER BY 2
        """, (dzien,))


def produkcja(dzien: date) -> Dict[str, Any]:
    zuz = _zuzycie_dnia(dzien)
    ubytki = {r["sid"]: float(r["ub"] or 0) for r in query_all(
        """SELECT seasoned_id AS sid, SUM(ubytek_kg) AS ub FROM zamkniecie_dnia_wpisy
            WHERE dzien = %s AND anulowany_at IS NULL GROUP BY 1""", (dzien,))}
    kg_szt = query_all(
        f"""SELECT COUNT(*) AS n, SUM(weight_kg) AS kg FROM finished_units
             WHERE produced_at IS NOT NULL AND (produced_at {_PL} = %s""", (dzien,))[0]
    stara = False
    wyjscie = float(kg_szt["kg"] or 0)
    if not int(kg_szt["n"] or 0):
        fg = query_all("SELECT COUNT(*) AS n, SUM(total_kg) AS kg FROM finished_goods WHERE produced_date = %s",
                       (dzien,))[0]
        if int(fg["n"] or 0):
            stara, wyjscie = True, float(fg["kg"] or 0)
    # Kg kebabów nie da się rzetelnie przypisać do partii, więc wyjście jest tylko sumą etapu.
    partie = [dict(_wiersz(r["nr"], float(r["kg"] or 0), 0.0, ubytki.get(r["id"], 0.0)), wyjscieKg=None)
              for r in zuz]
    we = _f(sum(p["wejscieKg"] for p in partie))
    ub = _f(sum(ubytki.values()))
    proc = _proc(ub, we)
    return {"klucz": "produkcja", "wejscieKg": we, "wyjscieKg": _f(wyjscie), "ubytekKg": ub, "ubytekProc": proc,
            "czerwony": _czerwony("produkcja", proc), "staraDroga": stara, "partie": partie,
            "brakDanych": not partie and not stara and wyjscie == 0 and not ubytki}


def strata_receptur(dzien: date) -> List[Dict[str, Any]]:
    rows = query_all(
        """
        SELECT sm.recipe_id AS rid, MAX(COALESCE(sm.recipe_name, w.recipe_name)) AS nazwa,
               COUNT(DISTINCT w.dzien) AS dni, SUM(w.ubytek_kg) AS ub, SUM(COALESCE(w.zuzycie_kg, 0)) AS zu
          FROM zamkniecie_dnia_wpisy w
          JOIN seasoned_meat sm ON sm.id = w.seasoned_id
         WHERE w.anulowany_at IS NULL AND w.dzien > %s AND w.dzien <= %s
         GROUP BY 1 ORDER BY 2
        """, (dzien - timedelta(days=DNI_STRATY), dzien))
    out = []
    for r in rows:
        ub, zu, dni = float(r["ub"] or 0), float(r["zu"] or 0), int(r["dni"] or 0)
        out.append({"recipeId": r["rid"], "recipeName": r["nazwa"], "dni": dni, "ubytekKg": _f(ub),
                    "zuzycieKg": _f(zu), "proc": _proc(ub, zu + ub), "zaMaloDanych": dni < MIN_DNI_STRATY})
    return out


def bilans_dnia(dzien: date) -> Dict[str, Any]:
    r, m, p = rozbior(dzien), masowanie(dzien), produkcja(dzien)
    do_mag = None if r["brakDanych"] or m["brakDanych"] else _f(r["miesoZsKg"] - m["wejscieKg"])
    zostalo = None if m["brakDanych"] or p["brakDanych"] or p["staraDroga"] else _f(m["wyjscieKg"] - p["wejscieKg"])
    return {"dzien": dzien.isoformat(), "etapy": [r, m, p],
            "stany": {"doMagazynuZs": do_mag, "przyprawioneZostalo": zostalo},
            "stratyReceptur": strata_receptur(dzien)}
