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
from app.services.planowanie.przydzial import Potrzeba, Przydzial, przydziel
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


def _masowanie_otwarte(dzis: date) -> Tuple[Dict[str, float], Dict[date, float]]:
    """(wyrób per receptura z niewykonanej części, kg mięsa zajęte per dzień)."""
    wyrob: Dict[str, float] = defaultdict(float)
    dni: Dict[date, float] = defaultdict(float)
    for r in query_all(
        """SELECT recipe_id, plan_date, planned_output_kg, meat_kg, COALESCE(kg_done,0) AS kg_done, status
           FROM mixing_orders
           WHERE status IN ('planned','confirmed','in_progress')
             AND (plan_date IS NULL OR plan_date >= %s OR status = 'in_progress')""",
        (dzis,),
    ):
        meat = float(r['meat_kg'] or 0)
        if meat <= 0:
            continue
        reszta = max(0.0, 1.0 - float(r['kg_done']) / meat)
        if r['recipe_id']:
            wyrob[r['recipe_id']] += float(r['planned_output_kg'] or 0) * reszta
        dni[_d(r['plan_date']) or dzis] += meat * reszta
    return dict(wyrob), dict(dni)


def _szkice_masowania(od: date, do: date) -> Dict[date, float]:
    out: Dict[date, float] = defaultdict(float)
    for r in query_all(
        "SELECT plan_date, COALESCE(SUM(meat_kg),0) AS kg FROM mixing_orders "
        "WHERE status='draft' AND plan_date BETWEEN %s AND %s GROUP BY plan_date", (od, do)):
        out[_d(r['plan_date'])] = float(r['kg'] or 0)
    return dict(out)


def potrzeby(dzis: date, kal: Kalendarz) -> Tuple[List[Potrzeba], List[dict], Dict[date, float]]:
    """Potrzeby (po pokryciu) + ostrzeżenia + kg mięsa już zajęte per dzień."""
    from app.services.orders_service import list_orders

    wyrob_mas, zajete = _masowanie_otwarte(dzis)
    pula: Dict[str, float] = defaultdict(float)
    for zrodlo in (mrs.seasoned_free_by_recipe(), mrs.active_plan_output_by_recipe(), wyrob_mas):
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
        for ln in o.get('lines', []):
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
                'line_id': ln.get('id'), 'qty': zostalo, 'kg_per_unit': kpu,
                'packaging_id': ln.get('packaging_id'), 'packaging_name': ln.get('packaging_name') or '',
                'product_type_id': ln.get('product_type_id'), 'product_type_name': ln.get('product_type_name') or '',
            })

    wynik: List[Potrzeba] = []
    ostrz: List[dict] = []
    skladniki: Dict[str, list] = {}
    for w in sorted(surowe.values(), key=lambda x: (x['wyjazd'], x['order'].get('order_no') or '')):
        rid = w['rid']
        pokryte = min(pula[rid], w['kg'])
        pula[rid] -= pokryte
        kg = w['kg'] - pokryte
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
        # Skala linii do tego, co zostało po pokryciu (kolejność: od najmniejszej).
        skala = kg / w['kg']
        wynik.append(Potrzeba(
            order_id=o['id'], order_no=o.get('order_no') or '', klient=o.get('client_name') or '',
            recipe_id=rid, recipe_name=nazwa, grupa=grupa, wyjazd=w['wyjazd'],
            kg_wyrobu=round(kg, 1), kg_miesa=round(mrs.kg_meat_from_output(kg, skladniki[rid]), 1),
            termin=termin(w['wyjazd'], kal, dzis),
            linie=[{**l, 'qty': l['qty'] * skala} for l in w['linie']],
        ))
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


def _mieso_wg_dni(prz: List[Przydzial], dzis: date, dni_mas: List[date]) -> Tuple[Dict[date, dict], List[dict]]:
    """Bilans mięsa per rodzaj dla dni masowania: zlecenia już zaplanowane + przydziały."""
    from app.services.settings_service import get_deboning_yield_pct
    uzysk = get_deboning_yield_pct()
    nazwy = mrs.material_names()
    cache: Dict[str, tuple] = {}

    def rozbij(rid: str, ptid: Optional[str], kg_wyrobu: float) -> List[dict]:
        if rid not in cache:
            prim, fb = mrs.components_for(ptid or '', rid)
            cache[rid] = (mrs.recipe_ingredients(rid), prim, fb)
        ing, prim, fb = cache[rid]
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
        pt = (p.potrzeba.linie[0].get('product_type_id') if p.potrzeba.linie else None)
        for row in rozbij(p.potrzeba.recipe_id, pt, p.kg_wyrobu):
            potrz[p.dzien_masowania][row['meat_type_id']] += row['kg_meat']

    stan_all = mrs._stock_by_type()
    surowce = {raw: mt for mt, raw in mrs.MEAT_RAW_SOURCE.items()}
    stan = {k: v for k, v in stan_all.items() if k not in surowce}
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
                           'klient': o.get('client_name') or '', 'kg': round(float(o.get('total_kg') or 0), 1),
                           'status': o.get('status') or ''})

    dni_mas = [dzis + timedelta(days=i) for i in range(0, (do - dzis).days + 1)
               if kal.pracuje(dzis + timedelta(days=i), 'masownia')]
    mieso, ostrz_miesa = _mieso_wg_dni(prz, dzis, dni_mas)
    ostrz = ostrz + ostrz_miesa

    mas_plan: Dict[date, float] = defaultdict(float)
    prod_plan: Dict[date, float] = defaultdict(float)
    ponad: Dict[date, bool] = defaultdict(bool)
    for p in prz:
        mas_plan[p.dzien_masowania] += p.kg_miesa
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
        'ostrzezenia': ostrz, 'ustawienia': u,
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

    per_rec: Dict[str, Dict[str, Any]] = {}
    for p in dzienne:
        w = per_rec.setdefault(p.potrzeba.recipe_id, {'kg': 0.0, 'nazwa': p.potrzeba.recipe_name,
                                                     'pt': (p.potrzeba.linie[0].get('product_type_id') if p.potrzeba.linie else None)})
        w['kg'] += p.kg_miesa
    ids: List[str] = []
    with transaction() as conn:
        for rid, w in sorted(per_rec.items(), key=lambda x: x[1]['nazwa']):
            oid = cuid()
            pt = cx_query_one(conn, "SELECT name FROM product_types WHERE id=%s", (w['pt'],)) if w['pt'] else None
            cx_execute(conn, """
                INSERT INTO mixing_orders (id, order_no, recipe_id, recipe_name, product_type_id, product_type_name,
                    meat_kg, planned_output_kg, kg_done, status, notes, created_at, plan_date)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,0,'draft',%s,%s,%s)""",
                (oid, next_dated_no(conn, 'MAS'), rid, w['nazwa'], w['pt'] if pt else None, (pt or {}).get('name'),
                 round(w['kg'], 1), calc_kg_output(rid, round(w['kg'], 1)), ZNACZNIK, now_iso(), dzien_masowania))
            ids.append(oid)

    wiersze = []
    for p in dzienne:
        udzial = p.kg_wyrobu / p.potrzeba.kg_wyrobu if p.potrzeba.kg_wyrobu else 0
        for l in p.potrzeba.linie:
            qty = math.ceil(l['qty'] * udzial - 1e-6)
            if qty <= 0:
                continue
            wiersze.append((czy_pilne(p.potrzeba.wyjazd, dzien_prod), p.potrzeba.grupa, -qty * l['kg_per_unit'], p, l, qty))
    wiersze.sort(key=lambda x: (not x[0], x[1], x[2]))
    dto = ProductionPlanCreate(planDate=dzien_prod.isoformat(),
                               notes=f'{ZNACZNIK} szkic z planowania — masowanie {dzien_masowania:%d.%m}',
                               lines=[PlanLineCreate(
                                   qty=qty, kgPerUnit=l['kg_per_unit'], recipeId=p.potrzeba.recipe_id,
                                   recipeName=p.potrzeba.recipe_name, productTypeId=l.get('product_type_id') or '',
                                   productTypeName=l.get('product_type_name') or '', packagingId=l.get('packaging_id') or '',
                                   packagingName=l.get('packaging_name') or '', clientOrderId=p.potrzeba.order_id,
                                   clientOrderNo=p.potrzeba.order_no, clientOrderLineId=l.get('line_id') or '',
                                   clientName=p.potrzeba.klient)
                                   for (_pil, _g, _kg, p, l, qty) in wiersze])
    plan = pps.create_plan(dto)
    plan_id = plan.get('id') if isinstance(plan, dict) else None
    pilne_linie = [l.get('line_id') for (pil, _g, _kg, _p, l, _q) in wiersze if pil]
    if plan_id and pilne_linie:
        execute("UPDATE production_plan_lines SET priorytet = true WHERE plan_id=%s AND client_order_line_id = ANY(%s)",
                (plan_id, pilne_linie))
    return {'mixingOrderIds': ids, 'productionPlanId': plan_id,
            'dzienMasowania': dzien_masowania.isoformat(), 'dzienProdukcji': dzien_prod.isoformat()}
