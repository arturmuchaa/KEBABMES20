"""Które zaplanowane masowania pokrywają zamówienie.

Masowanie z dnia M daje kebab najwcześniej następnego dnia produkcji, a ten
musi jeszcze zamarznąć przed wyjazdem. Masowanie na 27.12 nigdy nie liczy się
do wyjazdu 28.12 — to plan do przodu, na późniejsze zamówienia (właściciel 23.12.2026).
"""
from __future__ import annotations

from datetime import date
from typing import Dict, Optional

from .terminy import Termin

EPS = 0.05


def pokryj_masowaniem(masowania: Dict[date, float], kg: float, t: Optional[Termin]) -> float:
    """Zdejmuje z `masowania` (dzień → kg wyrobu) to, co zdąży na zamówienie; zwraca pokryte kg.

    `t` = None: zamówienie bez terminu (bez daty albo już po dacie wyjazdu) — pasuje każdy dzień."""
    pokryte = 0.0
    for d in sorted(masowania):
        if kg - pokryte <= EPS:
            break
        if t is not None and (t.produkcja is None or d > t.produkcja or (d == t.produkcja and not t.skrot)):
            break
        k = min(masowania[d], kg - pokryte)
        if k > 0:
            masowania[d] -= k
            pokryte += k
    return pokryte
