"""Śledzenie partii wstecz i do przodu — API dla PROTRIMA (tylko odczyt)."""
from datetime import date

from fastapi import APIRouter, Query

from app.services.sledzenie.szukaj import szukaj as _szukaj
from app.services.sledzenie.wynik import policz

router = APIRouter(prefix="/api/sledzenie", tags=["sledzenie"])


@router.get("/szukaj")
def szukaj(q: str = Query("")):
    return _szukaj(q)


@router.get("/wynik")
def wynik(typ: str, klucz: str):
    return policz(typ, klucz)


@router.get("/braki")
def braki(od: date, do: date):
    from app.services.sledzenie.braki import braki as _braki
    return _braki(od.isoformat(), do.isoformat())


@router.get("/dostawy")
def dostawy(typ: str, klucz: str):
    from app.services.sledzenie.karta_dostawy import dostawy_dla
    return dostawy_dla(typ, klucz)


@router.get("/karta-dostawy")
def karta(przyjecie: str):
    from app.services.sledzenie.karta_dostawy import karta_dostawy
    return karta_dostawy(przyjecie)
