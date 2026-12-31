"""Client orders endpoints."""
from fastapi import APIRouter, HTTPException, Query, Request

from app.auth.audit import _subject_label
from app.models.orders import (
    ClientOrderCreate,
    PalletsRequest,
    PrzelozWyjazd,
    RequirementsPreviewRequest,
    ZmniejszOBraki,
)
from app.services import orders_service as svc
from app.services import material_requirements_service as mrs
from app.services import pallets_service
from app.services import stock_carton_link_service
from app.services import stock_carton_match_service
from app.services import stock_cartons_service
from app.services import wyjazd_akcje

router = APIRouter(prefix="/api/client-orders", tags=["client-orders"])


@router.get("")
def list_orders(status: str = Query(""), planning: bool = False):
    orders = svc.list_orders(status or None)
    if planning:
        from app.services.order_planning_service import enrich_orders
        return enrich_orders(orders)
    return orders


# ── Zapotrzebowanie na surowiec ───────────────────────────────────
# Trasy statyczne MUSZĄ być przed dynamicznymi /{order_id}, inaczej
# "material-requirements"/"preview-requirements" złapie się jako order_id.
@router.get("/material-requirements/summary")
def material_requirements_summary():
    return mrs.requirements_summary()


@router.post("/preview-requirements")
def preview_requirements(body: RequirementsPreviewRequest):
    return mrs.preview_requirements([i.model_dump() for i in body.items])


@router.get("/{order_id}/material-requirements")
def order_material_requirements(order_id: str, basis: str = Query("total")):
    return mrs.requirements_for_order(order_id, basis)


@router.get("/{order_id}")
def get_order(order_id: str):
    return svc.get_order(order_id)


@router.post("")
def create_order(dto: ClientOrderCreate):
    return svc.create_order(dto)


@router.patch("/{order_id}/status")
def update_order_status(order_id: str, body: dict):
    return svc.update_order_status(order_id, body["status"])


@router.patch("/{order_id}/priorytet")
def ustaw_priorytet(order_id: str, body: dict):
    try:
        wartosc = int(body.get("priorytet"))
    except (TypeError, ValueError):
        raise HTTPException(400, "Priorytet: 0, 1 albo 2")
    return svc.ustaw_priorytet(order_id, wartosc)


@router.get("/{order_id}/braki")
def braki(order_id: str):
    """Czego brakuje przed wyjazdem i na kiedy zdąży — okno „Co zrobić?” w planerze."""
    return wyjazd_akcje.braki(order_id)


@router.post("/{order_id}/zmniejsz-o-braki")
def zmniejsz_o_braki(order_id: str, body: ZmniejszOBraki):
    return wyjazd_akcje.zmniejsz(order_id, body.linie)


@router.patch("/{order_id}/wyjazd")
def przeloz_wyjazd(order_id: str, body: PrzelozWyjazd):
    return wyjazd_akcje.przeloz(order_id, body.data)


@router.post("/{order_id}/cofnij-realizacje")
def cofnij_realizacje(order_id: str):
    """Zrealizowane → potwierdzone, gdy nie trzyma go żaden aktywny WZ/WM."""
    return svc.cofnij_realizacje(order_id)


@router.delete("/{order_id}")
def delete_order(order_id: str):
    return svc.delete_order(order_id)


@router.put("/{order_id}")
def update_order(order_id: str, dto: ClientOrderCreate):
    return svc.update_order(order_id, dto)


@router.get("/{order_id}/documents")
def order_documents(order_id: str):
    """Wszystkie dokumenty zamówienia (WM/WZ, HDI, CMR) — zakładka Dokumenty."""
    return svc.order_documents(order_id)


@router.get("/{order_id}/production-progress")
def production_progress(order_id: str):
    return svc.production_progress(order_id)


@router.get("/{order_id}/quantity-chain")
def quantity_chain(order_id: str):
    """Raport rozjazdu: łańcuch ilości zamówiono→…→dokument per pozycja."""
    return svc.quantity_chain(order_id)


# ── Palety wydania ────────────────────────────────────────────────
@router.get("/{order_id}/pallets")
def list_pallets(order_id: str):
    return pallets_service.list_pallets(order_id)


@router.put("/{order_id}/pallets")
def save_pallets(order_id: str, body: PalletsRequest):
    return pallets_service.save_pallets(order_id, body.pallets)


@router.get("/{order_id}/loading-status")
def loading_status(order_id: str):
    return pallets_service.loading_status(order_id)


@router.post("/{order_id}/pallets/{pallet_no}/reset")
def reset_pallet(order_id: str, pallet_no: int):
    return pallets_service.reset_pallet(order_id, pallet_no)


@router.post("/{order_id}/przepnij-sztuki")
def przepnij_sztuki(order_id: str):
    """Przepnij nieruszone sztuki z zamówień jadących PÓŹNIEJ na to zamówienie."""
    return svc.przepnij_sztuki(order_id)


@router.get("/{order_id}/stock-carton-suggestions")
def stock_carton_suggestions(order_id: str):
    """Kartony magazynowe DOSTĘPNE do przypisania (dawny kształt odpowiedzi)."""
    return stock_carton_match_service.suggestions_for_order(order_id)


@router.get("/{order_id}/stock-carton-options")
def stock_carton_options(order_id: str):
    """Przegląd: kartony dostępne, już przypisane i niedostępne (z powodem)."""
    return stock_carton_link_service.options_for_order(order_id)


def _carton_id(body: dict) -> str:
    """Id kartonu z body (`carton_id` albo `cartonId`)."""
    return (body or {}).get("carton_id") or (body or {}).get("cartonId") or ""


@router.post("/{order_id}/assign-stock-carton")
def assign_stock_carton(order_id: str, body: dict, request: Request):
    """Przypisz CAŁY spakowany karton magazynowy do zamówienia (biuro zatwierdza)."""
    return stock_cartons_service.assign_carton_to_order(
        _carton_id(body), order_id, _subject_label(getattr(request.state, "subject", None)) or "")


@router.post("/{order_id}/detach-stock-carton")
def detach_stock_carton(order_id: str, body: dict, request: Request):
    """Odłącz omyłkowo przypisany karton (przed autem/wydaniem/dokumentem)."""
    return stock_carton_link_service.detach(
        _carton_id(body), order_id, _subject_label(getattr(request.state, "subject", None)) or "")
