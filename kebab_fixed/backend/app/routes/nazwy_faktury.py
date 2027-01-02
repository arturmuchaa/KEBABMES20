"""Kartoteka towarów: jak kebab nazywa się na fakturze i WZ (2.01.2027). Tylko biuro (reguła domyślna)."""
from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.routes.biuro import _operator
from app.services import nazwy_faktury as svc

router = APIRouter(prefix="/api/nazwy-faktury", tags=["nazwy-faktury"])


class Nazwa(BaseModel):
    nazwa_faktury: str = ""
    symbol: str = ""
    #: Puste = cały rodzaj.
    recipe_id: str = ""


@router.get("")
def kartoteka():
    return svc.kartoteka()


@router.put("/{product_type_id}")
def zapisz(product_type_id: str, dto: Nazwa, request: Request):
    return svc.zapisz(product_type_id, dto.nazwa_faktury, dto.symbol, _operator(request), dto.recipe_id)
