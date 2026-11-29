"""Śledzenie partii — rozpoznanie wpisu (dane fikcyjne)."""
import pytest

from app.db import execute
from app.services.sledzenie.szukaj import szukaj


@pytest.fixture
def baza(db):
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) "
            "VALUES ('rec42','42/11',42,'2026-11','2026-11-26','Hurtownia Testowa')")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name, reception_id) VALUES ('rb743','743','Hurtownia Testowa','Mięso z/s','rec42')")
    execute("INSERT INTO reception_supplier_batches (id, reception_id, raw_batch_id, supplier_batch_no, kg, seq) VALUES "
            "('s1','rec42','rb743','P-1001',100,1), ('s2','rec42','rb743','743',50,2)")
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, qty, kg_per_unit, total_kg, produced_date) "
            "VALUES ('f1','271126 743','r1','TEST',10,20,200,'2026-11-27')")
    execute("INSERT INTO ingredient_receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) "
            "VALUES ('df3','DF/3/11',3,'2026-11','2026-11-13','Hurtownia Testowa')")
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no) VALUES ('c1','2026-11-27','r1','PK/2/11/26')")
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, status, items, issue_date) "
            "VALUES ('h1','52/11/26',52,'2026-11','Klient Testowy','wstepny','[]','27.11.2026')")
    execute("INSERT INTO wz_documents (id, number, seq, year_month, source_type, buyer_name, lines, status) "
            "VALUES ('w1','WM/46/11/26',46,'2026-11','order','Klient Testowy','[]','wstepny')")


def _typy(q):
    return sorted((t["typ"], t["klucz"]) for t in szukaj(q))


def test_kazdy_rodzaj(baza):
    assert _typy("271126 743") == [("partia_wyrobu", "271126 743")]
    assert _typy("42/11") == [("przyjecie", "42/11")]
    assert _typy("P-1001") == [("partia_dostawcy", "P-1001")]
    assert _typy("DF/3/11") == [("dostawa_df", "DF/3/11")]
    assert _typy("PK/2/11/26") == [("karta_pk", "PK/2/11/26")]
    assert _typy("52/11/26") == [("hdi", "52/11/26")]
    assert _typy("WM/46/11/26") == [("wydanie", "WM/46/11/26")]


def test_male_litery_i_spacje(baza):
    assert _typy("  df/3/11 ") == [("dostawa_df", "DF/3/11")]
    assert _typy("pk/2/11/26") == [("karta_pk", "PK/2/11/26")]
    assert _typy("wm/46/11/26") == [("wydanie", "WM/46/11/26")]


def test_niejednoznaczny_wpis_daje_liste(baza):
    assert _typy("743") == [("partia_dostawcy", "743"), ("wsad", "743")]


def test_brak_trafien(baza):
    assert szukaj("999999") == []
    assert szukaj("") == []


def test_opis_trafienia(baza):
    [t] = szukaj("42/11")
    assert "Hurtownia Testowa" in t["opis"] and "26.11.2026" in t["opis"]
