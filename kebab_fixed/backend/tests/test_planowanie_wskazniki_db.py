"""Wskaźniki i zagrożenia na prawdziwych danych."""
from datetime import date, datetime

import pytest

from app.db import execute
from app.services import mixing_plan_service, planowanie_service as svc

DZIS = date(2026, 12, 14)


@pytest.fixture
def dzis(monkeypatch, db):
    execute("DELETE FROM app_settings WHERE key='planowanie'")
    execute("DELETE FROM kalendarz_dzialow")
    monkeypatch.setattr(svc, '_dzis', lambda: DZIS)
    monkeypatch.setattr(mixing_plan_service, '_today_iso', lambda: DZIS.isoformat())
    execute("INSERT INTO clients(id, code, name) VALUES ('c1','TK','TEST KLIENT A')")
    execute("INSERT INTO ingredients(id, name, unit, is_unlimited) VALUES ('woda','Woda','l',true)")
    for rid, nazwa in (('rb', 'BEYAZ TEST'), ('rk', 'KIRMIZI TEST')):
        execute("INSERT INTO recipes(id, name) VALUES (%s,%s)", (rid, nazwa))
        execute("INSERT INTO recipe_ingredients(id, recipe_id, ingredient_id, qty_per_100kg, unit) VALUES (%s,%s,'woda',50,'l')",
                (f'ri-{rid}', rid))


def _typy(w):
    return [z['typ'] for z in w['zagrozenia']]


def test_wyjazd_jutro_bez_kompletu_i_tempo(dzis):
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, delivery_date) "
            "VALUES ('o1','Z/1','c1','TEST KLIENT A','confirmed','2026-12-15')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES ('l1','o1',10,20,'rk')")
    execute("INSERT INTO mixing_orders(id, order_no, recipe_id, recipe_name, meat_kg, planned_output_kg, kg_done, status, plan_date) "
            "VALUES ('m1','MAS/1','rk','KIRMIZI TEST',8000,12000,1000,'in_progress','2026-12-14')")
    w = svc.wskazniki(datetime(2026, 12, 14, 12, 0))
    assert w['dzis']['masowanie'] == {'planKg': 8000, 'wykonaneKg': 1000, 'tempo': 'zagrożone'}
    assert _typy(w)[0] == 'wyjazd_bez_kompletu'
    assert 'tempo_masowanie' in _typy(w)


def test_zamiana_nierozpoczetego_zlecenia(dzis):
    # BEYAZ zaplanowane 1000 kg mięsa bez zamówienia, KIRMIZI potrzebne 1000 kg na śr
    execute("INSERT INTO mixing_orders(id, order_no, recipe_id, recipe_name, meat_kg, planned_output_kg, kg_done, status, plan_date) "
            "VALUES ('m2','MAS/2','rb','BEYAZ TEST',1000,1500,0,'planned','2026-12-15')")
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, delivery_date) "
            "VALUES ('o2','Z/2','c1','TEST KLIENT A','confirmed','2026-12-18')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES ('l2','o2',100,15,'rk')")
    w = svc.wskazniki(datetime(2026, 12, 14, 7, 0))
    zam = [z for z in w['zagrozenia'] if z['typ'] == 'zamiana']
    assert zam and zam[0]['mixingOrderId'] == 'm2' and zam[0]['zRecepturyNa'] == ['BEYAZ TEST', 'KIRMIZI TEST']


def test_szkic_nieaktualny_i_zmiana_zamowienia(dzis):
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, delivery_date) "
            "VALUES ('o3','Z/3','c1','TEST KLIENT A','confirmed','2026-12-18')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES ('l3','o3',100,15,'rk')")
    svc.utworz_szkic(date(2026, 12, 16))
    assert 'szkic_nieaktualny' not in _typy(svc.wskazniki(datetime(2026, 12, 14, 7, 0)))
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES ('l4','o3',20,40,'rk')")
    assert 'szkic_nieaktualny' in _typy(svc.wskazniki(datetime(2026, 12, 14, 7, 0)))
    execute("UPDATE production_plans SET status='active'")
    w = svc.wskazniki(datetime(2026, 12, 14, 7, 0))
    zm = [z for z in w['zagrozenia'] if z['typ'] == 'zmiana_zamowienia']
    assert zm and '+800 kg' in zm[0]['tekst']


def test_wspolczynnik_okresu(dzis):
    execute("INSERT INTO mixing_orders(id, order_no, recipe_id, recipe_name, meat_kg, planned_output_kg, kg_done, status, plan_date) VALUES "
            "('a','MAS/a','rk','K',8000,12000,7600,'done','2026-12-10'), ('b','MAS/b','rk','K',7000,10500,7700,'done','2026-12-11')")
    w = svc.wskazniki(datetime(2026, 12, 14, 7, 0))
    assert w['okres7']['masowanie'] == round(14600 / 15000, 4)


def test_brak_miesa_trafia_do_zagrozen(dzis):
    # wyjazd czw 17.12 → produkcja śr 16 → masowanie wt 15 (pierwszy dzień z potrzebą), mięsa brak
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, delivery_date) "
            "VALUES ('o1','Z/1','c1','TEST KLIENT A','confirmed','2026-12-17')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES ('l1','o1',10,30,'rk')")
    w = svc.wskazniki(datetime(2026, 12, 14, 9, 0))
    assert 'brak_miesa' in _typy(w)


def test_wyjazd_kg_z_pozycji_gdy_brak_sumy(dzis):
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, delivery_date) "
            "VALUES ('o1','Z/1','c1','TEST KLIENT A','confirmed','2026-12-17')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES ('l1','o1',10,30,'rk')")
    d = next(x for x in svc.widok(DZIS, 5)['dni'] if x['data'] == '2026-12-17')
    assert d['wyjazdy'][0]['kg'] == 300.0


def _zamowienie_rk(oid='o9', kg_szt=15, szt=100, wyjazd='2026-12-18'):
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, delivery_date) "
            "VALUES (%s,%s,'c1','TEST KLIENT A','confirmed',%s)", (oid, f'Z/{oid}', wyjazd))
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES (%s,%s,%s,%s,'rk')",
            (f'l-{oid}', oid, szt, kg_szt))


def _plan_aktywny(pid, dzien, szt=200, kg_szt=15):
    execute("INSERT INTO production_plans(id, plan_no, plan_date, status) VALUES (%s,%s,%s,'active')",
            (pid, f'PROD/{pid}', dzien))
    execute("INSERT INTO production_plan_lines(id, plan_id, qty, qty_done, kg_per_unit, recipe_id) "
            "VALUES (%s,%s,%s,0,%s,'rk')", (f'pl-{pid}', pid, szt, kg_szt))


def _kg_do_planu(order_id):
    _, prz, _, _, _ = svc.oblicz(DZIS)
    return sum(p.kg_wyrobu for p in prz if p.potrzeba.order_id == order_id)


def test_stary_aktywny_plan_nie_pokrywa_zamowien(dzis):
    _zamowienie_rk()
    _plan_aktywny('pstary', '2026-11-10')
    assert _kg_do_planu('o9') == pytest.approx(1500)
    stare = [z for z in svc.wskazniki(datetime(2026, 12, 14, 7, 0))['zagrozenia'] if z['typ'] == 'stary_plan']
    assert [z['planId'] for z in stare] == ['pstary']
    assert 'zamknij' in stare[0]['tekst']


def test_swiezy_aktywny_plan_nadal_pokrywa(dzis):
    _zamowienie_rk()
    _plan_aktywny('pwczoraj', '2026-12-13')
    assert _kg_do_planu('o9') == 0


def test_stare_zlecenie_masowania_nie_pokrywa_zamowien(dzis):
    _zamowienie_rk()
    execute("INSERT INTO mixing_orders(id, order_no, recipe_id, recipe_name, meat_kg, planned_output_kg, kg_done, status, plan_date) "
            "VALUES ('mstare','MAS/S','rk','KIRMIZI TEST',3000,4500,800,'in_progress','2026-11-10')")
    assert _kg_do_planu('o9') == pytest.approx(1500)
    stare = [z for z in svc.wskazniki(datetime(2026, 12, 14, 7, 0))['zagrozenia'] if z['typ'] == 'stare_masowanie']
    assert [z['mixingOrderId'] for z in stare] == ['mstare']
