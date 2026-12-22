"""Cennik klienta (PROTRIMA). Prefiks bez własnej reguły w `auth/permissions.py` = tylko biuro."""
from typing import List, Optional, Union

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.routes.biuro import _operator
from app.services import cennik_service as svc

router = APIRouter(prefix="/api/cennik", tags=["cennik"])


class PozycjaCennika(BaseModel):
    product_type_id: str
    recipe_id: str
    price: Optional[Union[float, str]] = None
    name: Optional[str] = None


class ZapisCennika(BaseModel):
    currency: str
    items: List[PozycjaCennika] = []


@router.get("/{client_id}")
def cennik(client_id: str):
    return svc.cennik(client_id)


@router.put("/{client_id}")
def zapisz(client_id: str, dto: ZapisCennika, request: Request):
    return svc.zapisz_cennik(client_id, dto.currency, [i.model_dump() for i in dto.items], _operator(request))


@router.get("/{client_id}/historia")
def historia(client_id: str):
    return svc.historia(client_id)
