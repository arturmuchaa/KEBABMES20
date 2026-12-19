"""Karta PK — szkic, zatwierdzenie, poprawka.

Zasada właściciela (29.11): ostrzega, nie blokuje. Rozbieżność da się
zatwierdzić z jednym zdaniem wyjaśnienia; twardo blokuje tylko pusty numer
dostawy (pusta rubryka = brak identyfikowalności).
"""
import json
from datetime import date

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.db import execute, query_all, query_one
from app.models.karta_pk import PoprawkaDto, RozpisDto, SzkicDto, WierszDto
from app.services.karta_pk import budowa
from app.services.karta_pk import zatwierdzanie as z

D = date(2026, 11, 27)


@pytest.fixture
def baza(db):
    execute("DELETE FROM sequences WHERE key LIKE 'pk_%%'")
    execute("DELETE FROM app_settings WHERE key='karty_pk_start'")
    execute("INSERT INTO app_settings (key, value, updated_at) VALUES ('karty_pk_start', '\"2026-11-01\"'::jsonb, now())")
    execute("INSERT INTO recipes (id, name, active, shelf_life_days) VALUES ('r1','TEST-A',true,364), ('r2','TEST-B',true,364)")
    execute("INSERT INTO ingredients (id, name, unit, is_unlimited) VALUES ('pieprz','Pieprz','kg',false), ('woda','Woda','L',true)")
    execute("INSERT INTO recipe_ingredients (id, recipe_id, ingredient_id, ingredient_name, unit, qty_per_100kg, seq) VALUES "
            "('ri1','r1','pieprz','Pieprz','kg',2,1), ('ri2','r2','pieprz','Pieprz','kg',2,1)")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name) VALUES ('rb1','500','X','Mięso')")
    execute("INSERT INTO ingredient_receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) "
            "VALUES ('df3','DF/3/11',3,'2026-11','2026-11-01','Hurtownia Testowa')")
    execute("INSERT INTO ingredient_stock (id, ingredient_id, ingredient_name, qty_available, qty_initial, received_date, reception_id) "
            "VALUES ('st1','pieprz','Pieprz',5,5,'2026-11-01','df3')")


def _wyrob(fid, kg, dzien=D, recipe="r1", batch=None):
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, product_type_name, qty, kg_per_unit, total_kg, produced_date) "
            "VALUES (%s,%s,%s,'TEST','KEBAB',1,%s,%s,%s)", (fid, batch or f"{dzien:%d%m%y} 500", recipe, kg, kg, dzien))


def _karta(dzien=D, recipe="r1"):
    return budowa.zbuduj_karte(dzien, recipe)


def test_zatwierdzenie_zapisuje_rozpis_i_rewizje(baza):
    _wyrob("f1", 153)  # 3 kg pieprzu
    k = _karta()
    out = z.zatwierdz(k["card_id"], "am")
    assert out["status"] == "zatwierdzona" and out["revision"] == 1 and out["confirmed_by"] == "am"
    rows = query_all("SELECT a.status, a.qty, a.lot_ref FROM production_card_allocations a "
                     "JOIN production_card_items i ON i.id=a.item_id WHERE i.card_id=%s", (k["card_id"],))
    assert [(r["status"], float(r["qty"]), r["lot_ref"]) for r in rows] == [("zatwierdzona", 3.0, "st1")]
    rev = query_all("SELECT * FROM production_card_revisions WHERE card_id=%s", (k["card_id"],))
    assert len(rev) == 1 and rev[0]["action"] == "zatwierdzenie" and rev[0]["snapshot"]["card_no"] == k["card_no"]


def test_zatwierdzenie_odrzuca_brak_dostawy(baza):
    execute("DELETE FROM ingredient_stock")
    _wyrob("f1", 153)
    k = _karta()
    with pytest.raises(HTTPException) as e:
        z.zatwierdz(k["card_id"], "am", uwagi="bo tak")
    assert e.value.status_code == 409
    assert any("Pieprz" in b for b in e.value.detail["blokady"])


def test_nieznany_wsad_wymaga_wyjasnienia(baza):
    _wyrob("f1", 153, batch="271126 999")
    k = _karta()
    with pytest.raises(HTTPException) as e:
        z.zatwierdz(k["card_id"], "am")
    assert e.value.status_code == 409
    assert "partia 999 nie istnieje w przyjęciach" in e.value.detail["ostrzezenia"]
    assert e.value.detail["wymaga_uwag"] is True
    out = z.zatwierdz(k["card_id"], "am", uwagi="literówka na hali, właściwa 799")
    assert out["status"] == "zatwierdzona" and out["confirm_note"] == "literówka na hali, właściwa 799"


def test_przekroczenie_puli_ostrzega(baza):
    _wyrob("f1", 153)              # 3 kg
    _wyrob("f2", 153, recipe="r2")  # 3 kg, ta sama dostawa 5 kg
    a = _karta(recipe="r1")
    b = _karta(recipe="r2")
    z.zatwierdz(a["card_id"], "am")
    # druga karta: zapisany szkic z ręcznym rozpisem 3 kg z tej samej dostawy
    z.zapisz_szkic(b["card_id"], SzkicDto(pola={}, meat_split={}, wiersze=[
        WierszDto(kind="przyprawa", item_ref="pieprz", name="Pieprz", unit="kg", qty=3, source="receptura",
                  rozpis=[RozpisDto(lot_kind="ingredient_stock", lot_ref="st1", df_no="DF/3/11", qty=3)])]), "am")
    with pytest.raises(HTTPException) as e:
        z.zatwierdz(b["card_id"], "am")
    assert any("ma już tylko 2" in o for o in e.value.detail["ostrzezenia"])
    assert z.zatwierdz(b["card_id"], "am", uwagi="worek dosypany z nowej dostawy")["status"] == "zatwierdzona"


def test_woda_nie_wymaga_dostawy(baza):
    execute("INSERT INTO recipe_ingredients (id, recipe_id, ingredient_id, ingredient_name, unit, qty_per_100kg, seq) "
            "VALUES ('ri3','r1','woda','Woda','L',10,2)")
    _wyrob("f1", 112)  # 2 kg pieprzu, 10 L wody
    k = _karta()
    assert z.zatwierdz(k["card_id"], "am")["status"] == "zatwierdzona"


def test_poprawka_wymaga_powodu_i_wraca_do_szkicu(baza):
    _wyrob("f1", 153)
    k = _karta()
    z.zatwierdz(k["card_id"], "am")
    with pytest.raises(ValidationError):
        PoprawkaDto(reason="")
    out = z.popraw(k["card_id"], PoprawkaDto(reason="zła temperatura"), "am")
    assert out["status"] == "szkic"
    rev = query_one("SELECT * FROM production_card_revisions WHERE card_id=%s AND action='poprawka'", (k["card_id"],))
    assert rev["reason"] == "zła temperatura"
    st = {r["status"] for r in query_all("SELECT a.status FROM production_card_allocations a "
                                          "JOIN production_card_items i ON i.id=a.item_id WHERE i.card_id=%s", (k["card_id"],))}
    assert st == {"podpowiedz"}
    again = z.zatwierdz(k["card_id"], "am")
    assert again["revision"] == 2


def test_szkic_zatwierdzonej_karty_409(baza):
    _wyrob("f1", 153)
    k = _karta()
    z.zatwierdz(k["card_id"], "am")
    with pytest.raises(HTTPException) as e:
        z.zapisz_szkic(k["card_id"], SzkicDto(pola={}, meat_split={}, wiersze=[]), "am")
    assert e.value.status_code == 409


def test_podzial_miesa_nie_sumuje_sie_ostrzega(baza):
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name) VALUES ('rb2','501','X','Mięso')")
    _wyrob("f1", 2040, batch="271126 500/501")
    k = _karta()
    z.zapisz_szkic(k["card_id"], SzkicDto(pola={}, meat_split={"271126 500/501": {"500": 1000, "501": 500}}, wiersze=[]), "am")
    karta = _karta()
    assert [m["kg"] for m in karta["mieso"]] == [1000, 500]
    assert any("nie sumuje się" in o for o in z.ostrzezenia_karty(karta))


def test_szkic_zapisuje_pola_i_wybor(baza):
    _wyrob("f1", 153)
    k = _karta()
    z.zapisz_szkic(k["card_id"], SzkicDto(
        pola={"freeze_temp_c": -19.5, "freeze_hours": 24, "organoleptic": "zgodna", "loss_kg": 12.4, "notes": "ok"},
        meat_split={}, wiersze=[WierszDto(kind="przyprawa", item_ref="pieprz", name="Pieprz", unit="kg", qty=3,
                                          source="receptura", rozpis=[RozpisDto(lot_kind="ingredient_stock", lot_ref="st1",
                                                                                df_no="DF/3/11", qty=3, chosen_by="reczny")])]), "am")
    karta = _karta()
    assert karta["pola"]["freeze_temp_c"] == -19.5 and karta["pola"]["organoleptic"] == "zgodna"
    [w] = karta["skladniki"]
    assert w["tryb"] == "zapisany" and w["rozpis"][0]["chosen_by"] == "am"


def test_zmiany_hali_po_zatwierdzeniu(baza):
    _wyrob("f1", 153)
    k = _karta()
    z.zatwierdz(k["card_id"], "am")
    _wyrob("f2", 51)
    karta = _karta()
    assert karta["zmiany_od_zatwierdzenia"] is True
    assert [w["kg"] for w in karta["wyroby"]] == [153.0]


def test_przed_startem_reczny_numer_wystarcza(baza):
    execute("UPDATE app_settings SET value='\"2026-12-01\"'::jsonb WHERE key='karty_pk_start'")
    _wyrob("f1", 153)
    k = _karta()
    z.zapisz_szkic(k["card_id"], SzkicDto(pola={}, meat_split={}, wiersze=[
        WierszDto(kind="przyprawa", item_ref="pieprz", name="Pieprz", unit="kg", qty=3, source="receptura",
                  rozpis=[RozpisDto(lot_kind="reczna", lot_ref=None, df_no="DF/9/10", qty=3)])]), "am")
    out = z.zatwierdz(k["card_id"], "am")
    assert out["status"] == "zatwierdzona"
    from app.services.karta_pk.dostawy import pule
    assert pule("przyprawa", "pieprz", D)[0].zostalo == 5.0
