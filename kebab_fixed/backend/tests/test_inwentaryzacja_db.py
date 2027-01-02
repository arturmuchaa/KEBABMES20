"""Inwentaryzacja: utworzenie spisu z bieżących stanów, wpisy, różnice."""
import pytest
from fastapi import HTTPException

from app.db import execute
from app.services import inwentaryzacja_service as inw


def stany():
    """Po jednej pozycji w każdej sekcji (dane fikcyjne)."""
    execute("INSERT INTO raw_batches(id, internal_batch_no, supplier_name, kg_received, kg_available, material_name) "
            "VALUES ('rb1','P/1','DOSTAWCA TEST',500,400,'Ćwiartka')")
    execute("INSERT INTO meat_stock(id, lot_no, kg_initial, kg_available, material_type_id, material_name) "
            "VALUES ('ms1','ROZ/1',120,100,'mat-mieso-zs','Mięso z/s'), ('ms0','ROZ/0',50,0,'mat-mieso-zs','Mięso z/s')")
    execute("INSERT INTO recipes(id, name) VALUES ('r1','BEYAZ TEST')")
    execute("INSERT INTO seasoned_meat(id, batch_no, recipe_id, recipe_name, kg_produced, kg_available) "
            "VALUES ('sm1','PP/1','r1','BEYAZ TEST',60,50)")
    execute("INSERT INTO byproduct_lots(id, kind, kg, status) VALUES ('bp1','kosci',3,'open'), ('bp2','kosci',4,'open')")
    execute("INSERT INTO ingredients(id, name, unit) VALUES ('ing1','Sól','kg')")
    execute("INSERT INTO ingredient_stock(id, ingredient_id, ingredient_name, qty_available, qty_initial, batch_no) "
            "VALUES ('is1','ing1','Sól',5,25,'S/1')")
    execute("INSERT INTO packaging(id, code, name, type, unit, kg_initial, kg_available) "
            "VALUES ('pk1','T1','Tuleja 50','tuleja','szt',100,80)")
    execute("INSERT INTO finished_goods(id, batch_no, recipe_id, recipe_name, product_type_name, kg_per_unit, qty, qty_available, "
            "qty_shipped, total_kg, produced_date, client_order_no) "
            "VALUES ('fg1','191226 783','r1','BEYAZ TEST','Kebab',20,8,5,3,160,'2026-12-19','TEST/Z/1/12/26'), "
            "('fg0','181226 780','r1','BEYAZ TEST','Kebab',20,4,0,4,80,'2026-12-18','')")


def _sekcja(s, nazwa):
    return [w for w in s['wiersze'] if w['sekcja'] == nazwa]


def test_utworz_spis_zbiera_sekcje(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    assert s['numer'] == 'INW/1/12/26' and s['status'] == 'szkic' and s['liczacy'] == 'Jan T.'
    for sek in ('surowiec', 'mieso', 'przyprawione', 'uboczne', 'przyprawy', 'opakowania', 'wyrob'):
        assert _sekcja(s, sek), sek
        assert _sekcja(s, sek)[0]['lp'] == 1
    assert [w['partia'] for w in _sekcja(s, 'mieso')] == ['ROZ/1']
    ub = _sekcja(s, 'uboczne')
    assert len(ub) == 1 and ub[0]['stanSystemu'] == 7 and ub[0]['refTyp'] == 'byproduct_kind'
    assert _sekcja(s, 'przyprawy')[0]['jednostka'] == 'kg'
    assert _sekcja(s, 'mieso')[0]['ref'] == {'materialTypeId': 'mat-mieso-zs'}
    assert _sekcja(s, 'przyprawy')[0]['ref'] == {'ingredientId': 'ing1'}
    assert _sekcja(s, 'przyprawione')[0]['ref'] == {'recipeId': 'r1'}
    assert _sekcja(s, 'uboczne')[0]['ref'] == {'kind': 'kosci'}
    wy = _sekcja(s, 'wyrob')
    assert len(wy) == 1 and wy[0]['refTyp'] == 'goods' and wy[0]['partia'] == '191226 783'
    assert wy[0]['stanSystemu'] == 5 and wy[0]['jednostka'] == 'szt' and 'TEST/Z/1/12/26' in wy[0]['nazwa']
    assert all(w['policzono'] is None for w in s['wiersze'])
    assert inw.utworz_spis('2026-12-31', 'Jan T.')['numer'] == 'INW/2/12/26'
    assert [x['numer'] for x in inw.lista_spisow()] == ['INW/2/12/26', 'INW/1/12/26']


def _wiersz(s, sek, lp=1):
    return next(w for w in s['wiersze'] if w['sekcja'] == sek and w['lp'] == lp)


def test_wpis_i_roznice(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    inw.wpisz(s['id'], _wiersz(s, 'mieso')['id'], 90)
    r = inw.roznice(s['id'])
    m = next(x for x in r['sekcje'] if x['sekcja'] == 'mieso')
    assert m == {'sekcja': 'mieso', 'pozycji': 1, 'wpisanych': 1, 'plus': 0, 'minus': 1, 'roznicaSuma': -10.0}
    assert {'sekcja': 'surowiec', 'lp': 1} in r['puste']


def test_reszta_zero_tylko_puste(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    inw.wpisz(s['id'], _wiersz(s, 'mieso')['id'], 90)
    execute("INSERT INTO meat_stock(id, lot_no, kg_initial, kg_available, material_name) VALUES ('ms2','ROZ/2',10,10,'Filet')")
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    inw.wpisz(s['id'], _wiersz(s, 'mieso', 1)['id'], 90)
    assert inw.reszta_zero(s['id'], 'mieso') == 1
    s = inw.pobierz_spis(s['id'])
    assert sorted(w['policzono'] for w in _sekcja(s, 'mieso')) == [0, 90]


def test_dopisz_numeruje_dalej(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    w = inw.dopisz(s['id'], 'mieso', 'Filet', 25, 'kg', {'materialTypeId': 'mat-filet-kurczak'})
    assert w['lp'] == 2 and w['dopisany'] is True and w['stanSystemu'] == 0 and w['policzono'] == 25


def test_edycja_po_zatwierdzeniu_409(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    execute("UPDATE inwentaryzacje SET status='zatwierdzony' WHERE id=%s", (s['id'],))
    with pytest.raises(HTTPException) as e:
        inw.wpisz(s['id'], _wiersz(s, 'mieso')['id'], 1)
    assert e.value.status_code == 409


def test_ujemne_400(db):
    stany()
    s = inw.utworz_spis('2026-12-31', 'Jan T.')
    with pytest.raises(HTTPException) as e:
        inw.wpisz(s['id'], _wiersz(s, 'mieso')['id'], -1)
    assert e.value.status_code == 400


def _przyprawy(db):
    stany()
    execute("INSERT INTO ingredients(id, name, unit, active, is_unlimited) VALUES ('ing2','ALFA MIX','kg',true,false), ('ing3','SKROBIA','kg',true,false), "
            "('ing4','Woda','L',true,true), ('ing5','WYCOFANA','kg',false,false), ('ing6','KARTON','szt',true,false)")
    # Partia sprzed 09.2026: bez zapisanej nazwy. Skrobia zużyta do zera.
    execute("INSERT INTO ingredient_stock(id, ingredient_id, ingredient_name, qty_available, qty_initial) "
            "VALUES ('is2','ing2',NULL,40,50), ('is3','ing3',NULL,0,25), ('is5','ing5',NULL,0,5)")
    return inw.utworz_spis('2027-01-02', 'Jan T.')


def test_przyprawy_maja_nazwe_z_kartoteki_i_sa_tez_te_ze_stanem_zero(db):
    p = _sekcja(_przyprawy(db), 'przyprawy')
    assert [(w['nazwa'], w['stanSystemu'], w['ref']) for w in p] == [
        ('ALFA MIX', 40, {'ingredientId': 'ing2'}), ('SKROBIA', 0, {'ingredientId': 'ing3'}), ('Sól', 5, {'ingredientId': 'ing1'})]


def test_przyprawa_ze_stanem_zero_po_policzeniu_wraca_na_stan(db):
    s = _przyprawy(db)
    for w in s['wiersze']:
        inw.wpisz(s['id'], w['id'], 12 if w['nazwa'] == 'SKROBIA' else w['stanSystemu'])
    assert next(x for x in inw.roznice(s['id'])['sekcje'] if x['sekcja'] == 'przyprawy')['roznicaSuma'] == 12
    assert inw.zatwierdz(s['id'], 'Biuro')['nowychPartii'] == 1
    from app.db import query_one
    r = query_one("SELECT ingredient_name, qty_available FROM ingredient_stock WHERE ingredient_id='ing3' AND qty_available > 0")
    assert (r['ingredient_name'], float(r['qty_available'])) == ('SKROBIA', 12)


def test_dopisana_przyprawa_laczy_sie_z_kartoteka_po_nazwie(db):
    s = _przyprawy(db)
    assert inw.dopisz(s['id'], 'przyprawy', ' skrobia ', 3, 'kg', {})['ref'] == {'ingredientId': 'ing3'}
    assert inw.dopisz(s['id'], 'przyprawy', 'NIEZNANA', 3, 'kg', {})['ref'] == {}


def test_uboczne_po_polsku(db):
    execute("INSERT INTO byproduct_lots(id, kind, kg, status) VALUES ('u1','bones',3,'open'), ('u2','backs',4,'open'), ('u3','other',5,'open')")
    s = inw.utworz_spis('2027-01-02', 'Jan T.')
    assert sorted((w['nazwa'], w['ref']['kind']) for w in _sekcja(s, 'uboczne')) == [
        ('Grzbiety', 'backs'), ('Inne (skóra/tłuszcz/ubytek)', 'other'), ('Kości', 'bones')]
    assert inw.dopisz(s['id'], 'uboczne', 'kości', 3, 'kg', {})['ref'] == {'kind': 'bones'}
