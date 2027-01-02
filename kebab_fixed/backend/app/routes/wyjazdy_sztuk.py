"""Wyjazd sztuk i „Powiadom magazyn” od strony biura (31.12.2026).

Prefiks nie ma własnej reguły w `auth/permissions.py`, więc obowiązuje domyślna: tylko konta biura.
Magazyn ma swoje trasy pod `/api/magazyn/wyjazdy`."""
from typing import List, Literal, Optional, Union

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.routes.biuro import _operator
from app.services import poprawka_wyjazdu_service as poprawka
from app.services import wezwanie_zaladunku_service as wezwanie
from app.services import wyjazd_sztuk_service as svc

router = APIRouter(prefix="/api/wyjazdy-sztuk", tags=["wyjazdy-sztuk"])


class Pozycja(BaseModel):
    product_type_id: str
    recipe_id: str
    kg_per_unit: float
    qty: int = 1


class Towar(BaseModel):
    towar_id: str
    ilosc: Union[float, str]


class Wyjazd(BaseModel):
    client_id: str
    data: str
    plate: str = ""
    uwagi: str = ""
    faktura: Literal["pozniej", "od_razu"] = "pozniej"
    pozycje: List[Pozycja]
    towary: List[Towar] = []
    # Miejsce rozładunku na HDI: brak pola = bez zmiany, '' = z kartoteki firmy.
    rozladunek: Optional[str] = None


class Stan(BaseModel):
    client_id: str
    pozycje: List[Pozycja]
    wyjazd_id: str = ""


class Partia(BaseModel):
    pozycja_id: str
    goods_id: str
    pallet_id: Optional[str] = None
    qty: int


class PoprawionaPartia(BaseModel):
    goods_id: str
    pallet_id: Optional[str] = None
    qty: int


class NowyKebab(BaseModel):
    product_type_id: str
    recipe_id: str
    kg_per_unit: float


class PoprawionaPozycja(BaseModel):
    id: str = ""
    # Kebab, którego w wyjeździe nie było: dopisany przy poprawce.
    nowy: Optional[NowyKebab] = None
    partie: List[PoprawionaPartia]


class Poprawka(BaseModel):
    pozycje: List[PoprawionaPozycja]
    towary: List[Towar] = []
    # Inna firma tego samego klienta; puste = bez zmiany.
    client_id: str = ""
    rozladunek: Optional[str] = None


class Zgoda(BaseModel):
    zgoda: bool


class Wezwanie(BaseModel):
    vehicle_id: str
    order_ids: List[str]
    uwagi: str = ""


@router.get("")
def lista():
    return svc.lista()


@router.post("")
def dodaj(dto: Wyjazd, request: Request):
    return svc.zapisz(dto.model_dump(), _operator(request))


@router.post("/stan")
def stan(dto: Stan):
    return svc.sprawdz_stan(dto.client_id, [p.model_dump() for p in dto.pozycje], dto.wyjazd_id)


@router.get("/ostatni/{client_id}")
def ostatni(client_id: str):
    return svc.ostatni(client_id)


@router.get("/firmy/{client_id}")
def firmy(client_id: str):
    return svc.firmy(client_id)


@router.get("/auta")
def auta():
    return list(wezwanie.dla_aut().values())


@router.post("/auta")
def powiadom(dto: Wezwanie, request: Request):
    return wezwanie.powiadom(dto.vehicle_id, dto.order_ids, dto.uwagi, _operator(request))


@router.get("/{wyjazd_id}")
def szczegoly(wyjazd_id: str):
    return svc.szczegoly(wyjazd_id)


@router.put("/{wyjazd_id}")
def zmien(wyjazd_id: str, dto: Wyjazd, request: Request):
    return svc.zapisz(dto.model_dump(), _operator(request), wyjazd_id)


@router.post("/{wyjazd_id}/wyslij")
def wyslij(wyjazd_id: str):
    return svc.wyslij(wyjazd_id)


@router.delete("/{wyjazd_id}")
def anuluj(wyjazd_id: str):
    return svc.anuluj(wyjazd_id)


@router.post("/{wyjazd_id}/cudze")
def cudze(wyjazd_id: str, dto: Zgoda):
    return svc.zgoda_na_cudze(wyjazd_id, dto.zgoda)


@router.post("/{wyjazd_id}/partia")
def partia(wyjazd_id: str, dto: Partia):
    return svc.wybierz(wyjazd_id, dto.pozycja_id, dto.goods_id, dto.pallet_id, dto.qty)


@router.post("/{wyjazd_id}/dokumenty")
def dokumenty(wyjazd_id: str, request: Request):
    """Biuro podało partie po załadunku — powstaje WM i HDI."""
    return svc.dokoncz(wyjazd_id, _operator(request))


@router.get("/{wyjazd_id}/poprawka")
def okno_poprawki(wyjazd_id: str):
    return poprawka.okno(wyjazd_id)


@router.post("/{wyjazd_id}/poprawka")
def popraw(wyjazd_id: str, dto: Poprawka, request: Request):
    """Auto już pojechało, a magazyn się pomylił: inna partia albo ilość, te same numery WM i HDI."""
    return poprawka.popraw(wyjazd_id, dto.model_dump(), _operator(request))
