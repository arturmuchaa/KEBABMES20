"""Karty realizacji produkcji PK (oPRP 2.5.1) — API dla PROTRIMA."""
from datetime import date, timedelta
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Request

from app.auth.audit import _subject_label
from app.models.karta_pk import OtwarcieDto, PoprawkaDto, SzkicDto, ZatwierdzDto
from app.services.karta_pk import bilans, budowa, dostawy, zatwierdzanie

router = APIRouter(prefix="/api/production-cards", tags=["production-cards"])


def _kto(request: Request) -> str:
    kto = _subject_label(getattr(request.state, "subject", None))
    if not kto:
        raise HTTPException(401, "Zaloguj się")
    return kto


def _d(v: Optional[str], domyslna: date) -> date:
    if not v:
        return domyslna
    try:
        return date.fromisoformat(v[:10])
    except ValueError:
        raise HTTPException(422, f"Zła data: {v}")


@router.get("/days")
def days(od: Optional[str] = Query(None, alias="from"), do: Optional[str] = Query(None, alias="to")):
    dzis = date.today()
    return budowa.dni_z_produkcja(_d(od, dzis - timedelta(days=30)), _d(do, dzis))


@router.get("/lots")
def lots(kind: str, item_ref: str, dzien: str = Query(..., alias="date"), card_id: Optional[str] = None):
    if kind not in dostawy.LOT_KIND:
        raise HTTPException(422, "kind: przyprawa albo opakowanie")
    return dostawy.lista_dostaw(kind, item_ref, _d(dzien, date.today()), card_id)


@router.get("/lot-balance")
def lot_balance(kind: Optional[str] = None):
    return bilans.bilans_dostaw(kind)


@router.get("/opening")
def opening():
    return bilans.stan_otwarcia()


@router.put("/opening")
def save_opening(dto: OtwarcieDto, request: Request):
    return bilans.zapisz_stan_otwarcia(_d(dto.start, date.today()), [d.model_dump() for d in dto.dostawy], _kto(request))


@router.get("/{dzien}/{recipe_id}")
def card(dzien: str, recipe_id: str):
    return budowa.zbuduj_karte(_d(dzien, date.today()), recipe_id)


@router.put("/{card_id}")
def save_draft(card_id: str, dto: SzkicDto, request: Request):
    return zatwierdzanie.zapisz_szkic(card_id, dto, _kto(request))


@router.post("/{card_id}/confirm")
def confirm(card_id: str, request: Request, dto: Optional[ZatwierdzDto] = None):
    return zatwierdzanie.zatwierdz(card_id, _kto(request), (dto.uwagi if dto else None))


@router.post("/{card_id}/reopen")
def reopen(card_id: str, dto: PoprawkaDto, request: Request):
    return zatwierdzanie.popraw(card_id, dto, _kto(request))
