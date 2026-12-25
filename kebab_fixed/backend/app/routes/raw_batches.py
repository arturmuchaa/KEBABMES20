"""Raw batches (przyjęcie surowca: ćwiartka, filet, indyk…) endpoints."""
from fastapi import APIRouter, Query

from app.db import query_all
from app.models.raw_batches import RawBatchAdjust, RawBatchCreate, RawBatchUpdate
from app.services import raw_batches_service as svc

router = APIRouter(prefix="/api/raw-batches", tags=["raw-batches"])


# IMPORTANT: /next-number and /all MUST be before /{id} routes
@router.get("/next-number")
def next_batch_number(is_service: bool = Query(False, alias="isService"), date: str = Query("")):
    """Podpowiedź numeru. isService=1 → seria usługowa (48U, 49U…). `date` = dzień dostawy:
    od 2027 numery liczą się od 1 w każdym roku."""
    return svc.next_batch_number(is_service=is_service, dzien=date[:10] or None)


@router.get("/material-types")
def list_material_types():
    """Słownik rodzajów surowca (ćwiartka/filet/indyk; kategorie drob/czerwone)."""
    return query_all(
        "SELECT * FROM raw_material_types WHERE active ORDER BY requires_deboning DESC, name"
    )


@router.get("/all")
def list_all_batches():
    return svc.list_all_batches()


@router.get("")
def list_batches(
    active_only: bool = Query(True, alias="activeOnly"),
    limit: int = Query(200),
):
    return svc.list_batches(active_only=active_only, limit=limit)


@router.post("")
def create_batch(dto: RawBatchCreate):
    return svc.create_batch(dto)


@router.get("/{batch_id}/history")
def batch_history(batch_id: str):
    return svc.batch_history(batch_id)


@router.patch("/{batch_id}/cancel")
def cancel_batch(batch_id: str):
    return svc.cancel_batch(batch_id)


@router.post("/{batch_id}/adjust")
def adjust_batch_stock(batch_id: str, dto: RawBatchAdjust):
    """Korekta stanu po przeliczeniu fizycznym — działa też w trakcie rozbioru."""
    return svc.adjust_batch_stock(batch_id, dto)


@router.put("/{batch_id}")
def update_batch(batch_id: str, dto: RawBatchUpdate):
    return svc.update_batch(batch_id, dto)
