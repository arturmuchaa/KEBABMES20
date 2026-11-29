"""DTO karty realizacji produkcji PK. Pola snake_case — front mapuje sam."""
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field


class RozpisDto(BaseModel):
    lot_kind: Literal["ingredient_stock", "reception_packaging", "reczna"]
    lot_ref: Optional[str] = None
    df_no: str = ""
    qty: float
    supplier_batch_no: Optional[str] = None
    expiry_date: Optional[str] = None
    #: 'fifo' — podpowiedź programu; cokolwiek innego = wybór człowieka.
    chosen_by: str = "fifo"


class WierszDto(BaseModel):
    kind: Literal["przyprawa", "opakowanie"]
    item_ref: str
    name: str
    unit: str
    qty: float
    source: Literal["receptura", "sztuki", "reczne"]
    rozpis: List[RozpisDto] = []


class SzkicDto(BaseModel):
    pola: Dict[str, Any] = {}
    meat_split: Dict[str, Dict[str, float]] = {}
    wiersze: List[WierszDto] = []


class ZatwierdzDto(BaseModel):
    uwagi: Optional[str] = None


class PoprawkaDto(BaseModel):
    reason: str = Field(min_length=3)


class OtwarcieDostawyDto(BaseModel):
    lot_kind: Literal["ingredient_stock", "reception_packaging"]
    lot_ref: str
    remaining: float


class OtwarcieDto(BaseModel):
    start: str
    dostawy: List[OtwarcieDostawyDto] = []
