"""Inwentaryzacja — spis z natury na kartce, przepisanie, zatwierdzenie (wariant B).

Spis robi się po zakończonej produkcji i przepisuje tego samego wieczoru:
zatwierdzenie USTAWIA stan na wartość ze spisu, a różnica liczy się od stanu
bieżącego (nie od chwili utworzenia spisu). `stan_systemu` w wierszu jest
tylko podglądem/protokołem.
"""
from __future__ import annotations

import json
from datetime import date
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, query_one, transaction
from app.utils.ids import cuid

SEKCJE = ('surowiec', 'mieso', 'przyprawione', 'uboczne', 'przyprawy', 'opakowania', 'wyrob')
EPS = 0.001


def _num(v: Any) -> Optional[float]:
    return None if v is None else round(float(v), 3)


def _wiersz_json(r: Dict[str, Any]) -> Dict[str, Any]:
    return {
        'id': r['id'], 'sekcja': r['sekcja'], 'lp': int(r['lp']), 'refTyp': r['ref_typ'], 'refId': r['ref_id'],
        'nazwa': r['nazwa'] or '', 'partia': r['partia'] or '', 'data': str(r['data']) if r.get('data') else None,
        'jednostka': r['jednostka'], 'stanSystemu': _num(r['stan_systemu']), 'policzono': _num(r['policzono']),
        'dopisany': bool(r['dopisany']), 'ref': r.get('ref') or {}, 'uwagi': r.get('uwagi'),
    }


def _spis_json(s: Dict[str, Any]) -> Dict[str, Any]:
    return {'id': s['id'], 'numer': s['numer'], 'dataSpisu': str(s['data_spisu']), 'liczacy': s['liczacy'],
            'status': s['status'], 'utworzono': str(s['utworzono']),
            'zatwierdzono': str(s['zatwierdzono']) if s.get('zatwierdzono') else None,
            'zatwierdzil': s.get('zatwierdzil')}


# ── pozycje bieżących stanów, w kolejności arkusza ───────────────────────

def _pozycje_cx(conn) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []

    def dodaj(sekcja, rows, ref_typ, ref_id, nazwa, partia, data, jedn, stan, ref=lambda r: {}):
        for r in rows:
            out.append({'sekcja': sekcja, 'ref_typ': ref_typ, 'ref_id': ref_id(r), 'nazwa': nazwa(r) or '',
                        'partia': partia(r) or '', 'data': data(r), 'jednostka': jedn(r) or 'kg',
                        'stan': float(stan(r) or 0), 'ref': {k: v for k, v in ref(r).items() if v}})

    dodaj('surowiec', cx_query_all(conn, """SELECT id, internal_batch_no, material_name, material_type_id, supplier_name, received_date, kg_available
            FROM raw_batches WHERE kg_available > %s ORDER BY received_date NULLS LAST, internal_batch_no""", (EPS,)),
          'raw', lambda r: r['id'], lambda r: ' · '.join(x for x in (r['material_name'], r['supplier_name']) if x),
          lambda r: r['internal_batch_no'], lambda r: r['received_date'], lambda r: 'kg', lambda r: r['kg_available'],
          lambda r: {'materialTypeId': r['material_type_id']})
    dodaj('mieso', cx_query_all(conn, """SELECT id, lot_no, material_name, material_type_id, production_date, kg_available FROM meat_stock
            WHERE kg_available > %s ORDER BY material_name NULLS LAST, production_date NULLS LAST, lot_no""", (EPS,)),
          'meat', lambda r: r['id'], lambda r: r['material_name'], lambda r: r['lot_no'], lambda r: r['production_date'],
          lambda r: 'kg', lambda r: r['kg_available'], lambda r: {'materialTypeId': r['material_type_id']})
    dodaj('przyprawione', cx_query_all(conn, """SELECT id, batch_no, recipe_id, recipe_name, production_day, kg_available FROM seasoned_meat
            WHERE COALESCE(status,'') <> 'closed' AND kg_available > %s
            ORDER BY recipe_name NULLS LAST, production_day NULLS LAST, batch_no""", (EPS,)),
          'seasoned', lambda r: r['id'], lambda r: r['recipe_name'], lambda r: r['batch_no'], lambda r: r['production_day'],
          lambda r: 'kg', lambda r: r['kg_available'], lambda r: {'recipeId': r['recipe_id']})
    dodaj('uboczne', cx_query_all(conn, """SELECT kind, SUM(kg) AS kg FROM byproduct_lots WHERE status='open'
            GROUP BY kind HAVING SUM(kg) > %s ORDER BY kind""", (EPS,)),
          'byproduct_kind', lambda r: r['kind'], lambda r: r['kind'], lambda r: '', lambda r: None,
          lambda r: 'kg', lambda r: r['kg'], lambda r: {'kind': r['kind']})
    dodaj('przyprawy', cx_query_all(conn, """SELECT s.id, s.batch_no, s.ingredient_id, s.ingredient_name, s.received_date, s.expiry_date,
                   s.qty_available, i.unit FROM ingredient_stock s LEFT JOIN ingredients i ON i.id = s.ingredient_id
            WHERE s.qty_available > %s ORDER BY s.ingredient_name, s.received_date NULLS LAST""", (EPS,)),
          'ingredient', lambda r: r['id'], lambda r: r['ingredient_name'], lambda r: r['batch_no'],
          lambda r: r['expiry_date'] or r['received_date'], lambda r: r['unit'] or 'kg', lambda r: r['qty_available'],
          lambda r: {'ingredientId': r['ingredient_id']})
    dodaj('opakowania', cx_query_all(conn, """SELECT id, code, name, type, unit, expiry_date, kg_available FROM packaging
            WHERE kg_available > %s ORDER BY type, name, created_at""", (EPS,)),
          'packaging', lambda r: r['id'], lambda r: r['name'], lambda r: r['code'], lambda r: r['expiry_date'],
          lambda r: r['unit'] or 'szt', lambda r: r['kg_available'], lambda r: {'type': r['type']})
    dodaj('wyrob', cx_query_all(conn, """SELECT id, carton_no, recipe_name, product_type_name, kg_per_unit, packed_qty, created_at
            FROM stock_cartons WHERE status='open' AND packed_qty > 0 ORDER BY carton_no""", ()),
          'carton', lambda r: r['id'],
          lambda r: f"{r['recipe_name'] or ''} {r['product_type_name'] or ''} {_kg(r['kg_per_unit'])} kg".strip(),
          lambda r: f"K/{r['carton_no']}", lambda r: r['created_at'], lambda r: 'szt', lambda r: r['packed_qty'])
    dodaj('wyrob', cx_query_all(conn, """SELECT fu.recipe_id, fu.product_type_id, fu.weight_kg, COUNT(*) AS szt,
                   MAX(r.name) AS recipe_name, MAX(pt.name) AS pt_name
            FROM finished_units fu LEFT JOIN recipes r ON r.id = fu.recipe_id
            LEFT JOIN product_types pt ON pt.id = fu.product_type_id
            WHERE fu.status IN ('produced','packed') AND fu.carton_id IS NULL
            GROUP BY fu.recipe_id, fu.product_type_id, fu.weight_kg ORDER BY 5, 6, 3""", ()),
          'units_group', lambda r: f"{r['recipe_id'] or ''}|{r['product_type_id'] or ''}|{_kg(r['weight_kg'])}",
          lambda r: f"{r['recipe_name'] or ''} {r['pt_name'] or ''} {_kg(r['weight_kg'])} kg — luzem".strip(),
          lambda r: '', lambda r: None, lambda r: 'szt', lambda r: r['szt'])
    return out


def _kg(v: Any) -> str:
    f = float(v or 0)
    return str(int(f)) if f == int(f) else f"{f:g}"


def _numer_cx(conn, d: date) -> str:
    cx_execute(conn, "SELECT pg_advisory_xact_lock(hashtext('inwentaryzacja_numer'))")
    suf = f"/{d.month:02d}/{d.year % 100:02d}"
    n = cx_query_one(conn, "SELECT count(*) AS n FROM inwentaryzacje WHERE numer LIKE %s", (f"INW/%{suf}",))['n']
    return f"INW/{int(n) + 1}{suf}"


def utworz_spis(data_spisu: str, liczacy: str) -> Dict[str, Any]:
    try:
        d = date.fromisoformat(str(data_spisu)[:10])
    except ValueError:
        raise HTTPException(400, 'Nieprawidłowa data spisu')
    sid = cuid()
    with transaction() as conn:
        numer = _numer_cx(conn, d)
        cx_execute(conn, "INSERT INTO inwentaryzacje(id, numer, data_spisu, liczacy) VALUES (%s,%s,%s,%s)",
                   (sid, numer, d, (liczacy or '').strip()))
        lp: Dict[str, int] = {}
        for p in _pozycje_cx(conn):
            lp[p['sekcja']] = lp.get(p['sekcja'], 0) + 1
            cx_execute(conn, """INSERT INTO inwentaryzacja_wiersze
                (id, spis_id, sekcja, lp, ref_typ, ref_id, nazwa, partia, data, jednostka, stan_systemu, ref)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb)""",
                (cuid(), sid, p['sekcja'], lp[p['sekcja']], p['ref_typ'], p['ref_id'], p['nazwa'], p['partia'],
                 p['data'], p['jednostka'], round(p['stan'], 3), json.dumps(p['ref'])))
    return pobierz_spis(sid)


def pobierz_spis(spis_id: str) -> Dict[str, Any]:
    s = query_one("SELECT * FROM inwentaryzacje WHERE id=%s", (spis_id,))
    if not s:
        raise HTTPException(404, 'Spis nie znaleziony')
    rows = query_all("SELECT * FROM inwentaryzacja_wiersze WHERE spis_id=%s", (spis_id,))
    kol = {k: i for i, k in enumerate(SEKCJE)}
    rows.sort(key=lambda r: (kol.get(r['sekcja'], 99), int(r['lp'])))
    return {**_spis_json(s), 'wiersze': [_wiersz_json(r) for r in rows]}


def lista_spisow() -> List[Dict[str, Any]]:
    out = []
    for s in query_all("""SELECT s.*, (SELECT count(*) FROM inwentaryzacja_wiersze w WHERE w.spis_id=s.id) AS pozycji,
                                 (SELECT count(*) FROM inwentaryzacja_wiersze w WHERE w.spis_id=s.id AND w.policzono IS NOT NULL) AS wpisanych
                          FROM inwentaryzacje s ORDER BY s.utworzono DESC, s.numer DESC"""):
        out.append({**_spis_json(s), 'pozycji': int(s['pozycji']), 'wpisanych': int(s['wpisanych'])})
    return out


# ── wpisy ────────────────────────────────────────────────────────────────

def _szkic_cx(conn, spis_id: str) -> Dict[str, Any]:
    s = cx_query_one(conn, "SELECT * FROM inwentaryzacje WHERE id=%s FOR UPDATE", (spis_id,))
    if not s:
        raise HTTPException(404, 'Spis nie znaleziony')
    if s['status'] != 'szkic':
        raise HTTPException(409, 'Spis już zatwierdzony — nie można go zmieniać')
    return s


def _sprawdz_ilosc(v: Optional[float]) -> Optional[float]:
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise HTTPException(400, 'Nieprawidłowa liczba')
    if f != f or f < 0:
        raise HTTPException(400, 'Ilość nie może być ujemna')
    return round(f, 3)


def wpisz(spis_id: str, wiersz_id: str, policzono: Optional[float], uwagi: Optional[str] = None) -> Dict[str, Any]:
    v = _sprawdz_ilosc(policzono)
    with transaction() as conn:
        _szkic_cx(conn, spis_id)
        r = cx_query_one(conn, """UPDATE inwentaryzacja_wiersze SET policzono=%s, uwagi=COALESCE(%s, uwagi)
                                  WHERE id=%s AND spis_id=%s RETURNING *""", (v, uwagi, wiersz_id, spis_id))
    if not r:
        raise HTTPException(404, 'Wiersz spisu nie znaleziony')
    return _wiersz_json(r)


def dopisz(spis_id: str, sekcja: str, nazwa: str, ilosc: float, jednostka: str, ref: Optional[dict] = None) -> Dict[str, Any]:
    if sekcja not in SEKCJE:
        raise HTTPException(400, 'Nieznana sekcja spisu')
    v = _sprawdz_ilosc(ilosc)
    if v is None:
        raise HTTPException(400, 'Podaj policzoną ilość')
    if not (nazwa or '').strip():
        raise HTTPException(400, 'Podaj nazwę pozycji')
    with transaction() as conn:
        _szkic_cx(conn, spis_id)
        n = cx_query_one(conn, "SELECT COALESCE(MAX(lp),0) AS m FROM inwentaryzacja_wiersze WHERE spis_id=%s AND sekcja=%s",
                         (spis_id, sekcja))['m']
        r = cx_query_one(conn, """INSERT INTO inwentaryzacja_wiersze
            (id, spis_id, sekcja, lp, ref_typ, nazwa, jednostka, stan_systemu, policzono, dopisany, ref)
            VALUES (%s,%s,%s,%s,'nowy',%s,%s,0,%s,true,%s::jsonb) RETURNING *""",
            (cuid(), spis_id, sekcja, int(n) + 1, nazwa.strip(), (jednostka or 'kg').strip(), v, json.dumps(ref or {})))
    return _wiersz_json(r)


def reszta_zero(spis_id: str, sekcja: str) -> int:
    with transaction() as conn:
        _szkic_cx(conn, spis_id)
        rows = cx_query_all(conn, """UPDATE inwentaryzacja_wiersze SET policzono=0
                                     WHERE spis_id=%s AND sekcja=%s AND policzono IS NULL RETURNING id""", (spis_id, sekcja))
    return len(rows)


# ── różnice od stanu BIEŻĄCEGO ───────────────────────────────────────────

def _stan_biezacy_cx(conn, w: Dict[str, Any]) -> float:
    t, rid = w['ref_typ'], w['ref_id']
    q = {
        'raw': "SELECT kg_available AS v FROM raw_batches WHERE id=%s",
        'meat': "SELECT kg_available AS v FROM meat_stock WHERE id=%s",
        'seasoned': "SELECT CASE WHEN COALESCE(status,'')='closed' THEN 0 ELSE kg_available END AS v FROM seasoned_meat WHERE id=%s",
        'byproduct_kind': "SELECT COALESCE(SUM(kg),0) AS v FROM byproduct_lots WHERE status='open' AND kind=%s",
        'ingredient': "SELECT qty_available AS v FROM ingredient_stock WHERE id=%s",
        'packaging': "SELECT kg_available AS v FROM packaging WHERE id=%s",
        'carton': "SELECT packed_qty AS v FROM stock_cartons WHERE id=%s",
    }.get(t)
    if t == 'nowy':
        return 0.0
    if t == 'units_group':
        rec, pt, kg = (rid or '||').split('|')
        r = cx_query_one(conn, """SELECT count(*) AS v FROM finished_units WHERE status IN ('produced','packed')
               AND carton_id IS NULL AND COALESCE(recipe_id,'')=%s AND COALESCE(product_type_id,'')=%s AND weight_kg=%s""",
                         (rec, pt, float(kg or 0)))
        return float(r['v'] or 0)
    r = cx_query_one(conn, q, (rid,)) if q else None
    return float((r or {}).get('v') or 0)


def roznice(spis_id: str) -> Dict[str, Any]:
    with transaction() as conn:
        if not cx_query_one(conn, "SELECT id FROM inwentaryzacje WHERE id=%s", (spis_id,)):
            raise HTTPException(404, 'Spis nie znaleziony')
        rows = cx_query_all(conn, "SELECT * FROM inwentaryzacja_wiersze WHERE spis_id=%s ORDER BY lp", (spis_id,))
        sekcje = []
        puste = []
        for sek in SEKCJE:
            ws = [w for w in rows if w['sekcja'] == sek]
            if not ws:
                continue
            plus = minus = 0
            suma = 0.0
            wp = 0
            for w in ws:
                if w['policzono'] is None:
                    puste.append({'sekcja': sek, 'lp': int(w['lp'])})
                    continue
                wp += 1
                d = float(w['policzono']) - _stan_biezacy_cx(conn, w)
                if d > EPS:
                    plus += 1
                elif d < -EPS:
                    minus += 1
                suma += d
            sekcje.append({'sekcja': sek, 'pozycji': len(ws), 'wpisanych': wp, 'plus': plus, 'minus': minus,
                           'roznicaSuma': round(suma, 3)})
    return {'sekcje': sekcje, 'puste': puste}


# ── zatwierdzenie ────────────────────────────────────────────────────────

NAZWY_SEKCJI = {'surowiec': 'Surowiec', 'mieso': 'Mięso z rozbioru', 'przyprawione': 'Przyprawione',
                'uboczne': 'Produkty uboczne', 'przyprawy': 'Przyprawy i dodatki', 'opakowania': 'Opakowania',
                'wyrob': 'Wyrób gotowy'}

# ref_typ → (tabela, kolumna stanu, product_type ruchu, kolumna numeru do komunikatów)
_TABELE = {
    'raw': ('raw_batches', 'kg_available', 'raw', 'internal_batch_no'),
    'meat': ('meat_stock', 'kg_available', 'meat', 'lot_no'),
    'seasoned': ('seasoned_meat', 'kg_available', 'seasoned', 'batch_no'),
    'ingredient': ('ingredient_stock', 'qty_available', 'ingredient', 'batch_no'),
    'packaging': ('packaging', 'kg_available', 'packaging', 'code'),
}


def _ruch_cx(conn, ptype: str, batch_id: str, delta: float, spis_id: str) -> None:
    from app.utils.stock import create_stock_movement
    create_stock_movement(conn, product_type=ptype, batch_id=batch_id, qty=abs(delta),
                          movement_type='IN' if delta > 0 else 'OUT', source_type='inwentaryzacja', source_id=spis_id)


def _ustaw_partie_cx(conn, w: Dict[str, Any], spis: Dict[str, Any]) -> bool:
    tab, kol, ptype, nrkol = _TABELE[w['ref_typ']]
    row = cx_query_one(conn, f"SELECT * FROM {tab} WHERE id=%s FOR UPDATE", (w['ref_id'],))
    if not row:
        return False
    nowy = float(w['policzono'])
    stary = float(row.get(kol) or 0)
    if w['ref_typ'] == 'seasoned' and (row.get('status') or '') == 'closed':
        stary = 0.0
    rez = float(row.get('kg_reserved') or 0)
    if nowy + EPS < rez:
        raise HTTPException(409, f"{row.get(nrkol) or w['partia']}: {rez:g} kg zarezerwowane pod plan — "
                                 f"najpierw zwolnij plan, potem zatwierdź spis")
    delta = round(nowy - stary, 3)
    if abs(delta) < EPS:
        return False
    _ruch_cx(conn, ptype, w['ref_id'], delta, spis['id'])
    if w['ref_typ'] == 'seasoned':
        cx_execute(conn, """UPDATE seasoned_meat SET kg_available=%s, kg_produced=GREATEST(0, kg_produced + %s),
                            status = CASE WHEN %s <= 0.001 THEN 'closed' ELSE status END,
                            reconciled_at=now(), reconcile_reason=%s WHERE id=%s""",
                   (nowy, delta, nowy, f"Inwentaryzacja {spis['numer']}", w['ref_id']))
    else:
        cx_execute(conn, f"UPDATE {tab} SET {kol}=%s WHERE id=%s", (nowy, w['ref_id']))
    return True


def _uboczne_cx(conn, kind: str, kg: float, spis: Dict[str, Any], numer_partii: str) -> int:
    """Zamyka otwarte partie rodzaju (status 'inventoried'), a policzone kg idą do jednej nowej partii."""
    stare = cx_query_all(conn, "SELECT id, kg FROM byproduct_lots WHERE status='open' AND kind=%s FOR UPDATE", (kind,))
    suma = sum(float(r['kg'] or 0) for r in stare)
    if abs(kg - suma) < EPS:
        return 0
    for r in stare:
        if float(r['kg'] or 0) > EPS:
            _ruch_cx(conn, 'byproduct', r['id'], -float(r['kg']), spis['id'])
    if stare:
        cx_execute(conn, "UPDATE byproduct_lots SET status='inventoried', disposed_at=now() WHERE id = ANY(%s)",
                   ([r['id'] for r in stare],))
    if kg > EPS:
        nid = cuid()
        cx_execute(conn, """INSERT INTO byproduct_lots(id, kind, kg, status, raw_batch_no, doc_ref)
                            VALUES (%s,%s,%s,'open',%s,%s)""", (nid, kind, kg, numer_partii, spis['numer']))
        _ruch_cx(conn, 'byproduct', nid, kg, spis['id'])
    return 1


def _odpisz_sztuki_cx(conn, ids: List[str]) -> None:
    # Odpięte od kartonu i palety: reszta programu (załadunek, przenoszenie
    # kartonów) zakłada, że każda sztuka przypięta do kartonu w nim leży.
    cx_execute(conn, """UPDATE finished_units SET status='odpisany', carton_id=NULL, pallet_id=NULL
                        WHERE id = ANY(%s)""", (ids,))


def _wyrob_cx(conn, w: Dict[str, Any]) -> int:
    nowy = int(round(float(w['policzono'])))
    if w['ref_typ'] == 'carton':
        k = cx_query_one(conn, "SELECT packed_qty FROM stock_cartons WHERE id=%s FOR UPDATE", (w['ref_id'],))
        if not k:
            return 0
        n = int(k['packed_qty'] or 0) - nowy
        if n <= 0:
            return 0
        ids = [r['id'] for r in cx_query_all(conn, """SELECT id FROM finished_units WHERE carton_id=%s
                     AND status IN ('produced','packed') ORDER BY produced_at DESC NULLS LAST, id DESC LIMIT %s FOR UPDATE""",
                                             (w['ref_id'], n))]
        _odpisz_sztuki_cx(conn, ids)
        cx_execute(conn, "UPDATE stock_cartons SET packed_qty = GREATEST(0, packed_qty - %s) WHERE id=%s", (n, w['ref_id']))
        return n
    rec, pt, kg = (w['ref_id'] or '||').split('|')
    ids = [r['id'] for r in cx_query_all(conn, """SELECT id FROM finished_units WHERE status IN ('produced','packed')
               AND carton_id IS NULL AND COALESCE(recipe_id,'')=%s AND COALESCE(product_type_id,'')=%s AND weight_kg=%s
               ORDER BY produced_at DESC NULLS LAST, id DESC FOR UPDATE""", (rec, pt, float(kg or 0)))]
    n = len(ids) - nowy
    if n <= 0:
        return 0
    _odpisz_sztuki_cx(conn, ids[:n])
    return n


def _dopisany_cx(conn, w: Dict[str, Any], spis: Dict[str, Any]) -> bool:
    kg = float(w['policzono'] or 0)
    if kg <= EPS:
        return False
    ref = w.get('ref') or {}
    nr = f"{spis['numer']}/{w['lp']}"
    d = spis['data_spisu']
    nid = cuid()
    sek = w['sekcja']
    if sek == 'surowiec':
        cx_execute(conn, """INSERT INTO raw_batches(id, internal_batch_no, supplier_name, kg_received, kg_available,
                            material_type_id, material_name, received_date, status, notes)
                            VALUES (%s,%s,'',%s,%s,%s,%s,%s,'available',%s)""",
                   (nid, nr, kg, kg, ref.get('materialTypeId'), w['nazwa'], d, f"Inwentaryzacja {spis['numer']}"))
        _ruch_cx(conn, 'raw', nid, kg, spis['id'])
    elif sek == 'mieso':
        cx_execute(conn, """INSERT INTO meat_stock(id, lot_no, kg_initial, kg_available, material_type_id, material_name,
                            production_date, status) VALUES (%s,%s,%s,%s,%s,%s,%s,'available')""",
                   (nid, nr, kg, kg, ref.get('materialTypeId'), w['nazwa'], d))
        _ruch_cx(conn, 'meat', nid, kg, spis['id'])
    elif sek == 'przyprawione':
        r = cx_query_one(conn, "SELECT name FROM recipes WHERE id=%s", (ref.get('recipeId'),)) if ref.get('recipeId') else None
        cx_execute(conn, """INSERT INTO seasoned_meat(id, batch_no, recipe_id, recipe_name, kg_produced, kg_available,
                            production_day, reconcile_reason) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                   (nid, nr, ref.get('recipeId'), (r or {}).get('name') or w['nazwa'], kg, kg, d,
                    f"Inwentaryzacja {spis['numer']}"))
        _ruch_cx(conn, 'seasoned', nid, kg, spis['id'])
    elif sek == 'przyprawy':
        cx_execute(conn, """INSERT INTO ingredient_stock(id, ingredient_id, ingredient_name, qty_available, qty_initial,
                            batch_no, received_date, notes) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                   (nid, ref.get('ingredientId'), w['nazwa'], kg, kg, nr, d, f"Inwentaryzacja {spis['numer']}"))
        _ruch_cx(conn, 'ingredient', nid, kg, spis['id'])
    elif sek == 'opakowania':
        cx_execute(conn, """INSERT INTO packaging(id, code, name, type, unit, kg_initial, kg_available, notes)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                   (nid, nr, w['nazwa'], ref.get('type') or 'opakowanie', w['jednostka'], kg, kg,
                    f"Inwentaryzacja {spis['numer']}"))
        _ruch_cx(conn, 'packaging', nid, kg, spis['id'])
    elif sek == 'uboczne':
        return bool(_uboczne_cx(conn, ref.get('kind') or w['nazwa'], kg, spis, nr))
    else:
        return False   # wyrób spoza etykiet — tylko protokół
    return True


def zatwierdz(spis_id: str, kto: str) -> Dict[str, Any]:
    korekt = nowych = odpisanych = 0
    with transaction() as conn:
        spis = _szkic_cx(conn, spis_id)
        rows = cx_query_all(conn, "SELECT * FROM inwentaryzacja_wiersze WHERE spis_id=%s", (spis_id,))
        kol = {k: i for i, k in enumerate(SEKCJE)}
        rows.sort(key=lambda r: (kol.get(r['sekcja'], 99), int(r['lp'])))
        puste = [r for r in rows if r['policzono'] is None]
        if puste:
            opis = '; '.join(f"{NAZWY_SEKCJI.get(r['sekcja'], r['sekcja'])}: Lp {r['lp']}" for r in puste[:20])
            reszta = f" i {len(puste) - 20} więcej" if len(puste) > 20 else ''
            raise HTTPException(400, f"Nie wpisano wszystkich pozycji ({len(puste)}): {opis}{reszta}")
        for w in rows:
            t = w['ref_typ']
            if w['dopisany']:
                nowych += 1 if (_dopisany_cx(conn, w, spis) and w['sekcja'] != 'uboczne') else 0
            elif t in _TABELE:
                korekt += 1 if _ustaw_partie_cx(conn, w, spis) else 0
            elif t == 'byproduct_kind':
                korekt += _uboczne_cx(conn, w['ref_id'], float(w['policzono']), spis, f"{spis['numer']}/{w['lp']}")
            elif t in ('carton', 'units_group'):
                n = _wyrob_cx(conn, w)
                odpisanych += n
                korekt += 1 if n else 0
        cx_execute(conn, "UPDATE inwentaryzacje SET status='zatwierdzony', zatwierdzono=now(), zatwierdzil=%s WHERE id=%s",
                   ((kto or '').strip() or None, spis_id))
    return {'numer': spis['numer'], 'korekt': korekt, 'nowychPartii': nowych, 'odpisanychSztuk': odpisanych}
