"""DTO wycofania z rynku. Wszystkie pola opcjonalne — zapisujemy tylko podane."""
from typing import Literal, Optional

from pydantic import BaseModel, Field

Ilosc = Optional[int]


class SprawaDto(BaseModel):
    reason_kind: Optional[Literal["fizyczna", "biologiczna", "chemiczna", "kontrola_urzedowa", "reklamacja", "inna"]] = None
    reason_text: Optional[str] = None
    initiator: Optional[Literal["zaklad", "laboratorium", "reklamacja", "z_urzedu"]] = None
    scope: Optional[Literal["hurt", "detal", "hri", "konsument"]] = None
    responsible: Optional[str] = None
    phone_24h: Optional[str] = None
    product_name: Optional[str] = None
    packaging: Optional[str] = None
    tps: Optional[str] = None
    plw_notified_at: Optional[str] = None
    plw_notes: Optional[str] = None
    plant_blocked_szt: Ilosc = Field(None, ge=0)
    plant_utilized_szt: Ilosc = Field(None, ge=0)
    cause_analysis: Optional[str] = None
    preventive_actions: Optional[str] = None
    assessment: Optional[str] = None


class OdbiorcaDto(BaseModel):
    phone: Optional[str] = None
    email: Optional[str] = None
    contact: Optional[str] = None
    address: Optional[str] = None
    notified_at: Optional[str] = None
    notified_how: Optional[Literal["telefon", "e-mail", "list polecony", "osobiście"]] = None
    confirmed_at: Optional[str] = None
    confirmed_by: Optional[str] = None
    reported_szt: Ilosc = Field(None, ge=0)
    returned_szt: Ilosc = Field(None, ge=0)
    utilized_szt: Ilosc = Field(None, ge=0)
    unrecoverable_szt: Ilosc = Field(None, ge=0)
    notes: Optional[str] = None


class NowyOdbiorcaDto(BaseModel):
    name: str = Field(min_length=2)
    address: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    contact: Optional[str] = None
    shipped_szt: int = Field(0, ge=0)


class ZakonczDto(BaseModel):
    uwagi: Optional[str] = None


class NowaSprawaDto(BaseModel):
    typ: str
    klucz: str
    kind: Literal["wycofanie", "test"] = "wycofanie"
