"""Karta PK — pule dostaw DF i podpowiedzi FIFO (dane fikcyjne)."""
import json
from datetime import date

import pytest

from app.db import execute
from app.services.karta_pk import budowa, dostawy


@pytest.fixture
def baza(db):
    execute("DELETE FROM sequences WHERE key LIKE 'pk_%%'")
    execute("DELETE FROM app_settings WHERE key='karty_pk_start'")
    execute("INSERT INTO recipes (id, name, active, shelf_life_days) VALUES ('r1','TEST-A',true,364), ('r2','TEST-B',true,364)")
    execute("INSERT INTO ingredients (id, name, unit, is_unlimited) VALUES ('pieprz','Pieprz','kg',false)")
    # 2 kg pieprzu na 100 kg mięsa; brak innych składników → udział mięsa 100/102
    execute("INSERT INTO recipe_ingredients (id, recipe_id, ingredient_id, ingredient_name, unit, qty_per_100kg, seq) VALUES "
            "('ri1','r1','pieprz','Pieprz','kg',2,1), ('ri2','r2','pieprz','Pieprz','kg',2,1)")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name) VALUES ('rb1','500','X','Mięso')")


def _start(d="2026-11-01"):
    execute("INSERT INTO app_settings (key, value, updated_at) VALUES ('karty_pk_start', %s::jsonb, now()) "
            "ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", (json.dumps(d),))


def _df(rid, no, seq, dzien):
    execute("INSERT INTO ingredient_receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) "
            "VALUES (%s,%s,%s,'2026-11',%s,'Hurtownia Testowa')", (rid, no, seq, dzien))


def _pieprz(sid, qty, dzien, reception_id=None, invoice=None):
    execute("INSERT INTO ingredient_stock (id, ingredient_id, ingredient_name, qty_available, qty_initial, received_date, reception_id, invoice_no) "
            "VALUES (%s,'pieprz','Pieprz',%s,%s,%s,%s,%s)", (sid, qty, qty, dzien, reception_id, invoice))


def _wyrob(fid, kg, dzien, recipe="r1"):
    # kg mięsa = kg × 100/102, pieprz = kg mięsa × 2/100 = kg × 2/102
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, product_type_name, client_name, qty, kg_per_unit, total_kg, produced_date) "
            "VALUES (%s,%s,%s,'TEST','KEBAB',NULL,1,%s,%s,%s)", (fid, f"{dzien:%d%m%y} 500", recipe, kg, kg, dzien))


def _zatwierdzony_rozpis(card_id, lot_ref, qty, dzien=date(2026, 11, 2)):
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no, status) VALUES (%s,%s,'r2',%s,'zatwierdzona')",
            (card_id, dzien, f"PK/9{card_id}/11/26"))
    execute("INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source) "
            "VALUES (%s,%s,'przyprawa','pieprz','Pieprz','kg',%s,'receptura')", (f"i-{card_id}", card_id, qty))
    execute("INSERT INTO production_card_allocations (id, item_id, lot_kind, lot_ref, df_no, qty, status) "
            "VALUES (%s,%s,'ingredient_stock',%s,'x',%s,'zatwierdzona')", (f"a-{card_id}", f"i-{card_id}", lot_ref, qty))


def test_pula_pomniejszona_o_zatwierdzone(baza):
    _df("df3", "DF/3/11", 3, date(2026, 11, 1))
    _pieprz("st1", 25, date(2026, 11, 1), reception_id="df3")
    _zatwierdzony_rozpis("c9", "st1", 10)
    [p] = dostawy.pule("przyprawa", "pieprz", date(2026, 11, 27))
    assert p.zostalo == 15.0 and p.df_no == "DF/3/11"


def test_pula_bez_przyjecia_df(baza):
    _pieprz("st1", 5, date(2026, 11, 2), invoice="FV/1")
    [p] = dostawy.pule("przyprawa", "pieprz", date(2026, 11, 27))
    assert p.df_no == "stan z 02.11.2026 · faktura FV/1"


def test_pula_z_przyszlosci_niewidoczna(baza):
    _pieprz("st1", 5, date(2026, 11, 28))
    assert dostawy.pule("przyprawa", "pieprz", date(2026, 11, 27)) == []


def test_podpowiedz_dzieli_na_dwie(baza):
    _start()
    _df("df1", "DF/1/11", 1, date(2026, 11, 1)); _df("df7", "DF/7/11", 7, date(2026, 11, 7))
    _pieprz("st1", 2.0, date(2026, 11, 1), reception_id="df1")
    _pieprz("st7", 5.0, date(2026, 11, 7), reception_id="df7")
    _wyrob("f1", 163.2, date(2026, 11, 27))  # pieprz = 3,2 kg
    k = budowa.zbuduj_karte(date(2026, 11, 27), "r1")
    [w] = k["skladniki"]
    assert w["qty"] == 3.2
    assert [(r["df_no"], r["qty"]) for r in w["rozpis"]] == [("DF/1/11", 2.0), ("DF/7/11", 1.2)]
    assert w["tryb"] == "fifo" and w["brak"] == 0


def test_wczesniejsza_niezatwierdzona_karta_zabiera_pule(baza):
    _start()
    _pieprz("st1", 5.0, date(2026, 11, 1))
    _wyrob("f1", 204, date(2026, 11, 26))   # 4 kg pieprzu
    _wyrob("f2", 153, date(2026, 11, 27))   # 3 kg pieprzu
    wczesniejsza = budowa.zbuduj_karte(date(2026, 11, 26), "r1")
    k = budowa.zbuduj_karte(date(2026, 11, 27), "r1")
    [w] = k["skladniki"]
    assert w["brak"] == 2.0
    assert k["blokuja"] == [wczesniejsza["card_no"]]


def test_przed_startem_ewidencji_tryb_reczny(baza):
    _start("2026-12-01")
    _pieprz("st1", 5.0, date(2026, 11, 1))
    _wyrob("f1", 102, date(2026, 11, 27))
    [w] = budowa.zbuduj_karte(date(2026, 11, 27), "r1")["skladniki"]
    assert w["tryb"] == "reczny" and w["rozpis"] == []


def test_bez_startu_tryb_reczny(baza):
    _pieprz("st1", 5.0, date(2026, 11, 1))
    _wyrob("f1", 102, date(2026, 11, 27))
    [w] = budowa.zbuduj_karte(date(2026, 11, 27), "r1")["skladniki"]
    assert w["tryb"] == "reczny"


def test_stan_otwarcia_zastepuje_przyjeta_ilosc(baza):
    execute("INSERT INTO packaging (id, name, type, unit) VALUES ('m65','METAL 65CM','tuleja','szt')")
    _df("df4", "DF/4/11", 4, date(2026, 11, 3))
    execute("INSERT INTO ingredient_reception_packaging (id, reception_id, packaging_id, packaging_name, unit, qty, created_at) "
            "VALUES ('irp1','df4','m65','METAL 65CM','szt',1000, now()::text)")
    execute("INSERT INTO production_card_opening (lot_kind, lot_ref, remaining) VALUES ('reception_packaging','irp1',300)")
    [p] = dostawy.pule("opakowanie", "m65", date(2026, 11, 27))
    assert p.zostalo == 300 and p.df_no == "DF/4/11" and p.kind == "reception_packaging"
