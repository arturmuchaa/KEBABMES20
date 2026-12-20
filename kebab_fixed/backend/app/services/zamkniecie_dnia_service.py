"""Zamknięcie dnia (spec 2026-12-20-zamkniecie-dnia).

Wieczorem biuro/kierownik przy każdej partii przyprawionego, która dziś szła do produkcji,
wpisuje „Skończona” (stan 0, partia zamknięta) albo „Zostało X kg” (z wagi). Różnica do stanu
w programie w chwili wpisu to ubytek (ujemny = nadwyżka). Wpis można poprawić — poprzedni
ruch się cofa, nowy liczy się od aktualnego stanu (ze skanami po pierwszym wpisie).
Nic tu nie blokuje pracy następnego dnia.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, query_one, transaction
from app.utils.ids import cuid
from app.utils.stock import create_stock_movement

TZ = ZoneInfo("Europe/Warsaw")
EPS = 0.001
WSTECZ_DNI = 7
ZRODLO = "zamkniecie_dnia"
_DZIEN_SQL = "(fu.produced_at AT TIME ZONE 'Europe/Warsaw')::date"


def dzis() -> date:
    return datetime.now(TZ).date()


def _kg(v: Any) -> float:
    return round(float(v or 0), 3)


def _fmt(kg: float) -> str:
    return f"{kg:g}".replace(".", ",")


def _json(v: Any) -> Dict[str, Any]:
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except Exception:
            return {}
    return v if isinstance(v, dict) else {}


def ostatni_dzien_ze_skanem(dzisiaj: date) -> date:
    """Dziś, jeśli dziś był skan; inaczej ostatni dzień ze skanem z 7 dni wstecz; inaczej dziś."""
    r = query_one(
        f"SELECT MAX({_DZIEN_SQL}) AS d FROM finished_units fu "
        f"WHERE fu.produced_at IS NOT NULL AND {_DZIEN_SQL} BETWEEN %s AND %s",
        (dzisiaj - timedelta(days=WSTECZ_DNI), dzisiaj))
    d = (r or {}).get("d")
    return d if isinstance(d, date) else dzisiaj


# ── Odczyt sekcji „Przyprawione” ─────────────────────────────────────────

def _zuzycie_dnia(conn, dzien: date) -> Dict[str, Dict[str, float]]:
    """{seasoned_id: {kg, szt}} — co zeszło przy skanie sztuk w danym dniu."""
    out: Dict[str, Dict[str, float]] = {}
    for u in cx_query_all(
            conn, f"SELECT fu.seasoned_alloc FROM finished_units fu "
                  f"WHERE fu.seasoned_alloc IS NOT NULL AND {_DZIEN_SQL} = %s", (dzien,)):
        for sid, kg in _json(u["seasoned_alloc"]).items():
            if sid == "_":
                continue
            z = out.setdefault(sid, {"kg": 0.0, "szt": 0})
            z["kg"] = round(z["kg"] + float(kg or 0), 3)
            z["szt"] += 1
    return out


def _braki(conn, dzien: date) -> Dict[str, float]:
    """{batch_no: kg} — nierozliczone braki przyprawionego z ostatnich 7 dni do dnia włącznie."""
    return {r["partia"]: _kg(r["kg"]) for r in cx_query_all(
        conn, f"SELECT COALESCE(fu.batch_no,'') AS partia, SUM(fu.seasoned_brak_kg) AS kg FROM finished_units fu "
              f"WHERE fu.seasoned_brak_kg > 0.001 AND fu.seasoned_brak_rozliczony_at IS NULL "
              f"AND {_DZIEN_SQL} BETWEEN %s AND %s GROUP BY 1",
        (dzien - timedelta(days=WSTECZ_DNI), dzien))}


def _partia_po_numerze(conn, nr: str) -> Optional[Dict[str, Any]]:
    return cx_query_one(
        conn, "SELECT * FROM seasoned_meat WHERE batch_no=%s "
              "ORDER BY (COALESCE(status,'')<>'closed') DESC, production_day DESC NULLS LAST LIMIT 1", (nr,))


def _wpis_aktywny(conn, dzien: date, sid: str) -> Optional[Dict[str, Any]]:
    return cx_query_one(
        conn, "SELECT * FROM zamkniecie_dnia_wpisy WHERE dzien=%s AND seasoned_id=%s AND anulowany_at IS NULL "
              "ORDER BY kiedy DESC LIMIT 1", (dzien, sid))


def _wpis_view(w: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not w:
        return None
    ubytek, zuzycie = _kg(w["ubytek_kg"]), _kg(w["zuzycie_kg"])
    mian = zuzycie + ubytek
    return {
        "kgWpisane": _kg(w["kg_wpisane"]), "ubytekKg": ubytek,
        "ubytekProc": round(ubytek / mian * 100, 1) if mian > EPS else 0.0,
        "skonczona": bool(w["skonczona"]), "kto": w.get("kto") or "",
        "kiedy": w["kiedy"].isoformat() if hasattr(w.get("kiedy"), "isoformat") else w.get("kiedy"),
    }


def _ostrzezenia(conn, dzien: date, sm: Dict[str, Any], w: Optional[Dict[str, Any]]) -> List[str]:
    out: List[str] = []
    nr = sm.get("batch_no") or ""
    if w and w["skonczona"]:
        for r in cx_query_all(
                conn, "SELECT pp.plan_no, COUNT(*) AS n FROM finished_units fu "
                      "JOIN production_plan_lines pl ON pl.id = fu.plan_line_id "
                      "JOIN production_plans pp ON pp.id = pl.plan_id "
                      "WHERE fu.status='planned' AND fu.batch_no=%s AND pp.plan_date > %s "
                      "AND pp.status IN ('draft','active') GROUP BY pp.plan_no ORDER BY pp.plan_no", (nr, dzien)):
            out.append(f"{r['plan_no']} ma {int(r['n'])} szt. z partii {nr} — po zamknięciu te etykiety nie mają mięsa")
    rez = _kg(sm.get("kg_reserved"))
    if w and not w["skonczona"] and rez > _kg(w["kg_wpisane"]) + EPS:
        out.append(f"zarezerwowane {_fmt(rez)} kg, zostało {_fmt(_kg(w['kg_wpisane']))} kg")
    return out


def _wiersz(conn, dzien: date, sm: Dict[str, Any], zuz: Dict[str, float], brak: float) -> Dict[str, Any]:
    w = _wpis_aktywny(conn, dzien, sm["id"])
    stan = 0.0 if (sm.get("status") or "") == "closed" else _kg(sm.get("kg_available"))
    return {
        "seasonedId": sm["id"], "partia": sm.get("batch_no") or "", "receptura": sm.get("recipe_name") or "",
        "zeszloKg": _kg(zuz.get("kg")), "zeszloSzt": int(zuz.get("szt") or 0),
        "stanKg": stan, "zarezerwowaneKg": _kg(sm.get("kg_reserved")), "brakKg": brak,
        "wpis": _wpis_view(w), "ostrzezenia": _ostrzezenia(conn, dzien, sm, w),
    }


def _przyprawione_cx(conn, dzien: date) -> List[Dict[str, Any]]:
    zuzycie = _zuzycie_dnia(conn, dzien)
    braki = _braki(conn, dzien)
    partie: Dict[str, Dict[str, Any]] = {}
    for sid in zuzycie:
        sm = cx_query_one(conn, "SELECT * FROM seasoned_meat WHERE id=%s", (sid,))
        if sm:
            partie[sid] = sm
    for r in cx_query_all(conn, "SELECT DISTINCT seasoned_id FROM zamkniecie_dnia_wpisy "
                                "WHERE dzien=%s AND anulowany_at IS NULL", (dzien,)):
        if r["seasoned_id"] not in partie:
            sm = cx_query_one(conn, "SELECT * FROM seasoned_meat WHERE id=%s", (r["seasoned_id"],))
            if sm:
                partie[sm["id"]] = sm
    brak_bez_partii = []
    for nr in braki:
        if any((p.get("batch_no") or "") == nr for p in partie.values()):
            continue
        sm = _partia_po_numerze(conn, nr) if nr else None
        if sm:
            partie[sm["id"]] = sm
        else:
            brak_bez_partii.append(nr)
    wiersze = [_wiersz(conn, dzien, sm, zuzycie.get(sid, {}), braki.get(sm.get("batch_no") or "", 0.0))
               for sid, sm in partie.items()]
    wiersze.sort(key=lambda r: (r["receptura"], r["partia"]))
    return wiersze


def przyprawione_dnia(dzien: date) -> List[Dict[str, Any]]:
    with transaction() as conn:
        return _przyprawione_cx(conn, dzien)


# ── Zapis reszty ─────────────────────────────────────────────────────────

def _ruch(conn, sid: str, delta: float, wpis_id: str) -> None:
    if abs(delta) < EPS:
        return
    create_stock_movement(conn, product_type="seasoned", batch_id=sid, qty=abs(delta),
                          movement_type="IN" if delta > 0 else "OUT", source_type=ZRODLO, source_id=wpis_id)


def _cofnij(conn, w: Dict[str, Any], sm: Dict[str, Any]) -> Dict[str, Any]:
    """Cofnij wpis: stan wraca o ubytek, status sprzed wpisu. Zwraca odświeżony wiersz partii."""
    ubytek = _kg(w["ubytek_kg"])
    _ruch(conn, sm["id"], ubytek, w["id"])
    cx_execute(conn, "UPDATE seasoned_meat SET kg_available=GREATEST(0, kg_available + %s), "
                     "status=COALESCE(%s, status) WHERE id=%s", (ubytek, w.get("status_przed"), sm["id"]))
    cx_execute(conn, "UPDATE zamkniecie_dnia_wpisy SET anulowany_at=now() WHERE id=%s", (w["id"],))
    return cx_query_one(conn, "SELECT * FROM seasoned_meat WHERE id=%s FOR UPDATE", (sm["id"],))


def _zwolnij_rezerwacje_dnia(conn, dzien: date, sid: str) -> None:
    """Partia skończona: rezerwacje tej partii w planach z dnia i wcześniej wracają do puli.
    Zwolnione kg zapisujemy jako „zjedzone” w linii, żeby późniejsze zamknięcie planu
    nie zwolniło ich drugi raz (cudzej rezerwacji)."""
    from app.services.production_plans_service import _allocation_kg_per_batch
    from app.services.przyprawione_skan_service import taken_map, zjedzona_rezerwacja
    razem = 0.0
    for line in cx_query_all(
            conn, "SELECT pl.* FROM production_plan_lines pl JOIN production_plans pp ON pp.id = pl.plan_id "
                  "WHERE pp.status IN ('draft','active') AND pp.plan_date <= %s FOR UPDATE OF pl", (dzien,)):
        kg = float(_allocation_kg_per_batch(_json(line.get("batch_allocation"))).get(sid) or 0)
        reszta = round(max(0.0, kg - zjedzona_rezerwacja(line).get(sid, 0.0)), 3)
        if reszta <= EPS:
            continue
        taken = taken_map(line)
        taken[sid] = round(taken.get(sid, 0.0) + reszta, 3)
        cx_execute(conn, "UPDATE production_plan_lines SET seasoned_taken=%s::jsonb WHERE id=%s",
                   (json.dumps(taken), line["id"]))
        razem += reszta
    if razem > EPS:
        cx_execute(conn, "UPDATE seasoned_meat SET kg_reserved=GREATEST(0, COALESCE(kg_reserved,0) - %s) WHERE id=%s",
                   (round(razem, 3), sid))


def zapisz_reszte(dzien: date, seasoned_id: str, skonczona: bool, kg: Optional[float], kto: str) -> Dict[str, Any]:
    if not skonczona:
        if kg is None:
            raise HTTPException(400, "Wpisz, ile kg zostało, albo zaznacz „Skończona”")
        if float(kg) < 0:
            raise HTTPException(400, "Waga nie może być ujemna")
    with transaction() as conn:
        sm = cx_query_one(conn, "SELECT * FROM seasoned_meat WHERE id=%s FOR UPDATE", (seasoned_id,))
        if not sm:
            raise HTTPException(404, "Nie znam tej partii przyprawionego")
        wpisane = 0.0 if skonczona else _kg(kg)
        stary = _wpis_aktywny(conn, dzien, seasoned_id)
        if stary and bool(stary["skonczona"]) == bool(skonczona) and abs(_kg(stary["kg_wpisane"]) - wpisane) < EPS:
            return _wiersz(conn, dzien, sm, _zuzycie_dnia(conn, dzien).get(seasoned_id, {}),
                           _braki(conn, dzien).get(sm.get("batch_no") or "", 0.0))
        if stary:
            sm = _cofnij(conn, stary, sm)
        status_przed = sm.get("status")
        przed = 0.0 if (status_przed or "") == "closed" else _kg(sm.get("kg_available"))
        ubytek = round(przed - wpisane, 3)
        zuz = _zuzycie_dnia(conn, dzien).get(seasoned_id, {})
        wid = cuid()
        _ruch(conn, seasoned_id, -ubytek, wid)
        zamknij = skonczona or wpisane <= EPS
        cx_execute(conn, """UPDATE seasoned_meat SET kg_available=%s,
                            status = CASE WHEN %s THEN 'closed'
                                          WHEN COALESCE(status,'')='closed' THEN 'available' ELSE status END,
                            reconciled_at=now(), reconcile_reason=%s WHERE id=%s""",
                   (wpisane, zamknij, f"Zamknięcie dnia {dzien:%d.%m.%Y}", seasoned_id))
        cx_execute(conn, """INSERT INTO zamkniecie_dnia_wpisy (id, dzien, seasoned_id, batch_no, recipe_name, kg_przed,
                            kg_wpisane, ubytek_kg, zuzycie_kg, skonczona, status_przed, kto)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                   (wid, dzien, seasoned_id, sm.get("batch_no") or "", sm.get("recipe_name") or "", przed, wpisane,
                    ubytek, _kg(zuz.get("kg")), bool(skonczona), status_przed, kto or ""))
        if skonczona:
            _zwolnij_rezerwacje_dnia(conn, dzien, seasoned_id)
        if sm.get("batch_no"):
            cx_execute(conn, f"UPDATE finished_units fu SET seasoned_brak_rozliczony_at=now() "
                             f"WHERE fu.seasoned_brak_kg > 0.001 AND fu.seasoned_brak_rozliczony_at IS NULL "
                             f"AND fu.batch_no=%s AND {_DZIEN_SQL} <= %s", (sm["batch_no"], dzien))
        sm = cx_query_one(conn, "SELECT * FROM seasoned_meat WHERE id=%s", (seasoned_id,))
        return _wiersz(conn, dzien, sm, zuz, _braki(conn, dzien).get(sm.get("batch_no") or "", 0.0))
