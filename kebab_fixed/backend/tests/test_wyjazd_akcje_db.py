"""Akcje przy wyjeździe w planerze: zmniejsz o braki, przełóż dzień (właściciel 31.12.2026)."""
from datetime import date

import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import wyjazd_akcje as svc

from tests.test_planowanie_db import DZIS, dzis, seed  # noqa: F401


def karton(nr, szt, status='created'):
    execute("INSERT INTO order_pallets(id, order_id, pallet_no, status, carton_no) VALUES (%s,'o1',%s,%s,%s)",
            (f'k{nr}', nr, status, 1000 + nr))
    execute("INSERT INTO order_pallet_items(id, pallet_id, order_line_id, qty) VALUES (%s,%s,'l1',%s)",
            (f'i{nr}', f'k{nr}', szt))


def gotowe(szt):
    execute("INSERT INTO finished_goods(id, batch_no, recipe_id, kg_per_unit, qty, qty_available, total_kg, client_name, client_order_no, "
            "packaging_id, product_type_id, produced_date) "
            "VALUES ('fg1','P/1','rb',15,%s,%s,%s,'TEST KLIENT A','Z/1','','','2026-12-12')", (szt, szt, szt * 15))


def rozpis():
    return {r['id']: int(r['n']) for r in query_all(
        "SELECT p.id, COALESCE(SUM(i.qty),0) AS n FROM order_pallets p LEFT JOIN order_pallet_items i ON i.pallet_id=p.id "
        "WHERE p.order_id='o1' GROUP BY p.id")}


def ilosc():
    r = query_one("SELECT qty FROM client_order_lines WHERE id='l1'")
    return r and int(r['qty'])


def test_braki_i_najblizsza_data(db, dzis):
    seed(); gotowe(80)
    b = svc.braki('o1')
    assert [(l['lineId'], l['zamowiono'], l['brak'], l['kgPerUnit']) for l in b['linie']] == [('l1', 100, 20, 15.0)]
    assert b['najwczesniej'] == '2026-12-16'      # masowanie dziś, produkcja jutro, wyjazd pojutrze
    assert b['blokada'] is None and b['linie'][0]['wPlanie'] == 0


def test_zmniejsz_zdejmuje_najpierw_to_co_bez_kartonu(db, dzis):
    seed(); gotowe(80); karton(1, 80)
    r = svc.zmniejsz('o1', {'l1': 20})
    assert ilosc() == 80 and rozpis() == {'k1': 80} and r['kartony'] == []
    assert svc.braki('o1')['linie'] == []


def test_zmniejsz_zdejmuje_z_kartonu_z_ta_sama_iloscia(db, dzis):
    seed(); gotowe(80); karton(1, 20); karton(2, 50); karton(3, 30)
    r = svc.zmniejsz('o1', {'l1': 20})
    assert ilosc() == 80 and {k: n for k, n in rozpis().items() if n} == {'k2': 50, 'k3': 30}
    assert [(k['kartonNo'], k['zabrano'], k['zostalo']) for k in r['kartony']] == [(1001, 20, 0)]


def test_zmniejsz_nie_rusza_kartonu_w_mrozni_i_zachowuje_numer(db, dzis):
    seed(); gotowe(80); karton(1, 40); karton(2, 60, 'cold_storage')
    r = svc.zmniejsz('o1', {'l1': 20})
    assert rozpis() == {'k1': 20, 'k2': 60}
    assert int(query_one("SELECT carton_no FROM order_pallets WHERE id='k1'")['carton_no']) == 1001
    assert r['kartony'] == [{'kartonNo': 1001, 'zabrano': 20, 'zostalo': 20}]


def test_wydrukowana_kartka_jest_do_wymiany(db, dzis):
    from app.services.ujecie_kartonu_service import nowe_kartki
    seed(); gotowe(80); karton(1, 100)
    execute("INSERT INTO print_log(id, rodzaj, pallet_ids, at) VALUES ('w1','kartka',ARRAY['k1'], now() - interval '1 hour')")
    svc.zmniejsz('o1', {'l1': 20})
    assert nowe_kartki(['k1']) == {'k1'}


def test_brak_w_kartonie_z_mrozni_niczego_nie_zmienia(db, dzis):
    seed(); gotowe(80); karton(1, 100, 'cold_storage')
    with pytest.raises(HTTPException) as e:
        svc.zmniejsz('o1', {'l1': 20})
    assert e.value.status_code == 409 and ilosc() == 100 and rozpis() == {'k1': 100}


def test_nie_wiecej_niz_brakuje(db, dzis):
    seed(); gotowe(80)
    with pytest.raises(HTTPException) as e:
        svc.zmniejsz('o1', {'l1': 21})
    assert e.value.status_code == 409 and ilosc() == 100


def test_calego_zamowienia_nie_zeruje(db, dzis):
    seed()
    with pytest.raises(HTTPException) as e:
        svc.zmniejsz('o1', {'l1': 100})
    assert e.value.status_code == 409 and ilosc() == 100


def test_przeloz_wyjazd(db, dzis):
    seed(); karton(1, 100)
    assert svc.przeloz('o1', '2026-12-21') == {'ok': True, 'wyjazd': '2026-12-21'}
    assert str(query_one("SELECT delivery_date FROM client_orders WHERE id='o1'")['delivery_date'])[:10] == '2026-12-21'
    assert ilosc() == 100 and rozpis() == {'k1': 100}


@pytest.mark.parametrize('data', ['', 'jutro', '2026-12-13'])
def test_przeloz_zla_data(db, dzis, data):
    seed()
    with pytest.raises(HTTPException) as e:
        svc.przeloz('o1', data)
    assert e.value.status_code == 400


def test_wystawione_dokumenty_blokuja(db, dzis, monkeypatch):
    from app.services import order_split_service
    def odmowa(_id):
        raise HTTPException(400, 'Zamówienie ma wystawiony WM/1')
    seed(); gotowe(80)
    monkeypatch.setattr(order_split_service, 'odmow_edycji_gdy_dokumenty_wystawione', odmowa)
    assert svc.braki('o1')['blokada'] == 'Zamówienie ma wystawiony WM/1'
    for f in (lambda: svc.zmniejsz('o1', {'l1': 20}), lambda: svc.przeloz('o1', '2026-12-21')):
        with pytest.raises(HTTPException):
            f()
    assert ilosc() == 100


def test_zrealizowanego_nie_ruszamy(db, dzis):
    seed(); execute("UPDATE client_orders SET status='done' WHERE id='o1'")
    with pytest.raises(HTTPException):
        svc.przeloz('o1', '2026-12-21')
