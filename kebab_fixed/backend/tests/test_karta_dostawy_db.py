"""Karta identyfikowalności dostawy — pełny przepływ (dane fikcyjne).

Partia 801: zapis docelowy — palety mięsa → wsad w mieszalni (zlecenie, receptura,
odważone przyprawy, palety M) → wyroby → HDI. Partia 802: brak zapisu masowania,
nadwyżka w rozbiorze, wyrób wspólny z partią 803.
"""
import json

import pytest

from app.db import execute
from app.services.sledzenie.karta_dostawy import dostawy_dla, karta_dostawy


@pytest.fixture
def baza(db):
    x = execute
    x("INSERT INTO suppliers (id, code, name, vet_number, address, city) VALUES ('s1','HT','Hurtownia Testowa','PL 99999999 WE','ul. Próbna 1','Testowo')")
    x("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_id, supplier_name, document_no, hdi_no, doc_kg) "
      "VALUES ('rec','11/11',11,'2026-11','2026-11-07','s1','Hurtownia Testowa','WZ 1/T','H-1',1100)")
    x("INSERT INTO reception_checks (reception_id, visual, temp_chamber, temp_meat, kg_match, verdict, created_at, updated_at) VALUES ('rec','bz',2.3,2.7,'bz','K',now(),now())")
    x("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name, reception_id, kg_received) VALUES "
      "('b801','801','X','Ćwiartka z kurczaka','rec',700), ('b802','802','X','Ćwiartka z kurczaka','rec',400), ('b803','803','X','Filet','rec',0)")
    x("INSERT INTO reception_supplier_batches (id, reception_id, raw_batch_id, supplier_batch_no, kg, slaughter_date, expiry_date, seq) VALUES "
      "('sb1','rec','b801','P-1',700,'2026-11-05','2026-11-12',1), ('sb2','rec','b802','P-2',400,'2026-11-06','2026-11-13',2)")
    x("INSERT INTO deboning_entries (id, raw_batch_id, raw_batch_no, kg_quarter, kg_meat, kg_backs, kg_bones, created_at) VALUES "
      "('d1','b801','801',700,470,0,0,'2026-11-09 08:00+00'),"
      "('d2','b802','802',200,130,40,35,'2026-11-09 09:00+00'), ('d3','b802','802',200,135,40,35,'2026-11-10 09:00+00')")
    x("INSERT INTO batch_byproducts (raw_batch_id, raw_batch_no, quarter_kg, backs_kg, bones_kg) VALUES ('b801','801',700,110,80)")
    # palety mięsa po rozbiorze; P2 zużyta przez wsad c1
    x("INSERT INTO recipes (id, name, active, shelf_life_days) VALUES ('r1','TEST-K',true,364), ('r2','TEST-B',true,364)")
    x("INSERT INTO ingredients (id, name, unit, is_unlimited) VALUES ('pieprz','Pieprz','kg',false), ('woda','Woda','L',true), ('sol','Sól','kg',false)")
    x("INSERT INTO recipe_ingredients (id, recipe_id, ingredient_id, ingredient_name, unit, qty_per_100kg, seq) VALUES "
      "('ri1','r1','pieprz','Pieprz','kg',2,1), ('ri2','r1','woda','Woda','L',18,2), ('ri3','r2','sol','Sól','kg',1,1)")
    x("INSERT INTO mixing_orders (id, order_no, recipe_id, recipe_name, meat_kg, status, plan_date) VALUES ('mo1','MAS/1','r1','TEST-K',400,'done','2026-11-10')")
    x("INSERT INTO mixing_charges (id, order_id, machine_id, kg_meat, water_l, batch_no, status, started_at, finished_at, kg_output) "
      "VALUES ('c1','mo1',1,400,72,'801','done','2026-11-10 06:10+00','2026-11-10 07:05+00',507)")
    x("INSERT INTO meat_pallets (id, pallet_no, target_kg, kg_net, production_date, consumed_charge_id) VALUES "
      "('p1','PAL/1',200,200,'2026-11-09',NULL), ('p2','PAL/2',200,200,'2026-11-09','c1')")
    x("INSERT INTO meat_pallet_lots (id, pallet_id, lot_no, kg) VALUES ('l1','p1','801',200), ('l2','p2','801',200)")
    x("INSERT INTO mixing_charge_pallets (id, charge_id, pallet_id, lot_no, kg) VALUES ('cp1','c1','p1','801',200), ('cp2','c1','p2','801',200)")
    x("INSERT INTO mixing_spice_carts (id, cart_no, order_id, recipe_id, status, ingredients, charge_id) VALUES "
      "('sc1',1,'mo1','r1','dumped',%s,'c1')", (json.dumps([{"seq": 1, "name": "Pieprz", "unit": "kg", "qty": 8.0, "weighed": 8.1}]),))
    x("INSERT INTO seasoned_pallets (id, pallet_no, charge_id, batch_no, recipe_name, kg_weighed) VALUES "
      "('sp1',1,'c1','801','TEST-K',507)")
    # wyroby
    for fid, b, rid, rn, q, kgu, d in [("f1", "111126 801", "r1", "TEST-K", 20, 20, "2026-11-11"), ("f2", "111126 801", "r2", "TEST-B", 2, 30, "2026-11-11"),
                                         ("f3", "121126 802", "r1", "TEST-K", 10, 30, "2026-11-12"), ("f4", "121126 802/803", "r1", "TEST-K", 5, 20, "2026-11-12")]:
        x("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, product_type_name, qty, qty_available, qty_shipped, kg_per_unit, total_kg, produced_date) "
          "VALUES (%s,%s,%s,%s,'KEBAB',%s,0,%s,%s,%s,%s)", (fid, b, rid, rn, q, q, kgu, q * kgu, d))
    # karta PK dnia 11.11 × TEST-K zatwierdzona z dostawą pieprzu
    x("INSERT INTO production_cards (id, plan_date, recipe_id, card_no, status) VALUES ('pk1','2026-11-11','r1','PK/7/11/26','zatwierdzona')")
    x("INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source) VALUES ('pi1','pk1','przyprawa','pieprz','Pieprz','kg',8,'receptura')")
    x("INSERT INTO production_card_allocations (id, item_id, lot_kind, lot_ref, df_no, qty, status) VALUES ('pa1','pi1','ingredient_stock','st','DF/3/11',8,'zatwierdzona')")
    # uboczne na WZ
    x("INSERT INTO wz_documents (id, number, seq, year_month, source_type, buyer_name, lines, status, issued_date) VALUES "
      "('w5','WZ/5/11/26',5,'2026-11','manual','Odbiorca Grzbietów',%s,'wstepny','2026-11-10'),"
      "('w6','WZ/6/11/26',6,'2026-11','manual','Utylizacja Testowa',%s,'wstepny','2026-11-27')",
      (json.dumps([{"stock_type": "byproduct", "batch_no": "801", "name": "Grzbiety z kurczaka", "qty": 60}, {"stock_type": "byproduct", "batch_no": "801", "name": "Grzbiety z kurczaka", "qty": 50}]),
       json.dumps([{"stock_type": "byproduct", "batch_no": "801", "name": "Kości z kurczaka", "qty": 80}])))
    x("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, status, items, issue_date, scope) VALUES "
      "('h1','30/11/26',30,'2026-11','Klient Testowy','wstepny',%s,'16.11.2026','calosc')",
      (json.dumps([{"kg": 400, "qty": 20, "name": "KEBAB", "batches": [{"partia": "111126 801", "qty": 20}]}]),))


def _partia(k, nr):
    return next(p for p in k["partie"] if p["nr"] == nr)


def test_dostawa_i_podzial_na_partie(baza):
    k = karta_dostawy("11/11")
    d = k["dostawa"]
    assert (d["nr"], d["data"], d["kg_dok"], d["dostawca"], d["wni"]) == ("11/11", "2026-11-07", 1100.0, "Hurtownia Testowa", "PL 99999999 WE")
    assert d["kontrola"] == {"temp_komory": 2.3, "temp_miesa": 2.7, "wyglad_zgodny": True, "masa_zgodna": True, "przyjeto": True}
    assert [(p["nr"], p["kg"]) for p in k["partie"]] == [("801", 700.0), ("802", 400.0)]   # 803 bez masy pominięta
    assert _partia(k, "801")["dostawcy"] == [{"nr": "P-1", "uboj": "2026-11-05", "tps": "2026-11-12", "kg": 700.0}]


def test_rozbior_uboczne_i_palety(baza):
    p = _partia(karta_dostawy("11/11"), "801")
    r = p["rozbior"]
    assert (r["mieso"], r["grzbiety"], r["kosci"], r["ubytek"], r["zwazono"], r["roznica_przyjecie"]) == (470.0, 110.0, 80.0, 40.0, 700.0, 0.0)
    assert r["dni"] == [{"data": "2026-11-09", "cwiartka": 700.0, "mieso": 470.0}]
    assert [(u["rodzaj"], u["kg"], u["dokument"], u["data"], u["odbiorca"]) for u in p["uboczne"]] == [
        ("Grzbiety", 110.0, "WZ/5/11/26", "2026-11-10", "Odbiorca Grzbietów"), ("Kości", 80.0, "WZ/6/11/26", "2026-11-27", "Utylizacja Testowa")]
    assert [(m["nr"], m["kg"], m["wsad"]) for m in p["palety_miesa"]] == [("PAL/1", 200.0, "801"), ("PAL/2", 200.0, "801")]


def test_nadwyzka_i_frakcje_z_wpisow(baza):
    r = _partia(karta_dostawy("11/11"), "802")["rozbior"]
    assert (r["mieso"], r["grzbiety"], r["kosci"], r["ubytek"]) == (265.0, 80.0, 70.0, -15.0)
    assert [d["data"] for d in r["dni"]] == ["2026-11-09", "2026-11-10"]


def test_masowanie_z_wsadu(baza):
    [m] = _partia(karta_dostawy("11/11"), "801")["masowanie"]
    assert (m["zrodlo"], m["zlecenie"], m["receptura"], m["kg_z_partii"], m["kg_miesa"], m["woda_l"], m["partia_m"], m["kg_m"]) == (
        "wsad", "MAS/1", "TEST-K", 400.0, 400.0, 72.0, "801", 507.0)
    assert m["start"].startswith("2026-11-10") and m["koniec"].startswith("2026-11-10")
    assert [(x["nr"], x["kg"]) for x in m["palety_m"]] == [(1, 507.0)]
    [pieprz] = [x for x in m["przyprawy"] if x["nazwa"] == "Pieprz"]
    assert (pieprz["ilosc"], pieprz["odwazono"], pieprz["dostawa_df"]) == (8.1, True, "DF/3/11")
    assert _partia(karta_dostawy("11/11"), "802")["masowanie"] == []


def test_produkcja_i_powiazanie_z_masowaniem(baza):
    p = _partia(karta_dostawy("11/11"), "801")
    assert [(w["receptura"], w["partia"], w["szt"], w["kg"], w["z_masowania"]) for w in p["produkcja"]] == [
        ("TEST-B", "111126 801", 2, 60.0, None), ("TEST-K", "111126 801", 20, 400.0, "MAS/1")]
    assert [(o["odbiorca"], o["partia"], o["dokument"], o["szt"]) for o in p["odbiorcy"]] == [("Klient Testowy", "111126 801", "HDI 30/11/26", 20)]


def test_bilans_miesa_i_partii_m(baza):
    k = karta_dostawy("11/11")
    b = _partia(k, "801")["bilans"]
    assert (b["mieso"], b["do_masowania"], b["bez_masowania"], b["wspolne"], b["nierozliczone"]) == (470.0, 400.0, 59.4, 0.0, 10.6)
    assert _partia(k, "801")["bilans_m"] == [{"partia_m": "801", "kg_m": 507.0, "w_wyrobach": 400.0, "pozostalo": 107.0}]
    b2 = _partia(k, "802")["bilans"]
    assert (b2["mieso"], b2["bez_masowania"], b2["wspolne"], b2["nierozliczone"]) == (265.0, 250.0, 41.6, -26.6)   # 83,3 kg mięsa wspólnego: 41,6 + 41,7
    assert _partia(k, "802")["produkcja"][-1]["wspolnie_z"] == ["803"]


def test_masowanie_ze_starego_tabletu(db):
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) VALUES ('r9','9/11',9,'2026-11','2026-11-01','X')")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name, reception_id, kg_received) VALUES ('b901','901','X','Ćwiartka','r9',500)")
    execute("INSERT INTO mixing_orders (id, order_no, recipe_name, meat_kg, status, plan_date, completed_at) VALUES ('mo9','MAS/9','TEST-K',300,'done','2026-11-03','2026-11-03 10:00+00')")
    execute("INSERT INTO mixing_sessions (id, order_id, batch_no, kg_meat) VALUES ('ms9','mo9','901',300)")
    execute("INSERT INTO mixing_session_lots (id, session_id, raw_batch_no, kg) VALUES ('msl9','ms9','901',300)")
    execute("INSERT INTO seasoned_meat (id, batch_no, recipe_name, mixing_order_no, kg_produced) VALUES ('sm9','901','TEST-K','MAS/9',380)")
    [m] = karta_dostawy("9/11")["partie"][0]["masowanie"]
    assert (m["zrodlo"], m["zlecenie"], m["kg_z_partii"], m["partia_m"], m["kg_m"], m["data"]) == ("sesja", "MAS/9", 300.0, "901", 380.0, "2026-11-03")


def test_dostawy_dla_startu(baza):
    assert dostawy_dla("partia_wyrobu", "121126 802/803") == ["11/11"]
    assert dostawy_dla("hdi", "30/11/26") == ["11/11"]
    assert dostawy_dla("przyjecie", "11/11") == ["11/11"]
    assert dostawy_dla("wsad", "802") == ["11/11"]
