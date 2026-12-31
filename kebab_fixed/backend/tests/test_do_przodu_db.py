"""Produkcja do przodu: zamówienie z prognozy, które prawdziwe zamówienie przejmuje (31.12.2026)."""
from datetime import timedelta

import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.models.orders import ClientOrderCreate
from app.services import do_przodu_service as svc, orders_service, planowanie_service

from tests.test_planowanie_db import DZIS, dzis, seed  # noqa: F401


def historia(dni=(0, 14, 28), szt=30, klient='c1'):
    for i, n in enumerate(dni):
        o = f'h{klient}{i}'
        execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, order_date, delivery_date) "
                "VALUES (%s,%s,%s,'TEST KLIENT A','done',%s,%s)", (o, f'H/{klient}/{i}', klient, DZIS - timedelta(days=n), DZIS - timedelta(days=n)))
        execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES (%s,%s,%s,20,'rb')", (f'hl{klient}{i}', o, szt))


def baza():
    seed(); execute("DELETE FROM client_order_lines"); execute("DELETE FROM client_orders"); historia()


def poz(**k):
    return {'clientId': 'c1', 'recipeId': 'rb', 'productTypeId': '', 'packagingId': '', 'kgPerUnit': 20, 'qty': 30, **k}


def zamow(qty, dostawa='2026-12-18', kg=20):
    return orders_service.create_order(ClientOrderCreate(client_id='c1', order_date='2026-12-14', delivery_date=dostawa,
                                                         lines=[{'qty': qty, 'kg_per_unit': kg, 'recipe_id': 'rb'}]))


def wyrob(szt, kg=20):
    execute("INSERT INTO finished_goods(id, batch_no, recipe_id, kg_per_unit, qty, qty_available, total_kg, client_id, client_name, "
            "packaging_id, product_type_id, produced_date) VALUES ('fg1','P/1','rb',%s,%s,%s,%s,'c1','TEST KLIENT A','','','2026-12-12')",
            (kg, szt, szt, szt * kg))


def przod():
    r = query_one("SELECT o.status, l.qty FROM client_orders o JOIN client_order_lines l ON l.order_id=o.id WHERE o.do_przodu")
    return r and (r['status'], int(r['qty']))


def jedyna():
    k = svc.propozycje()['klienci']
    return k[0]['pozycje'][0] if k else None


def test_propozycja_z_historii(db, dzis):
    baza()
    p = jedyna()
    assert (p['clientId'], p['kgPerUnit'], p['propozycja'], p['okresy'], p['gotowe'], p['doPrzodu']) == ('c1', 20.0, 30, [30, 30, 30], 0, 0)


def test_wolne_miejsce_w_masowaniu(db, dzis):
    baza()
    assert svc.propozycje()['wolne'][0] == {'data': DZIS.isoformat(), 'kg': 8000.0}


def test_gotowy_wyrob_bez_zamowienia_pomniejsza_propozycje(db, dzis):
    baza(); wyrob(10)
    p = jedyna()
    assert p['gotowe'] == 10 and p['propozycja'] == 20


def test_dodanie_robi_potwierdzone_zamowienie_bez_terminu(db, dzis):
    baza()
    svc.dodaj([poz()])
    o = query_one("SELECT * FROM client_orders WHERE do_przodu")
    assert o['status'] == 'confirmed' and o['delivery_date'] is None and przod() == ('confirmed', 30)
    assert jedyna() is None                                   # druga propozycja by dublowała
    w = planowanie_service.widok(DZIS, 5)
    assert sum(d['produkcjaDoZaplanowaniaKg'] for d in w['dni']) == 600.0


def test_kolejne_dodanie_dokłada_do_tego_samego_zamowienia(db, dzis):
    baza(); svc.dodaj([poz(qty=10)]); svc.dodaj([poz(qty=5), poz(kgPerUnit=15, qty=4)])
    assert sorted((float(r['kg_per_unit']), int(r['qty'])) for r in query_all(
        "SELECT l.kg_per_unit, l.qty FROM client_order_lines l JOIN client_orders o ON o.id=l.order_id WHERE o.do_przodu")) == [(15.0, 4), (20.0, 15)]
    assert float(query_one("SELECT total_kg FROM client_orders WHERE do_przodu")['total_kg']) == 360.0


def test_gotowe_sztuki_nie_zmniejszaja_tego_co_kazano_zrobic(db, dzis):
    baza(); wyrob(10); svc.dodaj([poz(qty=20)])
    o = next(x for x in orders_service.list_orders(None) if x['do_przodu'])
    assert (o['lines'][0]['qty'], o['lines'][0]['qty_done']) == (30, 10)      # do zrobienia dokładnie 20


def test_prawdziwe_zamowienie_przejmuje_sztuki(db, dzis):
    baza(); svc.dodaj([poz()])
    zamow(12)
    assert przod() == ('confirmed', 18)
    zamow(40)
    assert przod() == ('cancelled', 0)


def test_inna_waga_nie_przejmuje(db, dzis):
    baza(); svc.dodaj([poz()]); zamow(12, kg=25)
    assert przod() == ('confirmed', 30)


def test_zwiekszenie_zamowienia_tez_przejmuje(db, dzis):
    baza(); o = zamow(10); svc.dodaj([poz()])
    orders_service.update_order(o['id'], ClientOrderCreate(client_id='c1', order_date='2026-12-14', delivery_date='2026-12-18',
        lines=[{'id': o['lines'][0]['id'], 'qty': 16, 'kg_per_unit': 20, 'recipe_id': 'rb'}]))
    assert przod() == ('confirmed', 24)


def test_wyrob_zrobiony_do_przodu_najpierw_pokrywa_prawdziwe_zamowienie(db, dzis):
    from app.services.finished_goods_service import _create_finished_good
    from app.models.production import FinishedGoodCreate
    from app.db import transaction
    baza(); svc.dodaj([poz()])
    nr = query_one("SELECT order_no FROM client_orders WHERE do_przodu")['order_no']
    with transaction() as conn:
        _create_finished_good(conn, FinishedGoodCreate(recipe_id='rb', kg_per_unit=20, qty=30, client_id='c1', client_name='TEST KLIENT A', client_order_no=nr))
    assert not query_one("SELECT client_order_no FROM finished_goods")['client_order_no']
    zamow(20)
    wg = {bool(o['do_przodu']): o['lines'][0] for o in orders_service.list_orders(None) if o['status'] in ('draft', 'confirmed')}
    assert wg[False]['qty_done'] == 20 and (wg[True]['qty'], wg[True]['qty_done']) == (10, 10)


def test_data_wyjazdu_zamienia_w_zwykle_zamowienie(db, dzis):
    baza(); svc.dodaj([poz()])
    o = query_one("SELECT o.id, l.id AS lid FROM client_orders o JOIN client_order_lines l ON l.order_id=o.id WHERE o.do_przodu")
    orders_service.update_order(o['id'], ClientOrderCreate(client_id='c1', order_date='2026-12-14', delivery_date='2026-12-18',
        lines=[{'id': o['lid'], 'qty': 30, 'kg_per_unit': 20, 'recipe_id': 'rb'}]))
    assert query_one("SELECT do_przodu FROM client_orders WHERE id=%s", (o['id'],))['do_przodu'] is False


def test_nie_wchodzi_na_auto(db, dzis):
    from app.services import vehicle_loading_service as auto
    baza(); svc.dodaj([poz()])
    execute("INSERT INTO vehicles(id, name, plate) VALUES ('v1','TST','TST 1') ON CONFLICT DO NOTHING")
    with pytest.raises(HTTPException) as e:
        auto.add_order('v1', query_one("SELECT id FROM client_orders WHERE do_przodu")['id'])
    assert e.value.status_code == 409


def test_prognozowane_zamowienie_nie_liczy_sie_do_historii(db, dzis):
    baza(); svc.dodaj([poz(qty=300)]); execute("UPDATE client_orders SET status='cancelled' WHERE do_przodu")
    assert jedyna()['okresy'] == [30, 30, 30]


@pytest.mark.parametrize('zle', [[], [poz(qty=0)], [poz(clientId='nikt')], [poz(recipeId='')]])
def test_zle_dane(db, dzis, zle):
    baza()
    with pytest.raises(HTTPException):
        svc.dodaj(zle)
