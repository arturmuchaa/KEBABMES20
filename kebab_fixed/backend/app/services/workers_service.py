"""Workers + payroll (worker days, settlements)."""
import json
from datetime import date as _date
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import (
    cx_execute,
    cx_execute_returning,
    cx_execute_rowcount,
    cx_query_all,
    cx_query_one,
    query_all,
    query_one,
    transaction,
)
from app.logging_config import get_logger
from app.models.workers import (
    CreateSettlementDto,
    KgAdjustmentDto,
    WorkerCreate,
    WorkerDeductionDto,
    WorkerUpdate,
)
from app.utils.ids import cuid, now_iso
from app.utils.passwords import hash_secret

logger = get_logger(__name__)


# ── CRUD ──────────────────────────────────────────────────────────────

def _bez_pinu(row: Dict) -> Dict:
    """PIN i jego skrót zostają w bazie: odpowiedź czytają też panele hali."""
    return {k: v for k, v in row.items() if k not in ("pin", "pin_hash")}


def list_workers(include_inactive: bool = False) -> List[Dict]:
    """Domyślnie tylko aktywni — z tej listy żyją panele hali i kioski
    rozbioru, więc zarchiwizowany ma z nich zniknąć natychmiast.
    `include_inactive` używa wyłącznie biuro (Pracownicy, Rozliczenia)."""
    if include_inactive:
        return [_bez_pinu(w) for w in query_all("SELECT * FROM workers ORDER BY active DESC, name")]
    return [_bez_pinu(w) for w in query_all("SELECT * FROM workers WHERE active = true ORDER BY name")]


def create_worker(dto: WorkerCreate) -> Dict:
    pin_hash = hash_secret(dto.pin) if dto.pin else None
    departments_json = json.dumps(dto.departments or [])
    with transaction() as conn:
        # UWAGA: liczba placeholderów musi zgadzać się z listą kolumn minus
        # te wpisane na sztywno (pin NULL, active true). Dopisanie kolumny bez
        # placeholdera wywala KAŻDE dodanie pracownika na 500. Nie umieszczaj
        # tej uwagi w komentarzu SQL — psycopg2 policzyłby tam %s jako parametr.
        row = cx_execute_returning(
            conn,
            """
            INSERT INTO workers
                (id, name, full_name, role, pin, pin_hash, departments, active, rate_per_kg,
                 rate_per_hour, sunday_bonus_enabled, sunday_bonus_per_hour,
                 saturday_bonus_enabled, saturday_bonus_per_hour,
                 pay_mode, pay_period, rate_per_day,
                 contract_type, employer_cost_amount, crew_size, is_wrapper,
                 can_sign_performed, can_sign_checked, created_at)
            VALUES (%s,%s,%s,%s,NULL,%s,%s,true,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            RETURNING *
            """,
            (
                cuid(),
                dto.name,
                (dto.full_name or "").strip(),
                dto.role,
                pin_hash,
                departments_json,
                dto.rate_per_kg,
                dto.rate_per_hour,
                dto.sunday_bonus_enabled,
                dto.sunday_bonus_per_hour,
                dto.saturday_bonus_enabled,
                dto.saturday_bonus_per_hour,
                "daily" if dto.pay_mode == "daily" else "hourly",
                "monthly" if dto.pay_period == "monthly" else "weekly",
                dto.rate_per_day,
                dto.contract_type,
                dto.employer_cost_amount,
                max(1, int(dto.crew_size or 1)),
                bool(dto.is_wrapper),
                bool(dto.can_sign_performed),
                bool(dto.can_sign_checked),
                now_iso(),
            ),
        )
    assert row is not None
    logger.info("worker.created", extra={"worker_id": row["id"]})
    return _bez_pinu(row)


def update_worker(worker_id: str, dto: WorkerUpdate) -> Dict:
    with transaction() as conn:
        existing = cx_query_one(
            conn, "SELECT * FROM workers WHERE id=%s FOR UPDATE", (worker_id,)
        )
        if not existing:
            raise HTTPException(404, "Pracownik nie istnieje")
        fields: List[str] = []
        vals: List[Any] = []
        if dto.name is not None:
            fields.append("name=%s")
            vals.append(dto.name)
        if dto.role is not None:
            fields.append("role=%s")
            vals.append(dto.role)
        if dto.pin is not None:
            if dto.pin:
                fields.append("pin_hash=%s")
                vals.append(hash_secret(dto.pin))
            # never store plaintext pin; leave pin column untouched
        if dto.full_name is not None:
            fields.append("full_name=%s")
            vals.append(dto.full_name.strip())
        if dto.rate_per_kg is not None:
            fields.append("rate_per_kg=%s")
            vals.append(dto.rate_per_kg)
        if dto.rate_per_hour is not None:
            fields.append("rate_per_hour=%s")
            vals.append(dto.rate_per_hour)
        if dto.sunday_bonus_enabled is not None:
            fields.append("sunday_bonus_enabled=%s")
            vals.append(dto.sunday_bonus_enabled)
        if dto.sunday_bonus_per_hour is not None:
            fields.append("sunday_bonus_per_hour=%s")
            vals.append(dto.sunday_bonus_per_hour)
        if dto.saturday_bonus_enabled is not None:
            fields.append("saturday_bonus_enabled=%s")
            vals.append(dto.saturday_bonus_enabled)
        if dto.saturday_bonus_per_hour is not None:
            fields.append("saturday_bonus_per_hour=%s")
            vals.append(dto.saturday_bonus_per_hour)
        if dto.pay_period is not None:
            fields.append("pay_period=%s")
            vals.append("monthly" if dto.pay_period == "monthly" else "weekly")
        if dto.pay_mode is not None:
            fields.append("pay_mode=%s")
            vals.append("daily" if dto.pay_mode == "daily" else "hourly")
        if dto.rate_per_day is not None:
            fields.append("rate_per_day=%s")
            vals.append(dto.rate_per_day)
        if dto.crew_size is not None:
            fields.append("crew_size=%s")
            vals.append(max(1, int(dto.crew_size)))
        if dto.is_wrapper is not None:
            fields.append("is_wrapper=%s")
            vals.append(bool(dto.is_wrapper))
        if dto.can_sign_performed is not None:
            fields.append("can_sign_performed=%s")
            vals.append(bool(dto.can_sign_performed))
        if dto.can_sign_checked is not None:
            fields.append("can_sign_checked=%s")
            vals.append(bool(dto.can_sign_checked))
        if dto.contract_type is not None:
            fields.append("contract_type=%s")
            vals.append(dto.contract_type)
        if dto.employer_cost_amount is not None:
            fields.append("employer_cost_amount=%s")
            vals.append(dto.employer_cost_amount)
        if dto.active is not None:
            fields.append("active=%s")
            vals.append(dto.active)
        if dto.departments is not None:
            fields.append("departments=%s")
            vals.append(json.dumps(dto.departments))
        if not fields:
            return _bez_pinu(existing)
        vals.append(worker_id)
        row = cx_execute_returning(
            conn,
            f"UPDATE workers SET {', '.join(fields)} WHERE id=%s RETURNING *",
            vals,
        )
    assert row is not None
    logger.info("worker.updated", extra={"worker_id": worker_id})
    return _bez_pinu(row)


# ── Worker days (payroll basis) ───────────────────────────────────────

def _apply_kg_adjustments(
    worker_id: str,
    date_from: str,
    date_to: str,
    days: List[Dict],
    settled_dates: set,
) -> List[Dict]:
    """Dolicza korekty kg liczone WYŁĄCZNIE do płacy (praca nieujęta
    w ważeniu). Zmierzone wagi zostają nietknięte — korekta jest osobną,
    jawną pozycją, więc podstawa rozliczenia rozjeżdża się z produkcją
    tylko tam, gdzie biuro świadomie tak zdecydowało."""
    rows = query_all(
        """
        SELECT work_date::text AS work_date, SUM(kg_delta) AS kg_delta
        FROM payroll_kg_adjustments
        WHERE worker_id=%s AND work_date BETWEEN %s AND %s
        GROUP BY work_date
        """,
        (worker_id, date_from, date_to),
    )
    adj = {r["work_date"]: float(r["kg_delta"] or 0) for r in rows}
    if not adj:
        return days

    for d in days:
        delta = adj.pop(d["workDate"], 0.0)
        if delta:
            d["kgMeasured"] = d["kgTotal"]
            d["kgAdjustment"] = delta
            d["kgTotal"] = round(d["kgTotal"] + delta, 3)

    # korekta na dzień bez wpisów produkcyjnych — też musi trafić do płacy
    for date, delta in adj.items():
        days.append(
            {
                "workDate": date,
                "kgTotal": round(delta, 3),
                "kgMeasured": 0.0,
                "kgAdjustment": delta,
                "entriesCount": 0,
                "settled": date in settled_dates,
            }
        )

    return sorted(days, key=lambda d: d["workDate"])


def get_worker_days(worker_id: str, date_from: str, date_to: str) -> List[Dict]:
    worker = query_one("SELECT * FROM workers WHERE id=%s", (worker_id,))
    if not worker:
        raise HTTPException(404, "Pracownik nie istnieje")
    role = worker.get("role", "") or ""

    settled_rows = query_all(
        "SELECT work_date::text FROM settled_days "
        "WHERE worker_id=%s AND work_date BETWEEN %s AND %s",
        (worker_id, date_from, date_to),
    )
    settled_dates = {r["work_date"] for r in settled_rows}

    if "DEBONING" in role:
        rows = query_all(
            """
            SELECT DATE(created_at AT TIME ZONE 'Europe/Warsaw') AS work_date,
                   SUM(kg_quarter) AS kg_total,
                   SUM(kg_meat)    AS kg_meat,
                   COUNT(*)        AS entries_count
            FROM deboning_entries
            WHERE worker_id=%s
              AND COALESCE(status, 'complete') = 'complete'
              AND DATE(created_at AT TIME ZONE 'Europe/Warsaw') BETWEEN %s AND %s
            GROUP BY DATE(created_at AT TIME ZONE 'Europe/Warsaw')
            ORDER BY work_date
            """,
            (worker_id, date_from, date_to),
        )
        days = [
            {
                "workDate": str(r["work_date"]),
                "kgTotal": float(r["kg_total"] or 0),
                "kgMeat": float(r["kg_meat"] or 0),
                "entriesCount": int(r["entries_count"] or 0),
                "settled": str(r["work_date"]) in settled_dates,
            }
            for r in rows
        ]
        return _apply_kg_adjustments(
            worker_id, date_from, date_to, days, settled_dates
        )

    if "PRODUCTION" in role:
        worker_name = worker.get("name", "") or ""

        # Kilogramy KONKRETNEJ osoby, na tej samej zasadzie co rozbiór:
        # tam każdy wpis ma worker_id, tu każdy wpis w `worker_entries` ma
        # sztuki tej osoby, a waga sztuki stoi na pozycji planu.
        #
        # Stare źródło (SUM(total_kg) po nazwisku w worker_names) liczyło
        # KAŻDEJ osobie CAŁE kilogramy pozycji — przy dwóch ludziach na
        # pozycji 700 kg wychodziło 1400 kg do wypłaty.
        ukladanie = query_all(
            """
            SELECT p.plan_date::text                              AS work_date,
                   SUM((e->>'pieces')::numeric * l.kg_per_unit)   AS kg_total,
                   COUNT(*)                                       AS entries_count
            FROM production_plan_lines l
            JOIN production_plans p ON p.id = l.plan_id
            CROSS JOIN LATERAL jsonb_array_elements(l.worker_entries) AS e
            WHERE e->>'workerId' = %s
              AND p.plan_date BETWEEN %s AND %s
            GROUP BY p.plan_date
            """,
            (worker_id, date_from, date_to),
        )
        foliowanie = query_all(
            """
            SELECT work_date::text AS work_date, SUM(kg) AS kg_total
            FROM production_wrapping
            WHERE worker_id = %s AND work_date BETWEEN %s AND %s
            GROUP BY work_date
            """,
            (worker_id, date_from, date_to),
        )

        wg_dnia: Dict[str, Dict] = {}
        for r in ukladanie:
            d = str(r["work_date"])
            wg_dnia[d] = {
                "workDate": d,
                "kgTotal": float(r["kg_total"] or 0),
                "kgStacked": float(r["kg_total"] or 0),
                "kgWrapped": 0.0,
                "entriesCount": int(r["entries_count"] or 0),
            }
        for r in foliowanie:
            d = str(r["work_date"])
            kg = float(r["kg_total"] or 0)
            rek = wg_dnia.setdefault(d, {
                "workDate": d, "kgTotal": 0.0, "kgStacked": 0.0,
                "kgWrapped": 0.0, "entriesCount": 0,
            })
            rek["kgWrapped"] = kg
            rek["kgTotal"] += kg

        # Furtka dla wyrobu dodanego RĘCZNIE z biura (create_finished_goods):
        # ta droga nie zapisuje sztuk per osoba, więc bez niej ludzie z takiego
        # dnia straciliby kilogramy. Dni z rozbiciem jej nie dotykają, żeby nie
        # policzyć tej samej pracy dwa razy.
        if worker_name:
            for r in query_all(
                """
                SELECT DATE(added_at AT TIME ZONE 'Europe/Warsaw') AS work_date,
                       SUM(total_kg) AS kg_total,
                       COUNT(*)      AS session_count
                FROM finished_goods_sessions
                WHERE %s = ANY(worker_names)
                  AND DATE(added_at AT TIME ZONE 'Europe/Warsaw') BETWEEN %s AND %s
                GROUP BY DATE(added_at AT TIME ZONE 'Europe/Warsaw')
                """,
                (worker_name, date_from, date_to),
            ):
                d = str(r["work_date"])
                if d in wg_dnia:
                    continue
                wg_dnia[d] = {
                    "workDate": d,
                    "kgTotal": float(r["kg_total"] or 0),
                    "kgStacked": float(r["kg_total"] or 0),
                    "kgWrapped": 0.0,
                    "sessionCount": int(r["session_count"] or 0),
                }

        days = []
        for d in sorted(wg_dnia):
            rek = wg_dnia[d]
            rek["kgTotal"] = round(rek["kgTotal"], 2)
            rek["settled"] = d in settled_dates
            days.append(rek)

        return _apply_kg_adjustments(
            worker_id, date_from, date_to, days, settled_dates
        )

    if "GENERAL" in role:
        # Dniówka (myjący): płacimy za OBECNOŚĆ, nie za godziny. Wpis bez
        # czasów jest wtedy kompletny — gdyby liczył się jako „otwarty",
        # nigdy nie dałoby się go rozliczyć.
        daily = (worker.get("pay_mode") or "hourly") == "daily"
        # Podstawą jest czas pracy, nie kilogramy — korekt kg tu nie ma
        # z definicji (_apply_kg_adjustments dotyczy akordu).
        rows = query_all(
            """
            SELECT work_date::text AS work_date, seq, status, time_from, time_to, hours
            FROM worker_hours
            WHERE worker_id=%s AND work_date BETWEEN %s AND %s
            ORDER BY work_date, seq
            """,
            (worker_id, date_from, date_to),
        )
        # Dzień może mieć kilka zmian (6-15, potem powrót 18-20), więc
        # godziny SUMUJEMY, a poszczególne zmiany oddajemy osobno do
        # pokazania i na pasek.
        days: Dict[str, Dict] = {}
        for r in rows:
            d = days.setdefault(
                r["work_date"],
                {
                    "workDate": r["work_date"],
                    "status": r["status"],
                    "timeFrom": r["time_from"] or "",
                    "timeTo": r["time_to"] or "",
                    "hours": 0.0,
                    "shifts": [],
                    "open": False,
                    "settled": r["work_date"] in settled_dates,
                },
            )
            d["hours"] = round(d["hours"] + float(r["hours"] or 0), 2)
            d["shifts"].append({
                "seq": int(r["seq"] or 1),
                "timeFrom": r["time_from"] or "",
                "timeTo": r["time_to"] or "",
                "hours": float(r["hours"]) if r["hours"] is not None else 0.0,
            })
            # Zmiana bez godziny końca — dnia NIE wolno rozliczyć, bo
            # niedomknięta zmiana weszłaby jako 0 h. Dniówki to nie dotyczy:
            # tam godzin się nie wpisuje.
            if not daily and r["status"] == "work" and not r["time_to"]:
                d["open"] = True
            if daily:
                d["present"] = r["status"] == "work"
        return list(days.values())

    return []


def pending_kg_days(worker_id: str, date_from: str, date_to: str) -> Dict:
    """Nierozliczone dni AKORDOWE pracownika — dla ogólnych to sygnał, że
    ktoś przeszedł z rozbioru na godziny i zostawił niezapłacone kilogramy.
    Podstawa rozliczenia idzie za bieżącą rolą, więc bez tej informacji
    takie dni zniknęłyby z ekranu bez śladu."""
    row = query_one(
        """
        SELECT COUNT(*) AS days, COALESCE(SUM(d.kg), 0) AS kg
        FROM (
            SELECT DATE(created_at AT TIME ZONE 'Europe/Warsaw') AS work_date,
                   SUM(kg_quarter) AS kg
            FROM deboning_entries
            WHERE worker_id=%s
              AND COALESCE(status, 'complete') = 'complete'
              AND DATE(created_at AT TIME ZONE 'Europe/Warsaw') BETWEEN %s AND %s
            GROUP BY 1
        ) d
        LEFT JOIN settled_days s
               ON s.worker_id = %s AND s.work_date = d.work_date
        WHERE s.settlement_id IS NULL
        """,
        (worker_id, date_from, date_to, worker_id),
    )
    return {"days": int(row["days"] or 0), "kg": float(row["kg"] or 0)}


# ── Korekty kg do płacy ───────────────────────────────────────────────

def list_kg_adjustments(worker_id: str, date_from: str, date_to: str) -> List[Dict]:
    rows = query_all(
        """
        SELECT id, work_date::text AS work_date, kg_delta, reason,
               created_by, created_at
        FROM payroll_kg_adjustments
        WHERE worker_id=%s AND work_date BETWEEN %s AND %s
        ORDER BY work_date, created_at
        """,
        (worker_id, date_from, date_to),
    )
    return [
        {
            "id": r["id"],
            "workDate": r["work_date"],
            "kgDelta": float(r["kg_delta"] or 0),
            "reason": r["reason"],
            "createdBy": r.get("created_by") or "",
            "createdAt": str(r["created_at"]),
        }
        for r in rows
    ]


def create_kg_adjustment(dto: KgAdjustmentDto) -> Dict:
    """Korekta kilogramów doliczana tylko do rozliczenia pracownika.
    Nie tworzy żadnego ruchu magazynowego i nie zmienia wpisów rozbioru."""
    if not dto.reason.strip():
        raise HTTPException(400, "Podaj powód korekty")
    if dto.kg_delta == 0:
        raise HTTPException(400, "Korekta nie może być zerowa")

    worker = query_one("SELECT * FROM workers WHERE id=%s", (dto.worker_id,))
    if not worker:
        raise HTTPException(404, "Pracownik nie istnieje")

    settled = query_one(
        "SELECT settlement_id FROM settled_days WHERE worker_id=%s AND work_date=%s",
        (dto.worker_id, dto.work_date),
    )
    if settled:
        raise HTTPException(
            400, f"Dzień {dto.work_date} jest już rozliczony — korekta nic nie zmieni"
        )

    aid = cuid()
    execute_sql = (
        "INSERT INTO payroll_kg_adjustments "
        "(id, worker_id, work_date, kg_delta, reason, created_by, created_at) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s)"
    )
    with transaction() as conn:
        cx_execute(
            conn,
            execute_sql,
            (
                aid,
                dto.worker_id,
                dto.work_date,
                dto.kg_delta,
                dto.reason.strip(),
                dto.created_by or "",
                now_iso(),
            ),
        )
    logger.info(
        "payroll.kg_adjustment.created",
        extra={
            "adjustment_id": aid,
            "worker_id": dto.worker_id,
            "work_date": dto.work_date,
            "kg_delta": dto.kg_delta,
        },
    )
    return {
        "id": aid,
        "workDate": dto.work_date,
        "kgDelta": dto.kg_delta,
        "reason": dto.reason.strip(),
    }


# ── Potrącenia oczekujące ─────────────────────────────────────────────

def _deduction_out(r: Dict) -> Dict:
    return {
        "id": r["id"],
        "workerId": r["worker_id"],
        "deductionDate": str(r["deduction_date"]),
        "description": r["description"],
        "amount": float(r["amount"] or 0),
        "kind": r.get("kind") or "deduction",
        "sourceType": r.get("source_type") or "manual",
        "sourceId": r.get("source_id"),
        "status": r.get("status") or "pending",
        "settlementId": r.get("settlement_id"),
    }


def create_worker_deduction(dto: WorkerDeductionDto) -> Dict:
    """Potrącenie znane np. w poniedziałek nie musi już czekać na kartce
    do piątku — leży w rejestrze i wchodzi do rozliczenia obejmującego
    jego datę."""
    if not dto.description.strip():
        raise HTTPException(400, "Podaj opis potrącenia")
    if not dto.amount or dto.amount <= 0:
        raise HTTPException(400, "Kwota potrącenia musi być większa od zera")
    worker = query_one("SELECT id FROM workers WHERE id=%s", (dto.worker_id,))
    if not worker:
        raise HTTPException(404, "Pracownik nie istnieje")

    did = cuid()
    with transaction() as conn:
        cx_execute(
            conn,
            """
            INSERT INTO worker_deductions
                (id, worker_id, deduction_date, description, amount, kind,
                 source_type, source_id, status, created_by, created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'pending',%s,%s)
            """,
            (did, dto.worker_id, dto.deduction_date, dto.description.strip(),
             round(dto.amount, 2),
             "credit" if dto.kind == "credit" else "deduction",
             dto.source_type, dto.source_id,
             dto.created_by or "", now_iso()),
        )
        row = cx_query_one(
            conn, "SELECT * FROM worker_deductions WHERE id=%s", (did,)
        )
    assert row is not None
    logger.info(
        "payroll.deduction.created",
        extra={"deduction_id": did, "worker_id": dto.worker_id,
               "amount": dto.amount, "source_type": dto.source_type},
    )
    return _deduction_out(row)


def list_worker_deductions(worker_id: str, status: str = "pending") -> List[Dict]:
    rows = query_all(
        "SELECT * FROM worker_deductions WHERE worker_id=%s AND status=%s "
        "ORDER BY deduction_date, created_at",
        (worker_id, status),
    )
    return [_deduction_out(r) for r in rows]


def cancel_worker_deduction(deduction_id: str) -> Dict:
    """Anulowanie zostawia ślad (status), nie kasuje wiersza."""
    with transaction() as conn:
        row = cx_query_one(
            conn,
            "SELECT status FROM worker_deductions WHERE id=%s FOR UPDATE",
            (deduction_id,),
        )
        if not row:
            raise HTTPException(404, "Potrącenie nie istnieje")
        if row["status"] == "settled":
            raise HTTPException(400, "Potrącenie jest już rozliczone")
        cx_execute(
            conn,
            "UPDATE worker_deductions SET status='cancelled' WHERE id=%s",
            (deduction_id,),
        )
    return {"ok": True}


# ── Dopasowanie odbiorcy WZ do pracownika ─────────────────────────────

def normalize_worker_name(value: Optional[str]) -> str:
    return " ".join((value or "").split()).casefold()


def match_worker_by_name(name: str, nip: str = "") -> Optional[Dict]:
    """Zwraca pracownika TYLKO gdy NIP jest pusty (firma ma NIP, pracownik
    nie) i nazwa pasuje DOKŁADNIE do jednego aktywnego pracownika.
    Zero dopasowania rozmytego — pomyłka kosztowałaby kogoś pieniądze."""
    if (nip or "").strip():
        return None
    needle = normalize_worker_name(name)
    if not needle:
        return None
    rows = query_all("SELECT id, name, role FROM workers WHERE active = true")
    hits = [r for r in rows if normalize_worker_name(r["name"]) == needle]
    if len(hits) != 1:
        return None
    return {"workerId": hits[0]["id"], "name": hits[0]["name"], "role": hits[0]["role"]}


# ── Settlements ───────────────────────────────────────────────────────

def _is_sunday(iso_date: str) -> bool:
    return _date.fromisoformat(iso_date).weekday() == 6


def _is_saturday(iso_date: str) -> bool:
    return _date.fromisoformat(iso_date).weekday() == 5


def create_settlement(dto: CreateSettlementDto) -> Dict:
    sid = cuid()

    with transaction() as conn:
        worker = cx_query_one(
            conn, "SELECT * FROM workers WHERE id=%s FOR UPDATE", (dto.worker_id,)
        )
        if not worker:
            raise HTTPException(404, "Pracownik nie istnieje")

        # Podstawa idzie za BIEŻĄCĄ rolą: ogólny płaci się od godzin,
        # rozbiór i produkcja od kilogramów.
        is_general = "GENERAL" in (worker.get("role") or "")
        daily = is_general and (worker.get("pay_mode") or "hourly") == "daily"
        basis = "daily" if daily else ("hours" if is_general else "kg")
        sunday_bonus = (
            float(worker.get("sunday_bonus_per_hour") or 0)
            if worker.get("sunday_bonus_enabled") else 0.0
        )
        saturday_bonus = (
            float(worker.get("saturday_bonus_per_hour") or 0)
            if worker.get("saturday_bonus_enabled") else 0.0
        )
        days_total = 0.0
        if basis == "daily":
            # Dzień obecności = 1. Dodatki weekendowe są „za godzinę",
            # więc dniówki nie dotyczą.
            days_total = round(
                sum(dto.days_per_date.get(d, 0) for d in dto.work_dates), 2
            )
            hours_total = sunday_hours = saturday_hours = 0.0
            sunday_bonus = saturday_bonus = 0.0
            kg_total = 0.0
            gross_amount = round(days_total * dto.rate_per_day, 2)
            work_dates_detail = json.dumps(
                [{"work_date": d, "days": dto.days_per_date.get(d, 0)}
                 for d in sorted(dto.work_dates)]
            )
        elif basis == "hours":
            hours_total = round(
                sum(dto.hours_per_date.get(d, 0) for d in dto.work_dates), 2
            )
            # Premia liczy się WYŁĄCZNIE od godzin niedzielnych — reszta
            # tygodnia idzie po stawce podstawowej.
            sunday_hours = round(
                sum(dto.hours_per_date.get(d, 0)
                    for d in dto.work_dates if _is_sunday(d)),
                2,
            )
            saturday_hours = round(
                sum(dto.hours_per_date.get(d, 0)
                    for d in dto.work_dates if _is_saturday(d)),
                2,
            )
            kg_total = 0.0
            gross_amount = round(
                hours_total * dto.rate_per_hour
                + sunday_hours * sunday_bonus
                + saturday_hours * saturday_bonus, 2
            )
            # Godziny od–do idą na pasek: pracownik musi móc sprawdzić dzień,
            # a sama suma mu tego nie daje. Źródłem jest worker_hours, nie
            # front — dokument ma odbijać to, co faktycznie zapisano.
            shifts: Dict[str, List[Dict]] = {}
            for r in cx_query_all(
                conn,
                "SELECT work_date, seq, time_from, time_to FROM worker_hours "
                "WHERE worker_id=%s AND work_date::text = ANY(%s) ORDER BY seq",
                (dto.worker_id, list(dto.work_dates)),
            ):
                shifts.setdefault(str(r["work_date"]), []).append(r)

            def _ranges(d: str) -> List[str]:
                return [f"{r['time_from']}–{r['time_to'] or '…'}"
                        for r in shifts.get(d, []) if r["time_from"]]

            work_dates_detail = json.dumps(
                [{"work_date": d, "hours": dto.hours_per_date.get(d, 0),
                  "sunday": _is_sunday(d),
                  "saturday": _is_saturday(d),
                  # Pierwsza zmiana osobno (zgodność), pełna lista w `shifts`
                  # — dzień z powrotem po południu ma pokazać oba przedziały.
                  "time_from": (shifts.get(d, [{}])[0] or {}).get("time_from") or "",
                  "time_to": (shifts.get(d, [{}])[0] or {}).get("time_to") or "",
                  "shifts": _ranges(d)}
                 for d in sorted(dto.work_dates)]
            )
        else:
            hours_total = 0.0
            sunday_hours = saturday_hours = 0.0
            sunday_bonus = saturday_bonus = 0.0
            kg_total = round(
                sum(dto.kg_per_date.get(d, 0) for d in dto.work_dates), 3
            )
            gross_amount = round(kg_total * dto.rate_per_kg, 2)
            work_dates_detail = json.dumps(
                [{"work_date": d, "kg": dto.kg_per_date.get(d, 0)}
                 for d in sorted(dto.work_dates)]
            )

        for d in dto.work_dates:
            already = cx_query_one(
                conn,
                "SELECT 1 FROM settled_days WHERE worker_id=%s AND work_date=%s",
                (dto.worker_id, d),
            )
            if already:
                raise HTTPException(400, f"Dzień {d} jest już rozliczony")

        # Potrącenia oczekujące: blokada wierszy, żeby dwa równoległe
        # rozliczenia nie zjadły tego samego potrącenia dwa razy.
        pending: List[Dict] = []
        for did in dto.deduction_ids:
            row = cx_query_one(
                conn,
                "SELECT * FROM worker_deductions WHERE id=%s FOR UPDATE",
                (did,),
            )
            if not row:
                raise HTTPException(404, f"Potrącenie {did} nie istnieje")
            if row["worker_id"] != dto.worker_id:
                raise HTTPException(400, "Potrącenie należy do innego pracownika")
            if row["status"] != "pending":
                raise HTTPException(
                    400, f"Potrącenie „{row['description']}” nie jest już oczekujące"
                )
            dd = str(row["deduction_date"])
            if dd > dto.date_to or (dd < dto.date_from and not dto.zalegle_potracenia):
                raise HTTPException(
                    400,
                    f"Potrącenie „{row['description']}” z {dd} jest poza zakresem "
                    f"{dto.date_from}–{dto.date_to}",
                )
            pending.append(row)

        # `deductions_total` to NETTO EFEKT odejmowany od brutto: potrącenia
        # na plus, uznania na minus. Kwoty w bazie zostają dodatnie —
        # o kierunku decyduje `kind`.
        def _signed(r: Dict) -> float:
            amt = float(r["amount"] or 0)
            return -amt if (r.get("kind") or "deduction") == "credit" else amt

        deductions_total = round(
            sum(d.amount for d in dto.deductions)
            + sum(_signed(r) for r in pending),
            2,
        )
        net_amount = round(gross_amount - deductions_total, 2)
        employer_cost_amount = float(worker.get("employer_cost_amount") or 0)
        cx_execute(
            conn,
            """
            INSERT INTO payroll_settlements
                (id, worker_id, worker_name, worker_role,
                 date_from, date_to, kg_total, rate_per_kg,
                 hours_total, rate_per_hour, basis,
                 sunday_hours, sunday_bonus_per_hour,
                 saturday_hours, saturday_bonus_per_hour,
                 days_total, rate_per_day,
                 gross_amount, employer_cost_pct, employer_cost_amount,
                 deductions_total, net_amount, contract_type,
                 work_dates_detail, notes, created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            """,
            (
                sid,
                dto.worker_id,
                worker["name"],
                worker.get("role"),
                dto.date_from,
                dto.date_to,
                kg_total,
                dto.rate_per_kg,
                hours_total,
                dto.rate_per_hour,
                basis,
                sunday_hours,
                sunday_bonus,
                saturday_hours,
                saturday_bonus,
                days_total,
                dto.rate_per_day,
                gross_amount,
                0,
                employer_cost_amount,
                deductions_total,
                net_amount,
                worker.get("contract_type", "zlecenie"),
                work_dates_detail,
                dto.notes,
                now_iso(),
            ),
        )
        for ded in dto.deductions:
            cx_execute(
                conn,
                """
                INSERT INTO settlement_deductions
                    (id, settlement_id, description, amount)
                VALUES (%s,%s,%s,%s)
                """,
                (cuid(), sid, ded.description, ded.amount),
            )
        # Rejestr przepisuje się do settlement_deductions, które zostaje
        # JEDYNYM źródłem dla paska wypłaty i druku zbiorczego.
        for row in pending:
            cx_execute(
                conn,
                "INSERT INTO settlement_deductions "
                "(id, settlement_id, description, amount, kind) "
                "VALUES (%s,%s,%s,%s,%s)",
                (cuid(), sid, row["description"], row["amount"],
                 row.get("kind") or "deduction"),
            )
            cx_execute(
                conn,
                "UPDATE worker_deductions SET status='settled', settlement_id=%s WHERE id=%s",
                (sid, row["id"]),
            )
        for d in dto.work_dates:
            cx_execute(
                conn,
                """
                INSERT INTO settled_days (worker_id, work_date, settlement_id)
                VALUES (%s,%s,%s)
                ON CONFLICT DO NOTHING
                """,
                (dto.worker_id, d, sid),
            )

        row = cx_query_one(
            conn, "SELECT * FROM payroll_settlements WHERE id=%s", (sid,)
        )
        assert row is not None
        row["deductions"] = cx_query_all(
            conn,
            "SELECT * FROM settlement_deductions WHERE settlement_id=%s",
            (sid,),
        )
    row["date_from"] = str(row["date_from"])
    row["date_to"] = str(row["date_to"])
    logger.info(
        "payroll.settlement.created",
        extra={
            "settlement_id": sid,
            "worker_id": dto.worker_id,
            "kg_total": kg_total,
            "net": net_amount,
        },
    )
    return row


def bulk_settle(
    role: str, date_from: str, date_to: str, dry_run: bool = True,
    skip_worker_ids: Optional[List[str]] = None,
) -> Dict:
    """Rozlicz jednym kliknięciem całą grupę (rozbiór / produkcja / ogólni).

    `dry_run=True` zwraca sam PLAN — biuro musi zobaczyć, komu i ile wypłaci,
    zanim to zatwierdzi. Pomijamy pracowników bez dni oraz dni niedomknięte
    (otwarta zmiana weszłaby jako 0 h). Każdy pasek powstaje w osobnej
    transakcji, więc jeden problematyczny pracownik nie blokuje reszty.
    """
    # Plan pokazuje wszystkich, ale biuro może kogoś odznaczyć w oknie —
    # np. czeka na domknięcie dnia albo dostanie wypłatę osobno.
    skipped_ids = set(skip_worker_ids or [])
    plan: List[Dict] = []
    for w in list_workers():
        if (w.get("role") or "") != role:
            continue
        wid = w["id"]
        is_general = "GENERAL" in role
        daily = is_general and (w.get("pay_mode") or "hourly") == "daily"
        hourly = is_general and not daily
        rate_kg = float(w.get("rate_per_kg") or 0)
        rate_hour = float(w.get("rate_per_hour") or 0)
        rate_day = float(w.get("rate_per_day") or 0)
        bonus = (
            float(w.get("sunday_bonus_per_hour") or 0)
            if w.get("sunday_bonus_enabled") else 0.0
        )
        sat_bonus = (
            float(w.get("saturday_bonus_per_hour") or 0)
            if w.get("saturday_bonus_enabled") else 0.0
        )

        days = [
            d for d in get_worker_days(wid, date_from, date_to)
            if not d.get("settled") and not d.get("open")
        ]
        if daily:
            # Dzień obecności = 1; nieobecność (znacznik) nie płaci.
            per_date = {d["workDate"]: 1.0 for d in days if d.get("present")}
        else:
            per_date = {
                d["workDate"]: float((d.get("hours") if hourly else d.get("kgTotal")) or 0)
                for d in days
            }
        per_date = {k: v for k, v in per_date.items() if v > 0}
        if not per_date:
            continue

        # Stawka 0 jest DOZWOLONA i celowa: wypłatę zna tylko szef, a pasek
        # ma pokazać pracownikowi przepracowane godziny. Nie blokujemy.

        units = round(sum(per_date.values()), 2 if (hourly or daily) else 3)
        sunday_units = round(
            sum(v for k, v in per_date.items() if hourly and _is_sunday(k)), 2
        )
        saturday_units = round(
            sum(v for k, v in per_date.items() if hourly and _is_saturday(k)), 2
        )
        base_rate = rate_day if daily else (rate_hour if hourly else rate_kg)
        gross = round(
            units * base_rate + sunday_units * bonus + saturday_units * sat_bonus, 2
        )
        deds = [
            d for d in list_worker_deductions(wid)
            if date_from <= d["deductionDate"] <= date_to
        ]
        ded_total = round(sum(
            -d["amount"] if d.get("kind") == "credit" else d["amount"]
            for d in deds
        ), 2)

        plan.append({
            "workerId": wid,
            "workerName": w.get("name") or "",
            "days": len(per_date),
            "units": units,
            "unit": "dni" if daily else ("h" if hourly else "kg"),
            "gross": gross,
            "deductions": ded_total,
            "net": round(gross - ded_total, 2),
            "_perDate": per_date,
            "_dedIds": [d["id"] for d in deds],
            "_hourly": hourly,
            "_daily": daily,
            "_rateKg": rate_kg,
            "_rateHour": rate_hour,
            "_rateDay": rate_day,
        })

    result = {
        "workers": [{k: v for k, v in p.items() if not k.startswith("_")} for p in plan],
        "totalNet": round(sum(p["net"] for p in plan), 2),
        "settled": 0,
        "failed": [],
    }
    if dry_run:
        return result

    # Po wykonaniu suma musi opisywać to, co FAKTYCZNIE poszło na paski —
    # nieudany pracownik nie może zawyżać raportowanej kwoty.
    settled_net = 0.0
    for p in plan:
        if p["workerId"] in skipped_ids:
            continue
        try:
            create_settlement(CreateSettlementDto(
                worker_id=p["workerId"], date_from=date_from, date_to=date_to,
                work_dates=sorted(p["_perDate"].keys()),
                kg_per_date={} if (p["_hourly"] or p["_daily"]) else p["_perDate"],
                hours_per_date=p["_perDate"] if p["_hourly"] else {},
                days_per_date=p["_perDate"] if p["_daily"] else {},
                rate_per_kg=0 if (p["_hourly"] or p["_daily"]) else p["_rateKg"],
                rate_per_hour=p["_rateHour"] if p["_hourly"] else 0,
                rate_per_day=p["_rateDay"] if p["_daily"] else 0,
                deduction_ids=p["_dedIds"],
            ))
            result["settled"] += 1
            settled_net += p["net"]
        except HTTPException as exc:
            # Jeden pracownik nie może zablokować wypłaty reszcie brygady.
            result["failed"].append(
                {"workerName": p["workerName"], "error": str(exc.detail)}
            )
    result["totalNet"] = round(settled_net, 2)
    logger.info(
        "payroll.bulk_settle",
        extra={"worker_role": role, "settled": result["settled"],
               "failed": len(result["failed"])},
    )
    return result


def undo_settlement(sid: str) -> Dict:
    """Cofnij rozliczenie — stan taki, jakby go nie było (wzorem
    undo_mixing_confirmation). Dni wracają do rozliczenia, pozycje paska
    znikają, a potrącenia z rejestru wracają do stanu „oczekujące": to realny
    dług pracownika, więc nie może zniknąć razem z paskiem.

    Rozliczenia nic dalej nie konsumuje, więc nie ma czego strzec po stronie
    danych — potwierdzenie należy do UI. Ślad kto i kiedy cofnął zostaje
    w audit_log (loguje każde żądanie)."""
    with transaction() as conn:
        s = cx_query_one(
            conn, "SELECT * FROM payroll_settlements WHERE id=%s FOR UPDATE", (sid,)
        )
        if not s:
            raise HTTPException(404, "Rozliczenie nie istnieje")

        restored = cx_execute_rowcount(
            conn,
            "UPDATE worker_deductions SET status='pending', settlement_id=NULL "
            "WHERE settlement_id=%s AND status='settled'",
            (sid,),
        )
        unlocked = cx_execute_rowcount(
            conn, "DELETE FROM settled_days WHERE settlement_id=%s", (sid,)
        )
        cx_execute(
            conn, "DELETE FROM settlement_deductions WHERE settlement_id=%s", (sid,)
        )
        cx_execute(conn, "DELETE FROM payroll_settlements WHERE id=%s", (sid,))

    logger.info(
        "payroll.settlement.undone",
        extra={"settlement_id": sid, "worker_id": s["worker_id"],
               "unlocked_days": unlocked, "restored_deductions": restored},
    )
    return {
        "ok": True,
        "workerName": s.get("worker_name") or "",
        "unlockedDays": unlocked,
        "restoredDeductions": restored,
    }


def list_settlements(worker_id: Optional[str]) -> List[Dict]:
    if worker_id:
        rows = query_all(
            "SELECT * FROM payroll_settlements WHERE worker_id=%s "
            "ORDER BY created_at DESC",
            (worker_id,),
        )
    else:
        rows = query_all(
            "SELECT * FROM payroll_settlements ORDER BY created_at DESC LIMIT 100"
        )
    for r in rows:
        r["date_from"] = str(r["date_from"])
        r["date_to"] = str(r["date_to"])
    return rows


def get_settlement(sid: str) -> Dict:
    row = query_one("SELECT * FROM payroll_settlements WHERE id=%s", (sid,))
    if not row:
        raise HTTPException(404, "Rozliczenie nie istnieje")
    row["deductions"] = query_all(
        "SELECT * FROM settlement_deductions WHERE settlement_id=%s", (sid,)
    )
    row["date_from"] = str(row["date_from"])
    row["date_to"] = str(row["date_to"])
    return row
