"""Śledzenie partii wstecz i do przodu — API dla PROTRIMA (tylko odczyt)."""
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
