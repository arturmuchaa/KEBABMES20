"""Statusy działów na dziś — kropki na Pulpicie PROTRIMY (właściciel 23.12.2026).

trwa — coś zapisano w ostatnich 30 min; przerwa — dłużej nic; koniec — plan dnia
wykonany, kurs zamknięty, dzień zamknięty albo 2 h bez zapisu; czeka — dziś jeszcze nic.
Liczymy z zapisów hali, więc dział, który nie wpisuje, zostaje „nie rozpoczęty”.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional
from zoneinfo import ZoneInfo

from app.db import query_one

PRZERWA_MIN = 30
KONIEC_MIN = 120
PL = ZoneInfo("Europe/Warsaw")


def stan(od: Optional[datetime], ostatnio: Optional[datetime], teraz: datetime, gotowe: bool) -> str:
    if od is None or ostatnio is None:
        return "czeka"
    minut = (teraz - ostatnio).total_seconds() / 60
    if gotowe or minut >= KONIEC_MIN:
        return "koniec"
    return "trwa" if minut < PRZERWA_MIN else "przerwa"


def _wynik(r: Dict[str, Any], teraz: datetime, gotowe: bool, **reszta: Any) -> Dict[str, Any]:
    od, ost = r.get("od"), r.get("ost")
    return {"stan": stan(od, ost, teraz, gotowe),
            "od": od.astimezone(timezone.utc).isoformat() if od else None,
            "ostatnio": ost.astimezone(timezone.utc).isoformat() if ost else None, **reszta}


def statusy_dnia(teraz: Optional[datetime] = None) -> Dict[str, Any]:
    teraz = teraz or datetime.now(timezone.utc)
    dzien = teraz.astimezone(PL).date()
    pocz = datetime(dzien.year, dzien.month, dzien.day, tzinfo=PL)
    p = {"a": pocz, "b": pocz + timedelta(days=1), "d": dzien}
    zamkniety = bool(query_one("SELECT 1 AS x FROM zamkniecie_dnia WHERE dzien=%(d)s", p))

    przyj = query_one(
        "SELECT MIN(created_at) AS od, MAX(created_at) AS ost, COUNT(*) AS n FROM raw_batches "
        "WHERE created_at >= %(a)s AND created_at < %(b)s AND COALESCE(status,'') <> 'cancelled'", p) or {}
    rozb = query_one(
        """SELECT MIN(created_at) AS od, MAX(GREATEST(created_at, COALESCE(completed_at, created_at))) AS ost,
                  COALESCE(SUM(kg_quarter),0)::float AS cw, COALESCE(SUM(kg_meat),0)::float AS mi
           FROM deboning_entries WHERE created_at >= %(a)s AND created_at < %(b)s""", p) or {}
    mas = query_one(
        """SELECT MIN(t) AS od, MAX(t) AS ost FROM (
             SELECT unnest(ARRAY[started_at, finished_at]) AS t FROM mixing_charges WHERE status <> 'cancelled'
             UNION ALL SELECT unnest(ARRAY[started_at, completed_at]) FROM mixing_sessions) x
           WHERE t >= %(a)s AND t < %(b)s""", p) or {}
    mas_plan = query_one(
        """SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE status <> 'done') AS otwarte FROM mixing_orders
           WHERE plan_date = %(d)s AND status NOT IN ('cancelled','draft')""", p) or {}
    szt = query_one("SELECT MIN(produced_at) AS od, MAX(produced_at) AS ost FROM finished_units "
                    "WHERE produced_at >= %(a)s AND produced_at < %(b)s", p) or {}
    zrodlo = "sztuki"
    if not szt.get("od"):      # hala nie skanuje sztuk — kartony wstawiane do mroźni mówią to samo
        zrodlo = "mroznia"
        szt = query_one("SELECT MIN(cold_storage_at) AS od, MAX(cold_storage_at) AS ost FROM order_pallets "
                        "WHERE cold_storage_at >= %(a)s AND cold_storage_at < %(b)s", p) or {}
    prod_plan = query_one(
        """SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE l.qty > COALESCE(l.qty_done,0)) AS otwarte
           FROM production_plan_lines l JOIN production_plans pp ON pp.id = l.plan_id
           WHERE pp.plan_date = %(d)s AND pp.status IN ('active','done')""", p) or {}
    wys = query_one(
        """SELECT MIN(t) AS od, MAX(t) AS ost, COALESCE(SUM(kg),0)::float AS kg FROM (
             SELECT p.loaded_at AS t, (SELECT SUM(i.qty * l.kg_per_unit) FROM order_pallet_items i
                      JOIN client_order_lines l ON l.id = i.order_line_id WHERE i.pallet_id = p.id) AS kg
               FROM order_pallets p WHERE p.loaded_at >= %(a)s AND p.loaded_at < %(b)s
             UNION ALL
             SELECT c.loaded_at, (SELECT SUM(l.target_qty * l.kg_per_unit) FROM stock_carton_lines l WHERE l.carton_id = c.id)
               FROM stock_cartons c WHERE c.loaded_at >= %(a)s AND c.loaded_at < %(b)s) x""", p) or {}
    # Kurs zamknięty = auto ma zakończenie nie wcześniejsze niż jego ostatnia paleta.
    otwarte = query_one(
        """SELECT COUNT(*) AS n FROM (
             SELECT vid, MAX(t) AS t FROM (
               SELECT loaded_vehicle_id AS vid, loaded_at AS t FROM order_pallets WHERE loaded_at >= %(a)s AND loaded_at < %(b)s
               UNION ALL SELECT loaded_vehicle_id, loaded_at FROM stock_cartons WHERE loaded_at >= %(a)s AND loaded_at < %(b)s) y
             GROUP BY vid) z
           WHERE NOT EXISTS (SELECT 1 FROM loadings k WHERE k.vehicle_id = z.vid AND k.finished_at >= z.t)""", p) or {}
    auta = query_one("SELECT COUNT(DISTINCT vehicle_id) AS n FROM vehicle_loading_orders", p) or {}

    przyjecia = _wynik(przyj, teraz, True, dostaw=int(przyj.get("n") or 0))
    return {
        "przyjecia": przyjecia,
        "rozbior": _wynik(rozb, teraz, zamkniety, cwiartkaKg=round(rozb.get("cw") or 0, 1), miesoKg=round(rozb.get("mi") or 0, 1)),
        "masowanie": _wynik(mas, teraz, zamkniety or bool(mas_plan.get("n") and not mas_plan["otwarte"])),
        "realizacja": _wynik(szt, teraz, zamkniety or bool(prod_plan.get("n") and not prod_plan["otwarte"]), zrodlo=zrodlo),
        "wysylki": _wynik(wys, teraz, zamkniety or bool(wys.get("od") and not otwarte.get("n")),
                          zaladowaneKg=round(wys.get("kg") or 0, 1), autaDoZaladunku=int(auta.get("n") or 0)),
    }
