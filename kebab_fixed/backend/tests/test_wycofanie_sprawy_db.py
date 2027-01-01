"""Wycofanie z rynku — założenie sprawy z migawką śledzenia (dane fikcyjne)."""
import json
from datetime import date

import pytest

from app.db import execute
from app.services.wycofanie import sprawy

# Numer sprawy bierze rok z dnia założenia.
ROK = f"{date.today():%y}"


@pytest.fixture
def baza(db):
    execute("DELETE FROM sequences WHERE key LIKE 'recall_%%'")
    execute("INSERT INTO recipes (id, name, active, shelf_life_days) VALUES ('r1','TEST-KIRMIZI',true,364)")
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) "
            "VALUES ('rec42','42/11',42,'2026-11','2026-11-26','Hurtownia Testowa')")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name, reception_id) VALUES ('rb743','743','X','Mięso','rec42')")
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, product_type_name, packaging_name, qty, qty_available, qty_shipped, kg_per_unit, total_kg, produced_date) "
            "VALUES ('f1','271126 743','r1','TEST-KIRMIZI','KEBAB UDO','METAL 65CM',30,10,20,20,600,'2026-11-27')")
    execute("INSERT INTO clients (id, code, name, phone, email) VALUES ('k1','K1','Klient Testowy','+48 600 000 000','zamowienia@example.com')")
    execute("INSERT INTO client_orders (id, order_no, client_id, client_name, order_date, created_at, status) VALUES ('o1','Z/1','k1','Klient Testowy','2026-11-27',now(),'done')")
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, status, items, issue_date, order_id, scope) VALUES "
            "('h1','52/11/26',52,'2026-11','Klient Testowy','wstepny',%s,'27.11.2026','o1','calosc')",
            (json.dumps([{"kg": 400, "qty": 20, "name": "KEBAB", "batches": [{"partia": "271126 743", "qty": 20}]}]),))


def test_numeracja_osobna_dla_testu(baza):
    a = sprawy.zaloz("partia_wyrobu", "271126 743", "wycofanie", "am")
    t = sprawy.zaloz("partia_wyrobu", "271126 743", "test", "am")
    b = sprawy.zaloz("wsad", "743", "wycofanie", "am")
    assert (a["number"], t["number"], b["number"]) == (f"W/1/{ROK}", f"T/1/{ROK}", f"W/2/{ROK}")


def test_odbiorcy_i_dane_z_migawki(baza):
    s = sprawy.zaloz("partia_wyrobu", "271126 743", "wycofanie", "am")
    assert s["status"] == "otwarta" and s["kind"] == "wycofanie"
    assert s["product_name"] == "KEBAB UDO TEST-KIRMIZI" and s["packaging"] == "METAL 65CM" and s["tps"] == "2027-11-26"
    [o] = s["odbiorcy"]
    assert (o["name"], o["shipped_szt"], o["phone"], o["documents"]) == ("Klient Testowy", 20, "+48 600 000 000", ["52/11/26"])
    assert s["bilans"]["wyprodukowano"] == 30 and s["bilans"]["w_zakladzie_stan"] == 10
    assert s["zdarzenia"][0]["text"].startswith(f"Założono sprawę W/1/{ROK}")


def test_migawka_nie_zmienia_sie(baza):
    s = sprawy.zaloz("partia_wyrobu", "271126 743", "wycofanie", "am")
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, status, items, issue_date, scope) VALUES "
            "('h2','60/11/26',60,'2026-11','Nowy','wstepny',%s,'29.11.2026','calosc')",
            (json.dumps([{"kg": 200, "qty": 10, "name": "KEBAB", "batches": [{"partia": "271126 743", "qty": 10}]}]),))
    again = sprawy.sprawa(s["id"])
    assert [o["name"] for o in again["odbiorcy"]] == ["Klient Testowy"]
    assert again["snapshot"]["do_przodu"]["bilans"]["na_hdi_szt"] == 20


def test_lista(baza):
    sprawy.zaloz("partia_wyrobu", "271126 743", "test", "am")
    [x] = sprawy.lista()
    assert x["number"] == f"T/1/{ROK}" and x["kind"] == "test" and x["odbiorcow"] == 1
