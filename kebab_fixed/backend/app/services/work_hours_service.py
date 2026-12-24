"""Ewidencja godzin pracowników ogólnych.

Dzień bywa NIEDOKOŃCZONY: biuro zapisuje rano sam start (pracownik melduje
się o 6:00), a koniec dopisuje po południu — czasem dopiero po dwóch dniach.
Dlatego `time_to` jest NULL-owalne, a `hours` liczy się dopiero po domknięciu.

Brak wiersza znaczy „jeszcze nie wpisane" i to zupełnie co innego niż wolne
— stąd osobna kolumna `status`, a nie wnioskowanie z pustych godzin.
"""
import re
from datetime import date
from typing import Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, transaction
from app.logging_config import get_logger
from app.models.work_hours import WorkHoursDto
from app.models.wyplaty import DzienPracy
from app.utils.ids import cuid, now_iso

logger = get_logger(__name__)

#: Kolejność ma znaczenie tylko dla czytelności — CHECK w bazie zna te same.
HOUR_STATUSES = ("work", "off", "vacation", "sick", "absent")

_HHMM = re.compile(r"^(\d{1,2}):(\d{2})$")
_DEC = re.compile(r"^(\d{1,2})(?:[.,](\d{1,2}))?$")


def parse_hhmm(value: str) -> int:
    """'6' → 360, '6:05' → 365, '8,5' → 510, '8,30' → 510. Minuty od północy.

    Dwukropek wymaga Shift, więc biuro wpisuje połówki przecinkiem. Cyfry po
    przecinku czytamy zależnie od ich liczby, bo oba zapisy są w użyciu:
      1 cyfra → ułamek godziny ('8,5'  = 8:30)
      2 cyfry → minuty         ('8,30' = 8:30, NIE 8:18)
    Bez tego rozróżnienia „8,30" wyszłoby 8:18 i po cichu zaniżyło wypłatę.
    Reguła MUSI być identyczna z parseTime() w src/lib/workHours.ts.
    """
    s = (value or "").strip()
    m = _HHMM.match(s)
    if m:
        hh, mm = int(m.group(1)), int(m.group(2))
        if hh > 23 or mm > 59:
            raise HTTPException(400, f"Zła godzina: {value!r} — poza dobą")
        return hh * 60 + mm

    d = _DEC.match(s)
    if not d:
        raise HTTPException(400, f"Zła godzina: {value!r} — użyj formatu 6:00")
    hh = int(d.group(1))
    frac = d.group(2)
    if frac is None:
        mm = 0
    elif len(frac) == 1:
        mm = round(int(frac) / 10 * 60)
    else:
        mm = int(frac)
    if hh > 23 or mm > 59:
        raise HTTPException(400, f"Zła godzina: {value!r} — poza dobą")
    return hh * 60 + mm


def compute_hours(
    time_from: Optional[str], time_to: Optional[str]
) -> Optional[float]:
    """None = zmiana otwarta (brak którejś godziny). Koniec wcześniejszy niż
    start znaczy zmianę przez północ, nie ujemny czas pracy."""
    if not time_from or not time_to:
        return None
    a = parse_hhmm(time_from)
    b = parse_hhmm(time_to)
    if a == b:
        raise HTTPException(400, "Godzina końca musi różnić się od początku")
    if b < a:
        b += 24 * 60
    return round((b - a) / 60.0, 2)


def _fmt(minutes: int) -> str:
    return f"{minutes // 60}:{minutes % 60:02d}"


# ── CRUD ──────────────────────────────────────────────────────────────

def _row_out(r: Dict) -> Dict:
    return {
        "id": r["id"],
        "workerId": r["worker_id"],
        "workDate": str(r["work_date"]),
        "seq": int(r.get("seq") or 1),
        "status": r["status"],
        "timeFrom": r["time_from"] or "",
        "timeTo": r["time_to"] or "",
        "hours": float(r["hours"]) if r["hours"] is not None else None,
        "note": r.get("note") or "",
        # Dzień objęty rozliczeniem jest zamknięty — siatka rysuje kłódkę,
        # a zapis i tak odbiłby się od _assert_not_settled.
        "settled": bool(r.get("settled")),
    }


def _assert_not_settled(conn, worker_id: str, work_date: str) -> None:
    settled = cx_query_one(
        conn,
        "SELECT settlement_id FROM settled_days WHERE worker_id=%s AND work_date=%s",
        (worker_id, work_date),
    )
    if settled:
        raise HTTPException(400, f"Dzień {work_date} jest już rozliczony")


def upsert_hours(dto: WorkHoursDto) -> Dict:
    if dto.status not in HOUR_STATUSES:
        raise HTTPException(400, f"Nieznany status dnia: {dto.status!r}")

    with transaction() as conn:
        worker = cx_query_one(
            conn,
            "SELECT id, role, active, pay_mode FROM workers WHERE id=%s",
            (dto.worker_id,),
        )
        if not worker:
            raise HTTPException(404, "Pracownik nie istnieje")
        if "GENERAL" not in (worker.get("role") or ""):
            raise HTTPException(400, "Godziny wpisuje się tylko pracownikom ogólnym")
        _assert_not_settled(conn, dto.worker_id, dto.work_date)

        # Dniówka (myjący): płacimy za OBECNOŚĆ. Wpis roboczy nie niesie
        # godzin, więc wymaganie godziny startu blokowałoby go całkowicie.
        daily = (worker.get("pay_mode") or "hourly") == "daily"

        if dto.status == "work" and not daily:
            time_from = (dto.time_from or "").strip() or None
            time_to = (dto.time_to or "").strip() or None
            if not time_from:
                raise HTTPException(400, "Podaj godzinę rozpoczęcia")
            # Normalizacja: '6' wpisane w pośpiechu ma wylądować jako '6:00'.
            time_from = _fmt(parse_hhmm(time_from))
            time_to = _fmt(parse_hhmm(time_to)) if time_to else None
            hours = compute_hours(time_from, time_to)
        else:
            # Znacznik nieobecności ani dzień obecności nie niosą godzin.
            time_from = time_to = hours = None

        cx_execute(
            conn,
            """
            INSERT INTO worker_hours
                (id, worker_id, work_date, seq, status, time_from, time_to, hours,
                 note, created_by, created_at, updated_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (worker_id, work_date, seq) DO UPDATE SET
                status=EXCLUDED.status, time_from=EXCLUDED.time_from,
                time_to=EXCLUDED.time_to, hours=EXCLUDED.hours,
                note=EXCLUDED.note, updated_at=EXCLUDED.updated_at
            """,
            (cuid(), dto.worker_id, dto.work_date, max(1, int(dto.seq or 1)),
             dto.status, time_from, time_to, hours, dto.note or "",
             dto.created_by or "", now_iso(), now_iso()),
        )
        row = cx_query_one(
            conn,
            "SELECT * FROM worker_hours WHERE worker_id=%s AND work_date=%s AND seq=%s",
            (dto.worker_id, dto.work_date, max(1, int(dto.seq or 1))),
        )
    assert row is not None
    return _row_out(row)


def list_hours(date_from: str, date_to: str) -> List[Dict]:
    """Wiersze wszystkich AKTYWNYCH pracowników ogólnych w zakresie."""
    rows = query_all(
        """
        SELECT h.*, (sd.settlement_id IS NOT NULL) AS settled
        FROM worker_hours h
        JOIN workers w ON w.id = h.worker_id
        LEFT JOIN settled_days sd
               ON sd.worker_id = h.worker_id AND sd.work_date = h.work_date
        WHERE w.active = true AND w.role = 'WORKER_GENERAL'
          AND h.work_date BETWEEN %s AND %s
        ORDER BY h.work_date, w.name, h.seq
        """,
        (date_from, date_to),
    )
    return [_row_out(r) for r in rows]


def delete_hours(worker_id: str, work_date: str, seq: Optional[int] = None) -> Dict:
    """seq=None czyści cały dzień; podany seq kasuje jedną zmianę — inaczej
    skasowanie drugiej zmiany zabierałoby też tę pierwszą."""
    with transaction() as conn:
        _assert_not_settled(conn, worker_id, work_date)
        if seq is None:
            cx_execute(
                conn,
                "DELETE FROM worker_hours WHERE worker_id=%s AND work_date=%s",
                (worker_id, work_date),
            )
        else:
            cx_execute(
                conn,
                "DELETE FROM worker_hours WHERE worker_id=%s AND work_date=%s AND seq=%s",
                (worker_id, work_date, int(seq)),
            )
    return {"ok": True}


# ── Cały dzień naraz (PROTRIMA) ───────────────────────────────────────

def _zmiany(d: DzienPracy) -> List[tuple]:
    """„6–14:30, 18–20” → [(6:00, 14:30, 8.5), (18:00, 20:00, 2.0)]. Bez nakładania się."""
    wynik, poprzedni = [], -1
    for i, z in enumerate(d.zmiany):
        a = parse_hhmm(z.od)
        b = parse_hhmm(z.do) if z.do.strip() else None
        godz = compute_hours(z.od, z.do) if b is not None else None
        ostatnia = i == len(d.zmiany) - 1
        if a <= poprzedni or (not ostatnia and b is None) or (not ostatnia and b is not None and b < a):
            raise HTTPException(400, "Zmiany w dniu nachodzą na siebie")
        poprzedni = b if b is not None else a
        wynik.append((_fmt(a), _fmt(b) if b is not None else None, godz))
    # Zmiana przez północ kończy się nazajutrz, więc może być tylko ostatnia.
    return wynik


def zapisz_dni(dni: List[DzienPracy], operator: str = "") -> Dict:
    """Zastępuje wpisy podanych dni. Wszystko albo nic — „wpisz dzień wszystkim”
    nie może zostawić połowy załogi bez godzin."""
    if not dni or len(dni) > 400:
        raise HTTPException(400, "Brak dni do zapisania")
    with transaction() as conn:
        for d in dni:
            try:
                dzien = date.fromisoformat(d.work_date).isoformat()
            except ValueError:
                raise HTTPException(400, "Nieprawidłowa data")
            w = cx_query_one(conn, "SELECT name, role, pay_mode FROM workers WHERE id=%s FOR UPDATE", (d.worker_id,))
            if not w:
                raise HTTPException(404, "Pracownik nie istnieje")
            if "GENERAL" not in (w["role"] or ""):
                raise HTTPException(400, f"{w['name']}: godziny wpisuje się tylko pracownikom na godziny")
            _assert_not_settled(conn, d.worker_id, dzien)
            if d.status and d.status not in HOUR_STATUSES:
                raise HTTPException(400, "Nieznany status dnia")
            dniowka = (w.get("pay_mode") or "hourly") == "daily"
            if d.status == "work" and not dniowka:
                if not d.zmiany:
                    raise HTTPException(400, f"{w['name']}: podaj godziny")
                wpisy = _zmiany(d)
            elif d.status:
                wpisy = [(None, None, None)]
            else:
                wpisy = []
            cx_execute(conn, "DELETE FROM worker_hours WHERE worker_id=%s AND work_date=%s", (d.worker_id, dzien))
            for i, (a, b, h) in enumerate(wpisy, 1):
                cx_execute(conn, """
                    INSERT INTO worker_hours (id, worker_id, work_date, seq, status, time_from, time_to, hours,
                                              note, created_by, created_at, updated_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'',%s,%s,%s)
                    """, (cuid(), d.worker_id, dzien, i, d.status, a, b, h, operator, now_iso(), now_iso()))
    return {"ok": True, "zapisane": len(dni)}


def bez_konca(przed: str) -> List[Dict]:
    """Zmiany bez godziny końca sprzed danego dnia — nikt za nie nie zapłaci, dopóki są otwarte."""
    return [{"workerId": r["worker_id"], "nazwa": r["name"], "data": str(r["work_date"]), "od": r["time_from"]} for r in query_all(
        """SELECT h.worker_id, w.name, h.work_date, h.time_from FROM worker_hours h
           JOIN workers w ON w.id=h.worker_id
           LEFT JOIN settled_days s ON s.worker_id=h.worker_id AND s.work_date=h.work_date
           WHERE h.status='work' AND h.time_from IS NOT NULL AND h.time_to IS NULL AND s.worker_id IS NULL
             AND w.active AND w.role='WORKER_GENERAL' AND h.work_date < %s ORDER BY h.work_date, w.name""", (przed,))]
