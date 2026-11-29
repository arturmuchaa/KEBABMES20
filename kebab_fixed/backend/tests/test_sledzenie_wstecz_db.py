"""Śledzenie partii — wstecz: od wyrobu do surowca, dostawcy i dostaw DF (dane fikcyjne)."""
import json

import pytest

from app.db import execute
from app.services.sledzenie.wstecz import partie_ze_startu, wsady_ze_startu, wstecz


@pytest.fixture
def baza(db):
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST-A',true)")
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name, document_no) VALUES "
            "('rec42','42/11',42,'2026-11','2026-11-26','Hurtownia Testowa','WZ 77'), ('rec43','43/11',43,'2026-11','2026-11-26','Ubojnia Próbna','WZ 9')")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name, reception_id) VALUES "
            "('rb723','723','X','Mięso z/s','rec42'), ('rb728','728','X','Filet','rec43')")
    execute("INSERT INTO reception_supplier_batches (id, reception_id, raw_batch_id, supplier_batch_no, kg, slaughter_date, seq) "
            "VALUES ('s1','rec42','rb723','P-1001',100,'2026-11-24',1)")
    execute("INSERT INTO deboning_entries (id, raw_batch_id, raw_batch_no, kg_meat, created_at) VALUES "
            "('d1','rb723','723',300,'2026-11-26 08:00+00'), ('d2','rb723','723',200,'2026-11-26 10:00+00'), ('d3','rb723','723',50,'2026-11-27 07:00+00')")
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, qty, kg_per_unit, total_kg, produced_date) VALUES "
            "('f1','201126 723/728','r1','TEST-A',10,20,200,'2026-11-20')")


def test_partia_a_b_daje_dwa_wsady(baza):
    w = wstecz(["201126 723/728"], wsady_ze_startu("partia_wyrobu", "201126 723/728"))
    assert [s["wsad"] for s in w["surowiec"]] == ["723", "728"]
    s723 = w["surowiec"][0]
    assert s723["reception_no"] == "42/11" and s723["supplier"] == "Hurtownia Testowa" and s723["document_no"] == "WZ 77"
    assert s723["supplier_batches"][0]["no"] == "P-1001"
    assert s723["rozbior"] == {"dni": [{"date": "2026-11-26", "kg": 500.0}, {"date": "2026-11-27", "kg": 50.0}], "kg_miesa": 550.0}


def test_karta_zatwierdzona_daje_dostawy(baza):
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no, status) VALUES ('c1','2026-11-20','r1','PK/4/11/26','zatwierdzona')")
    execute("INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source) VALUES ('i1','c1','przyprawa','p','Pieprz','kg',3,'receptura')")
    execute("INSERT INTO production_card_allocations (id, item_id, lot_kind, lot_ref, df_no, qty, status) VALUES ('a1','i1','ingredient_stock','st1','DF/3/11',3,'zatwierdzona')")
    [k] = wstecz(["201126 723/728"], [])["karty"]
    assert k["card_no"] == "PK/4/11/26" and k["status"] == "zatwierdzona"
    assert k["dostawy"] == [{"name": "Pieprz", "unit": "kg", "df_no": "DF/3/11", "qty": 3.0}]


def test_karta_niezatwierdzona_bez_dostaw(baza):
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no, status) VALUES ('c1','2026-11-20','r1','PK/4/11/26','szkic')")
    [k] = wstecz(["201126 723/728"], [])["karty"]
    assert k["status"] == "szkic" and k["dostawy"] == []


def test_dzien_bez_karty(baza):
    [k] = wstecz(["201126 723/728"], [])["karty"]
    assert k["card_no"] is None and k["status"] == "brak"
    assert k["recipe"] == "TEST-A" and k["date"] == "2026-11-20"


def test_partie_ze_startu(baza):
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, status, items, issue_date) VALUES "
            "('h1','52/11/26',52,'2026-11','K','wstepny',%s,'27.11.2026')",
            (json.dumps([{"kg": 200, "qty": 10, "name": "K", "batches": [{"qty": 6, "partia": "201126 723/728"}, {"qty": 4, "partia": "201126 723/728"}]}]),))
    execute("INSERT INTO wz_documents (id, number, seq, year_month, source_type, buyer_name, lines, status) VALUES "
            "('w1','WM/1/11/26',1,'2026-11','order','K',%s,'wstepny')", (json.dumps([{"qty": 1, "batch_no": "201126 723/728"}, {"qty": 1, "batch_no": None}]),))
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no) VALUES ('c1','2026-11-20','r1','PK/4/11/26')")
    assert partie_ze_startu("hdi", "52/11/26") == ["201126 723/728"]
    assert partie_ze_startu("wydanie", "WM/1/11/26") == ["201126 723/728"]
    assert partie_ze_startu("karta_pk", "PK/4/11/26") == ["201126 723/728"]
    assert partie_ze_startu("partia_wyrobu", "201126 723/728") == ["201126 723/728"]
    assert wsady_ze_startu("przyjecie", "42/11") == ["723"]
    assert wsady_ze_startu("partia_dostawcy", "P-1001") == ["723"]
    assert wsady_ze_startu("wsad", "728") == ["728"]
