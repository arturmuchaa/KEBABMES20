"""Rejestr wydruków oraz druk z telefonu na drukarce w biurze."""
from typing import List, Optional

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from app.auth.audit import _subject_label
from app.services import druk_rejestr_service as svc
from app.services import druk_zdalny_service as zdalny

router = APIRouter(prefix="/api/druk", tags=["druk"])


class WpisRejestru(BaseModel):
    rodzaj: str
    tytul: str = ""
    orderId: Optional[str] = None
    palletIds: List[str] = Field(default_factory=list)
    dokumentId: Optional[str] = None
    drukarka: str = ""
    zasobnik: str = ""
    kopie: int = 1
    stron: Optional[int] = None
    komputer: str = ""
    klientId: str = ""


def _operator(request: Request) -> str:
    s = getattr(request.state, "subject", None)
    if isinstance(s, dict) and s.get("name"):
        return str(s["name"])
    return _subject_label(s) or ""


@router.post("/rejestr")
def zapisz(body: WpisRejestru, request: Request):
    return svc.zapisz(body.model_dump(), _operator(request))


@router.get("/rejestr")
def lista(order_id: str):
    return svc.lista(order_id)


# ── Druk z telefonu (2.01.2027) ────────────────────────────────────────

class Potwierdzenie(BaseModel):
    nazwa: str = ""
    drukarka: str = ""
    subiekt: bool = False


class DokumentDoDruku(BaseModel):
    rodzaj: str
    tytul: str = ""
    url: str
    kopie: int = 1


class Zlecenie(BaseModel):
    komputerId: str
    paczka: str
    dokumenty: List[DokumentDoDruku]


class WynikDruku(BaseModel):
    proba: int
    ok: bool
    powod: str = ""
    drukarka: str = ""
    zasobnik: str = ""
    stron: Optional[int] = None


@router.get("/komputery")
def komputery():
    return zdalny.komputery()


@router.post("/komputery/{komputer}")
def potwierdz(komputer: str, body: Potwierdzenie, request: Request):
    return zdalny.potwierdz(komputer, body.nazwa, body.drukarka, body.subiekt, _operator(request))


@router.delete("/komputery/{komputer}")
def wylacz(komputer: str):
    return zdalny.wylacz(komputer)


@router.post("/komputery/{komputer}/pobierz")
def pobierz(komputer: str):
    return zdalny.pobierz(komputer)


@router.post("/zlecenia")
def zlec(body: Zlecenie, request: Request):
    return zdalny.zlec(body.komputerId, [d.model_dump() for d in body.dokumenty], _operator(request), body.paczka)


@router.get("/paczki/{paczka}")
def paczka(paczka: str):
    return zdalny.paczka(paczka)


@router.post("/paczki/{paczka}/anuluj")
def anuluj(paczka: str):
    return zdalny.anuluj(paczka)


@router.get("/zlecenia/{zlecenie_id}/pdf")
def plik(zlecenie_id: str):
    return Response(zdalny.plik(zlecenie_id), media_type="application/pdf")


@router.post("/zlecenia/{zlecenie_id}/wynik")
def wynik(zlecenie_id: str, body: WynikDruku):
    return zdalny.wynik(zlecenie_id, **body.model_dump())


@router.post("/zlecenia/{zlecenie_id}/ponow")
def ponow(zlecenie_id: str):
    return zdalny.ponow(zlecenie_id)


@router.post("/zlecenia/{zlecenie_id}/wyszlo")
def wyszlo(zlecenie_id: str):
    return zdalny.wyszlo(zlecenie_id)
