"""Kalendarz pracy działów: domyślny tydzień + święta PL + nadpisania biura."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from functools import lru_cache
from typing import Dict, Optional, Set, Tuple

DZIALY = ('masownia', 'produkcja', 'magazyn', 'wyjazdy')

# weekday(): pon=0 … niedz=6
_TYDZIEN = {
    'masownia': {0, 1, 2, 3, 4, 6},   # pon–pt + niedziela (pod poniedziałek)
    'produkcja': {0, 1, 2, 3, 4, 5},
    'magazyn': {0, 1, 2, 3, 4, 5},
    'wyjazdy': {0, 1, 2, 3, 4, 5, 6},
}


def _wielkanoc(rok: int) -> date:
    a = rok % 19
    b, c = divmod(rok, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    miesiac, dzien = divmod(h + l - 7 * m + 114, 31)
    return date(rok, miesiac, dzien + 1)


@lru_cache(maxsize=16)
def swieta_pl(rok: int) -> Set[date]:
    w = _wielkanoc(rok)
    stale = [(1, 1), (1, 6), (5, 1), (5, 3), (8, 15), (11, 1), (11, 11), (12, 25), (12, 26)]
    if rok >= 2025:
        stale.append((12, 24))   # Wigilia wolna od 2025
    out = {date(rok, m, d) for m, d in stale}
    out |= {w, w + timedelta(days=1), w + timedelta(days=49), w + timedelta(days=60)}
    return out


def domyslnie_pracuje(dzien: date, dzial: str) -> bool:
    if dzial != 'wyjazdy' and dzien in swieta_pl(dzien.year):
        return False
    return dzien.weekday() in _TYDZIEN[dzial]


def domyslna_grupa(nazwa: Optional[str]) -> int:
    n = (nazwa or '').strip().upper()
    if n.startswith('BEYAZ'):
        return 1
    if n.startswith('KIRMIZI') or n.startswith('RED'):
        return 2
    return 3


@dataclass
class Kalendarz:
    nadpisania: Dict[Tuple[date, str], bool] = field(default_factory=dict)
    produkcja_kg: Dict[date, float] = field(default_factory=dict)

    def pracuje(self, dzien: date, dzial: str) -> bool:
        v = self.nadpisania.get((dzien, dzial))
        return domyslnie_pracuje(dzien, dzial) if v is None else bool(v)

    def limit_produkcji(self, dzien: date) -> Optional[float]:
        return self.produkcja_kg.get(dzien)
