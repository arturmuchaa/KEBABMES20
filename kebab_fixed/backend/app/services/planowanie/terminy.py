"""Terminy wstecz od wyjazdu: masowanie D → produkcja D+1 → wyjazd D+2.

Wyjazd potrzebuje dnia pracy magazynu (pakowanie) w przedziale
(dzień produkcji, wyjazd] — stąd niedziela → pakowanie w sobotę → produkcja
najpóźniej w piątek. Skrót (masowanie i produkcja tego samego dnia) nigdy
nie jest planowany, tylko zgłaszany.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Optional

from .kalendarz import Kalendarz

MAKS_WSTECZ = 30


@dataclass(frozen=True)
class Termin:
    produkcja: Optional[date]
    masowanie: Optional[date]
    skrot: bool = False
    powod: Optional[str] = None


def _poprzedni(kal: Kalendarz, przed: date, dzial: str, najwczesniej: date) -> Optional[date]:
    d = przed - timedelta(days=1)
    for _ in range(MAKS_WSTECZ):
        if d < najwczesniej:
            return None
        if kal.pracuje(d, dzial):
            return d
        d -= timedelta(days=1)
    return None


def najpozniejsza_produkcja(wyjazd: date, kal: Kalendarz, dzis: date) -> Optional[date]:
    """Ostatni dzień produkcji P ≥ dzis, P < wyjazd, z pakowaniem w (P, wyjazd]."""
    pakowanie = wyjazd + timedelta(days=1)
    for _ in range(MAKS_WSTECZ):
        pakowanie = _poprzedni(kal, pakowanie, 'magazyn', dzis + timedelta(days=1))
        if pakowanie is None:
            return None
        p = _poprzedni(kal, pakowanie, 'produkcja', dzis)
        if p is not None:
            return p
    return None


def termin(wyjazd: date, kal: Kalendarz, dzis: date) -> Termin:
    p = najpozniejsza_produkcja(wyjazd, kal, dzis)
    if p is None:
        return Termin(None, None, False, 'nie zdąży')
    m = _poprzedni(kal, p, 'masownia', dzis)
    if m is not None:
        return Termin(p, m, False, None)
    if kal.pracuje(p, 'masownia') or p == dzis:
        return Termin(p, None, True, 'tylko skrótem')
    return Termin(p, None, False, 'nie zdąży')
