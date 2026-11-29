"""Karta PK — bilans dostaw DF i stan otwarcia ewidencji."""
from datetime import date

import pytest
from fastapi import HTTPException

from app.db import execute
from app.services.karta_pk import bilans
from app.services.karta_pk.dostawy import data_startu, pule


@pytest.fixture
def baza(db):
    execute("DELETE FROM app_settings WHERE key='karty_pk_start'")
    execute("INSERT INTO ingredients (id, name, unit, is_unlimited) VALUES ('pieprz','Pieprz','kg',false)")
    execute("INSERT INTO ingredient_receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) VALUES "
            "('df3','DF/3/11',3,'2026-11','2026-11-13','Hurtownia Testowa'), ('df4','DF/4/11',4,'2026-11','2026-11-23','Hurtownia Testowa')")
    execute("INSERT INTO packaging (id, name, type, unit, kg_available) VALUES ('m65','METAL 65CM','tuleja','szt',1300)")
    execute("INSERT INTO ingredient_reception_packaging (id, reception_id, packaging_id, packaging_name, unit, qty, created_at) VALUES "
            "('irp3','df3','m65','METAL 65CM','szt',1000,now()::text), ('irp4','df4','m65','METAL 65CM','szt',1000,now()::text)")
    execute("INSERT INTO ingredient_stock (id, ingredient_id, ingredient_name, qty_available, qty_initial, received_date, reception_id) "
            "VALUES ('st1','pieprz','Pieprz',25,25,'2026-11-13','df3')")


def _rozpis(card_id, card_no, lot_ref, qty, kind="przyprawa", item_ref="pieprz", lot_kind="ingredient_stock"):
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no, status) VALUES (%s,'2026-11-27',%s,%s,'zatwierdzona')",
            (card_id, card_id, card_no))
    execute("INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source) "
            "VALUES (%s,%s,%s,%s,'x','kg',%s,'receptura')", (f"i{card_id}", card_id, kind, item_ref, qty))
    execute("INSERT INTO production_card_allocations (id, item_id, lot_kind, lot_ref, df_no, qty, status) "
            "VALUES (%s,%s,%s,%s,'DF/3/11',%s,'zatwierdzona')", (f"a{card_id}", f"i{card_id}", lot_kind, lot_ref, qty))


def test_bilans_przekroczenie(baza):
    _rozpis("c1", "PK/1/11/26", "st1", 20)
    _rozpis("c2", "PK/2/11/26", "st1", 7)
    wiersz = next(b for b in bilans.bilans_dostaw("przyprawa") if b["lot_ref"] == "st1")
    assert wiersz["przekroczenie"] is True
    assert wiersz["przyjeto"] == 25 and wiersz["rozpisano"] == 27 and wiersz["zostalo"] == -2.0
    assert [k["card_no"] for k in wiersz["karty"]] == ["PK/1/11/26", "PK/2/11/26"]
    assert wiersz["df_no"] == "DF/3/11" and wiersz["name"] == "Pieprz"
    assert bilans.bilans_dostaw("przyprawa")[0]["lot_ref"] == "st1"


def test_podpowiedz_otwarcia_opakowan_od_najnowszej(baza):
    stan = bilans.stan_otwarcia()
    assert stan["start"] is None
    op = {d["lot_ref"]: d["podpowiedz"] for d in stan["dostawy"] if d["lot_kind"] == "reception_packaging"}
    assert op == {"irp4": 1000, "irp3": 300}
    przyprawy = {d["lot_ref"]: d["podpowiedz"] for d in stan["dostawy"] if d["lot_kind"] == "ingredient_stock"}
    assert przyprawy == {"st1": 25}


def test_zapis_otwarcia_ustawia_start(baza):
    bilans.zapisz_stan_otwarcia(date(2026, 12, 1), [{"lot_kind": "reception_packaging", "lot_ref": "irp3", "remaining": 280}], "am")
    assert data_startu() == date(2026, 12, 1)
    p = next(p for p in pule("opakowanie", "m65", date(2026, 12, 2)) if p.ref == "irp3")
    assert p.zostalo == 280
    assert bilans.stan_otwarcia()["start"] == date(2026, 12, 1)


def test_zmiana_startu_po_zatwierdzonych_kartach_409(baza):
    _rozpis("c1", "PK/1/11/26", "st1", 5)
    with pytest.raises(HTTPException) as e:
        bilans.zapisz_stan_otwarcia(date(2026, 11, 20), [], "am")
    assert e.value.status_code == 409
