"""Inwentaryzacja — spis z natury (PROTRIMA → Inwentaryzacja)."""
from typing import Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.services import inwentaryzacja_service as svc

router = APIRouter(prefix="/api/inwentaryzacja", tags=["inwentaryzacja"])


def _kto(request: Request) -> str:
    s = getattr(request.state, "subject", None)
    if isinstance(s, dict):
        return str(s.get("name") or s.get("login") or s.get("sub") or "biuro")
    return str(s or "biuro")


class NowySpis(BaseModel):
    dataSpisu: str
    liczacy: str = ""


class Wpis(BaseModel):
    policzono: Optional[float] = None
    uwagi: Optional[str] = None


class Dopisanie(BaseModel):
    sekcja: str
    nazwa: str
    ilosc: float
    jednostka: str = "kg"
    ref: dict = {}


@router.get("")
def lista():
    return svc.lista_spisow()


@router.post("")
def utworz(body: NowySpis):
    return svc.utworz_spis(body.dataSpisu, body.liczacy)


@router.get("/{spis_id}")
def pobierz(spis_id: str):
    return svc.pobierz_spis(spis_id)


@router.put("/{spis_id}/wiersze/{wiersz_id}")
def wpisz(spis_id: str, wiersz_id: str, body: Wpis):
    return svc.wpisz(spis_id, wiersz_id, body.policzono, body.uwagi)


@router.post("/{spis_id}/wiersze")
def dopisz(spis_id: str, body: Dopisanie):
    return svc.dopisz(spis_id, body.sekcja, body.nazwa, body.ilosc, body.jednostka, body.ref)


@router.post("/{spis_id}/sekcje/{sekcja}/zero")
def zero(spis_id: str, sekcja: str):
    return {"ustawiono": svc.reszta_zero(spis_id, sekcja)}


@router.get("/{spis_id}/roznice")
def roznice(spis_id: str):
    return svc.roznice(spis_id)


@router.post("/{spis_id}/zatwierdz")
def zatwierdz(spis_id: str, request: Request):
    return svc.zatwierdz(spis_id, _kto(request))
