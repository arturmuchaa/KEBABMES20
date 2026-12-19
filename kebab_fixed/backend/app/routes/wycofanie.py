"""Wycofanie z rynku i test wycofania (oPRP 2.7) — API dla PROTRIMA."""
from fastapi import APIRouter, HTTPException, Request

from app.auth.audit import _subject_label
from app.models.wycofanie import NowaSprawaDto, NowyOdbiorcaDto, OdbiorcaDto, SprawaDto, ZakonczDto
from app.services.wycofanie import sprawy
from app.services.wycofanie.komunikat import komunikat

router = APIRouter(prefix="/api/wycofanie", tags=["wycofanie"])


def _kto(request: Request) -> str:
    kto = _subject_label(getattr(request.state, "subject", None))
    if not kto:
        raise HTTPException(401, "Zaloguj się")
    return kto


def _z_komunikatami(s):
    for o in s["odbiorcy"]:
        o["komunikat"] = komunikat(s, o)
    return s


@router.get("")
def lista():
    return sprawy.lista()


@router.post("")
def zaloz(dto: NowaSprawaDto, request: Request):
    return _z_komunikatami(sprawy.zaloz(dto.typ, dto.klucz, dto.kind, _kto(request)))


@router.get("/{case_id}")
def sprawa(case_id: str):
    return _z_komunikatami(sprawy.sprawa(case_id))


@router.put("/{case_id}")
def zmien(case_id: str, dto: SprawaDto, request: Request):
    return _z_komunikatami(sprawy.zmien(case_id, dto, _kto(request)))


@router.post("/{case_id}/odbiorcy")
def dopisz(case_id: str, dto: NowyOdbiorcaDto, request: Request):
    return _z_komunikatami(sprawy.dopisz_odbiorce(case_id, dto, _kto(request)))


@router.put("/{case_id}/odbiorcy/{rid}")
def zmien_odbiorce(case_id: str, rid: str, dto: OdbiorcaDto, request: Request):
    return _z_komunikatami(sprawy.zmien_odbiorce(case_id, rid, dto, _kto(request)))


@router.post("/{case_id}/zakoncz")
def zakoncz(case_id: str, request: Request, dto: ZakonczDto | None = None):
    return _z_komunikatami(sprawy.zakoncz(case_id, dto.uwagi if dto else None, _kto(request)))
