"""Śledzenie partii wstecz i do przodu — API dla PROTRIMA (tylko odczyt)."""
import time

from fastapi import APIRouter, HTTPException, Query

from app.services.sledzenie.do_przodu import do_przodu, partie_w_przod
from app.services.sledzenie.szukaj import szukaj as _szukaj
from app.services.sledzenie.wstecz import partie_ze_startu, wsady_ze_startu, wstecz

router = APIRouter(prefix="/api/sledzenie", tags=["sledzenie"])

TYPY = {"partia_wyrobu", "wsad", "przyjecie", "partia_dostawcy", "dostawa_df", "karta_pk", "hdi", "wydanie"}


@router.get("/szukaj")
def szukaj(q: str = Query("")):
    return _szukaj(q)


@router.get("/wynik")
def wynik(typ: str, klucz: str):
    if typ not in TYPY:
        raise HTTPException(422, f"Nieznany rodzaj: {typ}")
    t0 = time.monotonic()
    trafienia = [t for t in _szukaj(klucz) if t["typ"] == typ]
    if not trafienia:
        raise HTTPException(404, "Nie znaleziono — wpisz numer jeszcze raz")
    w_przod = partie_w_przod(typ, klucz)
    w_tyl = partie_ze_startu(typ, klucz) or w_przod
    return {
        "start": trafienia[0],
        "wstecz": wstecz(w_tyl, wsady_ze_startu(typ, klucz)),
        "do_przodu": do_przodu(w_przod),
        "czas_ms": int((time.monotonic() - t0) * 1000),
    }
