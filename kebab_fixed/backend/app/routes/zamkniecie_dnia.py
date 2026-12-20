"""Zamknięcie dnia (PROTRIMA → Produkcja → Zamknięcie dnia)."""
from datetime import date
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from app.services import zamkniecie_dnia_service as svc

router = APIRouter(prefix="/api/zamkniecie-dnia", tags=["zamkniecie-dnia"])


def _kto(request: Request) -> str:
    s = getattr(request.state, "subject", None)
    if isinstance(s, dict):
        return str(s.get("name") or s.get("login") or s.get("sub") or "biuro")
    return str(s or "biuro")


def _dzien(v: Optional[str]) -> date:
    if not v:
        return svc.ostatni_dzien_ze_skanem(svc.dzis())
    try:
        return date.fromisoformat(v)
    except ValueError:
        raise HTTPException(400, "Zła data dnia (RRRR-MM-DD)")


class Dzien(BaseModel):
    dzien: str


class Reszta(BaseModel):
    dzien: str
    seasonedId: str
    skonczona: bool = False
    kg: Optional[float] = None


@router.get("")
def przeglad(dzien: Optional[str] = None):
    return svc.przeglad_dnia(_dzien(dzien))


@router.post("/przyprawione")
def zapisz_reszte(body: Reszta, request: Request):
    return svc.zapisz_reszte(_dzien(body.dzien), body.seasonedId, body.skonczona, body.kg, _kto(request))


@router.post("/zamknij")
def zamknij(body: Dzien, request: Request):
    return svc.zamknij_dzien(_dzien(body.dzien), _kto(request))


@router.post("/plany/przenies-wszystkie")
def przenies_wszystkie(body: Dzien):
    return svc.przenies_wszystkie_plany(_dzien(body.dzien))
