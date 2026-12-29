"""Planowanie produkcji i masowania — warstwa danych (spec 2026-12-19).

Czysta logika siedzi w `app.services.planowanie.*`; tu tylko czytanie bazy:
zamówienia, pokrycie (te same źródła co plan masowania), zajęte dni
masowni, kalendarz działów i ustawienia.
"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import material_requirements_service as mrs
from app.services.planowanie.mieso import bilans_miesa
from app.services.planowanie.kalendarz import DZIALY, Kalendarz, domyslna_grupa, domyslnie_pracuje
from app.services.planowanie.pokrycie import pokryj_masowaniem
from app.services.planowanie.przydzial import (Potrzeba, Przydzial, bloki_z_rozpisu, przydziel,
                                               przytnij_do_wsadu, zaokraglij_wsady, zdejmij_pokryte)
from app.services.planowanie.terminy import termin

USTAWIENIA_KEY = 'planowanie'
CEL_DOMYSLNY = 8000.0
MAKS_DOMYSLNY = 9000.0
STATUSY_MASOWANIA = ('planned', 'confirmed', 'in_progress')


def _dzis() -> date:
    from app.services.mixing_plan_service import _today_iso
    return date.fromisoformat(_today_iso())


def _d(v: Any) -> Optional[date]:
    if v is None or v == '':
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


# ── ustawienia ────────────────────────────────────────────────────────────

def ustawienia() -> Dict[str, float]:
    row = query_one("SELECT value FROM app_settings WHERE key = %s", (USTAWIENIA_KEY,))
    val = (row or {}).get('value') or {}
    if isinstance(val, str):
        try:
            val = json.loads(val)
        except ValueError:
            val = {}
    cel = float(val.get('celKg') or CEL_DOMYSLNY)
    maks = float(val.get('maxKg') or MAKS_DOMYSLNY)
    return {'celKg': cel, 'maxKg': max(maks, cel)}


def zapisz_ustawienia(cel: float, maks: float) -> Dict[str, float]:
    if not (0 < cel <= maks <= 20000):
        raise HTTPException(422, 'Cel musi być większy od zera i nie większy od maksimum (do 20 000 kg).')
    execute(
        """INSERT INTO app_settings (key, value, updated_at) VALUES (%s, %s::jsonb, now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()""",
        (USTAWIENIA_KEY, json.dumps({'celKg': float(cel), 'maxKg': float(maks)})),
    )
    return ustawienia()


# ── kalendarz ─────────────────────────────────────────────────────────────

def wczytaj_kalendarz(od: date, do: date) -> Kalendarz:
    nad: Dict[Tuple[date, str], bool] = {}
    lim: Dict[date, float] = {}
    for r in query_all(
        "SELECT dzien, dzial, pracuje, produkcja_kg FROM kalendarz_dzialow WHERE dzien BETWEEN %s AND %s",
        (od - timedelta(days=40), do + timedelta(days=5)),
    ):
        d = _d(r['dzien'])
        if r['pracuje'] is not None and r['dzial'] in DZIALY:
            nad[(d, r['dzial'])] = bool(r['pracuje'])
        if r['dzial'] == '_limit' and r['produkcja_kg'] is not None:
            lim[d] = float(r['produkcja_kg'])
    return Kalendarz(nad, lim)


def zapisz_dzien(dzien: date, dzial: str, pracuje: Optional[bool] = None,
                 produkcja_kg: Optional[float] = None) -> None:
    if dzial == '_limit':
        if produkcja_kg is None:
            execute("DELETE FROM kalendarz_dzialow WHERE dzien=%s AND dzial='_limit'", (dzien,))
            return
        if produkcja_kg < 0:
            raise HTTPException(422, 'Możliwości produkcji nie mogą być ujemne.')
        execute(
            """INSERT INTO kalendarz_dzialow (dzien, dzial, produkcja_kg) VALUES (%s, '_limit', %s)
               ON CONFLICT (dzien, dzial) DO UPDATE SET produkcja_kg = EXCLUDED.produkcja_kg, updated_at = now()""",
            (dzien, produkcja_kg),
        )
        return
    if dzial not in DZIALY:
        raise HTTPException(422, 'Nieznany dział.')
    if pracuje is None or bool(pracuje) == domyslnie_pracuje(dzien, dzial):
        execute("DELETE FROM kalendarz_dzialow WHERE dzien=%s AND dzial=%s", (dzien, dzial))
        return
    execute(
        """INSERT INTO kalendarz_dzialow (dzien, dzial, pracuje) VALUES (%s, %s, %s)
           ON CONFLICT (dzien, dzial) DO UPDATE SET pracuje = EXCLUDED.pracuje, updated_at = now()""",
        (dzien, dzial, bool(pracuje)),
    )


def kalendarz_miesiaca(miesiac: str) -> Dict[str, Any]:
    try:
        start = date.fromisoformat(f'{miesiac}-01')
    except ValueError:
        raise HTTPException(422, 'Miesiąc w formacie RRRR-MM.')
    koniec = (start.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
    kal = wczytaj_kalendarz(start, koniec)
    dni = []
    d = start
    while d <= koniec:
        dni.append({
            'data': d.isoformat(),
            'pracuje': {z: kal.pracuje(d, z) for z in DZIALY},
            'zmienione': {z: (d, z) in kal.nadpisania for z in DZIALY},
            'produkcjaKg': kal.limit_produkcji(d),
        })
        d += timedelta(days=1)
    return {'miesiac': miesiac, 'dni': dni}


# ── potrzeby z zamówień ───────────────────────────────────────────────────

def _grupy_receptur() -> Dict[str, Tuple[str, int]]:
    return {r['id']: (r['name'] or '', int(r['grupa_kolejnosci'] or domyslna_grupa(r['name'])))
            for r in query_all("SELECT id, name, grupa_kolejnosci FROM recipes")}


def _rodzaje_mix() -> set:
    """Rodzaje kebaba z więcej niż jednego mięsa (np. udko 95 / filet 5)."""
    return {r['id'] for r in query_all("SELECT id, components FROM product_types")
            if len(mrs.normalize_components(mrs._parse_components(r['components']), None)) > 1}


def _masowanie_otwarte(dzis: date) -> Tuple[Dict[str, Dict[date, float]], Dict[date, float]]:
    """(wyrób per receptura i dzień z niewykonanej części, kg mięsa zajęte per dzień)."""
    wyrob: Dict[str, Dict[date, float]] = defaultdict(lambda: defaultdict(float))
    dni: Dict[date, float] = defaultdict(float)
    for r in query_all(
        """SELECT recipe_id, plan_date, planned_output_kg, meat_kg, COALESCE(kg_done,0) AS kg_done, status
           FROM mixing_orders
           WHERE status IN ('planned','confirmed','in_progress')
             AND (plan_date IS NULL OR plan_date >= %s OR (status = 'in_progress' AND plan_date >= %s))""",
        (dzis, dzis - timedelta(days=STARY_PO_DNIACH)),
    ):
        meat = float(r['meat_kg'] or 0)
        if meat <= 0:
            continue
        reszta = max(0.0, 1.0 - float(r['kg_done']) / meat)
        if r['recipe_id']:
            wyrob[r['recipe_id']][_d(r['plan_date']) or dzis] += float(r['planned_output_kg'] or 0) * reszta
        dni[_d(r['plan_date']) or dzis] += meat * reszta
    return dict(wyrob), dict(dni)


def _szkice_masowania(od: date, do: date) -> Dict[date, float]:
    out: Dict[date, float] = defaultdict(float)
    for r in query_all(
        "SELECT plan_date, COALESCE(SUM(meat_kg),0) AS kg FROM mixing_orders "
        "WHERE status='draft' AND plan_date BETWEEN %s AND %s GROUP BY plan_date", (od, do)):
        out[_d(r['plan_date'])] = float(r['kg'] or 0)
    return dict(out)


# Otwarty plan/zlecenie starsze niż tyle dni to porzucony zapis, nie produkcja w toku:
# nie pokrywa zamówień, tylko trafia do zagrożeń „zamknij”.
STARY_PO_DNIACH = 2


# Mięso przyprawione czeka na produkcję najwyżej kilka dni; starszy stan to zapis bez pokrycia.
PRZYPRAWIONE_WAZNE_DNI = 3


def _przyprawione_wolne(dzis: date) -> Dict[str, float]:
    """Wolne mięso przyprawione z ostatnich dni, per receptura."""
    out: Dict[str, float] = defaultdict(float)
    for r in query_all(
        """SELECT recipe_id, COALESCE(SUM(kg_available - COALESCE(kg_reserved,0)),0) AS kg
           FROM seasoned_meat
           WHERE COALESCE(status,'') <> 'closed' AND (production_day IS NULL OR production_day >= %s)
           GROUP BY recipe_id""", (dzis - timedelta(days=PRZYPRAWIONE_WAZNE_DNI),)):
        if r.get('recipe_id'):
            out[r['recipe_id']] += float(r['kg'] or 0)
    return dict(out)


def _plany_aktywne_wyrob(dzis: date) -> Dict[str, float]:
    """Niewykonany wyrób z AKTYWNYCH planów produkcji z ostatnich dni, per receptura."""
    out: Dict[str, float] = defaultdict(float)
    for r in query_all(
        """SELECT pl.recipe_id, COALESCE(SUM((pl.qty - pl.qty_done) * pl.kg_per_unit), 0) AS kg
           FROM production_plan_lines pl JOIN production_plans pp ON pp.id = pl.plan_id
           WHERE pp.status = 'active' AND pl.qty > pl.qty_done
             AND (pp.plan_date IS NULL OR pp.plan_date >= %s)
           GROUP BY pl.recipe_id""", (dzis - timedelta(days=STARY_PO_DNIACH),)):
        if r.get('recipe_id'):
            out[r['recipe_id']] += float(r['kg'] or 0)
    return dict(out)


def potrzeby(dzis: date, kal: Kalendarz, pozostale: Optional[Dict[str, float]] = None,
             pozostale_do: Optional[date] = None
             ) -> Tuple[List[Potrzeba], List[dict], Dict[date, float]]:
    """Potrzeby (po pokryciu) + ostrzeżenia + kg mięsa już zajęte per dzień.

    `pozostale` (opcjonalnie) dostaje pokrycie bez zamówienia per receptura (kg wyrobu);
    masowania po `pozostale_do` to plan do przodu, nie nadwyżka."""
    from app.services.orders_service import list_orders

    wyrob_mas, zajete = _masowanie_otwarte(dzis)
    pula: Dict[str, float] = defaultdict(float)
    for zrodlo in (_przyprawione_wolne(dzis), _plany_aktywne_wyrob(dzis)):
        for rid, kg in zrodlo.items():
            pula[rid] += max(0.0, float(kg or 0))

    receptury = _grupy_receptur()
    surowe: Dict[Tuple[str, str], dict] = {}
    for o in list_orders(None):
        if (o.get('status') or '') in ('done', 'cancelled'):
            continue
        wyjazd = _d(o.get('delivery_date'))
        if wyjazd is None:
            continue
        for ln in sorted(o.get('lines', []), key=lambda x: (int(x.get('position') or 0), str(x.get('id') or ''))):
            rid = ln.get('recipe_id') or ''
            if not rid or ln.get('usluga'):
                continue
            zostalo = max(0.0, float(ln.get('qty') or 0) - float(ln.get('qty_done') or 0))
            kpu = float(ln.get('kg_per_unit') or 0)
            if zostalo <= 0 or kpu <= 0:
                continue
            w = surowe.setdefault((o['id'], rid), {
                'order': o, 'wyjazd': wyjazd, 'rid': rid, 'kg': 0.0, 'linie': []})
            w['kg'] += zostalo * kpu
            w['linie'].append({
                'line_id': ln.get('id'), 'qty': float(ln.get('qty') or 0), 'qty_done': float(ln.get('qty_done') or 0),
                'kg_per_unit': kpu, 'position': int(ln.get('position') or 0),
                'packaging_id': ln.get('packaging_id'), 'packaging_name': ln.get('packaging_name') or '',
                'product_type_id': ln.get('product_type_id'), 'product_type_name': ln.get('product_type_name') or '',
            })

    palety: Dict[str, List[Tuple[int, str, int]]] = defaultdict(list)
    if surowe:
        for r in query_all(
                """SELECT p.order_id, p.pallet_no, i.order_line_id, i.qty
                     FROM order_pallets p JOIN order_pallet_items i ON i.pallet_id = p.id
                    WHERE p.order_id = ANY(%s)""", (list({k[0] for k in surowe}),)):
            palety[r['order_id']].append((int(r['pallet_no']), r['order_line_id'], int(r['qty'])))

    mix = _rodzaje_mix()
    wynik: List[Potrzeba] = []
    ostrz: List[dict] = []
    skladniki: Dict[str, list] = {}
    for w in sorted(surowe.values(), key=lambda x: (x['wyjazd'], x['order'].get('order_no') or '')):
        rid = w['rid']
        pokryte = min(pula[rid], w['kg'])
        pula[rid] -= pokryte
        t = termin(w['wyjazd'], kal, dzis)
        # Po dacie wyjazdu zamówienie pojedzie, gdy będzie gotowe — pasuje każde masowanie.
        pokryte += pokryj_masowaniem(wyrob_mas.get(rid, {}), w['kg'] - pokryte, t if w['wyjazd'] >= dzis else None)
        bloki = zdejmij_pokryte(bloki_z_rozpisu(w['linie'], palety.get(w['order']['id'], [])), pokryte, mix)
        kg = sum(b.kg_wyrobu for b in bloki)
        if kg <= 0.05:
            continue
        o = w['order']
        nazwa, grupa = receptury.get(rid, (w['linie'][0].get('product_type_name') or '', 3))
        if rid not in skladniki:
            skladniki[rid] = mrs.recipe_ingredients(rid)
        if not skladniki[rid]:
            ostrz.append({'typ': 'brak_receptury', 'order_no': o.get('order_no') or '', 'recipe_name': nazwa,
                          'klient': o.get('client_name') or '', 'wyjazd': w['wyjazd'].isoformat(),
                          'kg': round(kg, 1), 'tekst': f'{nazwa}: receptura bez składu — nie da się policzyć mięsa'})
            continue
        kg_miesa = round(mrs.kg_meat_from_output(kg, skladniki[rid]), 1)
        for b in bloki:
            b.kg_miesa = round(kg_miesa * b.kg_wyrobu / kg, 1)
        if bloki:   # reszta zaokrągleń na ostatnią paletę — suma = kg mięsa potrzeby
            bloki[-1].kg_miesa = round(bloki[-1].kg_miesa + kg_miesa - sum(b.kg_miesa for b in bloki), 1)
        sztuki: Dict[str, dict] = {}
        for b in bloki:
            for l in b.linie:
                x = sztuki.setdefault(l['line_id'], {**l, 'qty': 0})
                x['qty'] += l['qty']
        wynik.append(Potrzeba(
            order_id=o['id'], order_no=o.get('order_no') or '', klient=o.get('client_name') or '',
            recipe_id=rid, recipe_name=nazwa, grupa=grupa, wyjazd=w['wyjazd'],
            kg_wyrobu=round(kg, 1), kg_miesa=kg_miesa,
            termin=t,
            linie=list(sztuki.values()), bloki=bloki,
            priorytet=int(o.get('priorytet') or 0),
        ))
    if pozostale is not None:
        for rid, dni in wyrob_mas.items():
            pula[rid] += sum(kg for d, kg in dni.items() if pozostale_do is None or d <= pozostale_do)
        pozostale.update({rid: kg for rid, kg in pula.items() if kg > 0.5})
    return wynik, ostrz, zajete


# ── widok ─────────────────────────────────────────────────────────────────

def _plany_produkcji(od: date, do: date) -> Dict[date, float]:
    out: Dict[date, float] = defaultdict(float)
    for r in query_all(
        """SELECT pp.plan_date, COALESCE(SUM(GREATEST(pl.qty - pl.qty_done, 0) * pl.kg_per_unit), 0) AS kg
           FROM production_plans pp JOIN production_plan_lines pl ON pl.plan_id = pp.id
           WHERE pp.status = 'active' AND pp.plan_date BETWEEN %s AND %s GROUP BY pp.plan_date""", (od, do)):
        out[_d(r['plan_date'])] = float(r['kg'] or 0)
    return dict(out)


def _kg_zamowienia(o: dict) -> float:
    """Suma kg zamówienia; gdy nagłówek nie ma sumy — z pozycji."""
    kg = float(o.get('total_kg') or 0)
    if kg > 0:
        return kg
    return sum(float(l.get('qty') or 0) * float(l.get('kg_per_unit') or 0) for l in (o.get('lines') or []))


def _kg_wg_rodzaju(p: Przydzial) -> Dict[str, float]:
    """kg wyrobu przydziału per rodzaj kebaba, z palet tego dnia (bez rozpisu: z pozycji zamówienia)."""
    wagi: Dict[str, float] = defaultdict(float)
    for l in ([l for b in p.bloki for l in b.linie] or p.potrzeba.linie):
        wagi[l.get('product_type_id') or ''] += float(l.get('qty') or 0) * float(l.get('kg_per_unit') or 0)
    suma = sum(wagi.values())
    if suma <= 0:
        return {'': p.kg_wyrobu}
    return {pt: p.kg_wyrobu * kg / suma for pt, kg in wagi.items()}


def _mieso_wg_dni(prz: List[Przydzial], dzis: date, dni_mas: List[date]) -> Tuple[Dict[date, dict], List[dict]]:
    """Bilans mięsa per rodzaj dla dni masowania: zlecenia już zaplanowane + przydziały."""
    from app.services.settings_service import get_deboning_yield_pct
    uzysk = get_deboning_yield_pct()
    nazwy = mrs.material_names()
    cache: Dict[Tuple[str, str], tuple] = {}

    def rozbij(rid: str, ptid: Optional[str], kg_wyrobu: float) -> List[dict]:
        # Skład mięsa zależy od rodzaju kebaba, nie od receptury: KIRMIZI robi się z samego udka i jako mix z filetem.
        k = (rid, ptid or '')
        if k not in cache:
            prim, fb = mrs.components_for(ptid or '', rid)
            cache[k] = (mrs.recipe_ingredients(rid), prim, fb)
        ing, prim, fb = cache[k]
        if not ing:
            return []
        return mrs.requirements_for_line(kg_wyrobu, ing, prim, fb, uzysk, nazwy)

    potrz: Dict[date, Dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for r in query_all(
        """SELECT recipe_id, product_type_id, plan_date, planned_output_kg, meat_kg, COALESCE(kg_done,0) AS kg_done
           FROM mixing_orders WHERE status IN ('planned','confirmed','in_progress') AND plan_date >= %s""", (dzis,)):
        meat = float(r['meat_kg'] or 0)
        if meat <= 0 or not r['recipe_id']:
            continue
        reszta = max(0.0, 1.0 - float(r['kg_done']) / meat)
        for row in rozbij(r['recipe_id'], r['product_type_id'], float(r['planned_output_kg'] or 0) * reszta):
            potrz[_d(r['plan_date'])][row['meat_type_id']] += row['kg_meat']
    for p in prz:
        for ptid, kg in _kg_wg_rodzaju(p).items():
            for row in rozbij(p.potrzeba.recipe_id, ptid, kg):
                potrz[p.dzien_masowania][row['meat_type_id']] += row['kg_meat']

    stan_all = mrs._stock_by_type()
    surowce = {raw: mt for mt, raw in mrs.MEAT_RAW_SOURCE.items()}
    stan = {k: v for k, v in stan_all.items() if k not in surowce}
    # Zlecenia wyżej liczą się do potrzeb, więc mięso zarezerwowane pod nie
    # wraca do stanu — inaczej to samo mięso odjęłoby się dwa razy.
    for r in query_all(
        """SELECT ms.material_type_id AS mt,
                  SUM(GREATEST(0, l.kg_planned - COALESCE(l.kg_actual,0))) AS kg
           FROM mixing_order_lots l JOIN mixing_orders o ON o.id = l.order_id JOIN meat_stock ms ON ms.id = l.meat_stock_id
           WHERE o.status IN ('planned','confirmed','in_progress') AND o.plan_date >= %s
           GROUP BY ms.material_type_id""", (dzis,)):
        stan[r['mt']] = stan.get(r['mt'], 0.0) + float(r['kg'] or 0)
    cwiartka = {surowce[k]: v for k, v in stan_all.items() if k in surowce}
    bil = bilans_miesa(dni_mas, potrz, stan, cwiartka, uzysk)
    ostrz = []
    for d, b in bil.items():
        for rodzaj, v in b['rodzaje'].items():
            v['nazwa'] = nazwy.get(rodzaj, rodzaj)
            if b['twarde'] and v['brak'] > 0:
                ostrz.append({'typ': 'brak_miesa', 'order_no': '', 'klient': '', 'recipe_name': '',
                              'wyjazd': None, 'kg': v['brak'], 'dzien': d.isoformat(),
                              'tekst': f"{d:%d.%m}: brakuje ok. {v['brak']:,} kg — {v['nazwa']}".replace(',', ' ')})
    return bil, ostrz


def _przydzial_json(p: Przydzial) -> dict:
    return {
        'dzienMasowania': p.dzien_masowania.isoformat(), 'dzienProdukcji': p.dzien_produkcji.isoformat(),
        'orderId': p.potrzeba.order_id, 'orderNo': p.potrzeba.order_no, 'klient': p.potrzeba.klient,
        'recipeId': p.potrzeba.recipe_id, 'recipeName': p.potrzeba.recipe_name, 'grupa': p.potrzeba.grupa,
        'wyjazd': p.potrzeba.wyjazd.isoformat(), 'kgMiesa': p.kg_miesa, 'kgWyrobu': p.kg_wyrobu,
        'ponadCel': p.ponad_cel,
    }


def oblicz(dzis: Optional[date] = None, horyzont: int = 21):
    """Wspólne wyliczenie dla widoku i szkiców: (kalendarz, przydziały, ostrzeżenia, zajęte, ustawienia)."""
    dzis = dzis or _dzis()
    kal = wczytaj_kalendarz(dzis, dzis + timedelta(days=horyzont))
    u = ustawienia()
    pot, ostrz, zajete = potrzeby(dzis, kal)
    prz, ostrz2 = przydziel(pot, kal, dzis, u['celKg'], u['maxKg'], zajete)
    return kal, prz, ostrz + ostrz2, zajete, u


def widok(od: Optional[date] = None, dni: int = 5) -> Dict[str, Any]:
    dzis = _dzis()
    od = od or dzis
    dni = max(1, min(int(dni or 5), 14))
    do = od + timedelta(days=dni - 1)
    kal, prz, ostrz, zajete, u = oblicz(dzis, max(21, (do - dzis).days + 7))
    szkice = _szkice_masowania(od, do)
    plany = _plany_produkcji(od, do)

    wyjazdy: Dict[date, List[dict]] = defaultdict(list)
    from app.services.orders_service import list_orders
    for o in list_orders(None):
        d = _d(o.get('delivery_date'))
        if d is None or not (od <= d <= do) or (o.get('status') or '') == 'cancelled':
            continue
        wyjazdy[d].append({'orderId': o['id'], 'orderNo': o.get('order_no') or '',
                           'klient': o.get('client_name') or '', 'kg': round(_kg_zamowienia(o), 1),
                           'status': o.get('status') or ''})

    dni_mas = [dzis + timedelta(days=i) for i in range(0, (do - dzis).days + 1)
               if kal.pracuje(dzis + timedelta(days=i), 'masownia')]
    mieso, ostrz_miesa = _mieso_wg_dni(prz, dzis, dni_mas)
    ostrz = ostrz + ostrz_miesa

    mas_plan: Dict[date, float] = defaultdict(float)
    prod_plan: Dict[date, float] = defaultdict(float)
    ponad: Dict[date, bool] = defaultdict(bool)
    wsady, _ow = zaokraglij_wsady(prz)
    for (dzien, _rid), kg in wsady.items():
        mas_plan[dzien] += kg
    rec = {p.potrzeba.recipe_id: (p.potrzeba.recipe_name, p.potrzeba.grupa) for p in prz}
    masowanie_dnia = [{'dzien': d.isoformat(), 'recipeId': rid, 'recipeName': rec[rid][0], 'grupa': rec[rid][1],
                       'kgMiesa': kg}
                      for (d, rid), kg in sorted(wsady.items(), key=lambda x: (x[0][0], rec[x[0][1]][1], rec[x[0][1]][0]))
                      if od <= d <= do]
    for p in prz:
        prod_plan[p.dzien_produkcji] += p.kg_wyrobu
        ponad[p.dzien_masowania] |= p.ponad_cel

    out_dni = []
    d = od
    while d <= do:
        out_dni.append({
            'data': d.isoformat(),
            'pracuje': {z: kal.pracuje(d, z) for z in DZIALY},
            'wyjazdy': sorted(wyjazdy.get(d, []), key=lambda x: -x['kg']),
            'masowanieZaplanowaneKg': round(zajete.get(d, 0.0), 1),
            'masowanieDoZaplanowaniaKg': round(mas_plan.get(d, 0.0), 1),
            'masowanieSzkicKg': round(szkice.get(d, 0.0), 1),
            'ponadCel': ponad.get(d, False),
            'produkcjaZaplanowanaKg': round(plany.get(d, 0.0), 1),
            'produkcjaDoZaplanowaniaKg': round(prod_plan.get(d, 0.0), 1),
            'limitProdukcjiKg': kal.limit_produkcji(d),
            'mieso': ({'twarde': mieso[d]['twarde'], 'rodzaje': [
                {'rodzaj': k, **v} for k, v in mieso[d]['rodzaje'].items()]} if d in mieso else None),
        })
        d += timedelta(days=1)
    return {
        'dzis': dzis.isoformat(), 'od': od.isoformat(), 'dni': out_dni,
        'przydzialy': [_przydzial_json(p) for p in prz if od <= p.dzien_masowania <= do or od <= p.dzien_produkcji <= do],
        'ostrzezenia': ostrz, 'ustawienia': u, 'masowanieDnia': masowanie_dnia,
    }


# ── szkice ────────────────────────────────────────────────────────────────

ZNACZNIK = '[planowanie]'


def czy_pilne(wyjazd: date, dzien_produkcji: date) -> bool:
    """Wyjazd następnego dnia po produkcji (albo wcześniej) → PILNE."""
    return wyjazd <= dzien_produkcji + timedelta(days=1)


def utworz_szkic(dzien_masowania: date) -> Dict[str, Any]:
    """Szkic zleceń masowania na `dzien_masowania` i szkic planu produkcji na
    następny dzień produkcji — z przydziałów planowania. Poprzedni szkic z
    planowania na te dni jest zastępowany."""
    import math

    from app.db import transaction, cx_execute, cx_query_one
    from app.models.production import PlanLineCreate, ProductionPlanCreate
    from app.services import production_plans_service as pps
    from app.services.recipes_service import calc_kg_output
    from app.utils.ids import cuid, next_dated_no, now_iso

    kal, prz, _o, _z, _u = oblicz()
    dzienne = [p for p in prz if p.dzien_masowania == dzien_masowania]
    if not dzienne:
        raise HTTPException(409, f'Na {dzien_masowania:%d.%m} planowanie nie ma nic do zamasowania.')
    dzien_prod = dzienne[0].dzien_produkcji

    # Zastąp poprzedni szkic z planowania.
    execute("DELETE FROM mixing_orders WHERE status='draft' AND plan_date=%s", (dzien_masowania,))
    for r in query_all("SELECT id FROM production_plans WHERE status='draft' AND plan_date=%s AND notes LIKE %s",
                       (dzien_prod, ZNACZNIK + '%')):
        pps.delete_plan(r['id'])

    wsady, _braki = zaokraglij_wsady(prz)
    per_rec: Dict[str, Dict[str, Any]] = {}
    for p in dzienne:
        w = per_rec.setdefault(p.potrzeba.recipe_id, {'kg': wsady.get((dzien_masowania, p.potrzeba.recipe_id), 0.0),
                                                     'nazwa': p.potrzeba.recipe_name, 'grupa': p.potrzeba.grupa,
                                                     'pt': (p.potrzeba.linie[0].get('product_type_id') if p.potrzeba.linie else None)})
    ids: List[str] = []
    with transaction() as conn:
        # Masownia: najpierw białe, potem żółte (właściciel 21.12.2026).
        kolejne = sorted(((rid, w) for rid, w in per_rec.items() if w['kg'] > 0.05),
                         key=lambda x: (x[1]['grupa'], x[1]['nazwa']))
        for seq, (rid, w) in enumerate(kolejne, start=1):
            oid = cuid()
            pt = cx_query_one(conn, "SELECT name FROM product_types WHERE id=%s", (w['pt'],)) if w['pt'] else None
            cx_execute(conn, """
                INSERT INTO mixing_orders (id, order_no, recipe_id, recipe_name, product_type_id, product_type_name,
                    meat_kg, planned_output_kg, kg_done, status, notes, created_at, plan_date, day_seq)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,0,'draft',%s,%s,%s,%s)""",
                (oid, next_dated_no(conn, 'MAS'), rid, w['nazwa'], w['pt'] if pt else None, (pt or {}).get('name'),
                 round(w['kg'], 1), calc_kg_output(rid, round(w['kg'], 1)), ZNACZNIK, now_iso(), dzien_masowania, seq))
            ids.append(oid)

    # Produkcja: białe, potem żółte; w kolorze klient po kliencie (priorytet,
    # wyjazd); u klienta palety po kolei — całe, jak z przydziału.
    # Klient w kolorze: jego najwyższy priorytet i najbliższy wyjazd — wszystkie
    # jego zamówienia razem, potem następny klient.
    klient_kl: Dict[Tuple[int, str], tuple] = {}
    for p in dzienne:
        pz = p.potrzeba
        k = (pz.grupa, pz.klient)
        klient_kl[k] = min(klient_kl.get(k, (0, date.max)), (-pz.priorytet, pz.wyjazd)) if k in klient_kl \
            else (-pz.priorytet, pz.wyjazd)
    wiersze = []
    for p in dzienne:
        pz = p.potrzeba
        mieso_na_kg = (pz.kg_miesa / pz.kg_wyrobu) if pz.kg_wyrobu else 0.0
        if p.bloki:
            jednostki = [(b.pallet_no, [(l, int(l['qty'])) for l in b.linie]) for b in p.bloki]
        else:
            udzial = p.kg_wyrobu / pz.kg_wyrobu if pz.kg_wyrobu else 0
            jednostki = [(None, [(l, math.ceil(l['qty'] * udzial - 1e-6))]) for l in pz.linie]
        for nr, linie_j in jednostki:
            linie_j = [(l, q) for l, q in linie_j if q > 0]
            if not linie_j:
                continue
            kg_m = sum(q * float(l['kg_per_unit']) for l, q in linie_j) * mieso_na_kg
            klucz = (pz.grupa, klient_kl[(pz.grupa, pz.klient)], pz.klient, -pz.priorytet, pz.wyjazd, pz.order_no,
                     nr if nr is not None else 10 ** 6, int(linie_j[0][0].get('position') or 0))
            wiersze.append((klucz, czy_pilne(pz.wyjazd, dzien_prod), p, linie_j, kg_m))
    wiersze.sort(key=lambda x: x[0])
    # Masowanie zaokrąglone w dół: palety bez przyprawionego czekają na następne
    # masowanie — nie trafiają do planu dnia (karton musi dać się zamknąć).
    budzet = {rid: sum(x[4] for x in wiersze if x[2].potrzeba.recipe_id == rid) - _braki.get((dzien_masowania, rid), 0.0)
              for rid in per_rec}
    zostaw: List[bool] = [True] * len(wiersze)
    for rid in budzet:
        idx = [i for i, x in enumerate(wiersze) if x[2].potrzeba.recipe_id == rid]
        for i, ok in zip(idx, przytnij_do_wsadu([wiersze[i][4] for i in idx], budzet[rid])):
            zostaw[i] = ok
    wiersze = [(k, pil, p, l, q) for x, ok in zip(wiersze, zostaw) if ok
               for (k, pil, p, _lj, _kg) in [x] for (l, q) in x[3]]
    scalone: list = []
    for klucz, pil, p, l, qty in wiersze:      # sąsiednie palety tej samej pozycji → jedna linia
        if scalone and scalone[-1][3].get('line_id') == l.get('line_id') and scalone[-1][2] is p:
            scalone[-1][4] += qty
        else:
            scalone.append([klucz, pil, p, l, qty])
    wiersze = [tuple(x) for x in scalone]
    dto = ProductionPlanCreate(planDate=dzien_prod.isoformat(),
                               notes=f'{ZNACZNIK} szkic z planowania — masowanie {dzien_masowania:%d.%m}',
                               lines=[PlanLineCreate(
                                   qty=qty, kgPerUnit=l['kg_per_unit'], recipeId=p.potrzeba.recipe_id,
                                   recipeName=p.potrzeba.recipe_name, productTypeId=l.get('product_type_id') or '',
                                   productTypeName=l.get('product_type_name') or '', packagingId=l.get('packaging_id') or '',
                                   packagingName=l.get('packaging_name') or '', clientOrderId=p.potrzeba.order_id,
                                   clientOrderNo=p.potrzeba.order_no, clientOrderLineId=l.get('line_id') or '',
                                   clientName=p.potrzeba.klient)
                                   for (_k, _pil, p, l, qty) in wiersze])
    plan = pps.create_plan(dto)
    plan_id = plan.get('id') if isinstance(plan, dict) else None
    pilne_linie = [l.get('line_id') for (_k, pil, _p, l, _q) in wiersze if pil]
    if plan_id and pilne_linie:
        execute("UPDATE production_plan_lines SET priorytet = true WHERE plan_id=%s AND client_order_line_id = ANY(%s)",
                (plan_id, pilne_linie))
    return {'mixingOrderIds': ids, 'productionPlanId': plan_id,
            'dzienMasowania': dzien_masowania.isoformat(), 'dzienProdukcji': dzien_prod.isoformat()}


# ── PILNE i przeniesienie reszty ──────────────────────────────────────────

def _skaluj(alloc: Any, f: float) -> Any:
    """Kopia alokacji partii z kg pomnożonymi przez f (kubełki z `parts` też)."""
    if isinstance(alloc, dict):
        return {k: (round(float(v) * f, 3) if k == 'kg' and isinstance(v, (int, float)) and not isinstance(v, bool)
                    else _skaluj(v, f)) for k, v in alloc.items()}
    if isinstance(alloc, list):
        return [_skaluj(v, f) for v in alloc]
    return alloc


def _alok(v: Any) -> dict:
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except ValueError:
            return {}
    return v if isinstance(v, dict) else {}


def ustaw_priorytet(plan_id: str, line_id: str, priorytet: bool) -> Dict[str, Any]:
    from app.db import execute_returning
    row = execute_returning(
        "UPDATE production_plan_lines SET priorytet=%s WHERE id=%s AND plan_id=%s RETURNING id",
        (bool(priorytet), line_id, plan_id))
    if not row:
        raise HTTPException(404, 'Pozycja planu nie znaleziona')
    return {'ok': True, 'priorytet': bool(priorytet)}


def nastepny_dzien_produkcji(po: date) -> date:
    kal = wczytaj_kalendarz(po, po + timedelta(days=30))
    d = po + timedelta(days=1)
    for _ in range(30):
        if kal.pracuje(d, 'produkcja'):
            return d
        d += timedelta(days=1)
    return po + timedelta(days=1)


def przenies_reszte(plan_id: str, dzien: Optional[date] = None) -> Dict[str, Any]:
    """Niezrobione sztuki (qty − qty_done) → plan następnego dnia produkcji.

    Ta sama receptura, partie i palety; `przeniesiono_z` = dzień źródłowy;
    PILNE, gdy wyjazd zamówienia jest najpóźniej dzień po dniu docelowym.
    Pozycja bez żadnej zrobionej sztuki przechodzi w całości (bez kopii)."""
    from app.db import cx_execute, cx_query_all, cx_query_one, transaction
    from app.utils.ids import cuid, next_dated_no, now_iso

    with transaction() as conn:
        plan = cx_query_one(conn, "SELECT * FROM production_plans WHERE id=%s FOR UPDATE", (plan_id,))
        if not plan:
            raise HTTPException(404, 'Plan nie znaleziony')
        zrodlo_dzien = _d(plan['plan_date'])
        cel_dzien = dzien or nastepny_dzien_produkcji(zrodlo_dzien)
        linie = cx_query_all(conn,
            """SELECT l.*, o.delivery_date FROM production_plan_lines l
               LEFT JOIN client_orders o ON o.id = l.client_order_id
               WHERE l.plan_id=%s AND l.qty > COALESCE(l.qty_done,0) ORDER BY l.position, l.id FOR UPDATE OF l""",
            (plan_id,))
        if not linie:
            return {'planId': None, 'dzien': cel_dzien.isoformat(), 'linie': 0}
        cel = cx_query_one(conn,
            """SELECT * FROM production_plans WHERE plan_date=%s AND status IN ('active','draft') AND id<>%s
               ORDER BY (status='active') DESC, created_at LIMIT 1""", (cel_dzien, plan_id))
        if not cel:
            cel = cx_query_one(conn,
                """INSERT INTO production_plans (id, plan_no, plan_date, total_kg, total_units, status, notes, created_at)
                   VALUES (%s,%s,%s,0,0,'draft',%s,%s) RETURNING *""",
                (cuid(), next_dated_no(conn, 'PROD', cel_dzien.isoformat()), cel_dzien,
                 f'Reszta z {zrodlo_dzien:%d.%m}', now_iso()))
        poz = int((cx_query_one(conn, "SELECT COALESCE(MAX(position),0) AS m FROM production_plan_lines WHERE plan_id=%s",
                                (cel['id'],)) or {}).get('m') or 0)
        for l in linie:
            poz += 1
            reszta = int(l['qty']) - int(l['qty_done'] or 0)
            wyj = _d(l.get('delivery_date'))
            pilne = bool(l.get('priorytet')) or (wyj is not None and czy_pilne(wyj, cel_dzien))
            if not int(l['qty_done'] or 0):
                cx_execute(conn, """UPDATE production_plan_lines SET plan_id=%s, position=%s, priorytet=%s,
                                    przeniesiono_z=COALESCE(przeniesiono_z, %s) WHERE id=%s""",
                           (cel['id'], poz, pilne, zrodlo_dzien, l['id']))
                continue
            alloc = _alok(l.get('batch_allocation'))
            f_nowa = reszta / float(l['qty'])
            nid = cuid()
            cx_execute(conn, """
                INSERT INTO production_plan_lines (id, plan_id, qty, kg_per_unit, total_kg, product_type_id, product_type_name,
                    recipe_id, recipe_name, packaging_id, packaging_name, seasoned_batch_id, seasoned_batch_no,
                    seasoned_batch_nos, batch_allocation, client_order_id, client_order_no, client_name, kg_assigned,
                    status, client_order_line_id, qty_done, worker_entries, position, priorytet, przeniesiono_z)
                SELECT %s, %s, %s, kg_per_unit, %s * kg_per_unit, product_type_id, product_type_name,
                    recipe_id, recipe_name, packaging_id, packaging_name, seasoned_batch_id, seasoned_batch_no,
                    seasoned_batch_nos, %s::jsonb, client_order_id, client_order_no, client_name, %s * kg_per_unit,
                    'PLANNED', client_order_line_id, 0, '[]'::jsonb, %s, %s, %s
                FROM production_plan_lines WHERE id=%s""",
                (nid, cel['id'], reszta, reszta, json.dumps(_skaluj(alloc, f_nowa)), reszta, poz, pilne,
                 zrodlo_dzien, l['id']))
            cx_execute(conn, "INSERT INTO plan_line_pallets (plan_line_id, pallet_id, position) "
                             "SELECT %s, pallet_id, position FROM plan_line_pallets WHERE plan_line_id=%s", (nid, l['id']))
            zrobione = int(l['qty_done'])
            cx_execute(conn, """UPDATE production_plan_lines SET qty=%s, total_kg=%s * kg_per_unit,
                                kg_assigned=%s * kg_per_unit, batch_allocation=%s::jsonb WHERE id=%s""",
                       (zrobione, zrobione, zrobione, json.dumps(_skaluj(alloc, 1 - f_nowa)), l['id']))
        for pid in (plan_id, cel['id']):
            cx_execute(conn, """UPDATE production_plans p SET
                  total_kg = COALESCE((SELECT SUM(qty*kg_per_unit) FROM production_plan_lines WHERE plan_id=p.id),0),
                  total_units = COALESCE((SELECT SUM(qty) FROM production_plan_lines WHERE plan_id=p.id),0)
                WHERE id=%s""", (pid,))
    return {'planId': cel['id'], 'dzien': cel_dzien.isoformat(), 'linie': len(linie)}


# ── wskaźniki i zagrożenia ────────────────────────────────────────────────

DZIEN_START_H, DZIEN_MINUT = 6, 600      # zmiana 6:00–16:00 (ocena tempa)


def _teraz_lokalnie() -> datetime:
    from zoneinfo import ZoneInfo
    return datetime.now(ZoneInfo('Europe/Warsaw'))


def _wykonanie_dni(od: date, do: date) -> Dict[date, Dict[str, Dict[str, float]]]:
    out: Dict[date, Dict[str, Dict[str, float]]] = defaultdict(
        lambda: {'masowanie': {'plan_kg': 0.0, 'wykonane_kg': 0.0}, 'produkcja': {'plan_kg': 0.0, 'wykonane_kg': 0.0}})
    for r in query_all(
        """SELECT plan_date, COALESCE(SUM(meat_kg),0) AS plan, COALESCE(SUM(LEAST(COALESCE(kg_done,0), meat_kg)),0) AS wyk
           FROM mixing_orders WHERE status IN ('planned','confirmed','in_progress','done')
             AND plan_date BETWEEN %s AND %s GROUP BY plan_date""", (od, do)):
        out[_d(r['plan_date'])]['masowanie'] = {'plan_kg': float(r['plan']), 'wykonane_kg': float(r['wyk'])}
    for r in query_all(
        """SELECT pp.plan_date,
                  COALESCE(SUM(pl.qty * pl.kg_per_unit),0) AS plan,
                  COALESCE(SUM(LEAST((SELECT count(*) FROM finished_units fu
                                      WHERE fu.plan_line_id = pl.id AND fu.produced_at IS NOT NULL), pl.qty)
                               * pl.kg_per_unit),0) AS wyk
           FROM production_plans pp JOIN production_plan_lines pl ON pl.plan_id = pp.id
           WHERE pp.status IN ('active','done') AND pp.plan_date BETWEEN %s AND %s GROUP BY pp.plan_date""", (od, do)):
        out[_d(r['plan_date'])]['produkcja'] = {'plan_kg': float(r['plan']), 'wykonane_kg': float(r['wyk'])}
    return out


def wskazniki(teraz: Optional[datetime] = None) -> Dict[str, Any]:
    from app.services.planowanie.wskazniki import ocena_tempa, podpowiedzi_zamiany, wspolczynnik

    dzis = _dzis()
    teraz = teraz or _teraz_lokalnie()
    minuty = max(0.0, (teraz.hour - DZIEN_START_H) * 60 + teraz.minute) if teraz.date() == dzis else DZIEN_MINUT
    wyk = _wykonanie_dni(dzis - timedelta(days=30), dzis)

    def okres(n: int, dzial: str):
        dni = [wyk[d][dzial] for d in list(wyk) if dzis - timedelta(days=n) <= d < dzis]
        return wspolczynnik(dni)

    dz = wyk[dzis]
    dzis_json = {z: {'planKg': round(dz[z]['plan_kg']), 'wykonaneKg': round(dz[z]['wykonane_kg']),
                     'tempo': ocena_tempa(dz[z]['plan_kg'], dz[z]['wykonane_kg'], minuty, DZIEN_MINUT)}
                 for z in ('masowanie', 'produkcja')}
    dni_wykres = []
    for i in range(14, 0, -1):
        d = dzis - timedelta(days=i)
        if d not in wyk:
            continue
        w = wyk[d]
        dni_wykres.append({'data': d.isoformat(), **{
            z: (round(min(w[z]['wykonane_kg'], w[z]['plan_kg']) / w[z]['plan_kg'], 4) if w[z]['plan_kg'] > 0 else None)
            for z in ('masowanie', 'produkcja')}})

    zag: List[dict] = []

    def dodaj(typ: str, waga: int, tekst: str, **kw):
        zag.append({'typ': typ, 'waga': waga, 'tekst': tekst, **kw})

    # 1. wyjazd dziś/jutro bez kompletu
    from app.services.orders_service import list_orders
    for o in list_orders(None):
        d = _d(o.get('delivery_date'))
        if d is None or (o.get('status') or '') in ('done', 'cancelled') or d > dzis + timedelta(days=1) or d < dzis:
            continue
        brak = float((o.get('fulfillment') or {}).get('remaining_kg') or 0)
        if brak > 0.5:
            dodaj('wyjazd_bez_kompletu', 3, f"{o.get('order_no')} {o.get('client_name') or ''}: wyjazd "
                  f"{'dziś' if d == dzis else 'jutro'}, brakuje {round(brak):,} kg wyrobu".replace(',', ' '),
                  orderId=o['id'])
    # 2. tempo dnia
    for z, nazwa in (('masowanie', 'Masowanie'), ('produkcja', 'Produkcja')):
        if dzis_json[z]['tempo'] == 'zagrożone':
            dodaj(f'tempo_{z}', 2, f"{nazwa} dziś za wolno: {dzis_json[z]['wykonaneKg']:,} z {dzis_json[z]['planKg']:,} kg"
                  .replace(',', ' '))
    # 3. plan na najbliższe dni: ostrzeżenia, ponad cel, nieaktualne szkice, zmiany zamówień
    kal, prz, ostrz, zajete, u = oblicz(dzis)
    dni_mas = [dzis + timedelta(days=i) for i in range(0, 8) if kal.pracuje(dzis + timedelta(days=i), 'masownia')]
    ostrz = ostrz + _mieso_wg_dni(prz, dzis, dni_mas)[1]
    for o in ostrz:
        waga = 3 if o['typ'] in ('nie_zdazy', 'brak_miesa') else 2
        dodaj(o['typ'], waga, o['tekst'])
    per_dzien: Dict[date, float] = defaultdict(float)
    per_dzien_rec: Dict[Tuple[date, str], float] = defaultdict(float)
    for (dzien, rid), kg in zaokraglij_wsady(prz)[0].items():   # szkic masuje pełne wsady
        per_dzien[dzien] += kg
        per_dzien_rec[(dzien, rid)] += kg
    for d, kg in sorted(per_dzien.items()):
        if kg + zajete.get(d, 0) > u['celKg'] + 0.5:
            dodaj('ponad_cel', 2, f"{d:%d.%m}: masowanie {round(kg + zajete.get(d, 0)):,} kg — ponad cel {round(u['celKg']):,} kg"
                  .replace(',', ' '), dzien=d.isoformat())
    for r in query_all("""SELECT plan_date, recipe_id, recipe_name, SUM(meat_kg) AS kg FROM mixing_orders
                          WHERE status='draft' GROUP BY plan_date, recipe_id, recipe_name"""):
        d = _d(r['plan_date'])
        if d < dzis:
            dodaj('szkic_zalegly', 1, f"Niezatwierdzony szkic masowania z {d:%d.%m} ({r['recipe_name']}) — usuń albo przenieś",
                  dzien=d.isoformat())
        elif abs(float(r['kg']) - per_dzien_rec.get((d, r['recipe_id']), 0.0)) > max(5.0, 0.01 * float(r['kg'])):
            dodaj('szkic_nieaktualny', 2, f"Szkic masowania {d:%d.%m} ({r['recipe_name']}) jest nieaktualny — "
                  f"zamówienia się zmieniły, utwórz szkic ponownie", dzien=d.isoformat())
    zaplanowane = {r['client_order_id'] for r in query_all(
        """SELECT DISTINCT pl.client_order_id FROM production_plan_lines pl JOIN production_plans pp ON pp.id = pl.plan_id
           WHERE pp.status = 'active' AND pl.client_order_id IS NOT NULL AND pl.client_order_id <> ''""")}
    per_zam: Dict[str, Dict[str, Any]] = {}
    for p in prz:
        if p.potrzeba.order_id in zaplanowane:
            z = per_zam.setdefault(p.potrzeba.order_id, {'no': p.potrzeba.order_no, 'kg': 0.0, 'dzien': p.dzien_masowania})
            z['kg'] += p.kg_wyrobu
            z['dzien'] = min(z['dzien'], p.dzien_masowania)
    for oid, z in per_zam.items():
        dodaj('zmiana_zamowienia', 2, f"{z['no']}: +{round(z['kg']):,} kg niezaplanowane (zmiana zamówienia) — "
              f"zamasować najpóźniej {z['dzien']:%d.%m}".replace(',', ' '), orderId=oid)
    # 4. niedokończona produkcja z minionych dni
    for r in query_all("""SELECT pp.id, pp.plan_no, pp.plan_date, SUM(pl.qty - pl.qty_done) AS szt
                          FROM production_plans pp JOIN production_plan_lines pl ON pl.plan_id = pp.id
                          WHERE pp.status = 'active' AND pp.plan_date < %s AND pl.qty > pl.qty_done
                          GROUP BY pp.id, pp.plan_no, pp.plan_date""", (dzis,)):
        if _d(r['plan_date']) < dzis - timedelta(days=STARY_PO_DNIACH):
            dodaj('stary_plan', 2, f"{r['plan_no']} ({_d(r['plan_date']):%d.%m}): stary otwarty plan, {int(r['szt'])} szt. "
                  f"nieodhaczone — zamknij (nie liczy się do planowania)", planId=r['id'])
            continue
        dodaj('reszta_produkcji', 2, f"{r['plan_no']} ({_d(r['plan_date']):%d.%m}): {int(r['szt'])} szt. niezrobione — "
              f"przenieś na kolejny dzień", planId=r['id'])
    for r in query_all("""SELECT id, order_no, plan_date, recipe_name FROM mixing_orders
                          WHERE status IN ('planned','confirmed','in_progress') AND plan_date < %s
                          ORDER BY plan_date, order_no""", (dzis - timedelta(days=STARY_PO_DNIACH),)):
        dodaj('stare_masowanie', 2, f"{r['order_no']} ({_d(r['plan_date']):%d.%m}, {r['recipe_name'] or ''}): "
              f"stare otwarte zlecenie masowania — zamknij (nie liczy się do planowania)", mixingOrderId=r['id'])
    # Produkcja bez przyprawionego w programie: partia z etykiety nie miała kg przy skanie.
    for r in query_all("""SELECT COALESCE(fu.batch_no,'') AS partia,
                                 COUNT(*) AS szt, SUM(fu.seasoned_brak_kg) AS kg
                          FROM finished_units fu
                          WHERE fu.seasoned_brak_kg > 0.001 AND fu.seasoned_brak_rozliczony_at IS NULL
                            AND fu.produced_at >= %s
                          GROUP BY 1 ORDER BY 1""", (dzis - timedelta(days=PRZYPRAWIONE_WAZNE_DNI),)):
        dodaj('brak_przyprawionego', 1, f"Partia {r['partia'] or '(bez numeru)'} z etykiety: brakuje {float(r['kg']):g} kg "
              f"przyprawionego w programie ({int(r['szt'])} szt.) — sprawdź, co poszło do produkcji, i wyjaśnij w zamknięciu dnia",
              partia=r['partia'])
    # 5. masownia na bieżąco: zamiana receptur / nadwyżka półproduktu
    brak: Dict[str, float] = defaultdict(float)
    na_kiedy = dzis          # najpóźniejsze masowanie, które jeszcze pomoże brakującym
    for p in prz:
        if p.dzien_masowania <= dzis + timedelta(days=3):
            brak[p.potrzeba.recipe_id] += p.kg_miesa
            na_kiedy = max(na_kiedy, p.potrzeba.termin.masowanie or dzis)
    pozostale: Dict[str, float] = {}
    potrzeby(dzis, kal, pozostale, na_kiedy)
    from app.services import material_requirements_service as _mrs
    nadwyzka = {rid: _mrs.kg_meat_from_output(kg, _mrs.recipe_ingredients(rid)) for rid, kg in pozostale.items()}
    zlecenia = [{**r, 'rozpoczete': bool(r['rozpoczete'])} for r in query_all(
        """SELECT o.id, o.order_no, o.recipe_id, o.recipe_name, o.meat_kg, COALESCE(o.kg_done,0) AS kg_done, o.plan_date,
                  EXISTS (SELECT 1 FROM mixing_charges c WHERE c.order_id = o.id AND c.status <> 'cancelled') AS rozpoczete
           FROM mixing_orders o WHERE o.status IN ('planned','confirmed') AND o.plan_date BETWEEN %s AND %s""", (dzis, na_kiedy))]
    nazwy = {rid: n for rid, (n, _g) in _grupy_receptur().items()}
    for x in podpowiedzi_zamiany(zlecenia, nadwyzka, dict(brak), nazwy):
        zag.append(x)
    zag.sort(key=lambda z: -z['waga'])
    return {
        'dzis': dzis_json,
        'okres7': {z: okres(7, z) for z in ('masowanie', 'produkcja')},
        'okres30': {z: okres(30, z) for z in ('masowanie', 'produkcja')},
        'dni': dni_wykres, 'zagrozenia': zag,
    }
