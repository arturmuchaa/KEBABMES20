"""Każde mięso masuje się osobno (udko, filet, indyk), łączy je dopiero produkcja.

Dlatego potrzeby, wsady, szkic i pokrycie liczą się per receptura + rodzaj mięsa,
według procentów z rodzaju kebaba (właściciel 29.12.2026). Dane zmyślone.
"""
from datetime import date

import pytest

from app.db import execute, query_all, query_one
from app.services import material_requirements_service as mrs
from app.services import mixing_plan_service as mps
from app.services import mixing_service as ms
from app.services import planowanie_service as svc
from tests.test_planowanie_db import seed

DZIS = date(2026, 12, 14)
ZS, FILET, INDYK, MOSTEK = 'mat-mieso-zs', 'mat-filet-kurczak', 'mat-mieso-indyk', 'mat-wolowina-mostek'


@pytest.fixture
def dzis(monkeypatch, db):
    execute("DELETE FROM app_settings WHERE key='planowanie'")
    execute("DELETE FROM kalendarz_dzialow")
    monkeypatch.setattr(svc, '_dzis', lambda: DZIS)
    monkeypatch.setattr(mps, '_today_iso', lambda: DZIS.isoformat())
    monkeypatch.setattr(ms, '_today_iso', lambda: DZIS.isoformat())
    return DZIS


def _typ(ptid, *sklad):
    comps = ','.join(f'{{"materialTypeId":"{m}","name":"{m}","pct":{p}}}' for m, p in sklad)
    execute("INSERT INTO product_types(id, name, components) VALUES (%s,%s,%s)", (ptid, ptid.upper(), f'[{comps}]'))


def _mix(qty=60, kg=25, sklad=((ZS, 95), (FILET, 5))):
    """Jedno zamówienie: qty × kg z receptury, z której 100 kg mięsa daje 150 kg wyrobu."""
    _typ('ptm', *sklad)
    seed(qty=qty)
    execute("UPDATE client_order_lines SET product_type_id='ptm', kg_per_unit=%s WHERE id='l1'", (kg,))


def _udko(qty=100):
    _typ('ptu', (ZS, 100))
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id, product_type_id, position) "
            "VALUES ('l2','o1',%s,15,'rb','ptu',1)", (qty,))


def _przyprawione(sid, mat, kg):
    execute("INSERT INTO seasoned_meat(id, batch_no, recipe_id, kg_produced, kg_available, material_type_id, production_day) "
            "VALUES (%s,%s,'rb',%s,%s,%s,'2026-12-14')", (sid, sid, kg, kg, mat))


def _wsady():
    return {x['materialTypeId']: x['kgMiesa'] for x in svc.widok(DZIS, 5)['masowanieDnia']}


def _potrzeba_miesa():
    d = next(x for x in svc.widok(DZIS, 5)['dni'] if x['data'] == '2026-12-14')
    return {x['rodzaj']: x['potrzeba'] for x in d['mieso']['rodzaje']}


@pytest.mark.parametrize('sklad, oczekiwane', [
    (((ZS, 95), (FILET, 5)), {ZS: 950, FILET: 50}),
    (((ZS, 80), (FILET, 20)), {ZS: 800, FILET: 200}),
    (((ZS, 70), (FILET, 30)), {ZS: 700, FILET: 300}),
    (((ZS, 90), (INDYK, 10)), {ZS: 900, INDYK: 100}),
    (((INDYK, 95), (MOSTEK, 5)), {INDYK: 950, MOSTEK: 50}),
])
def test_procenty_kazdego_rodzaju(dzis, sklad, oczekiwane):
    _mix(sklad=sklad)                       # 1500 kg wyrobu = 1000 kg mięsa
    assert _potrzeba_miesa() == oczekiwane


def test_wsady_osobno_a_filet_bez_zaokraglania_do_200(dzis):
    _mix()
    assert _wsady() == {ZS: 1000, FILET: 50}      # udko pełnymi wsadami, dodatek tyle, ile trzeba


def test_szkic_robi_osobne_zlecenie_na_kazde_mieso(dzis):
    _mix()
    svc.utworz_szkic(DZIS)
    zl = {x['materialTypeId']: x['meatKg'] for x in ms.list_szkice('2026-12-14')}
    assert zl == {ZS: 1000, FILET: 50}
    linie = query_all("SELECT qty FROM production_plan_lines")
    assert [l['qty'] for l in linie] == [60]       # w produkcji jedna pozycja, mięsa łączą się tam


def test_przyprawione_udko_nie_zastepuje_fileta(dzis):
    _mix()
    _udko()
    _przyprawione('s1', ZS, 1425 + 1500)           # całe udko już jest
    assert _potrzeba_miesa() == {FILET: 50}
    assert _wsady() == {FILET: 50}


def test_przyprawiony_filet_nie_zastepuje_udka(dzis):
    _mix()
    _przyprawione('s1', FILET, 75)
    assert _potrzeba_miesa() == {ZS: 950}


def test_zaplanowane_masowanie_fileta_pokrywa_tylko_filet(dzis):
    _mix()
    ms.save_day_plan([{'recipeId': 'rb', 'meatKg': 50, 'materialTypeId': FILET}], '2026-12-14')
    assert _wsady() == {ZS: 1000}
    # W bilansie dnia: 950 udka do zaplanowania i 50 fileta ze zlecenia.
    assert _potrzeba_miesa() == {ZS: 950, FILET: 50}


def test_rodzaj_miesa_zlecenia_z_partii_ma_pierwszenstwo(dzis):
    _mix()
    execute("INSERT INTO meat_stock(id, lot_no, material_type_id, material_name, kg_available, kg_initial) "
            "VALUES ('msf','T/1',%s,'Filet',100,100)", (FILET,))
    r = ms.save_day_plan([{'recipeId': 'rb', 'meatKg': 50, 'meatLots': [{'meatLotId': 'msf', 'kgPlanned': 50}]}], '2026-12-14')
    assert r['items'][0]['materialTypeId'] == FILET
    assert _wsady() == {ZS: 1000}


def test_stary_zapis_planu_nie_kasuje_rodzaju(dzis):
    _mix()
    r = ms.save_day_plan([{'recipeId': 'rb', 'meatKg': 50, 'materialTypeId': FILET}], '2026-12-14')
    r = ms.save_day_plan([{'id': r['items'][0]['id'], 'recipeId': 'rb', 'meatKg': 60}], '2026-12-14')
    assert r['items'][0]['materialTypeId'] == FILET


def test_plan_masowania_pokazuje_kazde_mieso_osobno(dzis):
    _mix()
    _udko()
    _przyprawione('s1', ZS, 900)
    w = {x['materialTypeId']: x for x in mps.mixing_demand('2026-12-14')['items']}
    assert set(w) == {ZS, FILET}
    assert (w[FILET]['orderedKg'], w[FILET]['seasonedFreeKg'], w[FILET]['missingMeatKg'], w[FILET]['pelneWsady']) == (75, 0, 50, False)
    assert (w[ZS]['orderedKg'], w[ZS]['seasonedFreeKg'], w[ZS]['missingMeatKg'], w[ZS]['pelneWsady']) == (2925, 900, 1350, True)


def test_aktywny_plan_produkcji_pokrywa_wg_procentow(dzis):
    _mix()
    execute("INSERT INTO production_plans(id, plan_no, plan_date, status) VALUES ('pp','P/1','2026-12-14','active')")
    execute("INSERT INTO production_plan_lines(id, plan_id, qty, qty_done, kg_per_unit, recipe_id, product_type_id) "
            "VALUES ('pl','pp',60,0,25,'rb','ptm')")
    assert mrs.active_plan_output() == {('rb', ZS): 1425, ('rb', FILET): 75}
    assert _wsady() == {}


def test_niedobor_surowca_wg_rodzaju_a_nie_pierwszej_pozycji(dzis):
    _mix()
    _udko()
    n = {x['raw_type_id']: x['kg_meat'] for x in mrs.requirements_summary()['net_shortage']}
    assert n[FILET] == 50 and n['mat-cwiartka'] == 1950


def test_zlecenie_bez_rodzaju_liczy_sie_do_glownego_miesa_receptury(dzis):
    """Stare zlecenia nie mają rodzaju: receptura robiona tylko z mostka to mostek, nie udko."""
    _mix(sklad=((MOSTEK, 100),))
    execute("INSERT INTO mixing_orders(id, order_no, recipe_id, meat_kg, planned_output_kg, kg_done, status, plan_date) "
            "VALUES ('m1','MAS/1','rb',1000,1500,0,'planned','2026-12-14')")
    assert _wsady() == {}
    assert _potrzeba_miesa() == {MOSTEK: 1000}


def test_przeniesienie_szkicu_zapisuje_rodzaj(dzis):
    _mix()
    svc.utworz_szkic(DZIS)
    assert query_one("SELECT material_name FROM mixing_orders WHERE material_type_id=%s", (FILET,))['material_name']
