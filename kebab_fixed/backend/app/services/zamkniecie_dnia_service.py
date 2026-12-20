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
from typing import Any, Dict, List, Optional, Tuple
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
    """Cofnij wpis: stan wraca o ubytek, status sprzed wpisu. Bilans partii (CHECK na produkcji:
    wyprodukowane − zużyte − dostępne = 0): ubytek wraca z kg_used, nadwyżka schodzi z kg_produced
    — tylko tyle, ile jeszcze jest dostępne (skany mogły ją już zużyć). Zwraca odświeżony wiersz."""
    ubytek = _kg(w["ubytek_kg"])
    if ubytek >= 0:
        oddaj = ubytek
        cx_execute(conn, "UPDATE seasoned_meat SET kg_available=kg_available + %s, "
                         "kg_used=GREATEST(0, COALESCE(kg_used,0) - %s) WHERE id=%s", (oddaj, oddaj, sm["id"]))
        _ruch(conn, sm["id"], oddaj, w["id"])
    else:
        zdejmij = round(min(-ubytek, float(sm.get("kg_available") or 0)), 3)
        cx_execute(conn, "UPDATE seasoned_meat SET kg_available=kg_available - %s, "
                         "kg_produced=GREATEST(0, COALESCE(kg_produced,0) - %s) WHERE id=%s", (zdejmij, zdejmij, sm["id"]))
        _ruch(conn, sm["id"], -zdejmij, w["id"])
    cx_execute(conn, "UPDATE seasoned_meat SET status=COALESCE(%s, status) WHERE id=%s", (w.get("status_przed"), sm["id"]))
    cx_execute(conn, "UPDATE zamkniecie_dnia_wpisy SET anulowany_at=now() WHERE id=%s", (w["id"],))
    return cx_query_one(conn, "SELECT * FROM seasoned_meat WHERE id=%s FOR UPDATE", (sm["id"],))


def _linie_partii(conn, dzien: date, sid: str) -> List[Tuple[Dict[str, Any], float]]:
    """Linie planów (szkic/aktywny, dzień ≤ dzien) z alokacją tej partii — ZABLOKOWANE.
    Blokujemy je PRZED partią: skan sztuki i finish_day biorą linię, potem partię;
    odwrotna kolejność groziła zakleszczeniem z halą. [(linia, kg alokacji partii)]."""
    from app.services.production_plans_service import _allocation_kg_per_batch
    out = []
    for line in cx_query_all(
            conn, "SELECT pl.* FROM production_plan_lines pl JOIN production_plans pp ON pp.id = pl.plan_id "
                  "WHERE pp.status IN ('draft','active') AND pp.plan_date <= %s "
                  "AND pl.batch_allocation::text LIKE %s ORDER BY pl.id FOR UPDATE OF pl",
            (dzien, f"%{sid}%")):
        kg = float(_allocation_kg_per_batch(_json(line.get("batch_allocation"))).get(sid) or 0)
        if kg > EPS:
            out.append((line, kg))
    return out


def _rozlicz_linie(conn, sid: str, linie: List[Tuple[Dict[str, Any], float]], skonczona: bool) -> None:
    """Po wpisie wieczornym stan partii jest z wagi — potwierdzenie dnia (finish_day) nie może
    zdjąć tej partii drugi raz: „used:” linii = cała alokacja. Przy „Skończona” rezerwacje tych
    linii wracają do puli; zwolnione kg liczą się jak zjedzone, żeby późniejsze zamknięcie planu
    nie zwolniło ich drugi raz (cudzej rezerwacji)."""
    from app.services.przyprawione_skan_service import taken_map, zjedzona_rezerwacja
    razem = 0.0
    for line, kg in linie:
        taken = taken_map(line)
        klucz = f"used:{sid}"
        taken[klucz] = round(max(taken.get(klucz, 0.0), kg), 3)
        if skonczona:
            reszta = round(max(0.0, kg - zjedzona_rezerwacja(line).get(sid, 0.0)), 3)
            if reszta > EPS:
                taken[sid] = round(taken.get(sid, 0.0) + reszta, 3)
                razem += reszta
        cx_execute(conn, "UPDATE production_plan_lines SET seasoned_taken=%s::jsonb WHERE id=%s",
                   (json.dumps(taken), line["id"]))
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
        linie = _linie_partii(conn, dzien, seasoned_id)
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
        # Bilans partii (CHECK seasoned_balance_ck na produkcji): ubytek → kg_used, nadwyżka → kg_produced.
        # Partia zamknięta liczy się jako 0 dostępnego — resztę kg_available bez ruchu zdejmujemy z kg_used.
        stare_dost = _kg(sm.get("kg_available"))
        cx_execute(conn, """UPDATE seasoned_meat SET kg_available=%s,
                            kg_used = GREATEST(0, COALESCE(kg_used,0) + %s),
                            kg_produced = GREATEST(0, COALESCE(kg_produced,0) + %s),
                            status = CASE WHEN %s THEN 'closed'
                                          WHEN COALESCE(status,'')='closed' THEN 'available' ELSE status END,
                            reconciled_at=now(), reconcile_reason=%s WHERE id=%s""",
                   (wpisane, max(0.0, round(stare_dost - wpisane, 3)), max(0.0, round(wpisane - stare_dost, 3)),
                    zamknij, f"Zamknięcie dnia {dzien:%d.%m.%Y}", seasoned_id))
        cx_execute(conn, """INSERT INTO zamkniecie_dnia_wpisy (id, dzien, seasoned_id, batch_no, recipe_name, kg_przed,
                            kg_wpisane, ubytek_kg, zuzycie_kg, skonczona, status_przed, kto)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                   (wid, dzien, seasoned_id, sm.get("batch_no") or "", sm.get("recipe_name") or "", przed, wpisane,
                    ubytek, _kg(zuz.get("kg")), bool(skonczona), status_przed, kto or ""))
        _rozlicz_linie(conn, seasoned_id, linie, bool(skonczona))
        if sm.get("batch_no"):
            cx_execute(conn, f"UPDATE finished_units fu SET seasoned_brak_rozliczony_at=now() "
                             f"WHERE fu.seasoned_brak_kg > 0.001 AND fu.seasoned_brak_rozliczony_at IS NULL "
                             f"AND fu.batch_no=%s AND {_DZIEN_SQL} <= %s", (sm["batch_no"], dzien))
        sm = cx_query_one(conn, "SELECT * FROM seasoned_meat WHERE id=%s", (seasoned_id,))
        return _wiersz(conn, dzien, sm, zuz, _braki(conn, dzien).get(sm.get("batch_no") or "", 0.0))


# ── Przegląd dnia (sekcje b–f) ───────────────────────────────────────────

OTWARTE_MASOWANIE = ("planned", "confirmed", "in_progress")
TYPY_OSTRZEZEN = ("stary_plan", "reszta_produkcji", "stare_masowanie", "szkic_zalegly", "brak_przyprawionego")


def _plany_cx(conn, dzien: date) -> List[Dict[str, Any]]:
    out = []
    for r in cx_query_all(
            conn, """SELECT pp.id, pp.plan_no, pp.plan_date,
                            SUM(pl.qty) AS razem, SUM(COALESCE(pl.qty_done,0)) AS zrobione,
                            STRING_AGG(DISTINCT COALESCE(pl.recipe_name,''), ', ') AS receptury,
                            (SELECT COUNT(*) FROM finished_units fu JOIN production_plan_lines l2 ON l2.id = fu.plan_line_id
                              WHERE l2.plan_id = pp.id AND fu.status <> 'planned') AS skany
                     FROM production_plans pp JOIN production_plan_lines pl ON pl.plan_id = pp.id
                     WHERE pp.status = 'active' AND pp.plan_date <= %s
                     GROUP BY pp.id, pp.plan_no, pp.plan_date
                     HAVING SUM(pl.qty) > SUM(COALESCE(pl.qty_done,0))
                     ORDER BY pp.plan_date, pp.plan_no""", (dzien,)):
        zrobione = int(r["zrobione"] or 0)
        out.append({"planId": r["id"], "planNo": r["plan_no"], "dzien": r["plan_date"].isoformat(),
                    "receptury": r["receptury"] or "", "zrobione": zrobione, "razem": int(r["razem"] or 0),
                    "moznaUsunac": zrobione == 0 and int(r["skany"] or 0) == 0})
    return out


def _masowanie_cx(conn, dzien: date) -> List[Dict[str, Any]]:
    return [{"orderId": r["id"], "orderNo": r["order_no"], "dzien": r["plan_date"].isoformat() if r["plan_date"] else None,
             "receptura": r["recipe_name"] or "", "status": r["status"], "masownica": r["machine_id"] or ""}
            for r in cx_query_all(
                conn, "SELECT id, order_no, plan_date, recipe_name, status, machine_id FROM mixing_orders "
                      "WHERE status = ANY(%s) AND plan_date <= %s ORDER BY plan_date, order_no",
                (list(OTWARTE_MASOWANIE), dzien))]


def _rozbior_cx(conn, dzien: date) -> List[Dict[str, Any]]:
    return [{"id": r["id"], "opis": f"Rozbiór partii {r['raw_batch_no'] or '?'}"
                                    + (f" ({r['worker_name']})" if r.get("worker_name") else ""),
             "od": r["created_at"].isoformat() if r.get("created_at") else None}
            for r in cx_query_all(
                conn, "SELECT id, raw_batch_no, worker_name, created_at FROM deboning_entries "
                      "WHERE status <> 'complete' AND (created_at AT TIME ZONE 'Europe/Warsaw')::date <= %s "
                      "ORDER BY created_at", (dzien,))]


def _zaladunki_cx(conn, dzien: date) -> List[Dict[str, Any]]:
    return [{"vehicleId": r["vehicle_id"], "opis": f"{r['nazwa']}: {r['zamowienia']}",
             "od": r["od"].isoformat() if r.get("od") else None}
            for r in cx_query_all(
                conn, """SELECT vlo.vehicle_id, COALESCE(v.name,'') || COALESCE(' ' || v.plate, '') AS nazwa,
                                STRING_AGG(co.order_no, ', ' ORDER BY vlo.position) AS zamowienia, MIN(vlo.created_at) AS od
                         FROM vehicle_loading_orders vlo
                         JOIN client_orders co ON co.id = vlo.order_id
                         LEFT JOIN vehicles v ON v.id = vlo.vehicle_id
                         WHERE COALESCE(co.status,'') NOT IN ('done','cancelled')
                           AND (vlo.created_at AT TIME ZONE 'Europe/Warsaw')::date <= %s
                         GROUP BY vlo.vehicle_id, v.name, v.plate ORDER BY MIN(vlo.created_at)""", (dzien,))]


def _ostrzezenia_planowania() -> List[Dict[str, Any]]:
    from app.services import planowanie_service
    try:
        z = planowanie_service.wskazniki().get("zagrozenia") or []
    except Exception:   # ostrzeżenia to dodatek — przegląd dnia musi się otworzyć
        return []
    return [{"typ": x.get("typ"), "tekst": x.get("tekst")} for x in z if x.get("typ") in TYPY_OSTRZEZEN]


def _zamkniety(conn, dzien: date) -> Optional[Dict[str, Any]]:
    r = cx_query_one(conn, "SELECT * FROM zamkniecie_dnia WHERE dzien=%s", (dzien,))
    if not r:
        return None
    return {"kto": r["kto"], "kiedy": r["kiedy"].isoformat(), "otwarte": int(r["otwarte"] or 0)}


def przeglad_dnia(dzien: date) -> Dict[str, Any]:
    with transaction() as conn:
        p = {
            "dzien": dzien.isoformat(),
            "zamkniety": _zamkniety(conn, dzien),
            "przyprawione": _przyprawione_cx(conn, dzien),
            "plany": _plany_cx(conn, dzien),
            "masowanie": _masowanie_cx(conn, dzien),
            "rozbior": _rozbior_cx(conn, dzien),
            "zaladunki": _zaladunki_cx(conn, dzien),
        }
    p["ostrzezenia"] = _ostrzezenia_planowania()
    p["doZrobienia"] = (sum(1 for r in p["przyprawione"] if r["wpis"] is None)
                        + len(p["plany"]) + len(p["masowanie"]) + len(p["rozbior"]) + len(p["zaladunki"]))
    return p


def przenies_wszystkie_plany(dzien: date) -> Dict[str, Any]:
    from app.services import planowanie_service
    with transaction() as conn:
        plany = _plany_cx(conn, dzien)
    bledy = []
    for pl in plany:
        try:
            planowanie_service.przenies_reszte(pl["planId"], None)
        except HTTPException as e:
            bledy.append(f"{pl['planNo']}: {e.detail}")
    return {"przeniesiono": len(plany) - len(bledy), "bledy": bledy}


def zamknij_dzien(dzien: date, kto: str) -> Dict[str, Any]:
    otwarte = przeglad_dnia(dzien)["doZrobienia"]
    with transaction() as conn:
        cx_execute(conn, """INSERT INTO zamkniecie_dnia (dzien, kto, kiedy, otwarte) VALUES (%s,%s,now(),%s)
                            ON CONFLICT (dzien) DO UPDATE SET kto=EXCLUDED.kto, kiedy=now(), otwarte=EXCLUDED.otwarte""",
                   (dzien, kto or "", otwarte))
        return {"dzien": dzien.isoformat(), **_zamkniety(conn, dzien)}
