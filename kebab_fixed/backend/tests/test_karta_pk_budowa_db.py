"""Karta PK — budowa karty z wyrobów dnia (dane fikcyjne).

Na produkcji (kopia 29.11) jedynym pełnym powiązaniem wyrobu z surowcem jest
numer partii 'ddmmrr wsad', gdzie wsad = partia surowca (raw_batches).
"""
import pytest

from app.db import execute
from app.services.karta_pk import budowa
from app.utils.unit_codes import best_before
from datetime import date

D = date(2026, 11, 27)


@pytest.fixture
def dane(db):
    execute("DELETE FROM sequences WHERE key LIKE 'pk_%%'")
    execute("INSERT INTO suppliers (id, code, name) VALUES ('s1','HT','Hurtownia Testowa')")
    execute("INSERT INTO recipes (id, name, active, shelf_life_days) VALUES ('r1','TEST-KIRMIZI',true,364)")
    execute("INSERT INTO ingredients (id, name, unit, is_unlimited) VALUES ('ing-sol','Sól','kg',false), ('ing-woda','Woda','L',true)")
    execute("INSERT INTO recipe_ingredients (id, recipe_id, ingredient_id, ingredient_name, unit, qty_per_100kg, seq) VALUES "
            "('ri1','r1','ing-sol','Sól','kg',1.5,1), ('ri2','r1','ing-woda','Woda','L',18,2)")
    execute("INSERT INTO packaging (id, name, type, unit, kg_available) VALUES ('pk65','METAL 65CM','tuleja','szt',100)")
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_id, supplier_name, document_no) "
            "VALUES ('rec42','42/11',42,'2026-11','2026-11-26','s1','Hurtownia Testowa','WZ 77')")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_id, supplier_name, material_name, reception_id, received_date) "
            "VALUES ('rb743','743','s1','Hurtownia Testowa','Mięso z/s','rec42','2026-11-26')")
    execute("INSERT INTO reception_supplier_batches (id, reception_id, raw_batch_id, supplier_batch_no, kg, slaughter_date, seq) "
            "VALUES ('rsb1','rec42','rb743','P-1001',2000,'2026-11-24',1)")
    return None


def _wyrob(fid, batch, qty, kgu, recipe="r1", dzien=D, pkg="pk65", klient="Klient Testowy"):
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, product_type_name, packaging_id, packaging_name, "
            "client_name, qty, kg_per_unit, total_kg, produced_date) VALUES (%s,%s,%s,'TEST-KIRMIZI','KEBAB TEST',%s,'METAL 65CM',%s,%s,%s,%s,%s)",
            (fid, batch, recipe, pkg, klient, qty, kgu, qty * kgu, dzien))


def test_karta_mieso_z_wsadu(dane):
    _wyrob("f1", "271126 743", 30, 20)
    _wyrob("f2", "271126 743", 10, 30)
    k = budowa.zbuduj_karte(D, "r1")
    assert k["kg_wyrobu"] == 900
    assert len(k["wyroby"]) == 2
    assert all(w["tps"] == best_before("2026-11-27", 364) for w in k["wyroby"])
    [m] = k["mieso"]
    assert m["wsad"] == "743" and m["reception_no"] == "42/11" and m["znaleziona"] is True
    assert m["supplier_name"] == "Hurtownia Testowa"
    assert m["supplier_batches"][0]["no"] == "P-1001"
    assert m["kg"] == round(900 * 100 / 119.5, 1)


def test_karta_dwa_wsady_po_rowno(dane):
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name) VALUES ('rb723','723','X','Mięso z/s'), ('rb728','728','X','Mięso z/s')")
    _wyrob("f1", "201126 723/728", 95, 25, dzien=date(2026, 11, 20))
    k = budowa.zbuduj_karte(date(2026, 11, 20), "r1")
    kg_miesa = round(2375 * 100 / 119.5, 1)
    assert [m["wsad"] for m in k["mieso"]] == ["723", "728"]
    assert round(sum(m["kg"] for m in k["mieso"]), 1) == kg_miesa
    assert abs(k["mieso"][0]["kg"] - k["mieso"][1]["kg"]) <= 0.1


def test_karta_nieznany_wsad(dane):
    _wyrob("f1", "271126 999", 10, 20)
    k = budowa.zbuduj_karte(D, "r1")
    assert k["mieso"][0]["znaleziona"] is False
    assert "partia 999 nie istnieje w przyjęciach" in k["ostrzezenia"]


def test_karta_skladniki_i_opakowania(dane):
    _wyrob("f1", "271126 743", 30, 20)
    _wyrob("f2", "271126 743", 10, 30)
    k = budowa.zbuduj_karte(D, "r1")
    kg_miesa = k["kg_miesa"]
    sol, woda = k["skladniki"]
    assert sol["name"] == "Sól" and sol["qty"] == round(kg_miesa * 1.5 / 100, 3) and sol["bez_dostawy"] is False
    assert woda["bez_dostawy"] is True and woda["source"] == "receptura"
    [op] = k["opakowania"]
    assert op["name"] == "METAL 65CM" and op["qty"] == 40 and op["source"] == "sztuki" and op["item_ref"] == "pk65"


def test_numer_pk_staly(dane):
    _wyrob("f1", "271126 743", 30, 20)
    a = budowa.zbuduj_karte(D, "r1")
    b = budowa.zbuduj_karte(D, "r1")
    assert a["card_no"] == b["card_no"] == "PK/1/11/26"
    assert a["card_id"] == b["card_id"]


def test_dni_z_produkcja(dane):
    execute("INSERT INTO recipes (id, name, active) VALUES ('r2','TEST-BEYAZ',true)")
    _wyrob("f1", "271126 743", 30, 20)
    _wyrob("f2", "271126 743", 5, 20, recipe="r2")
    [dzien] = budowa.dni_z_produkcja(date(2026, 11, 1), date(2026, 11, 30))
    assert dzien["date"] == D
    assert sorted(c["recipe_id"] for c in dzien["cards"]) == ["r1", "r2"]
    assert all(c["card_no"] is None for c in dzien["cards"])
    r1 = next(c for c in dzien["cards"] if c["recipe_id"] == "r1")
    assert r1["szt"] == 30 and r1["kg"] == 600
