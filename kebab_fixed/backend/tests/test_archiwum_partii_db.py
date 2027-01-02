"""Archiwum partii: numer wraca po roku, a stare mięso dalej da się wyśledzić i wycofać. Dane fikcyjne."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services.karta_pk.budowa import _mieso
from app.services.raw_batches_service import next_batch_number
from app.services.sledzenie.braki import braki
from app.services.sledzenie.do_przodu import partie_w_przod
from app.services.sledzenie.karta_dostawy import dostawy_dla, karta_dostawy
from app.services.sledzenie.szukaj import szukaj
from app.services.sledzenie.wynik import policz
from app.services.wycofanie.sprawy import zaloz
from tests.test_partie_od_nowego_roku_db import _partia, _start


def _wyrob(fid, batch, dzien, qty=10):
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, qty, qty_available, qty_shipped, kg_per_unit, total_kg, produced_date) "
            "VALUES (%s,%s,'r1','TEST',%s,%s,0,20,%s,%s)", (fid, batch, qty, qty, qty * 20, dzien))


def _zuzyj(rb):
    execute("UPDATE raw_batches SET kg_available=0 WHERE id=%s", (rb["id"],))
    execute("UPDATE meat_stock SET kg_available=0 WHERE raw_batch_id=%s", (rb["id"],))


@pytest.fixture
def dwa_lata(db):
    _start(db)
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST',true)")
    stara = _partia("2026-07-01", "404", materialTypeId="mat-mieso-zs")
    execute("INSERT INTO deboning_entries (id, raw_batch_id, raw_batch_no, kg_quarter, kg_meat) VALUES ('d1',%s,'404',10,7)", (stara["id"],))
    execute("INSERT INTO meat_stock (id, lot_no, raw_batch_id, raw_batch_no, kg_initial, kg_available) VALUES ('bs','404-BS',%s,'404',5,0)", (stara["id"],))
    execute("INSERT INTO meat_pallets (id, pallet_no, target_kg, stack_kg, kg_net, production_date, consumed_at) VALUES ('p1','PAL/1',100,100,100,'2026-07-02',now())")
    execute("INSERT INTO meat_pallet_lots (id, pallet_id, lot_no, kg) VALUES ('pl1','p1','404',100)")
    _wyrob("f26", "030726 404", "2026-07-03")
    _wyrob("f26b", "040726 403/404", "2026-07-04")
    _zuzyj(stara)
    execute("INSERT INTO sequences (key,value) VALUES ('batch_seq:2027',403)")
    assert next_batch_number(dzien="2027-06-20")["suggestedBatchNo"] == "404"
    nowa = _partia("2027-06-20", materialTypeId="mat-mieso-zs")
    _wyrob("f27", "220627 404", "2027-06-22")
    return stara, nowa


def test_zuzyta_partia_oddaje_numer_i_dostaje_rok(dwa_lata):
    stara, nowa = dwa_lata
    assert nowa["internal_batch_no"] == "404"
    assert query_one("SELECT internal_batch_no FROM raw_batches WHERE id=%s", (stara["id"],))["internal_batch_no"] == "404/26"
    assert query_one("SELECT raw_batch_no FROM deboning_entries WHERE id='d1'")["raw_batch_no"] == "404/26"
    assert query_one("SELECT lot_no FROM meat_pallet_lots WHERE pallet_id='p1'")["lot_no"] == "404/26"
    assert {r["lot_no"] for r in query_all("SELECT lot_no FROM meat_stock WHERE raw_batch_id=%s", (stara["id"],))} == {"404/26", "404/26-BS"}
    # etykieta i dokument zostają takie, jak je wydrukowano
    assert query_one("SELECT batch_no FROM finished_goods WHERE id='f26'")["batch_no"] == "030726 404"


def test_partia_z_miesem_na_stanie_nie_oddaje_numeru(db):
    _start(db)
    _partia("2026-07-01", "404")
    execute("INSERT INTO sequences (key,value) VALUES ('batch_seq:2027',403)")
    assert next_batch_number(dzien="2027-06-20")["suggestedBatchNo"] == "405"
    assert _partia("2027-06-20")["internal_batch_no"] == "405"


def test_partia_w_masownicy_albo_na_palecie_nie_oddaje_numeru(db):
    _start(db)
    _zuzyj(_partia("2026-07-01", "404"))
    execute("INSERT INTO meat_pallets (id, pallet_no, target_kg, stack_kg, kg_net, production_date) VALUES ('p1','PAL/1',100,100,100,'2026-07-02')")
    execute("INSERT INTO meat_pallet_lots (id, pallet_id, lot_no, kg) VALUES ('pl1','p1','404',100)")
    execute("INSERT INTO sequences (key,value) VALUES ('batch_seq:2027',403)")
    assert _partia("2027-06-20")["internal_batch_no"] == "405"


def test_numer_z_tego_samego_roku_dalej_jest_zajety(db):
    _start(db)
    _zuzyj(_partia("2027-01-05", "7"))
    with pytest.raises(HTTPException):
        _partia("2027-02-01", "7")


def test_reczny_numer_tez_odklada_stara_partie(db):
    _start(db)
    _zuzyj(_partia("2026-07-01", "404"))
    assert _partia("2027-06-20", "404")["internal_batch_no"] == "404"


def test_usluga(db):
    _start(db)
    _zuzyj(_partia("2026-07-01", "48U", materialTypeId="mat-mieso-zs"))
    # Od 2027 usługa ma zwykły numer, a stary „48U” dalej da się odszukać.
    assert _partia("2027-06-20", materialTypeId="mat-mieso-zs", isService=True)["internal_batch_no"] == "1"
    assert {t["klucz"] for t in szukaj("48U")} == {"48U"}


def test_szukanie_pokazuje_oba_lata_z_data_i_dostawca(dwa_lata):
    tr = [t for t in szukaj("404") if t["typ"] == "wsad"]
    assert [t["klucz"] for t in tr] == ["404", "404/26"]
    assert "20.06.2027" in tr[0]["opis"] and "01.07.2026" in tr[1]["opis"]
    assert [t["klucz"] for t in szukaj("404/26") if t["typ"] == "wsad"] == ["404/26"]


def test_numer_z_rokiem_dziala_zanim_partia_trafi_do_archiwum(db):
    _start(db)
    _partia("2026-07-01", "404")
    assert [t["klucz"] for t in szukaj("404/26") if t["typ"] == "wsad"] == ["404"]
    assert szukaj("404/27") == []


def test_sledzenie_nie_miesza_lat(dwa_lata):
    assert partie_w_przod("wsad", "404/26") == ["030726 404", "040726 403/404"]
    assert partie_w_przod("wsad", "404") == ["220627 404"]
    [s] = policz("partia_wyrobu", "030726 404")["wstecz"]["surowiec"]
    assert (s["wsad"], s["received_date"]) == ("404/26", "2026-07-01")
    [s] = policz("partia_wyrobu", "220627 404")["wstecz"]["surowiec"]
    assert (s["wsad"], s["received_date"]) == ("404", "2027-06-20")


def test_wycofanie_starego_miesa_obejmuje_tylko_stary_wyrob(dwa_lata):
    s = zaloz("wsad", "404/26", "test", "Tester")
    assert [p["batch_no"] for p in s["snapshot"]["do_przodu"]["partie"]] == ["030726 404", "040726 403/404"]


def test_karta_pk_i_karta_dostawy_biora_partie_z_wlasciwego_roku(dwa_lata):
    mieso, _ = _mieso([{"batch_no": "030726 404", "kg": 200}], 1.0, {})
    assert mieso[0]["received_date"] == "2026-07-01"
    mieso, _ = _mieso([{"batch_no": "220627 404", "kg": 200}], 1.0, {})
    assert mieso[0]["received_date"] == "2027-06-20"
    [nr] = dostawy_dla("partia_wyrobu", "030726 404")
    [p] = karta_dostawy(nr)["partie"]
    assert p["nr"] == "404/26" and [x["partia"] for x in p["produkcja"]] == ["030726 404", "040726 403/404"]
    assert p["produkcja"][1]["wspolnie_z"] == ["403"]
    assert p["palety_miesa"][0]["nr"] == "PAL/1"


def test_przyjecie_o_tym_samym_numerze_w_dwoch_latach(db):
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) VALUES "
            "('a','1/07',1,'2026-07','2026-07-01','Hurtownia A'), ('b','1/07',1,'2027-07','2027-07-01','Hurtownia B')")
    execute("INSERT INTO raw_batches (id, internal_batch_no, reception_id, received_date, kg_received) VALUES "
            "('ra','410','a','2026-07-01',5), ('rb','500','b','2027-07-01',5)")
    _wyrob("fa", "020726 410", "2026-07-02"); _wyrob("fb", "020727 500", "2027-07-02")
    assert [t["klucz"] for t in szukaj("1/07")] == ["1/07/2027", "1/07/2026"]
    assert [t["klucz"] for t in szukaj("1/07/26")] == ["1/07/2026"]
    assert partie_w_przod("przyjecie", "1/07/2026") == ["020726 410"]
    assert dostawy_dla("partia_wyrobu", "020726 410") == ["1/07/2026"]
    assert karta_dostawy("1/07/2026")["dostawa"]["dostawca"] == "Hurtownia A"
    with pytest.raises(HTTPException) as e:
        policz("przyjecie", "1/07")
    assert e.value.status_code == 409


def test_dostawa_przypraw_o_tym_samym_numerze_w_dwoch_latach(db):
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST',true)")
    execute("INSERT INTO ingredient_receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) VALUES "
            "('a','DF/1/07',1,'2026-07','2026-07-01','A'), ('b','DF/1/07',1,'2027-07','2027-07-01','B')")
    for r, d in (("6", "2026-07-02"), ("7", "2027-07-02")):
        execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no) VALUES (%s,%s,'r1',%s)", (f"c{r}", d, f"PK/{r}"))
        execute("INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source) VALUES (%s,%s,'przyprawa','s','S','kg',1,'receptura')", (f"i{r}", f"c{r}"))
        execute("INSERT INTO production_card_allocations (id, item_id, lot_kind, lot_ref, df_no, qty, status) VALUES (%s,%s,'ingredient_stock','x','DF/1/07',1,'zatwierdzona')", (f"a{r}", f"i{r}"))
        _wyrob(f"f{r}", f"02072{r} 9", d)
    assert partie_w_przod("dostawa_df", "DF/1/07/2026") == ["020726 9"]
    assert partie_w_przod("dostawa_df", "DF/1/07/2027") == ["020727 9"]


def test_lista_partii_bez_pelnego_sladu(db):
    _start(db)
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST',true)")
    zuzyta = _partia("2026-12-01", "701"); _zuzyj(zuzyta)
    _partia("2026-12-02", "702")                                   # leży na stanie
    dobra = _partia("2026-12-03", "703"); _zuzyj(dobra); _wyrob("f1", "041226 703", "2026-12-04")
    sprzedana = _partia("2026-12-03", "704"); _zuzyj(sprzedana)    # sprzedana bez produkcji
    execute("INSERT INTO wz_documents (id, number, seq, year_month, source_type, buyer_name, lines, status) VALUES "
            "('w1','WM/1',1,'2026-12','stock','K','[{\"batch_no\":\"704\",\"stock_type\":\"raw\"}]','wydany')")
    for rb in (zuzyta, dobra, sprzedana):
        execute("INSERT INTO reception_supplier_batches (id, reception_id, raw_batch_id, supplier_batch_no) VALUES (%s,%s,%s,'P-1')",
                ("s" + rb["id"][:8], rb["reception_id"], rb["id"]))
    _wyrob("f2", "051226 7520", "2026-12-05", 3)
    w = braki("2026-12-01", "2026-12-31")
    assert [(x["rodzaj"], x["numer"]) for x in w] == [("wyrob_bez_miesa", "051226 7520"), ("mieso_bez_wyrobu", "701"), ("bez_nr_dostawcy", "702")]
    assert w[0]["typ"] == "partia_wyrobu" and w[1]["typ"] == "wsad" and w[1]["kg"] == 500


def test_stary_wyrob_z_wymyslonym_numerem_nie_podpina_sie_pod_partie_z_nowego_roku(db):
    """Na prod są wyroby „011126 1” sprzed numeracji od 1 — nowa partia 1 nie może ich przejąć."""
    _start(db)
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST',true)")
    _wyrob("f1", "011126 1", "2026-11-01")
    assert _partia("2027-01-02")["internal_batch_no"] == "1"
    _wyrob("f2", "030127 1", "2027-01-03")
    assert partie_w_przod("wsad", "1") == ["030127 1"]
    [s] = policz("partia_wyrobu", "011126 1")["wstecz"]["surowiec"]
    assert not s["znaleziona"]
    assert "011126 1" in [b["numer"] for b in braki("2026-10-01", "2027-01-31") if b["rodzaj"] == "wyrob_bez_miesa"]


def test_dostawa_wpisana_pare_dni_po_produkcji_dalej_sie_laczy(db):
    _start(db)
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST',true)")
    _wyrob("f1", "011226 701", "2026-12-01")
    _partia("2026-12-04", "701")
    assert partie_w_przod("wsad", "701") == ["011226 701"]
