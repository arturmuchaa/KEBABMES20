from typing import List

from pydantic import BaseModel, Field


class OsobaDoRozliczenia(BaseModel):
    worker_id: str
    dni: List[str]
    potracenia: List[str] = Field(default_factory=list)
    #: Kwota z ekranu. Serwer liczy sam i odmawia, gdy wychodzi inaczej.
    netto: float


class RozliczDto(BaseModel):
    od: str
    do: str
    osoby: List[OsobaDoRozliczenia]


class ZmianaDnia(BaseModel):
    od: str
    do: str = ""


class DzienPracy(BaseModel):
    worker_id: str
    work_date: str
    #: work / off / vacation / sick / absent; pusty = wyczyść dzień.
    status: str = ""
    zmiany: List[ZmianaDnia] = Field(default_factory=list)


class DniPracyDto(BaseModel):
    dni: List[DzienPracy]
