"""Pulpit: kropki statusu działów na dziś (w trakcie / przerwa / zakończone / nie rozpoczęte)."""
from datetime import datetime, timedelta, timezone

import pytest

from app.db import execute
from app.services import statusy_dnia_service as svc

TERAZ = datetime(2026, 12, 22, 11, 0, tzinfo=timezone.utc)       # wtorek 12:00 w Polsce


def przed(minut):
    return TERAZ - timedelta(minutes=minut)


def _stan(dzial):
    return svc.statusy_dnia(TERAZ)[dzial]


def _rozbior(eid, minut):
    execute("INSERT INTO deboning_entries(id, raw_batch_no, worker_id, worker_name, kg_quarter, kg_meat, created_at, status) "
            "VALUES (%s,'801','w1','TEST','100','65',%s,'complete')", (eid, przed(minut)))


def test_pusty_dzien_nie_rozpoczety(db):
    s = svc.statusy_dnia(TERAZ)
    assert {k: s[k]['stan'] for k in ('przyjecia', 'rozbior', 'masowanie', 'realizacja', 'wysylki')} == dict.fromkeys(
        ('przyjecia', 'rozbior', 'masowanie', 'realizacja', 'wysylki'), 'czeka')


@pytest.mark.parametrize('ostatnio, stan', [(5, 'trwa'), (45, 'przerwa'), (150, 'koniec')])
def test_rozbior_wg_ostatniego_wazenia(db, ostatnio, stan):
    _rozbior('e1', 300)
    _rozbior('e2', ostatnio)
    r = _stan('rozbior')
    assert r['stan'] == stan
    assert r['od'] == przed(300).isoformat() and r['ostatnio'] == przed(ostatnio).isoformat()
    assert (r['cwiartkaKg'], r['miesoKg']) == (200, 130)


def test_wczorajsze_nie_licza_sie(db):
    _rozbior('e0', 24 * 60)
    assert _stan('rozbior')['stan'] == 'czeka'


def _masowanie(oid, kg, done):
    execute("INSERT INTO recipes(id, name) VALUES ('r','TEST') ON CONFLICT DO NOTHING")
    execute("INSERT INTO mixing_orders(id, order_no, recipe_id, recipe_name, meat_kg, planned_output_kg, kg_done, status, plan_date) "
            "VALUES (%s,%s,'r','TEST',%s,%s,%s,%s,'2026-12-22')", (oid, f'MAS/{oid}', kg, kg, done, 'done' if done >= kg else 'in_progress'))


def test_masowanie_konczy_sie_z_planem_dnia(db):
    _masowanie('m1', 200, 200)
    _masowanie('m2', 200, 0)
    execute("INSERT INTO mixing_sessions(id, order_id, kg_meat, kg_output, completed_at) VALUES ('s1','m1',200,250,%s)", (przed(10),))
    assert _stan('masowanie')['stan'] == 'trwa'
    execute("UPDATE mixing_orders SET kg_done=200, status='done' WHERE id='m2'")
    assert _stan('masowanie')['stan'] == 'koniec'


def _paleta(pid, nr, **kol):
    execute("INSERT INTO client_orders(id, order_no, client_name, status) VALUES ('o','Z/1','TEST','confirmed') ON CONFLICT DO NOTHING")
    execute("INSERT INTO order_pallets(id, order_id, pallet_no, status, cold_storage_at, loaded_at, loaded_vehicle_id) "
            "VALUES (%s,'o',%s,'cold_storage',%s,%s,%s)", (pid, nr, kol.get('zimno'), kol.get('zaladowana'), kol.get('auto')))


def test_produkcja_bez_skanow_idzie_z_kartonow_w_mrozni(db):
    _paleta('p1', 1, zimno=przed(120))
    _paleta('p2', 2, zimno=przed(12))
    r = _stan('realizacja')
    assert (r['stan'], r['zrodlo']) == ('trwa', 'mroznia')


def test_wysylka_konczy_sie_po_zamknieciu_kursu(db):
    execute("INSERT INTO vehicles(id, name, plate) VALUES ('v-st','AUTO TEST','TEST 1') ON CONFLICT DO NOTHING")
    _paleta('p1', 1, zimno=przed(2000), zaladowana=przed(40), auto='v-st')
    assert _stan('wysylki')['stan'] == 'przerwa'
    execute("INSERT INTO loadings(id, vehicle_id, plate, finished_at) VALUES ('l1','v-st','TEST 1',%s)", (przed(20),))
    assert _stan('wysylki')['stan'] == 'koniec'


def test_zamkniety_dzien_konczy_to_co_ruszylo(db):
    _rozbior('e1', 5)
    execute("INSERT INTO zamkniecie_dnia(dzien, kto, kiedy) VALUES ('2026-12-22','TEST',%s)", (TERAZ,))
    s = svc.statusy_dnia(TERAZ)
    assert s['rozbior']['stan'] == 'koniec' and s['masowanie']['stan'] == 'czeka'
