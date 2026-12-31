"""Prognoza następnych zamówień klienta na 14 dni — czysta logika, bez bazy.

Dwie ostrożne zasady, sprawdzone na dostawach od sierpnia 2026:
* najmniej z trzech ostatnich okresów po 14 dni,
* rytm: pozycja brana regularnie (min. 4 razy) — najmniej z trzech ostatnich zamówień,
  ale nie więcej niż środkowy z tych trzech okresów.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from statistics import median
from typing import Dict, List, Optional, Sequence, Tuple

OKRES = 14
OKRESOW = 3
MAKS_RYTM = 28      # rzadziej niż co 4 tygodnie nie da się tego uczciwie zgadnąć
PROB = 6            # tylu tygodni wstecz szukamy potwierdzenia
OKNO_TRAFNOSCI = 28

Historia = Dict[date, float]


@dataclass
class Prognoza:
    szt: int = 0
    okresy: List[int] = field(default_factory=list)   # od najnowszego
    co_ile_dni: Optional[int] = None
    ostatnio: Optional[date] = None


def _suma(z: Historia, od: date, do: date) -> float:
    return sum(q for d, q in z.items() if od < d <= do)


def prognoza(z: Historia, dzis: date) -> Prognoza:
    okresy = [int(_suma(z, dzis - timedelta(days=OKRES * (i + 1)), dzis - timedelta(days=OKRES * i))) for i in range(OKRESOW)]
    dni = sorted(d for d, q in z.items() if d <= dzis and q > 0)
    p = Prognoza(szt=min(okresy), okresy=okresy, ostatnio=dni[-1] if dni else None)
    if len(dni) < 4:
        return p
    przerwy = [(b - a).days for a, b in zip(dni, dni[1:])][-6:]
    co_ile = median(przerwy)
    p.co_ile_dni = max(1, round(co_ile))
    if co_ile <= MAKS_RYTM and (dzis - dni[-1]).days <= 1.5 * max(przerwy):
        rytm = int(min(z[d] for d in dni[-3:])) * max(1, int(OKRES // co_ile))
        # Nie więcej niż środkowy z trzech okresów: bez tego wracały pozycje, których klient dawno nie brał.
        p.szt = max(p.szt, min(rytm, sorted(okresy)[1]))
    return p


def trafnosc(pozycje: Sequence[Tuple[Historia, float]], dzis: date) -> Optional[int]:
    """Ile % kg z prognoz sprzed tygodni klient naprawdę zamówił w 28 dni; None = za krótka historia."""
    proponowane = trafione = 0.0
    prob = 0
    for i in range(PROB):
        t = dzis - timedelta(days=OKNO_TRAFNOSCI + 7 * i)
        byly = False
        for z, kg in pozycje:
            szt = prognoza({d: q for d, q in z.items() if d <= t}, t).szt
            if szt > 0:
                byly = True
                proponowane += szt * kg
                trafione += min(szt, _suma(z, t, t + timedelta(days=OKNO_TRAFNOSCI))) * kg
        prob += byly
    return round(100 * trafione / proponowane) if prob >= 3 else None
