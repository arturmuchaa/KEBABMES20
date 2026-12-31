"""Inne towary: kartoteka, prosty magazyn i wybór faktura/WZ (24.12.2026). Tylko biuro."""
from datetime import date
from typing import Any, Dict, Optional, Union

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.routes.biuro import _operator
from app.services import towary_service as svc

router = APIRouter(prefix="/api/towary", tags=["towary"])
Liczba = Optional[Union[float, str]]


class Towar(BaseModel):
    nazwa: str
    jednostka: str
    kg_szt: Liczba = None
    cena_pln: Liczba = None
    cena_eur: Liczba = None
    symbol: str = ""
    nazwa_faktury: str = ""
    aktywny: bool = True
    cena_zakupu: Liczba = None
    vat: Optional[int] = None
    #: Klient albo grupa, której towar przechowujemy; '' = nasz, None = starszy program (bez zmian).
    wlasciciel: Optional[str] = None


class Przyjecie(BaseModel):
    ilosc: Liczba
    data: Optional[date] = None
    dostawca: str = ""
    dokument: str = ""
    cena_zakupu: Liczba = None


class Spis(BaseModel):
    policzone: Liczba
    uwagi: str = ""


class Cena(BaseModel):
    order_id: str
    towar_id: str
    cena: Liczba


class Strony(BaseModel):
    order_id: str
    loading_id: str
    strony: Dict[str, str]


@router.get("")
def lista() -> Any:
    return svc.lista()


@router.post("")
def dodaj(dto: Towar):
    return svc.zapisz(dto.model_dump())


@router.put("/{towar_id}")
def zmien(towar_id: str, dto: Towar):
    return svc.zapisz(dto.model_dump(), towar_id)


@router.get("/{towar_id}/historia")
def historia(towar_id: str):
    return svc.historia(towar_id)


@router.post("/{towar_id}/przyjecie")
def przyjecie(towar_id: str, dto: Przyjecie, request: Request):
    return svc.przyjmij(towar_id, dto.model_dump(), _operator(request))


@router.post("/{towar_id}/spis")
def spis(towar_id: str, dto: Spis, request: Request):
    return svc.spis(towar_id, dto.policzone, dto.uwagi, _operator(request))


@router.post("/cena")
def cena(dto: Cena, request: Request):
    return svc.ustaw_cene(dto.order_id, dto.towar_id, dto.cena, _operator(request))


@router.get("/zakup-wz/{wz_id}")
def zakup_wz(wz_id: str):
    return svc.zakup_na_wz(wz_id)


@router.post("/strona")
def strona(dto: Strony):
    from app.services.faktury_subiekt_service import klucz_przed
    przed = dto.loading_id == klucz_przed(dto.order_id)
    svc.ustaw_strone(dto.order_id, None if przed else dto.loading_id, dto.strony)
    return {"ok": True}
