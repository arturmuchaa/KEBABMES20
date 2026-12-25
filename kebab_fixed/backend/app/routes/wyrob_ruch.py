"""Ile wyprodukowano, ile poszło na faktury i na WZ — tylko odczyt."""
from datetime import date

from fastapi import APIRouter

from app.services import wyrob_ruch_service as svc

router = APIRouter(prefix="/api/wyrob-ruch", tags=["wyrob-ruch"])


@router.get("")
def pobierz(od: date, do: date):
    return svc.ruch(od, do)
