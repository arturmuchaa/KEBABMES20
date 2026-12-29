"""Przydział masowania do dni: od dziś do celu (8000 kg) po dniach masowni,
zamówienia od najbliższego wyjazdu — masownia nie stoi, gdy jest co robić
(właściciel 20.12.2026). Dopiero gdy inaczej zamówienie nie zdąży — do
maksimum (9000 kg)."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Collection, Dict, List, Optional, Tuple

from .kalendarz import Kalendarz
from .terminy import MAKS_WSTECZ, Termin, _poprzedni

EPS = 0.05


@dataclass
class Blok:
    """Paleta z rozpisu biura (albo pozycja zamówienia bez rozpisu) — w planie
    produkcji jednego dnia w całości, żeby magazyn mógł od razu zamknąć i zważyć
    karton (właściciel 21.12.2026). `linie`: {line_id, qty (całe sztuki), kg_per_unit, …}."""
    etykieta: str
    pallet_no: Optional[int]
    kg_wyrobu: float
    kg_miesa: float
    linie: List[dict] = field(default_factory=list)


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
    # Palety/pozycje w kolejności robienia; puste = potrzeba podzielna (stare wywołania).
    bloki: List[Blok] = field(default_factory=list)


@dataclass
class Przydzial:
    dzien_masowania: date
    dzien_produkcji: date
    potrzeba: Potrzeba
    kg_miesa: float
    kg_wyrobu: float
    ponad_cel: bool = False
    bloki: List[Blok] = field(default_factory=list)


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

        def wez(d: date, kg: float, ponad: bool, bloki: List[Blok]) -> None:
            zajete[d] = zajete.get(d, 0.0) + kg
            wynik.append(Przydzial(d, _nastepna_produkcja(kal, d), p, round(kg, 1),
                                   round(kg / p.kg_miesa * p.kg_wyrobu, 1), ponad, list(bloki)))

        def ciagle(kg_do: float) -> List[Tuple[date, float, bool]]:
            """Wypełnianie od dziś: do celu, potem do maksimum (podzielnie)."""
            out: List[Tuple[date, float, bool]] = []
            for limit, ponad in ((cel, False), (maks, True)):
                for d in dni:
                    if kg_do <= EPS:
                        break
                    wolne = limit - zajete.get(d, 0.0)
                    if wolne <= EPS:
                        continue
                    kg = _luz(d, min(wolne, kg_do), inni, zajete, maks, wszystkie_dni)
                    if kg <= EPS:
                        continue
                    zajete[d] = zajete.get(d, 0.0) + kg
                    kg_do -= kg
                    out.append((d, kg, ponad))
            for d, kg, _p in out:          # oddaj — wez() zajmie je jeszcze raz
                zajete[d] -= kg
            return out

        # Z blokami liczy się to, co jest w paletach — zaokrąglenia kg mięsa
        # palet nie mogą udawać „nie zdąży”.
        reszta = sum(b.kg_miesa for b in p.bloki) if p.bloki else p.kg_miesa
        if not p.bloki:
            for d, kg, ponad in ciagle(reszta):
                wez(d, kg, ponad, [])
                reszta -= kg
        for blok in p.bloki:
            kg_b = blok.kg_miesa
            miejsce = None
            for limit, ponad in ((cel, False), (maks, True)):
                miejsce = next((d for d in dni if zajete.get(d, 0.0) + kg_b <= limit + EPS
                                and _luz(d, kg_b, inni, zajete, maks, wszystkie_dni) >= kg_b - EPS), None)
                if miejsce is not None:
                    wez(miejsce, kg_b, ponad, [blok])
                    reszta -= kg_b
                    break
            if miejsce is not None:
                continue
            kawalki = ciagle(kg_b)
            for (d, kg, ponad), czesc in zip(kawalki, _podziel_blok(blok, [k for _d, k, _p in kawalki])):
                wez(d, kg, ponad, [czesc])
                reszta -= kg
            if len(kawalki) > 1:
                ostrz.append(_ostrzezenie('podzial_palety', p, kg_b,
                                          f'{p.order_no} {p.recipe_name}: paleta {blok.etykieta} podzielona na {len(kawalki)} dni — inaczej nie zdąży'))
        if reszta > EPS:
            ostrz.append(_ostrzezenie('nie_zdazy', p, reszta,
                                      f'{p.order_no} {p.recipe_name}: {round(reszta):,} kg mięsa nie mieści się przed wyjazdem {p.wyjazd:%d.%m}'.replace(',', ' ')))
    return _scal(wynik), ostrz


def bloki_z_rozpisu(linie: List[dict], palety: List[Tuple[int, str, int]]) -> List[Blok]:
    """Bloki do zrobienia z pozycji (`line_id`, `qty`, `qty_done`, `kg_per_unit`, …)
    i rozpisu palet [(pallet_no, line_id, qty)]. Zrobione sztuki zapełniają palety
    od najniższego numeru; sztuki spoza rozpisu → blok „bez palety” na pozycję.
    `kg_miesa` uzupełnia wołający (zależy od receptury)."""
    po_linii = {l['line_id']: l for l in linie}
    zrobione = {lid: int(l.get('qty_done') or 0) for lid, l in po_linii.items()}
    na_paletach: Dict[str, int] = {}
    palety_out: Dict[int, List[dict]] = {}
    for nr, lid, qty in sorted(palety, key=lambda x: x[0]):
        if lid not in po_linii:
            continue
        na_paletach[lid] = na_paletach.get(lid, 0) + int(qty)
        z = min(zrobione[lid], int(qty))
        zrobione[lid] -= z
        if int(qty) - z > 0:
            palety_out.setdefault(nr, []).append({**po_linii[lid], 'qty': int(qty) - z})
    out = [Blok(f'P{nr}', nr, round(sum(l['qty'] * float(l['kg_per_unit']) for l in ls), 3), 0.0, ls)
           for nr, ls in sorted(palety_out.items())]
    for lid, l in po_linii.items():
        poza = int(l['qty']) - na_paletach.get(lid, 0) - zrobione[lid]
        if poza > 0:
            out.append(Blok('bez palety', None, round(poza * float(l['kg_per_unit']), 3), 0.0,
                            [{**l, 'qty': poza}]))
    return out


def zdejmij_pokryte(bloki: List[Blok], kg_wyrobu: float, mix: Collection[str] = ()) -> List[Blok]:
    """Wyrób już pokryty (przyprawione, plany, masowanie w toku) zdejmuje palety
    od pierwszej — one wejdą do produkcji najpierw. Ostatnia zdejmowana częściowo
    (sztuki w górę).

    `mix`: rodzaje kebaba z kilku mięs. Przyprawione jest zwykle z samego udka, więc
    palety z mixem zdejmujemy dopiero na końcu, inaczej znika potrzeba na filet (29.12.2026)."""
    import math
    kolejnosc = sorted(range(len(bloki)), key=lambda i: any(l.get('product_type_id') in mix for l in bloki[i].linie))
    wynik: Dict[int, Blok] = {}
    zostalo = kg_wyrobu
    for i in kolejnosc:
        b = bloki[i]
        if zostalo >= b.kg_wyrobu - EPS:
            zostalo -= b.kg_wyrobu
            continue
        if zostalo > EPS:
            frac = (b.kg_wyrobu - zostalo) / b.kg_wyrobu
            linie = [{**l, 'qty': math.ceil(l['qty'] * frac - 1e-9)} for l in b.linie]
            linie = [l for l in linie if l['qty'] > 0]
            b = Blok(b.etykieta, b.pallet_no, round(sum(l['qty'] * float(l['kg_per_unit']) for l in linie), 3),
                     0.0, linie)
            zostalo = 0.0
        wynik[i] = b
    return [wynik[i] for i in sorted(wynik)]


def _podziel_blok(blok: Blok, kgs: List[float]) -> List[Blok]:
    """Część palety na każdy dzień — całe sztuki, suma sztuk = sztuki palety."""
    out: List[Blok] = []
    zostalo = {i: int(round(l['qty'])) for i, l in enumerate(blok.linie)}
    for j, kg in enumerate(kgs):
        ost = j == len(kgs) - 1
        udzial = kg / blok.kg_miesa if blok.kg_miesa else 0
        linie = []
        for i, l in enumerate(blok.linie):
            q = zostalo[i] if ost else min(zostalo[i], int(round(l['qty'] * udzial)))
            zostalo[i] -= q
            if q > 0:
                linie.append({**l, 'qty': q})
        out.append(Blok(blok.etykieta, blok.pallet_no, round(blok.kg_wyrobu * udzial, 1), round(kg, 1), linie))
    return out


WSAD_KG = 200.0          # najmniejsza masownica; 600 = 3 × 200 (wsad = kg mięsa)


def zaokraglij_wsady(prz: List[Przydzial], waznosc: int = 3
                     ) -> Tuple[Dict[Tuple[date, str], float], Dict[Tuple[date, str], float]]:
    """Kg mięsa do zamasowania per (dzień, receptura) — zawsze pełne 200 kg.

    W górę, a nadwyżka przyprawionego pokrywa następne masowanie tej receptury,
    jeśli to w ciągu `waznosc` dni. Gdy nadwyżka nie miałaby zamówienia —
    w dół, a brak dorabia następne masowanie tej receptury, ale tylko gdy ono
    jest przed terminem zamówień tego dnia; inaczej zostaje w górę."""
    import math
    surowe: Dict[str, Dict[date, float]] = {}
    termin_dnia: Dict[Tuple[date, str], date] = {}
    for x in prz:
        rid = x.potrzeba.recipe_id
        surowe.setdefault(rid, {})
        surowe[rid][x.dzien_masowania] = surowe[rid].get(x.dzien_masowania, 0.0) + x.kg_miesa
        ost = x.potrzeba.termin.masowanie or x.dzien_masowania
        k = (x.dzien_masowania, rid)
        termin_dnia[k] = min(termin_dnia.get(k, ost), ost)
    wynik: Dict[Tuple[date, str], float] = {}
    braki: Dict[Tuple[date, str], float] = {}     # kg mięsa dnia przeniesione (w dół) na następne masowanie
    for rid, dni in surowe.items():
        kolejne = sorted(dni)
        nadwyzka, z_dnia, brak = 0.0, None, 0.0
        brak_termin: Optional[date] = None      # brak niesie termin zamówień, z których powstał
        for i, d in enumerate(kolejne):
            if z_dnia is not None and (d - z_dnia).days > waznosc:
                nadwyzka = 0.0
            potrzeba = max(0.0, dni[d] + brak - nadwyzka)
            nadwyzka = max(0.0, nadwyzka - (dni[d] + brak))
            termin_d = min(termin_dnia[(d, rid)], brak_termin) if brak > EPS and brak_termin else termin_dnia[(d, rid)]
            brak, brak_termin = 0.0, None
            w_gore = math.ceil(potrzeba / WSAD_KG - 1e-6) * WSAD_KG
            w_dol = math.floor(potrzeba / WSAD_KG + 1e-6) * WSAD_KG
            nast = kolejne[i + 1] if i + 1 < len(kolejne) else None
            kg = w_gore
            if w_gore - potrzeba > EPS and not (nast and (nast - d).days <= waznosc) \
                    and nast and nast <= termin_d:
                kg, brak, brak_termin = w_dol, potrzeba - w_dol, termin_d
                braki[(d, rid)] = round(brak, 1)
            if kg > potrzeba:
                nadwyzka, z_dnia = nadwyzka + kg - potrzeba, d
            if kg > EPS:
                wynik[(d, rid)] = kg
    return wynik, braki


def przytnij_do_wsadu(kg_miesa: List[float], budzet: float) -> List[bool]:
    """Które palety dnia (w kolejności planu) mają mięso, gdy masowanie
    zaokrąglono w dół: od pierwszej, dopóki starcza; reszta czeka na następne
    masowanie — w planie produkcji nie ma palety bez przyprawionego."""
    out: List[bool] = []
    suma, stop = 0.0, False
    for kg in kg_miesa:
        if not stop and suma + kg <= budzet + EPS:
            suma += kg
            out.append(True)
        else:
            stop = True
            out.append(False)
    return out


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
            y.bloki = y.bloki + x.bloki
        else:
            out[k] = x
    return list(out.values())
