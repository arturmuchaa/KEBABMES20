"""Inwentaryzacja: zatwierdzenie ustawia stany na spis (wariant B)."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import inwentaryzacja_service as inw
from tests.test_inwentaryzacja_db import stany


def _w(s, sek, lp=1):
    return next(w for w in s['wiersze'] if w['sekcja'] == sek and w['lp'] == lp)


def _wpisz_wszystko(s, wartosci):
    """wartosci: {(sekcja, lp): liczba}; reszta = stan systemu (bez różnicy)."""
    for w in s['wiersze']:
        if w['dopisany']:
            continue
        inw.wpisz(s['id'], w['id'], wartosci.get((w['sekcja'], w['lp']), w['stanSystemu']))


def _ruchy(ptype):
    return [(r['movement_type'], float(r['qty'])) for r in query_all(
        "SELECT * FROM stock_movements WHERE source_type='inwentaryzacja' AND product_type=%s ORDER BY created_at", (ptype,))]


def test_zatwierdz_ustawia_stany(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    _wpisz_wszystko(s, {('mieso', 1): 90, ('przyprawy', 1): 7, ('przyprawione', 1): 0})
    wynik = inw.zatwierdz(s['id'], 'biuro')
    assert wynik['numer'] == 'INW/1/12/26' and wynik['korekt'] == 3
    assert float(query_one("SELECT kg_available FROM meat_stock WHERE id='ms1'")['kg_available']) == 90
    assert float(query_one("SELECT qty_available FROM ingredient_stock WHERE id='is1'")['qty_available']) == 7
    sm = query_one("SELECT kg_available, status, reconcile_reason FROM seasoned_meat WHERE id='sm1'")
    assert float(sm['kg_available']) == 0 and sm['status'] == 'closed' and 'INW/1/12/26' in sm['reconcile_reason']
    assert _ruchy('meat') == [('OUT', -10.0)]
    assert _ruchy('ingredient') == [('IN', 2.0)]
    assert _ruchy('seasoned') == [('OUT', -50.0)]
    assert inw.pobierz_spis(s['id'])['status'] == 'zatwierdzony'


def test_od_stanu_biezacego(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    execute("UPDATE meat_stock SET kg_available=80 WHERE id='ms1'")   # zeszło po utworzeniu spisu
    _wpisz_wszystko(s, {('mieso', 1): 90})
    inw.zatwierdz(s['id'], 'biuro')
    assert float(query_one("SELECT kg_available FROM meat_stock WHERE id='ms1'")['kg_available']) == 90
    assert _ruchy('meat') == [('IN', 10.0)]


def test_dwa_razy_409(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    _wpisz_wszystko(s, {})
    inw.zatwierdz(s['id'], 'biuro')
    with pytest.raises(HTTPException) as e:
        inw.zatwierdz(s['id'], 'biuro')
    assert e.value.status_code == 409


def test_puste_400(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    with pytest.raises(HTTPException) as e:
        inw.zatwierdz(s['id'], 'biuro')
    assert e.value.status_code == 400 and 'Mięso z rozbioru: Lp 1' in e.value.detail
    assert inw.pobierz_spis(s['id'])['status'] == 'szkic'


def test_rezerwacja_409(db):
    stany()
    execute("UPDATE meat_stock SET kg_reserved=60 WHERE id='ms1'")
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    _wpisz_wszystko(s, {('mieso', 1): 50})
    with pytest.raises(HTTPException) as e:
        inw.zatwierdz(s['id'], 'biuro')
    assert e.value.status_code == 409 and 'ROZ/1' in e.value.detail
    assert float(query_one("SELECT kg_available FROM meat_stock WHERE id='ms1'")['kg_available']) == 100


def test_uboczne_grupa(db):
    stany()
    execute("INSERT INTO byproduct_lots(id, kind, kg, status) VALUES ('bp3','kosci',2,'open')")
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    _wpisz_wszystko(s, {('uboczne', 1): 6})
    inw.zatwierdz(s['id'], 'biuro')
    assert {r['id'] for r in query_all("SELECT id FROM byproduct_lots WHERE status='inventoried'")} == {'bp1', 'bp2', 'bp3'}
    nowe = query_all("SELECT * FROM byproduct_lots WHERE status='open'")
    assert len(nowe) == 1 and float(nowe[0]['kg']) == 6 and nowe[0]['kind'] == 'kosci'


def test_karton_odpisuje_najnowsze(db):
    stany()
    for i in range(5):
        execute("INSERT INTO finished_units(id, qr_code, status, carton_id, pallet_id, produced_at) "
                "VALUES (%s,%s,'packed','sc1','pal1', timestamp '2026-12-20 06:00' + %s * interval '1 minute')",
                (f'u{i}', f'Q{i}', i))
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    _wpisz_wszystko(s, {('wyrob', 1): 3})
    wynik = inw.zatwierdz(s['id'], 'biuro')
    assert wynik['odpisanychSztuk'] == 2
    odp = query_all("SELECT id, carton_id, pallet_id FROM finished_units WHERE status='odpisany' ORDER BY id")
    assert [(r['id'], r['carton_id'], r['pallet_id']) for r in odp] == [('u3', None, None), ('u4', None, None)]
    assert query_one("SELECT packed_qty FROM stock_cartons WHERE id='sc1'")['packed_qty'] == 3


def test_dopisane_tworza_partie(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    inw.dopisz(s['id'], 'mieso', 'Filet', 25, 'kg', {'materialTypeId': 'mat-filet-kurczak'})
    inw.dopisz(s['id'], 'przyprawy', 'Sól', 3, 'kg', {'ingredientId': 'ing1'})
    inw.dopisz(s['id'], 'wyrob', 'Kebab bez etykiety', 2, 'szt', {})
    _wpisz_wszystko(inw.pobierz_spis(s['id']), {})
    wynik = inw.zatwierdz(s['id'], 'biuro')
    assert wynik['nowychPartii'] == 2
    ms = query_one("SELECT * FROM meat_stock WHERE lot_no='INW/1/12/26/2'")
    assert float(ms['kg_available']) == 25 and ms['material_type_id'] == 'mat-filet-kurczak' and ms['material_name'] == 'Filet'
    ing = query_one("SELECT * FROM ingredient_stock WHERE batch_no='INW/1/12/26/2'")
    assert float(ing['qty_available']) == 3 and ing['ingredient_id'] == 'ing1'
