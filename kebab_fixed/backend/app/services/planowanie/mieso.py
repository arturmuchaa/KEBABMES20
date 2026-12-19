"""Bilans mięsa dla dni masowania (spec pkt 9).

Dostępne = mięso w chłodni (bez zarezerwowanego) + ćwiartka na magazynie ×
uzysk rozbioru. Przyszłych dostaw ćwiartki NIE liczymy (decyzja 19.12), więc
twarde ostrzeżenie tylko dla najbliższego dnia, w którym jest co masować;
dalsze dni są informacyjne.
"""
from __future__ import annotations

from datetime import date
from typing import Dict, List


def bilans_miesa(dni_masowania: List[date], potrzeby_wg_dnia: Dict[date, Dict[str, float]],
                 stan: Dict[str, float], cwiartka_kg: Dict[str, float], uzysk_pct: float) -> Dict[date, dict]:
    """`cwiartka_kg` — surowiec do rozbioru przypisany rodzajowi mięsa, które z niego wyjdzie."""
    zostaje: Dict[str, float] = {}
    for rodzaj in set(stan) | set(cwiartka_kg):
        zostaje[rodzaj] = max(0.0, float(stan.get(rodzaj, 0))) + \
            max(0.0, float(cwiartka_kg.get(rodzaj, 0))) * uzysk_pct / 100.0
    out: Dict[date, dict] = {}
    pierwszy = True
    for d in sorted(dni_masowania):
        rodzaje = {}
        for rodzaj, kg in sorted((potrzeby_wg_dnia.get(d) or {}).items()):
            if kg <= 0:
                continue
            dost = zostaje.get(rodzaj, 0.0)
            rodzaje[rodzaj] = {'potrzeba': round(kg), 'dostepne': round(dost), 'brak': round(max(0.0, kg - dost))}
            zostaje[rodzaj] = max(0.0, dost - kg)
        out[d] = {'rodzaje': rodzaje, 'twarde': pierwszy and bool(rodzaje)}
        if rodzaje:
            pierwszy = False
    return out
