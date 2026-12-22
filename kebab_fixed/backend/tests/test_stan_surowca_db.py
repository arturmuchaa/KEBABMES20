"""Stan surowca (PROTRIMA): zwykły magazyn — towar, partie, przychód, rozchód, stan, cena.

Dane fikcyjne; bez TEST_DATABASE_URL skip.
"""
import json
from datetime import date

from app.db import execute, query_all
from app.services.stan_surowca_service import stan_surowca
from app.services.stock_card_service import stock_card
from app.utils.ids import cuid, now_iso

DZIS = date(2026, 12, 22)


def _raw(no, mat="mat-cwiartka", nazwa="Ćwiartka z kurczaka", kg=1000, stan=400, cena=4.0, termin="2026-12-28",
         status="active", przyjeto="2026-12-22", dostawca_id=None):
    execute(
        "INSERT INTO raw_batches (id, internal_batch_no, internal_batch_seq, supplier_name, supplier_id, kg_received,"
        " kg_available, status, material_type_id, material_name, price_per_kg, expiry_date, received_date, container_kg, created_at)"
        " VALUES (%s,%s,%s,'DOSTAWCA TESTOWY SPÓŁKA Z O.O.',%s,%s,%s,%s,%s,%s,%s,%s,%s,15,%s)",
        (f"rb-{no}", no, int(no), dostawca_id, kg, stan, status, mat, nazwa, cena, termin, przyjeto, now_iso()))


def _mieso(no, nazwa="Mięso z/s", mat="mat-mieso-zs", kg=660, stan=660, termin="2026-12-26", dzien="2026-12-22"):
    execute(
        "INSERT INTO meat_stock (id, lot_no, raw_batch_id, raw_batch_no, kg_initial, kg_available, production_date,"
        " expiry_date, status, material_type_id, material_name, storage_state, created_at)"
        " VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'AVAILABLE',%s,%s,'chlodzony',%s)",
        (f"m-{no}", no, f"rb-{no}", no, kg, stan, dzien, termin, mat, nazwa, now_iso()))


def _lot(no, kind, kg, lid=None, status="open", poj=None):
    execute("INSERT INTO byproduct_lots (id, raw_batch_id, raw_batch_no, kind, kg, status, containers_available, created_at)"
            " VALUES (%s,%s,%s,%s,%s,%s,%s,'2026-12-22T10:00:00+01:00')",
            (lid or cuid(), f"rb-{no}", no, kind, kg, status, poj))


def _po(w, towar):
    return [p for p in w["pozycje"] if p["towar"] == towar]


def test_cwiartka_przychod_stan_cena_i_krotka_nazwa_dostawcy(db):
    execute("INSERT INTO suppliers (id, code, name, display_name) VALUES ('s1','T1','DOSTAWCA TESTOWY SPÓŁKA Z O.O.','TESTOWY')")
    _raw("801", dostawca_id="s1")
    [p] = stan_surowca(DZIS)["pozycje"]
    assert (p["typ"], p["towar"], p["partia"], p["dostawca"]) == ("raw", "Ćwiartka z kurczaka", "801", "TESTOWY")
    assert (p["przychodKg"], p["stanKg"], p["cena"]) == (1000, 400, 4.0)
    assert (p["przyjeto"], p["termin"], p["poTerminie"]) == ("2026-12-22", "2026-12-28", False)
    assert p["pojemniki"] == 27


def test_mieso_z_rozbioru_ma_cene_z_rozbioru_a_kupione_cene_zakupu(db):
    execute("INSERT INTO workers (id, name, role, rate_per_kg) VALUES ('w1','W1','deboning',0.5)")
    _raw("800", stan=0); _mieso("800")
    execute("INSERT INTO deboning_entries (id, raw_batch_id, raw_batch_no, worker_id, worker_name, kg_quarter, kg_meat, yield_pct, status, created_at)"
            " VALUES ('d1','rb-800','800','w1','W1',1000,660,66,'complete','2026-12-22T08:00:00+01:00')")
    _raw("785", mat="mat-mieso-zs", nazwa="Mięso z/s", cena=10.0, stan=0); _mieso("785", kg=3200, stan=3200)
    p = {x["partia"]: x for x in _po(stan_surowca(DZIS), "Mięso z/s")}
    assert p["800"]["cena"] == round(4500 / 660, 4) and p["800"]["cenaZRozbioru"] is True
    assert p["785"]["cena"] == 10.0 and p["785"]["cenaZRozbioru"] is False


def test_po_terminie_oznaczone_dzisiejszy_termin_jeszcze_dobry(db):
    _raw("700", termin="2026-12-21"); _raw("701", termin="2026-12-22"); _raw("702", termin=None)
    w = stan_surowca(DZIS)
    assert {p["partia"]: p["poTerminie"] for p in w["pozycje"]} == {"700": True, "701": False, "702": False}
    assert w["dzis"] == "2026-12-22"


def test_kosci_jedna_pozycja_na_partie_ze_wszystkimi_lotami(db):
    _raw("801")
    _lot("801", "bones", 100, "k1", poj=5); _lot("801", "bones", 60, "k2", poj=3); _lot("801", "backs", 40, "g1")
    _lot("801", "bones", 0, "k3"); _lot("801", "other", 9)
    w = stan_surowca(DZIS)
    [k] = _po(w, "Kości")
    assert (k["stanKg"], k["pojemniki"], sorted(k["ids"])) == (160, 8, ["k1", "k2"])
    assert k["id"] == "k1"  # kartoteka największego lotu
    assert [p["stanKg"] for p in _po(w, "Grzbiety")] == [40]
    # Uboczne nie mają własnego terminu — termin ćwiartki ich nie dotyczy.
    assert k["termin"] is None and k["poTerminie"] is False


def test_przyprawione_po_recepturze(db):
    execute("INSERT INTO seasoned_meat (id, batch_no, recipe_name, kg_produced, kg_available, kg_used, status, production_day, expiry_date, created_at)"
            " VALUES ('sm1','801/1','RECEPTURA TESTOWA',700,500,200,'available','2026-12-22','2026-12-27',%s)", (now_iso(),))
    [p] = _po(stan_surowca(DZIS), "Mięso przyprawione")
    assert (p["typ"], p["partia"], p["dostawca"], p["przychodKg"], p["stanKg"]) == ("seasoned", "801/1", "RECEPTURA TESTOWA", 700, 500)


def test_kolejnosc_towarow_i_partii(db):
    _raw("803", termin="2026-12-29"); _raw("802", termin="2026-12-27")
    _mieso("803"); _lot("803", "backs", 5)
    _raw("810", mat="mat-filet-kurczak", nazwa="Filet z kurczaka", stan=0); _mieso("810", "Filet z kurczaka", "mat-filet-kurczak")
    assert [(p["towar"], p["partia"]) for p in stan_surowca(DZIS)["pozycje"]] == [
        ("Ćwiartka z kurczaka", "802"), ("Ćwiartka z kurczaka", "803"), ("Mięso z/s", "803"),
        ("Filet z kurczaka", "810"), ("Grzbiety", "803")]


def test_zuzyte_ostatnie_60_dni_bez_anulowanych(db):
    _raw("801", stan=0); _raw("802", stan=300); _raw("790", stan=0, status="cancelled")
    _raw("600", stan=0, przyjeto="2026-09-01")
    _mieso("801", stan=0)
    w = stan_surowca(DZIS, zuzyte=True)
    assert sorted((p["typ"], p["partia"], p["stanKg"]) for p in w["pozycje"]) == [("meat", "801", 0), ("raw", "801", 0)]


def test_karta_przyprawionego_z_ruchami(db):
    execute("INSERT INTO seasoned_meat (id, batch_no, recipe_name, kg_produced, kg_available, kg_used, status, production_day, expiry_date, created_at)"
            " VALUES ('sm1','801/1','RECEPTURA TESTOWA',700,500,200,'available','2026-12-22','2026-12-27',%s)", (now_iso(),))
    execute("INSERT INTO stock_movements (id, product_type, batch_id, qty, movement_type, source_type, source_id, created_at) VALUES"
            " ('r1','seasoned','sm1',700,'IN','mixing','x','2026-12-22T08:00:00+01:00'),"
            " ('r2','seasoned','sm1',-200,'OUT','produkcja','u','2026-12-22T12:00:00+01:00')")
    k = stock_card("seasoned", "sm1")
    assert k["header"]["name"] == "RECEPTURA TESTOWA" and k["stock"]["kg_available"] == 500
    assert [(m["label"], m["qty"]) for m in k["movements"]] == [("Masowanie", 700.0), ("Produkcja kebaba", -200.0)]


def test_korekta_w_dol_jest_rozchodem_w_ksiedze(db):
    from app.models.raw_batches import MeatLotAdjust, RawBatchAdjust
    from app.services.raw_batches_service import adjust_batch_stock, adjust_meat_lot
    _raw("801"); _mieso("801")
    adjust_batch_stock("rb-801", RawBatchAdjust(containers=-2, reason="przeliczone"))
    adjust_meat_lot("m-801", MeatLotAdjust(kg=-60, reason="przeliczone"))
    adjust_meat_lot("m-801", MeatLotAdjust(kg=10, reason="przeliczone"))
    q = query_all("SELECT batch_id, qty FROM stock_movements WHERE movement_type='ADJUST' ORDER BY created_at")
    assert [(r["batch_id"], float(r["qty"])) for r in q] == [("rb-801", -30.0), ("m-801", -60.0), ("m-801", 10.0)]


def test_trasy_zarejestrowane():
    from app.main import app
    sciezki = set(app.openapi()["paths"])
    assert {"/api/wz/stock/stan-surowca", "/api/deboning/historia"} <= sciezki
