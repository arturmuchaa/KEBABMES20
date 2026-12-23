"""Masowanie zaplanowane na później nie pokrywa wcześniejszego wyjazdu."""
from datetime import date, datetime

import pytest

from app.db import execute, query_one
from app.services import mixing_plan_service as mps
from app.services import planowanie_service as svc
from tests.test_planowanie_db import seed

DZIS = date(2026, 12, 23)      # środa; 24. tylko produkcja, 25–26 święta, 27. masownia pracuje


@pytest.fixture
def dzis(monkeypatch, db):
    execute("DELETE FROM app_settings WHERE key='planowanie'")
    execute("DELETE FROM kalendarz_dzialow")
    svc.zapisz_dzien(date(2026, 12, 24), 'produkcja', True)      # w tym roku Wigilia robocza
    monkeypatch.setattr(svc, '_dzis', lambda: DZIS)
    monkeypatch.setattr(mps, '_today_iso', lambda: DZIS.isoformat())
    return DZIS


def _masowanie(oid, dzien, kg):
    execute("INSERT INTO mixing_orders(id, order_no, recipe_id, recipe_name, meat_kg, planned_output_kg, kg_done, status, plan_date) "
            "VALUES (%s,%s,'rb','BEYAZ TEST',%s,%s,0,'confirmed',%s)", (oid, f'MAS/{oid}', kg, kg * 1.5, dzien))


def _do_masowania(w, dzien):
    return next(d for d in w['dni'] if d['data'] == dzien)['masowanieDoZaplanowaniaKg']


def test_masowanie_na_27_nie_pokrywa_wyjazdu_28(dzis):
    seed(wyjazd='2026-12-28')                    # 1500 kg wyrobu = 1000 kg mięsa
    _masowanie('m27', '2026-12-27', 3800)
    w = svc.widok(DZIS, 6)
    assert _do_masowania(w, '2026-12-23') == 1000.0
    assert not [o for o in w['ostrzezenia'] if o['typ'] == 'nie_zdazy']


def test_masowanie_na_dzis_pokrywa_wyjazd_28(dzis):
    seed(wyjazd='2026-12-28')
    _masowanie('m23', '2026-12-23', 1000)
    assert _do_masowania(svc.widok(DZIS, 6), '2026-12-23') == 0.0


def test_masowanie_na_27_pokrywa_pozniejszy_wyjazd(dzis):
    seed(wyjazd='2026-12-30')
    _masowanie('m27', '2026-12-27', 1000)
    w = svc.widok(DZIS, 6)
    assert _do_masowania(w, '2026-12-23') == 0.0 and _do_masowania(w, '2026-12-27') == 0.0


def test_po_terminie_masowanie_na_27_dalej_nie_liczy_sie_do_28(dzis, monkeypatch):
    seed(wyjazd='2026-12-28')
    _masowanie('m27', '2026-12-27', 1000)
    monkeypatch.setattr(svc, '_dzis', lambda: date(2026, 12, 25))
    w = svc.widok(date(2026, 12, 25), 4)
    assert _do_masowania(w, '2026-12-27') == 0.0        # nic nie dokłada — już się nie da
    o = [o for o in w['ostrzezenia'] if o['typ'] == 'nie_zdazy']
    assert len(o) == 1 and o[0]['kg'] == 1000 and '28.12' in o[0]['tekst']


def test_zamowienie_po_dacie_wyjazdu_pokrywa_kazde_masowanie(dzis):
    seed(wyjazd='2026-12-21')
    _masowanie('m27', '2026-12-27', 1000)
    assert not [o for o in svc.widok(DZIS, 6)['ostrzezenia'] if o['typ'] == 'nie_zdazy']


def test_bilans_miesa_nie_liczy_rezerwacji_dwa_razy(dzis):
    seed(wyjazd='2026-12-28')
    execute("INSERT INTO meat_stock(id, lot_no, material_type_id, kg_initial, kg_available, kg_reserved) "
            "VALUES ('ms1','T1','mat-mieso-zs',3000,3000,3000)")
    execute("DELETE FROM recipe_ingredients WHERE recipe_id='rb'")
    execute("INSERT INTO ingredients(id, name, unit, is_unlimited) VALUES ('woda','Woda','l',true) ON CONFLICT DO NOTHING")
    execute("INSERT INTO recipe_ingredients(id, recipe_id, ingredient_id, qty_per_100kg, unit) VALUES ('ri1','rb','woda',50,'l')")
    _masowanie('m27', '2026-12-27', 3000)
    execute("INSERT INTO mixing_order_lots(id, order_id, meat_stock_id, kg_planned, kg_actual) VALUES ('ml1','m27','ms1',3000,0)")
    dni = {d['data']: d['mieso'] for d in svc.widok(DZIS, 6)['dni']}
    r23, r27 = dni['2026-12-23']['rodzaje'][0], dni['2026-12-27']['rodzaje'][0]
    assert (r23['potrzeba'], r23['dostepne'], r23['brak']) == (1000, 3000, 0)
    assert (r27['potrzeba'], r27['dostepne'], r27['brak']) == (3000, 2000, 1000)


def test_zapotrzebowanie_na_ekranie_masowania(dzis):
    seed(wyjazd='2026-12-28')
    _masowanie('m27', '2026-12-27', 3800)
    assert mps.mixing_demand('2026-12-23')['items'][0]['missingMeatKg'] == 1000
    execute("UPDATE client_orders SET delivery_date='2026-12-30'")
    assert mps.mixing_demand('2026-12-23')['items'][0]['missingMeatKg'] == 0


def test_nie_radzi_zamieniac_zlecenia_ktore_nie_zdazy(dzis):
    seed(wyjazd='2026-12-28')
    execute("INSERT INTO recipes(id, name) VALUES ('rx','INNA TEST')")
    execute("INSERT INTO recipe_ingredients(id, recipe_id, ingredient_id, qty_per_100kg, unit) VALUES ('rix','rx','woda',50,'l')")
    execute("INSERT INTO mixing_orders(id, order_no, recipe_id, recipe_name, meat_kg, planned_output_kg, kg_done, status, plan_date) "
            "VALUES ('mx','MAS/x','rx','INNA TEST',1000,1500,0,'confirmed','2026-12-27')")
    z = svc.wskazniki(datetime(2026, 12, 23, 7, 0))['zagrozenia']
    assert not [x for x in z if x['typ'] == 'zamiana']


def test_plan_do_przodu_to_nie_nadwyzka(dzis):
    seed(wyjazd='2026-12-28')
    _masowanie('m27', '2026-12-27', 3800)
    z = svc.wskazniki(datetime(2026, 12, 23, 7, 0))['zagrozenia']
    assert not [x for x in z if x['typ'] in ('nadwyzka', 'zamiana')]
