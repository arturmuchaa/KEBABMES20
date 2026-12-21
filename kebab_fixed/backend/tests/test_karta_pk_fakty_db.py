"""Karta PK z faktów hali: kg mięsa i partie ze skanów (spec 2026-12-21-bilans-dnia, dane fikcyjne)."""
import json
from datetime import date

import pytest

from app.db import execute
from app.services.karta_pk import budowa
from app.services.karta_pk.obliczenia import udzial_miesa

D = date(2026, 11, 27)
UDZ = udzial_miesa([1.5, 18])


@pytest.fixture
def dane(db):
    execute("DELETE FROM sequences WHERE key LIKE 'pk_%%'")
    execute("INSERT INTO recipes (id, name, active, shelf_life_days) VALUES ('r1','TEST-KIRMIZI',true,364)")
    execute("INSERT INTO recipe_ingredients (id, recipe_id, ingredient_name, unit, qty_per_100kg, seq) VALUES "
            "('ri1','r1','Sól','kg',1.5,1), ('ri2','r1','Woda','L',18,2)")
    execute("INSERT INTO deboning_entries (id, raw_batch_no, kg_quarter, status) VALUES "
            "('de1','901',100,'complete'), ('de2','902',100,'complete')")
    execute("INSERT INTO seasoned_meat (id, batch_no, recipe_id, recipe_name, kg_produced, kg_available, kg_used, "
            "status, production_day, source_deboning_ids) VALUES ('sm1','778','r1','TEST-KIRMIZI',500,460,40,"
            "'available',%s,ARRAY['de1','de2'])", (D,))
    execute("INSERT INTO production_plans (id, plan_no, plan_date, status) VALUES ('p1','PP/1',%s,'active')", (D,))
    execute("INSERT INTO production_plan_lines (id, plan_id, qty, kg_per_unit, total_kg, product_type_name, recipe_id, "
            "recipe_name, client_name, packaging_id, packaging_name) VALUES "
            "('l1','p1',2,20,40,'KEBAB TEST','r1','TEST-KIRMIZI','Klient Testowy','pk65','METAL 65CM')")


def _sztuka(uid, alloc, kg=20):
    execute("INSERT INTO finished_units (id, qr_code, plan_line_id, recipe_id, weight_kg, batch_no, client_name, "
            "status, produced_at, seasoned_alloc) VALUES (%s,%s,'l1','r1',%s,'271126 778','Klient Testowy',"
            "'produced','2026-11-27 10:00+01',%s::jsonb)", (uid, 'Q' + uid, kg, json.dumps(alloc)))


def test_karta_z_faktow_kg_miesa_z_alokacji(dane):
    _sztuka('u1', {'sm1': 20})
    _sztuka('u2', {'sm1': 20})
    k = budowa.zbuduj_karte(D, 'r1')
    assert k['zrodlo'] == 'fakty' and k['czesc_bez_skanu'] is False
    assert k['kg_miesa'] == round(40 * UDZ, 1)
    assert [(w['szt'], w['kg']) for w in k['wyroby']] == [(2, 40.0)]


def test_karta_z_faktow_partie_z_rozbioru(dane):
    _sztuka('u1', {'sm1': 20})
    _sztuka('u2', {'sm1': 20})
    k = budowa.zbuduj_karte(D, 'r1')
    assert {m['wsad'] for m in k['mieso']} == {'901', '902'}
    assert sum(m['kg'] for m in k['mieso']) == pytest.approx(round(40 * UDZ, 1), abs=0.11)


def test_karta_z_faktow_przyprawy_od_zmierzonego_miesa(dane):
    _sztuka('u1', {'sm1': 20})
    k = budowa.zbuduj_karte(D, 'r1')
    sol = next(s for s in k['skladniki'] if s['name'] == 'Sól')
    assert sol['qty'] == pytest.approx(k['kg_miesa'] * 1.5 / 100, abs=0.001)


def test_karta_mieszana_to_receptura_z_flaga(dane):
    _sztuka('u1', {'sm1': 20})
    _sztuka('u2', {'_': 0})
    k = budowa.zbuduj_karte(D, 'r1')
    assert k['zrodlo'] == 'receptura' and k['czesc_bez_skanu'] is True


def test_karta_bez_finished_units_jak_dotad(dane):
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, product_type_name, client_name, qty, "
            "kg_per_unit, total_kg, produced_date) VALUES ('fg1','271126 901','r1','TEST-KIRMIZI','KEBAB TEST',"
            "'Klient Testowy',2,20,40,%s)", (D,))
    k = budowa.zbuduj_karte(D, 'r1')
    assert k['zrodlo'] == 'receptura' and k['czesc_bez_skanu'] is False
    assert {m['wsad'] for m in k['mieso']} == {'901'}


def test_karta_ubytek_produkcji_z_wpisow(dane):
    _sztuka('u1', {'sm1': 20})
    execute("INSERT INTO zamkniecie_dnia_wpisy (id, dzien, seasoned_id, kg_przed, kg_wpisane, ubytek_kg, anulowany_at) "
            "VALUES ('w1',%s,'sm1',10,7.5,2.5,NULL), ('w2',%s,'sm1',10,6,4,now())", (D, D))
    assert budowa.zbuduj_karte(D, 'r1')['ubytek_produkcji_kg'] == 2.5


def test_zatwierdzona_karta_ostrzega_po_zmianie_miesa(dane):
    _sztuka('u1', {'sm1': 20})
    k = budowa.zbuduj_karte(D, 'r1')
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no, status, snapshot) "
            "VALUES ('c1',%s,'r1',%s,'zatwierdzona',%s::jsonb) "
            "ON CONFLICT (plan_date, recipe_id) DO UPDATE SET status='zatwierdzona', snapshot=EXCLUDED.snapshot",
            (D, k['card_no'], json.dumps(k, default=str)))
    assert budowa.zbuduj_karte(D, 'r1')['zmiany_od_zatwierdzenia'] is False
    execute("UPDATE seasoned_meat SET source_deboning_ids=ARRAY['de1'] WHERE id='sm1'")
    assert budowa.zbuduj_karte(D, 'r1')['zmiany_od_zatwierdzenia'] is True
