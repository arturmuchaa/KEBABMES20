"""Rozbiór → Partie: jedna lista partii surowca. Dane fikcyjne; bez TEST_DATABASE_URL skip."""
from app.db import execute
from app.main import app
from app.services.partie_surowca_service import partie_surowca


def _przyjecie(nr, seq, data, usluga=False):
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name, is_service)"
            " VALUES (%s,%s,%s,'2026-12',%s,'DOSTAWCA TESTOWY',%s)", (f"r{seq}", nr, seq, data, usluga))


def _partia(no, rec, data, kg, zostalo=0, mat="mat-cwiartka", nazwa="Ćwiartka z kurczaka", status="active"):
    execute("INSERT INTO raw_batches (id, internal_batch_no, internal_batch_seq, supplier_name, kg_received, kg_available, status,"
            " material_type_id, material_name, received_date, reception_id) VALUES (%s,%s,%s,'DOSTAWCA TESTOWY',%s,%s,%s,%s,%s,%s,%s)",
            (f"b{no}", no, int(no), kg, zostalo, status, mat, nazwa, data, rec))


def _wpis(no, i, q, m, g=0, k=0, status="complete"):
    execute("INSERT INTO deboning_entries (id, raw_batch_id, raw_batch_no, worker_name, kg_quarter, kg_meat, kg_backs, kg_bones, status)"
            " VALUES (%s,%s,%s,'OSOBA TESTOWA',%s,%s,%s,%s,%s)", (f"d{no}-{i}", f"b{no}", no, q, m, g, k, status))


def _lot(no, kg, stan, lot=None, status="AVAILABLE"):
    execute("INSERT INTO meat_stock (id, lot_no, raw_batch_id, raw_batch_no, kg_initial, kg_available, status, material_name)"
            " VALUES (%s,%s,%s,%s,%s,%s,%s,'Mięso z/s')", (f"m{lot or no}", lot or no, f"b{no}", no, kg, stan, status))


def test_kolejnosc_od_najnowszego_przyjecia_partie_dostawy_razem(db):
    _przyjecie("9/12", 9, "2026-12-20"); _przyjecie("10/12", 10, "2026-12-20"); _przyjecie("8/12", 8, "2026-12-21")
    _partia("903", "r9", "2026-12-20", 300); _partia("902", "r10", "2026-12-20", 500); _partia("901", "r10", "2026-12-20", 400)
    _partia("905", "r8", "2026-12-21", 100); _partia("906", "r8", "2026-12-21", 100, status="cancelled")
    assert [(p["przyjecie"], p["partia"]) for p in partie_surowca()] == [("8/12", "905"), ("10/12", "901"), ("10/12", "902"), ("9/12", "903")]


def test_cwiartka_mieso_grzbiety_kosci_i_stan(db):
    _przyjecie("1/12", 1, "2026-12-01")
    _partia("910", "r1", "2026-12-01", 1000, zostalo=200)
    _wpis("910", 1, 500, 330, g=1, k=1); _wpis("910", 2, 300, 200); _wpis("910", 3, 50, 0, status="pending")
    execute("INSERT INTO batch_byproducts (raw_batch_id, raw_batch_no, backs_kg, bones_kg) VALUES ('b910','910',160,NULL)")
    _lot("910", 500, 120); _lot("910", 30, 30, "910-BS"); _lot("910", 70, 70, "910-X", status="CANCELLED")
    [p] = partie_surowca()
    assert (p["przyszloKg"], p["rozebranoKg"], p["miesoKg"], p["miesoPct"]) == (1000, 800, 530, 66.2)
    assert (p["grzbietyKg"], p["grzbietyPct"]) == (160, 20.0), "ważenie zbiorcze ma pierwszeństwo przed wpisami"
    assert (p["kosciKg"], p["kosciPct"]) == (1, 0.1), "bez zbiorczego liczą się wpisy"
    assert (p["zostaloDoRozbioruKg"], p["magazynKg"], p["wTrakcie"]) == (200, 150, True)


def test_filet_ma_tylko_przyjete_i_stan_a_nierozbierana_cwiartka_puste_uzyski(db):
    _przyjecie("2/12", 2, "2026-12-02", usluga=True)
    _partia("920", "r2", "2026-12-02", 300, mat="mat-filet", nazwa="Filet z kurczaka"); _lot("920", 300, 80)
    _partia("921", "r2", "2026-12-02", 900, zostalo=900)
    f, c = partie_surowca()
    assert (f["doRozbioru"], f["przyszloKg"], f["magazynKg"], f["miesoKg"], f["zostaloDoRozbioruKg"]) == (False, 300, 80, None, None)
    assert (c["doRozbioru"], c["miesoKg"], c["kosciPct"], c["zostaloDoRozbioruKg"], c["magazynKg"], c["wTrakcie"]) == (True, None, None, 900, 0, False)


def test_adres_istnieje():
    assert "/api/deboning/partie" in {r.path for r in app.routes}
