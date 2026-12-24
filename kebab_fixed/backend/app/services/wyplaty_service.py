"""Wypłaty tygodnia w PROTRIMA (24.12.2026): cała załoga na jednym ekranie.

Różnice wobec starego panelu:
- kwoty liczy serwer z zapisanych godzin i kilogramów, a nie przeglądarka;
- nierozliczone dni i potrącenia z wcześniejszych tygodni są widoczne, a nie znikają
  po przesunięciu dat. Do wypłaty wchodzą dopiero po zaznaczeniu przez biuro;
- jeśli coś się zmieniło od wyświetlenia (ktoś dopisał godziny), wypłata tej osoby
  nie przechodzi na starej kwocie.
"""
from datetime import date, timedelta
from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import query_all, query_one
from app.logging_config import get_logger
from app.models.workers import CreateSettlementDto
from app.models.wyplaty import RozliczDto
from app.services import workers_service as w_svc

logger = get_logger(__name__)

#: Jak daleko wstecz szukamy dni, za które nikt nie zapłacił.
WSTECZ_DNI = 180
MAX_OKRES_DNI = 62


def _data(v: str) -> date:
    try:
        return date.fromisoformat((v or "").strip())
    except ValueError:
        raise HTTPException(400, "Nieprawidłowa data")


def _zakres(od: str, do: str) -> tuple[date, date]:
    a, b = _data(od), _data(do)
    if b < a:
        raise HTTPException(400, "Data „od” jest po dacie „do”")
    if (b - a).days >= MAX_OKRES_DNI:
        raise HTTPException(400, f"Wybierz okres krótszy niż {MAX_OKRES_DNI} dni")
    return a, b


def _stawki(w: Dict) -> Dict[str, Any]:
    ogolny = "GENERAL" in (w.get("role") or "")
    podstawa = "kg" if not ogolny else ("daily" if (w.get("pay_mode") or "hourly") == "daily" else "hours")
    pole = {"kg": "rate_per_kg", "hours": "rate_per_hour", "daily": "rate_per_day"}[podstawa]
    godz = podstawa == "hours"
    return {
        "podstawa": podstawa,
        "stawka": float(w.get(pole) or 0),
        "dodatekSob": float(w.get("saturday_bonus_per_hour") or 0) if godz and w.get("saturday_bonus_enabled") else 0.0,
        "dodatekNd": float(w.get("sunday_bonus_per_hour") or 0) if godz and w.get("sunday_bonus_enabled") else 0.0,
    }


def _ile(d: Dict, podstawa: str) -> float:
    if podstawa == "daily":
        return 1.0 if d.get("present") else 0.0
    return float((d.get("hours") if podstawa == "hours" else d.get("kgTotal")) or 0)


def _dzien(d: Dict, podstawa: str) -> Dict[str, Any]:
    return {
        "data": d["workDate"], "ile": _ile(d, podstawa), "status": d.get("status") or "work",
        "zmiany": [f"{z['timeFrom']}–{z['timeTo'] or '…'}" for z in d.get("shifts", []) if z["timeFrom"]],
        "otwarty": bool(d.get("open")), "rozliczony": bool(d.get("settled")),
        "zwazone": d.get("kgMeasured"), "korekta": d.get("kgAdjustment"),
    }


def _policz(st: Dict, per_dzien: Dict[str, float], potracenia: List[Dict]) -> Dict[str, float]:
    """Ten sam wzór co create_settlement — inaczej ekran i pasek różniłyby się o grosze."""
    ile = round(sum(per_dzien.values()), 3 if st["podstawa"] == "kg" else 2)
    sob = round(sum(v for k, v in per_dzien.items() if date.fromisoformat(k).weekday() == 5), 2)
    nd = round(sum(v for k, v in per_dzien.items() if date.fromisoformat(k).weekday() == 6), 2)
    brutto = round(ile * st["stawka"] + nd * st["dodatekNd"] + sob * st["dodatekSob"], 2)
    potr = round(sum(-p["amount"] if p.get("kind") == "credit" else p["amount"] for p in potracenia), 2)
    return {"ile": ile, "brutto": brutto, "potracenia": potr, "netto": round(brutto - potr, 2)}


def _rozliczenie(r: Dict) -> Dict[str, Any]:
    b = r.get("basis") or "kg"
    return {
        "id": r["id"], "od": str(r["date_from"]), "do": str(r["date_to"]), "podstawa": b,
        "ile": float(r[{"kg": "kg_total", "hours": "hours_total", "daily": "days_total"}[b]] or 0),
        "brutto": float(r["gross_amount"] or 0), "potracenia": float(r["deductions_total"] or 0),
        "netto": float(r["net_amount"] or 0), "kiedy": r["created_at"].isoformat() if r.get("created_at") else None,
        "dni": len(r.get("work_dates_detail") or []),
    }


def tydzien(od: str, do: str) -> Dict[str, Any]:
    """Wszyscy z hali: dni okresu, zaległe dni i potrącenia, gotowe rozliczenia okresu."""
    a, b = _zakres(od, do)
    od, do = a.isoformat(), b.isoformat()
    wstecz = (a - timedelta(days=WSTECZ_DNI)).isoformat()
    rozliczenia: Dict[str, List[Dict]] = {}
    # Rozliczenie należy do okresu, w którym się KOŃCZY — dołączone zaległe dni zaczynają je wcześniej.
    for r in query_all("SELECT * FROM payroll_settlements WHERE date_to BETWEEN %s AND %s ORDER BY created_at", (od, do)):
        rozliczenia.setdefault(r["worker_id"], []).append(_rozliczenie(r))
    potracenia: Dict[str, List[Dict]] = {}
    for r in query_all("SELECT * FROM worker_deductions WHERE status='pending' ORDER BY deduction_date, created_at"):
        potracenia.setdefault(r["worker_id"], []).append(w_svc._deduction_out(r))

    osoby = []
    for w in w_svc.list_workers(include_inactive=True):
        if not (w.get("role") or "").startswith("WORKER"):
            continue
        st = _stawki(w)
        dni = [_dzien(d, st["podstawa"]) for d in w_svc.get_worker_days(w["id"], wstecz, do)]
        w_okresie = [d for d in dni if d["data"] >= od]
        zalegle = [d for d in dni if d["data"] < od and not d["rozliczony"] and (d["ile"] > 0 or d["otwarty"])]
        potr = potracenia.get(w["id"], [])
        gotowe = rozliczenia.get(w["id"], [])
        # Ktoś przeszedł z rozbioru na godziny: kilogramy zostały, a podstawa jest już inna.
        inny_akord = (w_svc.pending_kg_days(w["id"], wstecz, do) if "GENERAL" in (w["role"] or "") else {"days": 0, "kg": 0})
        if not w["active"] and not (w_okresie or zalegle or potr or gotowe):
            continue
        osoby.append({
            "id": w["id"], "nazwa": w["name"], "rola": w["role"], "aktywny": bool(w["active"]),
            "miesiecznie": w.get("pay_period") == "monthly", **st,
            "dni": w_okresie, "zalegle": zalegle, "rozliczenia": gotowe,
            "potracenia": [p for p in potr if od <= p["deductionDate"] <= do],
            "zaleglePotracenia": [p for p in potr if p["deductionDate"] < od],
            "innyAkord": {"dni": inny_akord["days"], "kg": inny_akord["kg"]},
        })
    return {"od": od, "do": do, "osoby": osoby}


def _rozlicz_osobe(p, od: str, do: str) -> Dict[str, Any]:
    w = query_one("SELECT * FROM workers WHERE id=%s", (p.worker_id,))
    if not w:
        raise HTTPException(404, "Pracownik nie istnieje")
    st = _stawki(w)
    wybrane = sorted({_data(d).isoformat() for d in p.dni})
    if not wybrane:
        raise HTTPException(400, "Zaznacz przynajmniej jeden dzień")
    if wybrane[-1] > do:
        raise HTTPException(400, f"Dzień {wybrane[-1]} jest po końcu okresu")
    zapisane = {d["data"]: d for d in (_dzien(x, st["podstawa"]) for x in
                w_svc.get_worker_days(p.worker_id, wybrane[0], wybrane[-1]))}
    per_dzien: Dict[str, float] = {}
    for d in wybrane:
        z = zapisane.get(d)
        if z and z["rozliczony"]:
            raise HTTPException(409, f"Dzień {d} jest już rozliczony")
        if z and z["otwarty"]:
            raise HTTPException(409, f"Dzień {d} nie ma godziny końca")
        if not z or z["ile"] <= 0:
            raise HTTPException(409, f"W dniu {d} nie ma już pracy do zapłacenia")
        per_dzien[d] = z["ile"]
    czeka = {x["id"]: x for x in w_svc.list_worker_deductions(p.worker_id)}
    ids = list(dict.fromkeys(p.potracenia))
    if any(i not in czeka for i in ids):
        raise HTTPException(409, "Któreś potrącenie zostało już rozliczone albo usunięte")
    wynik = _policz(st, per_dzien, [czeka[i] for i in ids])
    if abs(wynik["netto"] - p.netto) > 0.005:
        kwota = f"{wynik['netto']:.2f}".replace(".", ",")
        raise HTTPException(409, f"Dane zmieniły się od wyświetlenia. Teraz wychodzi {kwota} zł")
    if wynik["netto"] < 0:
        raise HTTPException(400, "Potrącenia są większe niż zarobek. Odznacz część potrąceń")
    kg, godz = st["podstawa"] == "kg", st["podstawa"] == "hours"
    dniowka = st["podstawa"] == "daily"
    s = w_svc.create_settlement(CreateSettlementDto(
        worker_id=p.worker_id, date_from=min(od, wybrane[0]), date_to=do, work_dates=wybrane,
        kg_per_date=per_dzien if kg else {}, hours_per_date=per_dzien if godz else {},
        days_per_date=per_dzien if dniowka else {},
        rate_per_kg=st["stawka"] if kg else 0, rate_per_hour=st["stawka"] if godz else 0,
        rate_per_day=st["stawka"] if dniowka else 0,
        deduction_ids=ids, zalegle_potracenia=True))
    return {"id": s["id"], "workerId": p.worker_id, "nazwa": w["name"], "netto": float(s["net_amount"])}


def rozlicz(dto: RozliczDto) -> Dict[str, Any]:
    """Każda osoba w osobnej transakcji: jedna odmowa nie blokuje wypłaty reszcie."""
    a, b = _zakres(dto.od, dto.do)
    if not dto.osoby:
        raise HTTPException(400, "Nie wybrano nikogo do rozliczenia")
    gotowe, bledy = [], []
    for p in dto.osoby:
        try:
            gotowe.append(_rozlicz_osobe(p, a.isoformat(), b.isoformat()))
        except HTTPException as e:
            bledy.append({"workerId": p.worker_id, "blad": str(e.detail)})
    logger.info("payroll.tydzien.rozliczony", extra={"rozliczone": len(gotowe), "bledy": len(bledy)})
    return {"rozliczone": gotowe, "bledy": bledy, "razem": round(sum(g["netto"] for g in gotowe), 2)}


def paski(ids: List[str]) -> List[Dict]:
    """Rozliczenia do wydruku, w podanej kolejności."""
    if not ids or len(ids) > 200:
        raise HTTPException(400, "Wybierz paski do wydruku")
    return [w_svc.get_settlement(i) for i in dict.fromkeys(ids)]


def historia(worker_id: str, ile: int = 12) -> List[Dict]:
    return [_rozliczenie(r) for r in query_all(
        "SELECT * FROM payroll_settlements WHERE worker_id=%s ORDER BY date_to DESC, created_at DESC LIMIT %s", (worker_id, ile))]
