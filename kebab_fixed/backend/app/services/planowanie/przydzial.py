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


def kolejnosc(p: Potrzeba) -> tuple:
    """Priorytet zamówienia, potem wyjazd; remis — żółte przed białym (idzie go
    więcej, właściciel 21.12.2026)."""
    return (-p.priorytet, p.wyjazd, 0 if p.grupa == 2 else 1, p.order_no, p.recipe_name)


def _niedobor(potrz: List[Tuple[date, float]], wolne: Dict[date, float], dni: List[date]) -> float:
    """Ile kg nie zmieści się przed terminem, gdy wypełniać dni od najwcześniejszego
    według najbliższego terminu (EDF — przy wspólnym starcie optymalne)."""
    poj = {d: max(0.0, wolne.get(d, 0.0)) for d in dni}
    brak = 0.0
    for ost, kg in sorted(potrz, key=lambda x: x[0]):
        for d in dni:
            if d > ost or kg <= EPS:
                break
            k = min(poj[d], kg)
            poj[d] -= k
            kg -= k
        brak += max(0.0, kg)
    return brak


def _luz(d: date, chce: float, reszta: List[Tuple[date, float]], zajete: Dict[date, float],
         maks: float, dni: List[date]) -> float:
    """Najwięcej kg (≤ chce), które można wziąć w dniu `d`, nie powiększając
    niedoboru zamówień jeszcze nieprzydzielonych."""
    if not reszta or chce <= EPS:
        return chce
    wolne = {x: maks - zajete.get(x, 0.0) for x in dni}
    baza = _niedobor(reszta, wolne, dni)

    def ok(x: float) -> bool:
        w = dict(wolne)
        w[d] = w.get(d, 0.0) - x
        return _niedobor(reszta, w, dni) <= baza + EPS

    if ok(chce):
        return chce
    lo, hi = 0.0, chce
    for _ in range(40):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if ok(mid) else (lo, mid)
    return round(lo, 1)


def przydziel(potrzeby: List[Potrzeba], kal: Kalendarz, dzis: date, cel: float, maks: float,
              juz_zajete: Dict[date, float]) -> Tuple[List[Przydzial], List[dict]]:
    zajete: Dict[date, float] = dict(juz_zajete)
    wynik: List[Przydzial] = []
    ostrz: List[dict] = []
    kol = sorted(potrzeby, key=kolejnosc)
    terminowe = [p for p in kol if p.kg_miesa > EPS and p.termin.masowanie is not None]
    wszystkie_dni = sorted({d for p in terminowe for d in _dni_wstecz(kal, p.termin.masowanie, dzis)})
    pozostalo: Dict[int, float] = {id(p): p.kg_miesa for p in terminowe}
    for p in kol:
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
        pozostalo.pop(id(p), None)
        # Chronione: jeszcze nieprzydzielone zamówienia z WCZEŚNIEJSZYM wyjazdem —
        # tylko one mogą stracić termin przez priorytet (wariant A, 21.12.2026).
        inni = [(q.termin.masowanie, pozostalo[id(q)]) for q in terminowe
                if id(q) in pozostalo and q.wyjazd < p.wyjazd]
        dni = list(reversed(_dni_wstecz(kal, t.masowanie, dzis)))   # od dziś do ostatniego terminu
        reszta = p.kg_miesa
        for limit, ponad in ((cel, False), (maks, True)):
            for d in dni:
                if reszta <= EPS:
                    break
                wolne = limit - zajete.get(d, 0.0)
                if wolne <= EPS:
                    continue
                kg = _luz(d, min(wolne, reszta), inni, zajete, maks, wszystkie_dni)
                if kg <= EPS:
                    continue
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
