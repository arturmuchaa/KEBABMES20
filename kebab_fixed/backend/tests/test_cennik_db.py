"""Cennik klienta: cena netto za kg na rodzaj + recepturę (właściciel 22.12.2026). Dane fikcyjne."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all
from app.services import cennik_service as svc


@pytest.fixture
def klient(db):
    execute("INSERT INTO clients (id, code, name, country, nip) VALUES ('c1','T','TESTOWY GMBH','DE','DE999999999'),('c2','P','TESTOWY PL','PL','1112223334')")
    execute("INSERT INTO product_types (id, name, document_name) VALUES ('t1','KEBAB MIX 95/5','KEBAB MIX'),('t2','KEBAB YAPRAK','')")
    execute("INSERT INTO recipes (id, name) VALUES ('r1','CZERWONA'),('r2','BIALA')")
    execute("INSERT INTO client_orders (id, order_no, client_id, client_name) VALUES ('o1','T/Z/1/12/26','c1','TESTOWY GMBH')")
    for i, (t, r, kg, usl) in enumerate([("t1", "r1", 10, False), ("t1", "r1", 20, False), ("t2", "r2", 15, True)]):
        execute("INSERT INTO client_order_lines (id, order_id, position, product_type_id, product_type_name, recipe_id, recipe_name, qty, kg_per_unit, total_kg, usluga) "
                "VALUES (%s,'o1',%s,%s,%s,%s,%s,1,%s,%s,%s)", (f"l{i}", i, t, t, r, r, kg, kg, usl))


def test_lista_z_zamowien_bez_gramatur_i_bez_uslugi(klient):
    c = svc.cennik("c1")
    assert c["currency"] == "EUR"                      # zagranica → EUR, Polska → PLN
    assert svc.cennik("c2")["currency"] == "PLN"
    assert [(p["product_type_id"], p["recipe_id"], p["price"]) for p in c["items"]] == [("t1", "r1", None)]
    assert c["items"][0]["name"] == "KEBAB MIX CZERWONA"


def test_zapis_zmiana_i_usuniecie_z_historia(klient):
    poz = {"product_type_id": "t1", "recipe_id": "r1"}
    c = svc.zapisz_cennik("c1", "EUR", [{**poz, "price": "2.85"}], "Biuro Test")
    assert c["items"][0]["price"] == 2.85 and c["items"][0]["updated_by"] == "Biuro Test"
    svc.zapisz_cennik("c1", "EUR", [{**poz, "price": 2.85}], "Ktoś")      # bez zmiany = bez śladu
    svc.zapisz_cennik("c1", "EUR", [{**poz, "price": 2.95}], "Biuro Test")
    c = svc.zapisz_cennik("c1", "EUR", [{**poz, "price": None}], "Biuro Test")
    assert c["items"][0]["price"] is None
    h = [(x["old_price"], x["new_price"]) for x in svc.historia("c1")]
    assert h == [(2.95, None), (2.85, 2.95), (None, 2.85)]


def test_pozycja_spoza_zamowien_i_osobne_ceny_w_walutach(klient):
    svc.zapisz_cennik("c1", "EUR", [{"product_type_id": "t2", "recipe_id": "r1", "price": 3}], "x")
    c = svc.zapisz_cennik("c1", "PLN", [{"product_type_id": "t1", "recipe_id": "r1", "price": 12.5}], "x")
    # Zmiana waluty nie zamienia 3 EUR w 3 zł — pokazuje ceny w nowej walucie.
    assert c["currency"] == "PLN"
    assert {(p["product_type_id"], p["price"]) for p in c["items"]} == {("t1", 12.5), ("t2", None)}
    c = svc.zapisz_cennik("c1", "EUR", [], "x")
    assert {(p["product_type_id"], p["price"]) for p in c["items"]} == {("t1", None), ("t2", 3.0)}


@pytest.mark.parametrize("cena", [0, -1, "abc", 1000.01, "nan", 2.12345])
def test_zla_cena_nie_zapisuje_niczego(klient, cena):
    with pytest.raises(HTTPException) as e:
        svc.zapisz_cennik("c1", "EUR", [{"product_type_id": "t2", "recipe_id": "r2", "price": 3},
                                        {"product_type_id": "t1", "recipe_id": "r1", "price": cena}], "x")
    assert e.value.status_code == 400
    assert query_all("SELECT 1 FROM client_prices") == []


def test_nieznany_klient_waluta_i_pozycja(klient):
    for arg, kod in ((("brak", "EUR", []), 404), (("c1", "USD", []), 400),
                     (("c1", "EUR", [{"product_type_id": "zz", "recipe_id": "r1", "price": 1}]), 400)):
        with pytest.raises(HTTPException) as e:
            svc.zapisz_cennik(*arg, "x")
        assert e.value.status_code == kod
