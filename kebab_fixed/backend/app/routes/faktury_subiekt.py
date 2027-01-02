"""Faktury przez Subiekta GT: biuro (`/api/faktury-subiekt`) i program przy Subiekcie (`/api/subiekt-agent`).

Trasy programu nie mają sesji użytkownika — każda sprawdza własny kod połączenia
(nagłówek `X-Subiekt-Token`), dlatego w `auth/permissions.py` są „public".
"""
from typing import Any, Dict, List, Optional, Union
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.routes.biuro import _operator
from app.services import ceny_wz_service, faktury_subiekt_service as svc, faktury_zbiorcze_service as zbiorcze, zmiana_podzialu_service
from app.utils.doc_pdf import doc_pdf_filename, krotka_nazwa_klienta

router = APIRouter(prefix="/api/faktury-subiekt", tags=["faktury-subiekt"])


class Wysylka(BaseModel):
    loading_id: str
    order_id: str
    cel_kg: float
    szt_fv: Optional[Dict[str, int]] = None
    # Kilka faktur na jedną wysyłkę: kilogramy każdej z nich.
    czesci: Optional[List[float]] = None


class PozycjaFaktury(BaseModel):
    product_type_id: str
    recipe_id: str
    price: Optional[Union[float, str]] = None
    zapisz: bool = False


class Zlecenie(Wysylka):
    currency: str
    lines: List[PozycjaFaktury]
    gotowka: bool = False
    termin_dni: Optional[int] = None


class TowarDoZalozenia(BaseModel):
    id: str
    nazwa: str
    vat: int


class Zalozenie(BaseModel):
    cel_kg: float
    szt_fv: Optional[Dict[str, int]] = None
    towary: List[TowarDoZalozenia]


class Rozstrzygniecie(BaseModel):
    numer: Optional[str] = None
    brutto: Optional[Union[float, str]] = None


@router.get("/stan")
def stan():
    return svc.stan()


@router.post("/kwoty")
def kwoty():
    return svc.sprawdz_kwoty_teraz()


@router.post("/polacz")
def polacz(request: Request):
    return svc.polacz(_operator(request))


@router.post("/propozycja")
def propozycja(dto: Wysylka):
    return svc.propozycja(dto.loading_id, dto.order_id, dto.cel_kg, dto.szt_fv, dto.czesci)


@router.post("")
def zlec(dto: Zlecenie, request: Request):
    return svc.zlec(dto.loading_id, dto.order_id, dto.cel_kg, dto.currency, [l.model_dump() for l in dto.lines], _operator(request),
                    gotowka=dto.gotowka, termin_dni=dto.termin_dni, szt_fv=dto.szt_fv, czesci=dto.czesci)


@router.get("/kurs/{loading_id}")
def kurs(loading_id: str):
    return svc.faktury_kursu(loading_id)


# ── Dział Faktury: faktura z kilku dostaw (31.12.2026) ──
class IloscNaFakturze(BaseModel):
    product_type_id: str
    recipe_id: str
    kg_per_unit: float = 0
    ilosc: float


class FirmaNaFakturze(BaseModel):
    client_id: str
    currency: str = "PLN"
    gotowka: bool = False
    termin_dni: Optional[int] = None
    ilosci: List[IloscNaFakturze]
    lines: List[PozycjaFaktury] = []


class ZDostaw(BaseModel):
    dostawy: List[str]
    faktury: List[FirmaNaFakturze]


@router.get("/dostawy")
def dostawy_do_wystawienia():
    return zbiorcze.do_wystawienia()


@router.get("/wystawione")
def wystawione():
    return zbiorcze.wystawione()


@router.post("/dostawy/propozycja")
def dostawy_propozycja(dto: ZDostaw):
    return zbiorcze.propozycje(dto.dostawy, [f.model_dump() for f in dto.faktury])


@router.post("/dostawy")
def dostawy_zlec(dto: ZDostaw, request: Request):
    return zbiorcze.zlec(dto.dostawy, [f.model_dump() for f in dto.faktury], _operator(request))


@router.post("/{faktura_id}/ponow")
def ponow(faktura_id: str, request: Request):
    return zbiorcze.ponow(faktura_id, _operator(request))


@router.post("/{faktura_id}/zaloz-towary")
def zaloz_towary(faktura_id: str, dto: Zalozenie, request: Request):
    return svc.zaloz_i_wystaw(faktura_id, [t.model_dump() for t in dto.towary], dto.cel_kg, dto.szt_fv, _operator(request))


@router.post("/{faktura_id}/anuluj")
def anuluj(faktura_id: str):
    return svc.anuluj(faktura_id)


@router.post("/{faktura_id}/rozstrzygnij")
def rozstrzygnij(faktura_id: str, dto: Rozstrzygniecie):
    return svc.rozstrzygnij(faktura_id, dto.numer, dto.brutto)


@router.post("/{faktura_id}/pdf-ponownie")
def pdf_ponownie(faktura_id: str):
    return svc.popros_o_pdf(faktura_id)


@router.post("/{faktura_id}/odlacz")
def odlacz(faktura_id: str):
    return svc.odlacz(faktura_id)


@router.get("/{faktura_id}/pdf")
def pdf(faktura_id: str):
    p = svc.pdf(faktura_id)
    nazwa = doc_pdf_filename("FAKTURA", krotka_nazwa_klienta(p["order_id"], p["klient"] or ""), p["numer"] or "")
    return Response(p["pdf"], media_type="application/pdf", headers={
        "Cache-Control": "no-store", "Content-Disposition": f"attachment; filename*=UTF-8''{quote(nazwa)}"})


# ── Zmiana podziału po wystawieniu papierów (28.12.2026) ──
class ZmianaPodzialu(Wysylka):
    korekta: bool = False
    ceny_wz: Optional[Dict[str, Any]] = None


class NumerPoZmianie(BaseModel):
    numer: str


@router.get("/podzial/{loading_id}")
def podzial_kursu(loading_id: str):
    return zmiana_podzialu_service.dla_kursu(loading_id)


@router.get("/podzial/{loading_id}/{order_id}")
def podzial_stan(loading_id: str, order_id: str):
    return zmiana_podzialu_service.stan(loading_id, order_id)


@router.post("/podzial")
def podzial_zmien(dto: ZmianaPodzialu, request: Request):
    # Poprawność cen i kurs NBP przed transakcją, żeby sieć nie trzymała blokad.
    return zmiana_podzialu_service.zmien(dto.loading_id, dto.order_id, dto.cel_kg, dto.szt_fv, _operator(request),
                                         korekta=dto.korekta, ceny_wz=ceny_wz_service.sprawdz(dto.ceny_wz))


@router.post("/podzial/{loading_id}/{order_id}/numer")
def podzial_numer(loading_id: str, order_id: str, dto: NumerPoZmianie):
    return zmiana_podzialu_service.wpisz_numer(loading_id, order_id, dto.numer)


def _token(x_subiekt_token: Optional[str] = Header(default=None)) -> None:
    svc.sprawdz_token(x_subiekt_token)


class _JsonUtf8(JSONResponse):
    """PowerShell 5.1 bez podanego kodowania czyta odpowiedź jako Latin-1 i psuje polskie litery."""
    media_type = "application/json; charset=utf-8"


agent_router = APIRouter(prefix="/api/subiekt-agent", tags=["subiekt-agent"], dependencies=[Depends(_token)],
                         default_response_class=_JsonUtf8)


class Zgloszenie(BaseModel):
    podmiot: str = ""
    gotowka: bool = False
    towary: bool = False            # program umie pozycje w sztukach i opakowaniach
    pdfy: bool = False              # program umie zrobić PDF gotowej faktury jeszcze raz
    uwagi: bool = False             # program umie wpisać uwagi (do jakich WM jest faktura)
    kwoty: Optional[bool] = None    # czy program może teraz czytać gotowe faktury; None = starszy program, nie umie


class KwotaFaktury(BaseModel):
    jest: bool
    nip: str = ""
    waluta: str = ""
    brutto: Any = None
    termin: Optional[str] = None


class Wynik(BaseModel):
    numer: str
    netto: Any
    brutto: Any
    termin: Optional[str] = None
    pdf: Optional[str] = None
    uwaga: str = ""


class NowyPdf(BaseModel):
    numer: str = ""
    pdf: Optional[str] = None
    uwaga: str = ""


class Blad(BaseModel):
    komunikat: str
    mogla_powstac: bool
    brak_towarow: List[str] = []


@agent_router.post("/pobierz")
def pobierz(dto: Zgloszenie):
    z = svc.pobierz(dto.podmiot, dto.gotowka, dto.towary, dto.pdfy, dto.uwagi)
    # Wystawienie faktury ma pierwszeństwo — odczyt kwot tylko, gdy nic nie czeka.
    return {"zlecenie": z, "kwoty": svc.kwoty_do_sprawdzenia() if dto.kwoty and not z else [],
            "otworz": dto.kwoty is False and not z and svc.prosba_o_kwoty(),
            "pdfy": svc.pdfy_do_zrobienia() if dto.pdfy and not z else []}


@agent_router.post("/{dokument_id}/kwota")
def kwota(dokument_id: str, dto: KwotaFaktury):
    return svc.kwota_z_subiekta(dokument_id, dto.model_dump())


@agent_router.post("/{faktura_id}/pdf")
def nowy_pdf(faktura_id: str, dto: NowyPdf):
    return svc.nowy_pdf(faktura_id, dto.numer, dto.pdf, dto.uwaga)


@agent_router.post("/{faktura_id}/wynik")
def wynik(faktura_id: str, dto: Wynik):
    return svc.wynik(faktura_id, dto.model_dump())


@agent_router.post("/{faktura_id}/blad")
def blad(faktura_id: str, dto: Blad):
    return svc.blad(faktura_id, dto.komunikat, dto.mogla_powstac, dto.brak_towarow)
