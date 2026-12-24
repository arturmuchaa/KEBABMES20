"""Przeniesienie niezrobionej reszty produkcji i priorytet PILNE."""
import json
from datetime import date

import pytest

from app.db import execute, query_all, query_one
from app.services import planowanie_service as psvc
from app.services import production_plans_service as pps

PT = date(2026, 12, 18)          # piątek → następny dzień produkcji sobota 19.12


@pytest.fixture
def plan(db):
    execute("DELETE FROM kalendarz_dzialow")
    execute("INSERT INTO recipes(id, name) VALUES ('rk','KIRMIZI TEST')")
    execute("INSERT INTO client_orders(id, order_no, client_name, status, delivery_date) VALUES "
            "('o1','Z/1','TEST KLIENT A','confirmed','2026-12-20'), ('o2','Z/2','TEST KLIENT B','confirmed','2026-12-28')")
    execute("INSERT INTO production_plans(id, plan_no, plan_date, status) VALUES ('p1','PROD/1','2026-12-18','active')")
    alloc = json.dumps({'b1': {'batch_id': 'sm1', 'kg': 1600}})
    execute("INSERT INTO production_plan_lines(id, plan_id, qty, qty_done, kg_per_unit, recipe_id, recipe_name, "
            "client_order_id, client_order_no, position, batch_allocation) VALUES "
            "('l1','p1',40,25,40,'rk','KIRMIZI TEST','o1','Z/1',0,%s::jsonb), "
            "('l2','p1',10,0,20,'rk','KIRMIZI TEST','o2','Z/2',1,'{}'::jsonb), "
            "('l3','p1',5,5,20,'rk','KIRMIZI TEST','o2','Z/2',2,'{}'::jsonb)", (alloc,))
    execute("INSERT INTO plan_line_pallets(plan_line_id, pallet_id, position) VALUES ('l1','SP1',0)")
    return 'p1'


def test_reszta_na_nastepny_dzien(plan):
    r = psvc.przenies_reszte(plan)
    assert r['dzien'] == '2026-12-19'
    nowy = query_one("SELECT * FROM production_plans WHERE id=%s", (r['planId'],))
    assert str(nowy['plan_date']) == '2026-12-19' and nowy['status'] == 'draft'
    linie = {l['client_order_no'] + ':' + str(l['qty']): l for l in
             query_all("SELECT * FROM production_plan_lines WHERE plan_id=%s", (r['planId'],))}
    a = linie['Z/1:15']
    assert a['qty_done'] == 0 and str(a['przeniesiono_z']) == '2026-12-18'
    assert a['priorytet'] is True                     # wyjazd 20.12 ≤ 19.12 + 1
    assert float(a['batch_allocation']['b1']['kg']) == 600
    assert query_one("SELECT pallet_id FROM plan_line_pallets WHERE plan_line_id=%s", (a['id'],))['pallet_id'] == 'SP1'
    assert linie['Z/2:10']['priorytet'] is False and linie['Z/2:10']['id'] == 'l2'   # całość przeniesiona
    zrodlo = query_one("SELECT qty, batch_allocation FROM production_plan_lines WHERE id='l1'")
    assert zrodlo['qty'] == 25 and float(zrodlo['batch_allocation']['b1']['kg']) == 1000
    assert query_one("SELECT plan_id FROM production_plan_lines WHERE id='l3'")['plan_id'] == 'p1'
    # ponownie: nic do przeniesienia
    assert psvc.przenies_reszte(plan)['linie'] == 0


def test_pilne_pierwsze_na_liscie(plan):
    execute("UPDATE production_plan_lines SET priorytet=true WHERE id='l2'")
    assert [l['id'] for l in pps.get_plan(plan)['lines']][0] == 'l2'
    psvc.ustaw_priorytet(plan, 'l2', False)
    assert [l['id'] for l in pps.get_plan(plan)['lines']][0] == 'l1'


def test_zapis_planu_nie_gubi_pilne_ani_dnia_przeniesienia(db):
    """24.12.2026: zapis szkicu odtwarza pozycje od nowa i gubił oba oznaczenia."""
    from app.models.production import PlanLineCreate, ProductionPlanCreate
    from app.services import production_plans_service as pps
    execute("INSERT INTO recipes(id, name, active, created_at) VALUES ('r-pil','TEST PILNE',true,now()) ON CONFLICT DO NOTHING")

    def linia(i, qty):
        return PlanLineCreate(id=i, qty=qty, kgPerUnit=10, recipeId='r-pil', recipeName='TEST PILNE', productTypeId='', productTypeName='')
    plan = pps.create_plan(ProductionPlanCreate(planDate='2026-12-28', lines=[linia('', 5), linia('', 7)]))
    a, b = [r['id'] for r in query_all("SELECT id FROM production_plan_lines WHERE plan_id=%s ORDER BY position", (plan['id'],))]
    execute("UPDATE production_plan_lines SET priorytet=true, przeniesiono_z='2026-12-23' WHERE id=%s", (a,))
    pps.update_plan(plan['id'], ProductionPlanCreate(planDate='2026-12-28', lines=[linia(a, 6), linia(b, 7)]))
    w = query_all("SELECT qty, priorytet, przeniesiono_z FROM production_plan_lines WHERE plan_id=%s ORDER BY position", (plan['id'],))
    assert [(r['qty'], r['priorytet'], str(r['przeniesiono_z'] or '')[:10]) for r in w] == [(6, True, '2026-12-23'), (7, False, '')]
