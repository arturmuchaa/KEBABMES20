"""Przydział masowania do dni: od dziś do celu (8000 kg) po dniach masowni,
zamówienia od najbliższego wyjazdu — masownia nie stoi, gdy jest co robić
(właściciel 20.12.2026). Dopiero gdy inaczej zamówienie nie zdąży — do
maksimum (9000 kg)."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Dict, List, Optional, Tuple

from .kalendarz import Kalendarz
from .terminy import MAKS_WSTECZ, Termin, _poprzedni

EPS = 0.05


@dataclass
class Potrzeba:
    order_id: str
    order_no: str
    klient: str
    recipe_id: str
    recipe_name: str
    grupa: int
    wyjazd: date
    kg_wyrobu: float
    kg_miesa: float
    termin: Termin
    # Pozycje zamówienia za tą potrzebą: {line_id, qty, kg_per_unit, packaging_*,
    # product_type_*} — szkic planu produkcji robi z nich linie (Task 6).
    linie: List[dict] = field(default_factory=list)
    priorytet: int = 0          # 0 Normalny, 1 Wysoki, 2 Najwyższy (zamówienie)


@dataclass
class Przydzial:
    dzien_masowania: date
    dzien_produkcji: date
    potrzeba: Potrzeba
    kg_miesa: float
    kg_wyrobu: float
    ponad_cel: bool = False


def _nastepna_produkcja(kal: Kalendarz, po: date) -> date:
    d = po + timedelta(days=1)
    for _ in range(MAKS_WSTECZ):
        if kal.pracuje(d, 'produkcja'):
            return d
        d += timedelta(days=1)
    return po + timedelta(days=1)


def _dni_wstecz(kal: Kalendarz, od: date, dzis: date) -> List[date]:
    out, d = [], od
    while d is not None:
        out.append(d)
        d = _poprzedni(kal, d, 'masownia', dzis)
    return out


def _ostrzezenie(typ: str, p: Potrzeba, kg: float, tekst: str) -> dict:
    return {'typ': typ, 'order_no': p.order_no, 'klient': p.klient, 'recipe_name': p.recipe_name,
            'wyjazd': p.wyjazd.isoformat(), 'kg': round(kg, 1), 'tekst': tekst}


def przydziel(potrzeby: List[Potrzeba], kal: Kalendarz, dzis: date, cel: float, maks: float,
              juz_zajete: Dict[date, float]) -> Tuple[List[Przydzial], List[dict]]:
    zajete: Dict[date, float] = dict(juz_zajete)
    wynik: List[Przydzial] = []
    ostrz: List[dict] = []
    for p in sorted(potrzeby, key=lambda x: (x.wyjazd, x.order_no, x.recipe_name)):
        if p.kg_miesa <= EPS:
            continue
        t = p.termin
        if t.masowanie is None:
            if t.skrot:
                ostrz.append(_ostrzezenie('skrot', p, p.kg_miesa,
                                          f'{p.order_no} {p.recipe_name}: tylko skrótem (masowanie i produkcja tego samego dnia)'))
            else:
                ostrz.append(_ostrzezenie('nie_zdazy', p, p.kg_miesa,
                                          f'{p.order_no} {p.recipe_name}: nie zdąży na wyjazd {p.wyjazd:%d.%m}'))
            continue
        dni = list(reversed(_dni_wstecz(kal, t.masowanie, dzis)))   # od dziś do ostatniego terminu
        reszta = p.kg_miesa
        for limit, ponad in ((cel, False), (maks, True)):
            for d in dni:
                if reszta <= EPS:
                    break
                wolne = limit - zajete.get(d, 0.0)
                if wolne <= EPS:
                    continue
                kg = min(wolne, reszta)
                zajete[d] = zajete.get(d, 0.0) + kg
                reszta -= kg
                wynik.append(Przydzial(d, _nastepna_produkcja(kal, d), p, round(kg, 1),
                                       round(kg / p.kg_miesa * p.kg_wyrobu, 1), ponad))
        if reszta > EPS:
            ostrz.append(_ostrzezenie('nie_zdazy', p, reszta,
                                      f'{p.order_no} {p.recipe_name}: {round(reszta):,} kg mięsa nie mieści się przed wyjazdem {p.wyjazd:%d.%m}'.replace(',', ' ')))
    return _scal(wynik), ostrz


def _scal(prz: List[Przydzial]) -> List[Przydzial]:
    """Te same (dzień, potrzeba) z dwóch przebiegów → jeden wiersz."""
    out: Dict[Tuple[date, int], Przydzial] = {}
    for x in prz:
        k = (x.dzien_masowania, id(x.potrzeba))
        if k in out:
            y = out[k]
            y.kg_miesa = round(y.kg_miesa + x.kg_miesa, 1)
            y.kg_wyrobu = round(y.kg_wyrobu + x.kg_wyrobu, 1)
            y.ponad_cel = y.ponad_cel or x.ponad_cel
        else:
            out[k] = x
    return list(out.values())
