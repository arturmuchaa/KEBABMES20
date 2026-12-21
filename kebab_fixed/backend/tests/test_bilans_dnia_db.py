"""Bilans dnia — ubytek kg na każdym etapie (spec 2026-12-21-bilans-dnia).

Tylko czyta. Dzień = dzień produkcji w strefie Europe/Warsaw.
"""
from datetime import date, timedelta

import pytest
from fastapi import HTTPException

from app.db import execute, query_one
from app.services import bilans_dnia_service as svc

D = date(2026, 3, 10)


def _rozbior(id_, nr, quarter, meat, backs, bones, rem, kiedy='2026-03-10 09:00+01', status='complete'):
    execute("INSERT INTO deboning_entries (id, raw_batch_no, kg_quarter, kg_meat, kg_backs, kg_bones, kg_remainder, "
            "status, created_at, completed_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (id_, nr, quarter, meat, backs, bones, rem, status, kiedy, kiedy))


def _receptura(rid='r1', name='A', dodatki=25):
    execute("INSERT INTO recipes (id, name) VALUES (%s,%s) ON CONFLICT DO NOTHING", (rid, name))
    execute("INSERT INTO recipe_ingredients (id, recipe_id, ingredient_name, unit, qty_per_100kg) "
            "VALUES (%s,%s,'Przyprawa test','kg',%s)", (rid + '-i', rid, dodatki))


def _partia(id_='sm1', nr='778', rid='r1', name='A', dzien=D, kg=500):
    execute("INSERT INTO seasoned_meat (id, batch_no, recipe_id, recipe_name, kg_produced, kg_available, kg_reserved, "
            "kg_used, status, production_day) VALUES (%s,%s,%s,%s,%s,%s,0,0,'available',%s)",
            (id_, nr, rid, name, kg, kg, dzien))


def _sesja(id_, nr, meat, out, kiedy='2026-03-10 11:00+01', rid='r1', oid='mo1', plan=None):
    execute("INSERT INTO mixing_orders (id, order_no, recipe_id, recipe_name, meat_kg, status, plan_date) "
            "VALUES (%s,%s,%s,'A',%s,'completed',%s) ON CONFLICT DO NOTHING", (oid, 'ZM/' + oid, rid, meat, plan))
    execute("INSERT INTO mixing_sessions (id, order_id, kg_meat, kg_output, batch_no, started_at, completed_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s)", (id_, oid, meat, out, nr, kiedy, kiedy))


def _sztuka(id_, kg, kiedy='2026-03-10 12:00+01', rid='r1', dzien=D):
    """Skan księguje sztukę w wyrobach gotowych (unit_stock_service) — tu jeden wiersz na sztukę."""
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, qty, total_kg, produced_date) "
            "VALUES (%s,'100326 778',%s,1,%s,%s)", ('fg-' + id_, rid, kg, dzien))
    execute("INSERT INTO finished_units (id, qr_code, recipe_id, weight_kg, status, produced_at, source_finished_goods_id) "
            "VALUES (%s,%s,%s,%s,'produced',%s,%s)", (id_, 'Q' + id_, rid, kg, kiedy, 'fg-' + id_))


def _ruch(id_, sid, kg, zrodlo, source_id, kiedy='2026-03-10 12:00+01'):
    execute("INSERT INTO stock_movements (id, product_type, batch_id, qty, movement_type, source_type, source_id, "
            "created_at) VALUES (%s,'seasoned',%s,%s,'OUT',%s,%s,%s)", (id_, sid, -kg, zrodlo, source_id, kiedy))


def _wpis(id_, sid, ubytek, zuzycie, dzien=D, anulowany=False, recipe_name='A'):
    execute("INSERT INTO zamkniecie_dnia_wpisy (id, dzien, seasoned_id, batch_no, recipe_name, kg_przed, kg_wpisane, "
            "ubytek_kg, zuzycie_kg, anulowany_at) VALUES (%s,%s,%s,'778',%s,0,0,%s,%s,%s)",
            (id_, dzien, sid, recipe_name, ubytek, zuzycie, 'now()' if anulowany else None))


def _etap(b, klucz):
    return next(e for e in b['etapy'] if e['klucz'] == klucz)


def test_rozbior_dnia_ubytek(db):
    _rozbior('d1', '901', 1000, 700, 150, 100, 30)
    _rozbior('d2', '902', 500, 350, 80, 50, 15)
    e = svc.rozbior(D)
    assert (e['wejscieKg'], e['wyjscieKg'], e['ubytekKg']) == (1500, 1475, 25)
    assert e['ubytekProc'] == pytest.approx(1.67, abs=0.01) and e['czerwony'] is False
    assert {p['batchNo'] for p in e['partie']} == {'901', '902'}


def test_rozbior_wpis_po_polnocy_czasu_pl_nalezy_do_dnia(db):
    _rozbior('d1', '901', 100, 99, 0, 0, 0, kiedy='2026-03-09 23:30+00')  # 00:30 w Polsce, 10.03
    assert svc.rozbior(D)['wejscieKg'] == 100
    assert svc.rozbior(D - timedelta(days=1))['brakDanych'] is True


def test_rozbior_pomija_niezakonczone(db):
    _rozbior('d1', '901', 100, 99, 0, 0, 0, status='in_progress')
    assert svc.rozbior(D)['brakDanych'] is True


def test_masowanie_po_production_day_nie_po_dacie_sesji(db):
    _receptura()
    _partia()
    _sesja('s1', '778', 400, 490, kiedy='2026-03-11 02:00+01', plan=D)  # biuro potwierdziło po północy
    assert svc.masowanie(D)['wejscieKg'] == 400
    assert svc.masowanie(D + timedelta(days=1))['brakDanych'] is True


def test_masowanie_ubytek_wzgledem_receptury(db):
    _receptura(dodatki=25)
    _partia()
    _sesja('s1', '778', 400, 490)
    e = svc.masowanie(D)
    assert e['wyjscieKg'] == 490 and e['ubytekKg'] == 10
    assert e['ubytekProc'] == 2.0 and e['czerwony'] is False


def test_produkcja_zuzycie_ze_skanu_i_z_potwierdzenia_planu(db):
    _partia()
    _sztuka('u1', 60)
    _ruch('m1', 'sm1', 60, 'produkcja', 'u1')
    execute("INSERT INTO production_plans (id, plan_no, plan_date, status) VALUES ('p1','PP/1',%s,'done')", (D,))
    _ruch('m2', 'sm1', 40, 'plan', 'p1', kiedy='2026-03-11 07:00+01')
    _ruch('m3', 'sm1', 5, 'zamkniecie_dnia', 'w1')  # wpis wieczorny to ubytek, nie zużycie
    e = svc.produkcja(D)
    assert e['wejscieKg'] == 100
    assert svc.produkcja(D + timedelta(days=1))['wejscieKg'] == 0


def test_produkcja_ubytek_z_wpisow_bez_anulowanych(db):
    _partia()
    _sztuka('u1', 60)
    _ruch('m1', 'sm1', 60, 'produkcja', 'u1')
    _wpis('w1', 'sm1', 3, 60)
    _wpis('w2', 'sm1', 5, 60, anulowany=True)
    e = svc.produkcja(D)
    assert e['ubytekKg'] == 3 and e['wyjscieKg'] == 60


def test_produkcja_stara_droga(db):
    execute("INSERT INTO finished_goods (id, batch_no, qty, total_kg, produced_date) "
            "VALUES ('fg1','100326 901',10,238,%s)", (D,))
    e = svc.produkcja(D)
    assert e['staraDroga'] is True and e['wyjscieKg'] == 238


def test_dzien_pusty_bez_dzielenia_przez_zero(db):
    b = svc.bilans_dnia(date(2026, 1, 5))
    assert all(e['brakDanych'] and e['ubytekProc'] is None for e in b['etapy'])
    assert b['stany'] == {'doMagazynuZs': None, 'przyprawioneZostalo': None}


def test_stany_miedzy_etapami(db):
    _rozbior('d1', '901', 1000, 700, 150, 100, 30)
    _receptura()
    _partia()
    _sesja('s1', '778', 400, 490)
    _sztuka('u1', 60)
    _ruch('m1', 'sm1', 60, 'produkcja', 'u1')
    assert svc.bilans_dnia(D)['stany'] == {'doMagazynuZs': 300, 'przyprawioneZostalo': 430}


def test_czerwony_wg_progow(db):
    _partia()
    _sztuka('u1', 100)
    _ruch('m1', 'sm1', 100, 'produkcja', 'u1')
    _wpis('w1', 'sm1', 3.5, 100)
    assert svc.produkcja(D)['czerwony'] is True
    _rozbior('d1', '901', 1000, 1015, 0, 0, 0)  # nadwyżka −1,5%
    assert svc.rozbior(D)['czerwony'] is True


def test_strata_receptur_30_dni_i_za_malo_danych(db):
    _receptura('r1', 'A')
    _receptura('r2', 'B')
    _partia('sm1', '778', 'r1', 'A')
    _partia('sm2', '779', 'r2', 'B')
    for i in range(12):
        _wpis(f'a{i}', 'sm1', 2, 98, dzien=D - timedelta(days=i))
    _wpis('stary', 'sm1', 50, 50, dzien=D - timedelta(days=31))
    _wpis('anul', 'sm1', 50, 50, dzien=D, anulowany=True)
    for i in range(4):
        _wpis(f'b{i}', 'sm2', 1, 99, dzien=D - timedelta(days=i), recipe_name='B')
    s = {r['recipeName']: r for r in svc.strata_receptur(D)}
    assert s['A']['dni'] == 12 and s['A']['zaMaloDanych'] is False
    assert s['A']['proc'] == pytest.approx(24 / (12 * 98 + 24) * 100, abs=0.01)
    assert s['B']['dni'] == 4 and s['B']['zaMaloDanych'] is True


def test_bilans_nic_nie_zapisuje(db):
    _rozbior('d1', '901', 1000, 700, 150, 100, 30)
    _partia()
    przed = query_one("SELECT (SELECT count(*) FROM stock_movements) a, (SELECT sum(kg_available) FROM seasoned_meat) b")
    svc.bilans_dnia(D)
    po = query_one("SELECT (SELECT count(*) FROM stock_movements) a, (SELECT sum(kg_available) FROM seasoned_meat) b")
    assert przed == po


def test_trasa_zla_data_400(db):
    from app.routes import bilans_dnia as trasa
    with pytest.raises(HTTPException) as e:
        trasa.pobierz(dzien='2026-13-40')
    assert e.value.status_code == 400
    assert trasa.pobierz(dzien=D.isoformat())['dzien'] == D.isoformat()


def test_masowanie_tej_samej_partii_w_dwa_dni_bez_podwojenia(db):
    _receptura()
    _partia('sm0', '778', dzien=D - timedelta(days=1))
    _partia('sm1', '778', dzien=D)
    _sesja('s0', '778', 300, 370, kiedy='2026-03-09 11:00+01', oid='mo0', plan=D - timedelta(days=1))
    _sesja('s1', '778', 400, 490, oid='mo1', plan=D)
    assert svc.masowanie(D)['wejscieKg'] == 400
    assert svc.masowanie(D - timedelta(days=1))['wejscieKg'] == 300


def test_produkcja_wyjscie_z_reszta_z_potwierdzenia_dnia(db):
    _partia()
    _sztuka('u1', 20)
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, qty, total_kg, produced_date) "
            "VALUES ('fg-reszta','100326 778','r1',5,100,%s)", (D,))
    e = svc.produkcja(D)
    assert e['wyjscieKg'] == 120 and e['staraDroga'] is False


def test_czerwony_zgodny_z_procentem_na_ekranie(db):
    _rozbior('d1', '901', 3590, 3517, 0, 0, 0)   # 2,03% → na ekranie „2%”, próg > 2% — nie czerwony
    assert svc.rozbior(D)['czerwony'] is False
    _rozbior('d2', '902', 1000, 970, 0, 0, 0)    # razem 103/4590 = 2,24% → „2,2%” — czerwony
    assert svc.rozbior(D)['czerwony'] is True
