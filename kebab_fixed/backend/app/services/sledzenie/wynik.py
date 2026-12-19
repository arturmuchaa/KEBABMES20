"""Pełny wynik śledzenia dla startu (używa go API i sprawy wycofania)."""
from __future__ import annotations

import time
from typing import Any, Dict

from fastapi import HTTPException

from app.services.sledzenie.do_przodu import do_przodu, partie_w_przod
from app.services.sledzenie.szukaj import szukaj
from app.services.sledzenie.wstecz import partie_ze_startu, wsady_ze_startu, wstecz

TYPY = {"partia_wyrobu", "wsad", "przyjecie", "partia_dostawcy", "dostawa_df", "karta_pk", "hdi", "wydanie"}


def policz(typ: str, klucz: str) -> Dict[str, Any]:
    if typ not in TYPY:
        raise HTTPException(422, f"Nieznany rodzaj: {typ}")
    t0 = time.monotonic()
    trafienia = [t for t in szukaj(klucz) if t["typ"] == typ]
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
