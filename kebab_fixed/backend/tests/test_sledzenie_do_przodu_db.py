"""Śledzenie partii — do przodu: od surowca / dostawy DF do klientów, z bilansem (dane fikcyjne)."""
import json

import pytest

from app.db import execute
from app.services.sledzenie.do_przodu import do_przodu, partie_w_przod


def _hdi(hid, number, client, data, partie, status="wstepny", order_id=None, kg_szt=20):
    items = [{"kg": sum(q for _, q in partie) * kg_szt, "qty": sum(q for _, q in partie), "name": "KEBAB", "batches": [{"partia": p, "qty": q} for p, q in partie]}]
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, status, items, issue_date, order_id) "
            "VALUES (%s,%s,1,'2026-11',%s,%s,%s,%s,%s)", (hid, number, client, status, json.dumps(items), data, order_id))


@pytest.fixture
def baza(db):
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST-A',true)")
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) "
            "VALUES ('rec42','42/11',42,'2026-11','2026-11-26','Hurtownia Testowa')")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name, reception_id) VALUES "
            "('rb743','743','X','Mięso','rec42'), ('rb1743','1743','X','Mięso',NULL)")
    for fid, batch, qty, avail, d in [("f1", "271126 743", 30, 0, "2026-11-27"), ("f2", "281126 743/744", 10, 4, "2026-11-28"),
                                       ("f3", "271126 1743", 50, 50, "2026-11-27")]:
        execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, qty, qty_available, kg_per_unit, total_kg, produced_date) "
                "VALUES (%s,%s,'r1','TEST-A',%s,%s,20,%s,%s)", (fid, batch, qty, avail, qty * 20, d))
    execute("INSERT INTO clients (id, code, name, address, city, phone, email, contact_name) VALUES "
            "('k1','K1','Klient Testowy','ul. Próbna 1','Testowo','+48 600 000 000','zamowienia@example.com','Jan Testowy')")
    execute("INSERT INTO client_orders (id, order_no, client_id, client_name, order_date, created_at, status) "
            "VALUES ('o1','Z/1','k1','Klient Testowy','2026-11-27',now(),'done')")


def test_wsad_w_dwoch_partiach_bez_1743(baza):
    assert sorted(partie_w_przod("wsad", "743")) == ["271126 743", "281126 743/744"]
    assert sorted(partie_w_przod("przyjecie", "42/11")) == ["271126 743", "281126 743/744"]


def test_hdi_klienci_bilans(baza):
    _hdi("h1", "52/11/26", "Klient Testowy", "27.11.2026", [("271126 743", 20), ("281126 743/744", 6)], order_id="o1")
    _hdi("h2", "53/11/26", "Klient Testowy", "28.11.2026", [("271126 743", 10)], order_id="o1")
    _hdi("h3", "54/11/26", "Inny", "28.11.2026", [("271126 743", 99)], status="anulowany")
    w = do_przodu(["271126 743", "281126 743/744"])
    p743 = next(p for p in w["partie"] if p["batch_no"] == "271126 743")
    assert [(h["number"], h["szt"], h["kg"], h["date_iso"]) for h in p743["hdi"]] == [("52/11/26", 20, 400.0, "2026-11-27"), ("53/11/26", 10, 200.0, "2026-11-28")]
    [k] = w["klienci"]
    assert k["name"] == "Klient Testowy" and k["szt"] == 36 and k["phone"] == "+48 600 000 000" and k["email"] == "zamowienia@example.com"
    assert sorted(k["dokumenty"]) == ["52/11/26", "53/11/26"]
    assert w["bilans"] == {"wyprodukowano_szt": 40, "wyprodukowano_kg": 800.0, "na_hdi_szt": 36, "na_hdi_kg": 720.0,
                           "w_mrozni_szt": 4, "roznica_szt": 0}


def test_partia_bez_hdi(baza):
    w = do_przodu(["271126 1743"])
    assert w["partie"][0]["hdi"] == [] and w["klienci"] == []
    assert w["bilans"]["w_mrozni_szt"] == 50 and w["bilans"]["roznica_szt"] == 0
    w2 = do_przodu(["271126 743"])
    assert w2["bilans"]["roznica_szt"] == 30   # wyprodukowano 30, nic na HDI, nic w mroźni


def test_dostawa_df_przez_zatwierdzona_karte(baza):
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no, status) VALUES ('c1','2026-11-27','r1','PK/2/11/26','zatwierdzona')")
    execute("INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source) VALUES ('i1','c1','przyprawa','p','Pieprz','kg',3,'receptura')")
    execute("INSERT INTO production_card_allocations (id, item_id, lot_kind, lot_ref, df_no, qty, status) VALUES ('a1','i1','ingredient_stock','st1','DF/3/11',3,'zatwierdzona')")
    assert sorted(partie_w_przod("dostawa_df", "DF/3/11")) == ["271126 1743", "271126 743"]


def test_wydania_wm(baza):
    execute("INSERT INTO wz_documents (id, number, seq, year_month, source_type, buyer_name, lines, status, issued_date) VALUES "
            "('w1','WM/46/11/26',46,'2026-11','order','Klient Testowy',%s,'wstepny','2026-11-28')",
            (json.dumps([{"qty": 12, "batch_no": "271126 743"}, {"qty": 3, "batch_no": None}]),))
    p = do_przodu(["271126 743"])["partie"][0]
    assert p["wydania"] == [{"number": "WM/46/11/26", "date": "2026-11-28", "szt": 12}]


def test_wiele_partii(baza):
    for i in range(30):
        execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, qty, qty_available, kg_per_unit, total_kg, produced_date) "
                "VALUES (%s,%s,'r1','TEST-A',1,0,20,20,'2026-11-01')", (f"m{i}", f"0111{i:02d} 743"))
    partie = partie_w_przod("wsad", "743")
    assert len(partie) == 32
    assert do_przodu(partie)["bilans"]["wyprodukowano_szt"] == 70
