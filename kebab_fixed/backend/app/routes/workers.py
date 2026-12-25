"""Worker and payroll endpoints."""
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

from app.models.work_hours import WorkHoursDto
from app.models.workers import (
    BulkSettleDto,
    WorkerCreate,
    WorkerDeductionDto,
    WorkerUpdate,
    CreateSettlementDto,
    KgAdjustmentDto,
)
from app.auth.audit import _subject_label
from app.config import settings
from app.models.wyplaty import DniPracyDto, RozliczDto
from app.services import work_hours_service as hours_svc
from app.services import wyplaty_service as wyplaty
from app.services.pdf_render import render_url_to_pdf
from app.services import workers_service as svc

router = APIRouter(tags=["workers"])


# --- Workers ---

# Warunki pracy i stawki: listę pracowników czytają też panele hali, a tam to nikomu niepotrzebne.
_TYLKO_BIURO = ("contract_type", "employer_cost_amount", "pay_mode", "pay_period")


def widok_dla(subject, wiersze):
    """Operator hali dostaje listę bez stawek i warunków umowy; biuro i wydruk — całą."""
    if not subject or subject.get("kind") == "office":
        return wiersze
    return [{k: v for k, v in w.items()
             if k not in _TYLKO_BIURO and "rate_per" not in k and "bonus" not in k} for w in wiersze]


@router.get("/api/workers")
def list_workers(request: Request, include_inactive: int = Query(0, alias="includeInactive")):
    return widok_dla(getattr(request.state, "subject", None),
                     svc.list_workers(include_inactive=bool(include_inactive)))


@router.post("/api/workers")
def create_worker(dto: WorkerCreate):
    return svc.create_worker(dto)


@router.put("/api/workers/{worker_id}")
def update_worker(worker_id: str, dto: WorkerUpdate):
    return svc.update_worker(worker_id, dto)


# --- Payroll ---

@router.get("/api/payroll/worker-days")
def get_worker_days(
    worker_id: str = Query(..., alias="workerId"),
    date_from: str = Query("", alias="dateFrom"),
    date_to: str = Query("", alias="dateTo"),
):
    return svc.get_worker_days(worker_id, date_from, date_to)


@router.get("/api/payroll/kg-adjustments")
def list_kg_adjustments(
    worker_id: str = Query(..., alias="workerId"),
    date_from: str = Query("", alias="dateFrom"),
    date_to: str = Query("", alias="dateTo"),
):
    return svc.list_kg_adjustments(worker_id, date_from, date_to)


@router.post("/api/payroll/kg-adjustments")
def create_kg_adjustment(dto: KgAdjustmentDto):
    return svc.create_kg_adjustment(dto)


@router.post("/api/payroll/settlements")
def create_settlement(dto: CreateSettlementDto):
    return svc.create_settlement(dto)


@router.get("/api/payroll/settlements")
def list_settlements(worker_id: str = Query("", alias="workerId")):
    return svc.list_settlements(worker_id or None)


@router.get("/api/payroll/settlements/{sid}")
def get_settlement(sid: str):
    return svc.get_settlement(sid)


@router.post("/api/payroll/settlements/bulk")
def bulk_settle(dto: BulkSettleDto):
    """Rozlicz całą grupę. dry_run=true zwraca sam plan (bez zapisu)."""
    return svc.bulk_settle(
        role=dto.role,
        date_from=dto.date_from,
        date_to=dto.date_to,
        dry_run=dto.dry_run,
        skip_worker_ids=dto.skip_worker_ids,
    )


@router.delete("/api/payroll/settlements/{sid}")
def undo_settlement(sid: str):
    """Cofnij rozliczenie: dni wracają do rozliczenia, potrącenia do kolejki."""
    return svc.undo_settlement(sid)


# --- Potrącenia oczekujące ---

@router.get("/api/payroll/deductions")
def list_deductions(
    worker_id: str = Query(..., alias="workerId"),
    status: str = Query("pending"),
):
    return svc.list_worker_deductions(worker_id, status)


@router.post("/api/payroll/deductions")
def create_deduction(dto: WorkerDeductionDto):
    return svc.create_worker_deduction(dto)


@router.delete("/api/payroll/deductions/{deduction_id}")
def cancel_deduction(deduction_id: str):
    return svc.cancel_worker_deduction(deduction_id)


@router.get("/api/payroll/match-worker")
def match_worker(name: str = Query(""), nip: str = Query("")):
    return svc.match_worker_by_name(name, nip)


# --- Godziny pracowników ogólnych ---

@router.get("/api/payroll/hours")
def list_hours(
    date_from: str = Query("", alias="dateFrom"),
    date_to: str = Query("", alias="dateTo"),
):
    return hours_svc.list_hours(date_from, date_to)


@router.put("/api/payroll/hours")
def upsert_hours(dto: WorkHoursDto):
    return hours_svc.upsert_hours(dto)


@router.delete("/api/payroll/hours")
def delete_hours(
    worker_id: str = Query(..., alias="workerId"),
    work_date: str = Query(..., alias="workDate"),
    seq: int = Query(0),
):
    """seq=0 czyści cały dzień; podany numer kasuje jedną zmianę."""
    return hours_svc.delete_hours(worker_id, work_date, seq or None)


@router.get("/api/payroll/pending-kg-days")
def pending_kg_days(
    worker_id: str = Query(..., alias="workerId"),
    date_from: str = Query("", alias="dateFrom"),
    date_to: str = Query("", alias="dateTo"),
):
    return svc.pending_kg_days(worker_id, date_from, date_to)


# --- Wypłaty i godziny w PROTRIMA (24.12.2026) ---

@router.get("/api/payroll/tydzien")
def tydzien(od: str, do: str):
    return wyplaty.tydzien(od, do)


@router.post("/api/payroll/rozlicz")
def rozlicz(dto: RozliczDto):
    return wyplaty.rozlicz(dto)


@router.get("/api/payroll/historia/{worker_id}")
def historia_wyplat(worker_id: str):
    return wyplaty.historia(worker_id)


@router.get("/api/payroll/paski")
def paski(ids: str):
    return wyplaty.paski([i for i in ids.split(",") if i])


@router.get("/api/payroll/paski/pdf")
def paski_pdf(ids: str):
    lista = wyplaty.paski([i for i in ids.split(",") if i])     # 404, zanim ruszy Chrome
    try:
        dane = render_url_to_pdf(f"{settings.self_base_url}/office/wyplaty/druk?pdf=1&ids={','.join(p['id'] for p in lista)}")
    except RuntimeError as exc:
        raise HTTPException(500, str(exc))
    return Response(content=dane, media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="PASKI_{max(p["date_to"] for p in lista)}.pdf"'})


@router.put("/api/payroll/hours/dni")
def zapisz_dni(dto: DniPracyDto, request: Request):
    return hours_svc.zapisz_dni(dto.dni, _subject_label(getattr(request.state, "subject", None)) or "")


@router.get("/api/payroll/hours/bez-konca")
def bez_konca(przed: str):
    return hours_svc.bez_konca(przed)
