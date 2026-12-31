"""Planowanie produkcji i masowania na kilka dni."""
from datetime import date
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from app.services import do_przodu_service, planowanie_service as svc

router = APIRouter(prefix="/api/planowanie", tags=["planowanie"])


def _data(v: str) -> Optional[date]:
    if not v:
        return None
    try:
        return date.fromisoformat(v)
    except ValueError:
        raise HTTPException(422, 'Data w formacie RRRR-MM-DD.')


class DzienKalendarza(BaseModel):
    dzien: date
    dzial: str
    pracuje: Optional[bool] = None
    produkcjaKg: Optional[float] = None


class Ustawienia(BaseModel):
    celKg: float
    maxKg: float


class PozycjaDoPrzodu(BaseModel):
    clientId: str
    recipeId: str
    productTypeId: str = ''
    packagingId: str = ''
    kgPerUnit: float
    qty: int


class DoPrzodu(BaseModel):
    pozycje: List[PozycjaDoPrzodu]


@router.get("/do-przodu")
def do_przodu():
    return do_przodu_service.propozycje()


@router.post("/do-przodu")
def dodaj_do_przodu(dto: DoPrzodu):
    return do_przodu_service.dodaj([p.model_dump() for p in dto.pozycje])


@router.get("")
def widok(od: str = Query(""), dni: int = Query(5)):
    return svc.widok(_data(od), dni)


@router.get("/kalendarz")
def kalendarz(miesiac: str = Query(...)):
    return svc.kalendarz_miesiaca(miesiac)


@router.put("/kalendarz")
def zapisz_dzien(dto: DzienKalendarza):
    svc.zapisz_dzien(dto.dzien, dto.dzial, dto.pracuje, dto.produkcjaKg)
    return svc.kalendarz_miesiaca(dto.dzien.strftime('%Y-%m'))


@router.put("/ustawienia")
def zapisz_ustawienia(dto: Ustawienia):
    return svc.zapisz_ustawienia(dto.celKg, dto.maxKg)


class Szkic(BaseModel):
    dzien: date


@router.post("/szkic")
def utworz_szkic(dto: Szkic):
    return svc.utworz_szkic(dto.dzien)


@router.get("/wskazniki")
def wskazniki():
    return svc.wskazniki()
