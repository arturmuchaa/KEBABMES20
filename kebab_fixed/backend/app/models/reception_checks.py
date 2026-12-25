"""Wpis kontroli HACCP dostawy — kolumny f-k karty 1.1.1.

Wszystkie pola są opcjonalne, bo przyjęcie zapisuje się jak dawniej,
a kontrolę biuro uzupełnia później (czasem po pół godziny).
"""
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class ReceptionCheckIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True, validate_default=True)

    # Zestawy wartości są ZAMKNIĘTE i pochodzą z legendy karty 1.1.1
    # („b/z bez zastrzeżeń albo N niezgodne", „K przyjęta albo N odmowa").
    # Dowolny napis trafiłby na wydruk i karta pokazałaby coś, czego jej
    # własna legenda nie tłumaczy.
    #: kol. f — ocena wizualna dostawy i książka mycia pojazdu
    visual: Optional[Literal["bz", "N"]] = None
    #: kol. g/h — NAJWYŻSZY zmierzony odczyt, zgodnie z instrukcją 1.1
    temp_chamber: Optional[float] = Field(None, alias="tempChamber")
    temp_meat: Optional[float] = Field(None, alias="tempMeat")
    #: kol. i — zgodność kg z zamówieniem i dokumentami
    kg_match: Optional[Literal["bz", "N"]] = Field(None, alias="kgMatch")
    notes: str = ""                                   # kol. j
    #: kol. k — kwalifikacja: 'K' przyjęta | 'N' odmowa przyjęcia
    verdict: Optional[Literal["K", "N"]] = None
    nc_description: str = Field("", alias="ncDescription")
    nc_action: str = Field("", alias="ncAction")
    nc_at: Optional[str] = Field(None, alias="ncAt")


class PrzyjecieHalaIn(ReceptionCheckIn):
    """Przyjęcie dostawy na magazynie: kontrola HACCP i policzone nośniki.

    Na rampie wszystko jest wymagane — magazynier stoi przy aucie, a biuro
    uzupełniałoby dziury z pamięci.
    """

    visual: Literal["bz", "N"]
    temp_chamber: float = Field(..., alias="tempChamber", ge=-60, le=60)
    temp_meat: float = Field(..., alias="tempMeat", ge=-60, le=60)
    kg_match: Literal["bz", "N"] = Field(..., alias="kgMatch")
    verdict: Literal["K", "N"]
    #: policzone na rampie
    cnt_e2: int = Field(..., alias="cntE2", ge=0, le=9999)
    cnt_h1: int = Field(..., alias="cntH1", ge=0, le=999)
    cnt_other: int = Field(0, alias="cntOther", ge=0, le=9999)
    #: puste oddane kierowcy
    ret_e2: int = Field(0, alias="retE2", ge=0, le=9999)
    ret_h1: int = Field(0, alias="retH1", ge=0, le=999)
