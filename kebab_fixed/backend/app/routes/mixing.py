"""Mixing orders endpoints."""
from typing import List

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from app.models.mixing import FinishMixingSessionDto, MixingOrderCreate
from app.services import mixing_plan_service as plan_svc
from app.services import mixing_service as svc
from app.utils.auth import require_admin

router = APIRouter(prefix="/api/mixing-orders", tags=["mixing-orders"])


@router.get("")
def list_mixing_orders(status: str = Query("")):
    return svc.list_mixing_orders(status or None)


class ZatwierdzSzkic(BaseModel):
    meatLots: List[dict] = []


@router.get("/szkice")
def list_szkice(date: str = Query(...)):
    """Szkice z planowania (status draft) — niewidoczne dla hali."""
    return svc.list_szkice(date)


@router.post("/{order_id}/zatwierdz")
def zatwierdz_szkic(order_id: str, dto: ZatwierdzSzkic):
    return svc.zatwierdz_szkic(order_id, dto.meatLots)


@router.delete("/{order_id}/szkic")
def usun_szkic(order_id: str):
    return svc.usun_szkic(order_id)


# IMPORTANT: /day-plan przed /{order_id}
@router.get("/day-plan")
def get_day_plan(date: str = Query("")):
    """Kolejka masowania (1→n) dla danego dnia (domyślnie dziś) + rev do
    wykrywania zmian planu."""
    return svc.get_day_plan(date or None)


@router.put("/day-plan")
def save_day_plan(body: dict):
    """Upsert planu dla danego dnia (domyślnie dziś): edycja/kolejność/
    anulowanie pozycji w kolejce."""
    return svc.save_day_plan(body.get("items") or [], body.get("date") or None)


@router.get("/demand")
def mixing_demand(date: str = Query("")):
    """Potrzeby masowania z otwartych zamówień, per receptura (PROTRIMA)."""
    return plan_svc.mixing_demand(date or None)


@router.get("/stale")
def stale_orders():
    """Niewykonane zlecenia z minionych dni — trzymają rezerwacje mięsa."""
    return plan_svc.stale_orders()


@router.get("/{order_id}")
def get_mixing_order(order_id: str):
    return svc.get_mixing_order(order_id)


@router.post("")
def create_mixing_order(dto: MixingOrderCreate):
    return svc.create_mixing_order(dto)


@router.patch("/{order_id}/confirm")
def confirm_mixing_order(order_id: str):
    return svc.confirm_mixing_order(order_id)


@router.patch("/{order_id}/start")
def start_mixing_order(order_id: str, body: dict):
    return svc.start_mixing_order(order_id, body)


@router.patch("/{order_id}/meat-lots")
def replace_meat_lots(order_id: str, body: dict):
    lots = body.get("meat_lots") or body.get("meatLots") or []
    return svc.replace_order_meat_lots(order_id, lots)


@router.patch("/{order_id}/allocate")
def allocate_to_machine(order_id: str, body: dict):
    return svc.allocate_to_machine(order_id, body)


@router.patch("/{order_id}/confirm-step")
def confirm_mixing_step(order_id: str, body: dict):
    return svc.confirm_mixing_step(order_id, body)


@router.patch("/{order_id}/finish-session")
def finish_mixing_session(order_id: str, dto: FinishMixingSessionDto):
    return svc.finish_mixing_session(order_id, dto)


@router.patch("/{order_id}/auto-approve")
def auto_approve_mixing(order_id: str):
    return svc.auto_approve_mixing(order_id)


@router.patch("/{order_id}/cancel")
def cancel_mixing_order(order_id: str):
    return svc.cancel_mixing_order(order_id)


@router.patch("/{order_id}/move")
def move_mixing_order(order_id: str, body: dict):
    """Przenieś niewykonane zlecenie (z rezerwacjami mięsa) na inny dzień."""
    return plan_svc.move_order(order_id, str(body.get("date") or ""))


@router.patch("/{order_id}/undo-confirm")
def undo_mixing_confirmation(order_id: str):
    return svc.undo_mixing_confirmation(order_id)


@router.post("/cleanup-stale", dependencies=[Depends(require_admin)])
def cleanup_stale():
    """Zamknij in_progress zlecenia bez aktywnej blokady maszyny.

    Do uruchamiania z systemd-timera (np. co 5 minut) albo ręcznie z biura.
    """
    return svc.cleanup_stale_in_progress()
