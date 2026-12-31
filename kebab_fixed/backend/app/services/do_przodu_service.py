"""Produkcja do przodu: robimy z wyprzedzeniem to, co klient prawdopodobnie zamówi (31.12.2026).

Wybrane sztuki to zamówienie klienta bez terminu z flagą `do_przodu`, więc planer,
masowanie, produkcja i etykiety działają jak zwykle. Wyrób z niego nie dostaje
stempla zamówienia: jest wolnym zapasem klienta. Prawdziwe zamówienie tego samego
odbiorcy przejmuje jego sztuki. Ilość na zamówieniu do przodu = gotowe bez
zamówienia + do zrobienia, bo pokrycie liczy wolny zapas właśnie na nie.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, transaction
from app.logging_config import get_logger
from app.utils.ids import cuid, now_iso, slugify_for_number
from app.services.client_groups_service import pule_klientow
from app.services.planowanie.prognoza import OKRES, prognoza, trafnosc

logger = get_logger(__name__)

HISTORIA_DNI = 180
WOLNE_DNI = 7
MAKS_SZTUK = 1000

Klucz = Tuple[str, float, str]      # receptura, waga, rodzaj — bez tulei: zmiana tulei to nadal ten sam popyt


def klucz(r: Dict[str, Any]) -> Klucz:
    return (r.get('recipe_id') or '', round(float(r.get('kg_per_unit') or 0), 3), r.get('product_type_id') or '')


def czy_do_przodu_cx(conn, order_no: Optional[str]) -> bool:
    return bool(order_no) and cx_query_one(
        conn, "SELECT 1 AS x FROM client_orders WHERE order_no=%s AND do_przodu", (order_no,)) is not None


# ── przejęcie przez prawdziwe zamówienie ──────────────────────────────────

def sumy_linii_cx(conn, order_id: str) -> Dict[Klucz, int]:
    out: Dict[Klucz, int] = defaultdict(int)
    for r in cx_query_all(conn, "SELECT recipe_id, kg_per_unit, product_type_id, qty FROM client_order_lines "
                                "WHERE order_id=%s AND NOT COALESCE(usluga,false)", (order_id,)):
        out[klucz(r)] += int(r['qty'] or 0)
    return dict(out)


def _przelicz_cx(conn, order_id: str) -> None:
    cx_execute(conn, """UPDATE client_orders o SET total_units=s.n, total_kg=s.kg,
                               status=CASE WHEN s.n > 0 THEN o.status ELSE 'cancelled' END
                          FROM (SELECT COALESCE(SUM(qty),0) AS n, COALESCE(SUM(total_kg),0) AS kg
                                  FROM client_order_lines WHERE order_id=%s) s WHERE o.id=%s""", (order_id, order_id))


def przejmij_cx(conn, order_id: str, przed: Optional[Dict[Klucz, int]] = None) -> int:
    """Zdejmij z zamówień do przodu to, co klient właśnie naprawdę zamówił."""
    o = cx_query_one(conn, "SELECT client_id, do_przodu FROM client_orders WHERE id=%s", (order_id,))
    if not o or o['do_przodu'] or not o['client_id']:
        return 0
    przybylo = {k: n - (przed or {}).get(k, 0) for k, n in sumy_linii_cx(conn, order_id).items()}
    przybylo = {k: n for k, n in przybylo.items() if n > 0}
    if not przybylo:
        return 0
    zdjete, ruszone = 0, set()
    for l in cx_query_all(conn, """
            SELECT l.id, l.order_id, l.qty, l.recipe_id, l.kg_per_unit, l.product_type_id
              FROM client_order_lines l JOIN client_orders o ON o.id=l.order_id
              JOIN clients c ON c.id=o.client_id JOIN clients ja ON ja.id=%s
             WHERE o.do_przodu AND o.status NOT IN ('done','cancelled') AND l.qty > 0
               AND COALESCE(NULLIF(c.group_id,''), c.id) = COALESCE(NULLIF(ja.group_id,''), ja.id)
             ORDER BY o.created_at, l.position, l.id FOR UPDATE OF l, o""", (o['client_id'],)):
        ile = min(int(l['qty']), przybylo.get(klucz(l), 0))
        if ile <= 0:
            continue
        cx_execute(conn, "UPDATE client_order_lines SET qty=qty-%s, total_kg=(qty-%s)*kg_per_unit WHERE id=%s", (ile, ile, l['id']))
        przybylo[klucz(l)] -= ile
        zdjete += ile
        ruszone.add(l['order_id'])
    for oid in sorted(ruszone):
        _przelicz_cx(conn, oid)
    if zdjete:
        logger.info('do_przodu.przejete', extra={'order_id': order_id, 'szt': zdjete})
    return zdjete


# ── stan i propozycje ─────────────────────────────────────────────────────

def _stan(pule: Dict[str, str]) -> Tuple[Dict[Tuple[str, Klucz], int], Dict[Tuple[str, Klucz], int], Dict[Tuple[str, Klucz], int]]:
    """Per (odbiorca, wyrób): wolny gotowy wyrób, sztuki w zamówieniach do przodu, reszta otwartych zamówień."""
    from app.services.order_stock_service import _PULA_ZAPASU
    from app.services.orders_service import list_orders
    wolne: Dict[Tuple[str, Klucz], int] = defaultdict(int)
    for r in query_all(f"""SELECT {_PULA_ZAPASU} AS pula, fg.recipe_id, fg.kg_per_unit, fg.product_type_id, SUM(fg.qty_available) AS qty
                             FROM finished_goods fg WHERE COALESCE(fg.qty_available,0) > 0 GROUP BY 1, 2, 3, 4"""):
        if r['pula']:
            wolne[(r['pula'], klucz(r))] += int(r['qty'] or 0)
    przod: Dict[Tuple[str, Klucz], int] = defaultdict(int)
    otwarte: Dict[Tuple[str, Klucz], int] = defaultdict(int)
    for o in list_orders(None):
        if (o.get('status') or '') in ('done', 'cancelled'):
            continue
        pula = pule.get(o.get('client_id') or '', o.get('client_id') or '')
        for l in o['lines']:
            k = (pula, klucz(l))
            wolne[k] -= int(l.get('qty_stock') or 0)
            (przod if o.get('do_przodu') else otwarte)[k] += max(0, int(l['qty'] or 0) - (0 if o.get('do_przodu') else int(l['qty_done'])))
    return {k: max(0, n) for k, n in wolne.items()}, dict(przod), dict(otwarte)


def _wolne_miejsce(dzis: date) -> List[Dict[str, Any]]:
    """Ile kg mięsa brakuje do celu masowni w najbliższych dniach roboczych."""
    from app.services import planowanie_service as plan
    kal, prz, _ostrz, zajete, u = plan.oblicz(dzis)
    kg: Dict[date, float] = defaultdict(float)
    for p in prz:
        kg[p.dzien_masowania] += p.kg_miesa
    dni = [dzis + timedelta(days=i) for i in range(WOLNE_DNI)]
    return [{'data': d.isoformat(), 'kg': round(max(0.0, u['celKg'] - zajete.get(d, 0.0) - kg[d]), 1)}
            for d in dni if kal.pracuje(d, 'masownia')]


def propozycje() -> Dict[str, Any]:
    from app.services import planowanie_service as plan
    dzis = plan._dzis()
    pule = pule_klientow()
    hist: Dict[Tuple[str, Klucz], Dict[date, float]] = defaultdict(lambda: defaultdict(float))
    opis: Dict[Tuple[str, Klucz], Dict[str, Any]] = {}
    for r in query_all("""
            SELECT o.client_id, o.client_name, o.order_date::text AS dzien, l.recipe_id, l.kg_per_unit, l.product_type_id, l.packaging_id, l.qty,
                   COALESCE(NULLIF(l.recipe_name,''), r.name, '') AS recipe_name,
                   COALESCE(NULLIF(l.product_type_name,''), pt.name, '') AS product_type_name,
                   COALESCE(NULLIF(l.packaging_name,''), p.name, '') AS packaging_name
              FROM client_orders o JOIN client_order_lines l ON l.order_id=o.id
              LEFT JOIN recipes r ON r.id=l.recipe_id LEFT JOIN product_types pt ON pt.id=l.product_type_id LEFT JOIN packaging p ON p.id=l.packaging_id
             WHERE o.status <> 'cancelled' AND NOT o.do_przodu AND NOT COALESCE(l.usluga,false) AND l.qty > 0
               AND COALESCE(o.client_id,'') <> '' AND COALESCE(l.recipe_id,'') <> ''
             ORDER BY o.order_date, o.created_at, l.position"""):
        d = plan._d(r['dzien'])
        if d is None or not dzis - timedelta(days=HISTORIA_DNI) <= d <= dzis:
            continue
        k = (pule.get(r['client_id'], r['client_id']), klucz(r))
        hist[k][d] += float(r['qty'])
        opis[k] = r                                  # ostatnie zamówienie decyduje o spółce i tulei
    gotowe, przod, otwarte = _stan(pule)
    wg_puli: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for k, z in hist.items():
        p, r = prognoza(z, dzis), opis[k]
        ile = p.szt - gotowe.get(k, 0) - przod.get(k, 0)
        if ile <= 0:
            continue
        wg_puli[k[0]].append({
            'clientId': r['client_id'], 'recipeId': r['recipe_id'], 'recipeName': r['recipe_name'],
            'productTypeId': r['product_type_id'] or '', 'productTypeName': r['product_type_name'],
            'packagingId': r['packaging_id'] or '', 'packagingName': r['packaging_name'], 'kgPerUnit': k[1][1],
            'propozycja': ile, 'gotowe': gotowe.get(k, 0), 'doPrzodu': przod.get(k, 0), 'otwarte': otwarte.get(k, 0),
            'okresy': p.okresy, 'coIleDni': p.co_ile_dni, 'ostatnio': p.ostatnio.isoformat() if p.ostatnio else None})
    klienci = []
    for pula, pozycje in wg_puli.items():
        ostatni = max((k for k in opis if k[0] == pula), key=lambda k: max(hist[k]))
        klienci.append({'id': pula, 'klient': opis[ostatni]['client_name'] or '',
                        'trafnosc': trafnosc([(z, k[1][1]) for k, z in hist.items() if k[0] == pula], dzis),
                        'pozycje': sorted(pozycje, key=lambda x: -x['propozycja'] * x['kgPerUnit'])})
    klienci.sort(key=lambda x: (-(x['trafnosc'] if x['trafnosc'] is not None else -1), x['klient']))
    return {'dzis': dzis.isoformat(), 'dni': OKRES, 'wolne': _wolne_miejsce(dzis), 'klienci': klienci}


# ── dodanie do planu ──────────────────────────────────────────────────────

def dodaj(pozycje: List[Dict[str, Any]]) -> Dict[str, Any]:
    from app.services import planowanie_service as plan
    from app.services.orders_service import _next_client_order_no, _resolve_line_names
    from app.models.orders import OrderLineCreate
    if not pozycje:
        raise HTTPException(422, 'Wybierz, co zrobić do przodu.')
    for p in pozycje:
        if not p.get('recipeId') or not 0 < int(p.get('qty') or 0) <= MAKS_SZTUK or float(p.get('kgPerUnit') or 0) <= 0:
            raise HTTPException(422, f'Podaj wyrób i liczbę sztuk od 1 do {MAKS_SZTUK}.')
    pule = pule_klientow()
    dzis = plan._dzis().isoformat()
    numery: List[str] = []
    with transaction() as conn:
        cx_execute(conn, "SELECT pg_advisory_xact_lock(202612310001)")      # dwa kliknięcia naraz nie zrobią dwóch zamówień
        gotowe, _przod, _otw = _stan(pule)
        wg_klienta: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for p in pozycje:
            wg_klienta[p.get('clientId') or ''].append(p)
        for cid in sorted(wg_klienta):
            c = cx_query_one(conn, "SELECT id, name, display_name FROM clients WHERE id=%s", (cid,))
            if not c:
                raise HTTPException(404, 'Klient nie znaleziony')
            nazwa = c['display_name'] or c['name']
            o = cx_query_one(conn, "SELECT id, order_no FROM client_orders WHERE client_id=%s AND do_przodu AND status NOT IN ('done','cancelled') "
                                   "ORDER BY created_at LIMIT 1 FOR UPDATE", (cid,))
            if not o:
                o = {'id': cuid(), 'order_no': _next_client_order_no(conn, nazwa, dzis)}
                cx_execute(conn, "INSERT INTO client_orders (id, order_no, client_id, client_name, order_date, status, notes, created_at, do_przodu) "
                                 "VALUES (%s,%s,%s,%s,%s,'confirmed','Produkcja do przodu',%s,true)", (o['id'], o['order_no'], cid, nazwa, dzis, now_iso()))
            for p in wg_klienta[cid]:
                l = OrderLineCreate(qty=int(p['qty']), kg_per_unit=float(p['kgPerUnit']), recipe_id=p['recipeId'],
                                    product_type_id=p.get('productTypeId') or '', packaging_id=p.get('packagingId') or '')
                # Wolny gotowy wyrób i tak pokryje to zamówienie — dolicz go, żeby zrobić dokładnie tyle, ile wybrano.
                ile = l.qty + gotowe.pop((pule.get(cid, cid), klucz(l.model_dump())), 0)
                stara = cx_query_one(conn, "SELECT id FROM client_order_lines WHERE order_id=%s AND recipe_id=%s AND kg_per_unit=%s "
                                           "AND COALESCE(product_type_id,'')=%s AND COALESCE(packaging_id,'')=%s LIMIT 1",
                                     (o['id'], l.recipe_id, l.kg_per_unit, l.product_type_id, l.packaging_id))
                if stara:
                    cx_execute(conn, "UPDATE client_order_lines SET qty=qty+%s, total_kg=(qty+%s)*kg_per_unit WHERE id=%s", (ile, ile, stara['id']))
                    continue
                rn, ptn, pkgn = _resolve_line_names(conn, l)
                cx_execute(conn, """INSERT INTO client_order_lines (id, order_id, position, qty, kg_per_unit, total_kg, product_type_id, product_type_name,
                                        recipe_id, recipe_name, packaging_id, packaging_name, usluga)
                                    VALUES (%s,%s,(SELECT COALESCE(MAX(position)+1,0) FROM client_order_lines WHERE order_id=%s),%s,%s,%s,%s,%s,%s,%s,%s,%s,false)""",
                           (cuid(), o['id'], o['id'], ile, l.kg_per_unit, round(ile * l.kg_per_unit, 3), l.product_type_id or None, ptn or None,
                            l.recipe_id, rn or None, l.packaging_id or None, pkgn or None))
            _przelicz_cx(conn, o['id'])
            numery.append(o['order_no'])
    logger.info('do_przodu.dodane', extra={'zamowienia': numery})
    return {'ok': True, 'zamowienia': numery}
