"""Komplet dokumentów partii dla weterynarii: kolejność, braki, bez cen (dane fikcyjne)."""
import json

import pytest

from app.db import execute
from app.services import pdf_render, pdf_zapas
from app.services.sledzenie import teczka as t


@pytest.fixture
def baza(db, monkeypatch):
    monkeypatch.setattr(t, "find_attached", lambda n: n == "skan1.pdf")
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST-A',true)")
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name, hdi_scan) VALUES "
            "('rec1','42/11',42,'2026-11','2026-11-26','Hurtownia Testowa','skan1.pdf'), ('rec2','43/11',43,'2026-11','2026-11-27','Ubojnia Testowa','')")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name, reception_id, received_date) VALUES "
            "('rb1','743','X','Mięso','rec1','2026-11-26'), ('rb2','744','X','Mięso','rec2','2026-11-27')")
    execute("INSERT INTO reception_supplier_batches (id, reception_id, raw_batch_id, supplier_batch_no, kg, seq) VALUES ('s1','rec1','rb1','P-1',100,1)")
    for i, b in (("f1", "271126 743"), ("f2", "281126 744")):
        execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, qty, qty_available, qty_shipped, kg_per_unit, total_kg, produced_date) "
                "VALUES (%s,%s,'r1','TEST-A',30,0,30,20,600,%s)", (i, b, "2026-11-27" if i == "f1" else "2026-11-28"))
    execute("INSERT INTO clients (id, code, name) VALUES ('k1','K1','Klient Testowy')")
    execute("INSERT INTO client_orders (id, order_no, client_id, client_name, order_date, created_at, status) "
            "VALUES ('o1','Z/1','k1','Klient Testowy','2026-11-27',now(),'done')")
    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no, status) VALUES "
            "('c1','2026-11-27','r1','PK/2/11/26','zatwierdzona'), ('c2','2026-11-28','r1','PK/3/11/26','szkic')")


def _hdi(i, nr, partia, scope="calosc", status="wydany"):
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, status, items, issue_date, order_id, scope, created_at) "
            "VALUES (%s,%s,1,'2026-11','Klient Testowy',%s,%s,'28.11.2026','o1',%s,now())",
            (i, nr, status, json.dumps([{"kg": 600, "qty": 30, "name": "KEBAB", "batches": [{"partia": partia, "qty": 30}]}]), scope))


def _wz(i, nr, partia, status="wystawiony"):
    execute("INSERT INTO wz_documents (id, number, seq, year_month, source_type, source_id, buyer_name, lines, status, issued_date) "
            "VALUES (%s,%s,1,'2026-11','order','o1','Klient Testowy',%s,%s,'2026-11-28')", (i, nr, json.dumps([{"qty": 30, "batch_no": partia}]), status))


def test_komplet_w_kolejnosci_drogi_towaru(baza):
    _hdi("h1", "52/11/26", "271126 743")
    _hdi("h2", "52/11/26/1", "271126 743", scope="fv")
    _hdi("h3", "60/11/26", "281126 744")
    _hdi("h4", "61/11/26", "271126 743", status="anulowany")
    _wz("w1", "WM/46/11/26", "271126 743")
    execute("INSERT INTO cmr_documents (id, number, seq, order_id, client_name, issue_date) VALUES ('m1','7/11/26',7,'o1','Klient Testowy','2026-11-28')")
    w = t.teczka("wsad", "743")
    assert [d["klucz"] for d in w["dokumenty"]] == [
        "raport", "skan-rec1", "karta111-2026-11", "dostawa-42/11", "pk-c1", "hdi-h1", "hdi-h2", "wz-w1"]
    assert [d["klucz"] for d in w["dokumenty"] if not d["domyslnie"]] == ["hdi-h2"]
    assert w["braki"] == []
    assert w["cmr"] == [{"numer": "7/11/26", "opis": "Klient Testowy, 28.11.2026"}]   # sam numer, bez wydruku
    wz = next(d for d in w["dokumenty"] if d["klucz"] == "wz-w1")
    assert wz["url"] == "/sledzenie/teczka/wz/w1/pdf" and wz["tytul"] == "WM/46/11/26"   # wersja bez cen


def test_braki_sa_nazwane(baza):
    _wz("w1", "WZ/9/11/26", "281126 744")
    w = t.teczka("wsad", "744")
    assert [b["nazwa"] for b in w["braki"]] == [
        "Skan HDI dostawcy, przyjęcie 43/11", "Numer partii dostawcy, partia 744", "Zatwierdzona karta PK/3/11/26", "HDI dla: Klient Testowy"]
    assert w["braki"][0]["reception_id"] == "rec2" and w["braki"][0]["reception_no"] == "43/11"   # skan można dołączyć od razu
    karta = next(d for d in w["dokumenty"] if d["klucz"] == "pk-c2")
    assert karta["domyslnie"] is False and "niezatwierdzona" in karta["opis"]
    assert not any(d["klucz"].startswith("skan-") for d in w["dokumenty"])


def test_mieso_bez_wyrobu(baza):
    execute("DELETE FROM finished_goods WHERE id='f2'")
    assert "Wyrób gotowy" in [b["nazwa"] for b in t.teczka("wsad", "744")["braki"]]


def test_niekompletna_strona_nie_wychodzi(monkeypatch):
    monkeypatch.setattr(pdf_render, "render_url_to_pdf", lambda url: b"%PDF /Title (localhost)")
    with pytest.raises(RuntimeError):
        t.pdf_strony("/office/sledzenie/druk?czesc=raport", t.TYTUL_RAPORTU)
    monkeypatch.setattr(pdf_render, "render_url_to_pdf", lambda url: b"%PDF /Title (Raport identyfikowalnosci)")
    assert t.pdf_strony("/x", t.TYTUL_RAPORTU).startswith(b"%PDF")


def test_wz_bez_cen_nie_rysuje_sie_z_wyprzedzeniem(baza):
    _wz("w1", "WZ/9/11/26", "281126 744")
    execute("UPDATE wz_documents SET created_at = now()")
    assert {r for r, _ in pdf_zapas._swieze()} == {"wz"}
    assert "bez_cen=1" in pdf_zapas.RODZAJE["wz-bez-cen"][1]


def test_rejestr_przypraw_z_zatwierdzonej_karty(baza):
    execute("INSERT INTO ingredient_receptions (id, reception_no, reception_seq, reception_period, received_date, supplier_name) "
            "VALUES ('df1','DF/3/11',3,'2026-11','2026-11-10','Przyprawy Testowe')")
    execute("INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source) VALUES ('i1','c1','przyprawa','p','Pieprz','kg',3,'receptura')")
    execute("INSERT INTO production_card_allocations (id, item_id, lot_kind, lot_ref, df_no, qty, status) VALUES ('a1','i1','ingredient_stock','st1','DF/3/11',3,'zatwierdzona')")
    d = next(d for d in t.teczka("wsad", "743")["dokumenty"] if d["klucz"] == "karta131-2026-11")
    assert d["url"].endswith("od=2026-11-01&dane=1")   # wypełniona, nie pusty formularz
