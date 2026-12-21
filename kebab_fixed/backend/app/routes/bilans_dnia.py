"""Bilans dnia — tylko odczyt (spec 2026-12-21-bilans-dnia)."""
from datetime import date
from typing import Optional

from fastapi import APIRouter, HTTPException

from app.services import bilans_dnia_service as svc
from app.services.zamkniecie_dnia_service import dzis

router = APIRouter(prefix="/api/bilans-dnia", tags=["bilans-dnia"])


def _dzien(v: Optional[str]) -> date:
    if not v:
        return dzis()
    try:
        return date.fromisoformat(v)
    except ValueError:
        raise HTTPException(400, "Zła data (oczekiwano RRRR-MM-DD)")


@router.get("")
def pobierz(dzien: Optional[str] = None):
    return svc.bilans_dnia(_dzien(dzien))
