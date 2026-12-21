"""Szkice z planowania: niewidoczne dla hali i bilansów aż do zatwierdzenia."""
from datetime import date

import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import mixing_plan_service, planowanie_service as svc
from app.services import material_requirements_service as mrs
from app.services.mixing_service import zatwierdz_szkic

DZIS = date(2026, 12, 16)   # śr: masowanie dziś, produkcja czw, wyjazd pt (PILNE)
SR = date(2026, 12, 16)


@pytest.fixture
def dzis(monkeypatch, db):
    execute("DELETE FROM app_settings WHERE key='planowanie'")
    execute("DELETE FROM kalendarz_dzialow")
    monkeypatch.setattr(svc, '_dzis', lambda: DZIS)
    monkeypatch.setattr(mixing_plan_service, '_today_iso', lambda: DZIS.isoformat())


def seed():
    execute("INSERT INTO clients(id, code, name) VALUES ('c1','TK','TEST KLIENT A')")
    execute("INSERT INTO ingredients(id, name, unit, is_unlimited) VALUES ('woda','Woda','l',true)")
    for rid, nazwa in (('rb', 'BEYAZ TEST'), ('rk', 'KIRMIZI TEST')):
        execute("INSERT INTO recipes(id, name, grupa_kolejnosci) VALUES (%s,%s,%s)", (rid, nazwa, 1 if rid == 'rb' else 2))
        execute("INSERT INTO recipe_ingredients(id, recipe_id, ingredient_id, qty_per_100kg, unit) "
                "VALUES (%s,%s,'woda',50,'l')", (f'ri-{rid}', rid))
    # o1: wyjazd pt 18.12 (produkcja czw 17.12 → wyjazd 18 = następny dzień → PILNE)
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, order_date, delivery_date) "
            "VALUES ('o1','Z/1','c1','TEST KLIENT A','confirmed','2026-12-10','2026-12-18')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id, position) VALUES "
            "('l1','o1',100,15,'rk',0), ('l2','o1',20,30,'rb',1)")


def _szkice_mas():
    return query_all("SELECT * FROM mixing_orders WHERE status='draft' ORDER BY recipe_name")


def test_szkic_niewidoczny_i_zastepowany(dzis):
    seed()
    r = svc.utworz_szkic(SR)
    mas = _szkice_mas()
    assert [(m['recipe_name'], float(m['meat_kg']), str(m['plan_date'])) for m in mas] == [
        ('BEYAZ TEST', 400.0, '2026-12-16'), ('KIRMIZI TEST', 1000.0, '2026-12-16')]
    assert mixing_plan_service._masowania_otwarte_per_receptura() == {}
    plan = query_one("SELECT * FROM production_plans WHERE id=%s", (r['productionPlanId'],))
    assert plan['status'] == 'draft' and str(plan['plan_date']) == '2026-12-17'
    assert mrs.active_plan_output_by_recipe() == {}
    linie = query_all("SELECT * FROM production_plan_lines WHERE plan_id=%s ORDER BY position", (plan['id'],))
    assert [(l['recipe_name'], l['qty'], l['priorytet']) for l in linie] == [
        ('BEYAZ TEST', 20, True), ('KIRMIZI TEST', 100, True)]
    assert linie[0]['client_order_line_id'] == 'l2'
    svc.utworz_szkic(SR)
    assert len(_szkice_mas()) == 2
    assert query_one("SELECT count(*) AS n FROM production_plans WHERE status='draft'")['n'] == 1


def test_zatwierdzenie_liczy_sie_jako_pokrycie(dzis):
    seed()
    svc.utworz_szkic(SR)
    mas = _szkice_mas()[0]
    execute("INSERT INTO meat_stock(id, lot_no, material_type_id, kg_available, kg_initial) "
            "VALUES ('ms1','ROZ/1','mieso_zs',1000,1000)")
    zatwierdz_szkic(mas['id'], [{'meatLotId': 'ms1', 'kgPlanned': 400}])
    assert query_one("SELECT status FROM mixing_orders WHERE id=%s", (mas['id'],))['status'] == 'planned'
    assert 'rb' in mixing_plan_service._masowania_otwarte_per_receptura()
    with pytest.raises(HTTPException):
        zatwierdz_szkic(mas['id'], [])


def test_szkic_bez_potrzeb(dzis):
    with pytest.raises(HTTPException):
        svc.utworz_szkic(SR)


def test_dzienny_plan_hali_bez_szkicow(dzis):
    from app.services.mixing_service import get_day_plan, list_szkice, usun_szkic
    seed()
    svc.utworz_szkic(SR)
    assert get_day_plan(SR.isoformat())['items'] == []
    szkice = list_szkice(SR.isoformat())
    assert len(szkice) == 2 and all(s['status'] == 'draft' for s in szkice)
    usun_szkic(szkice[0]['id'])
    assert len(list_szkice(SR.isoformat())) == 1


def test_szkic_kolejnosc_kolorow_klientow_palet_i_pelne_wsady(dzis):
    seed()
    execute("INSERT INTO clients(id, code, name) VALUES ('c2','TB','TEST KLIENT B')")
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, order_date, delivery_date, priorytet) "
            "VALUES ('o2','Z/2','c2','TEST KLIENT B','confirmed','2026-12-10','2026-12-18',2)")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id, position) VALUES "
            "('l3','o2',40,20,'rk',0), ('l4','o2',10,20,'rb',1)")
    execute("INSERT INTO order_pallets(id, order_id, pallet_no) VALUES ('p1','o2',1), ('p2','o2',2)")
    execute("INSERT INTO order_pallet_items(id, pallet_id, order_line_id, qty) VALUES ('i1','p1','l3',20), ('i2','p2','l3',20)")
    r = svc.utworz_szkic(SR)
    mas = query_all("SELECT recipe_name, meat_kg, day_seq FROM mixing_orders WHERE status='draft' ORDER BY day_seq")
    assert [(m['recipe_name'], float(m['meat_kg']), m['day_seq']) for m in mas] == [
        ('BEYAZ TEST', 600.0, 1), ('KIRMIZI TEST', 1600.0, 2)]
    linie = query_all("SELECT client_order_line_id, qty FROM production_plan_lines WHERE plan_id=%s ORDER BY position",
                      (r['productionPlanId'],))
    # białe: klient B (priorytet) przed A; potem żółte: B (palety P1+P2) przed A
    assert [(l['client_order_line_id'], l['qty']) for l in linie] == [
        ('l4', 10), ('l2', 20), ('l3', 40), ('l1', 100)]


def test_szkic_caly_klient_naraz_nawet_przy_dwoch_zamowieniach(dzis):
    seed()   # klient A: o1 wyjazd 18.12
    execute("INSERT INTO clients(id, code, name) VALUES ('c2','TB','TEST KLIENT B')")
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, order_date, delivery_date) VALUES "
            "('o2','Z/2','c2','TEST KLIENT B','confirmed','2026-12-10','2026-12-21'),"
            "('o3','Z/3','c1','TEST KLIENT A','confirmed','2026-12-10','2026-12-23')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id, position) VALUES "
            "('l5','o2',10,20,'rk',0), ('l6','o3',10,20,'rk',0)")
    r = svc.utworz_szkic(SR)
    linie = query_all("SELECT client_order_line_id FROM production_plan_lines WHERE plan_id=%s ORDER BY position",
                      (r['productionPlanId'],))
    zolte = [l['client_order_line_id'] for l in linie if l['client_order_line_id'] in ('l1', 'l5', 'l6')]
    assert zolte == ['l1', 'l6', 'l5']      # cały klient A (18.12 i 23.12), potem B
