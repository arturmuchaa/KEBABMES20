"""Własna nazwa wyrobu u odbiorcy (rodzaj + receptura) — zgłoszenie 22.12.2026. Dane fikcyjne.

Nazwa wpisana przy recepturze doklejała „SEBZELI” także do wyrobu bez warzyw.
"""
import pytest

from app.db import execute, query_all
from app.services import cennik_service as svc
from app.services.clients_service import list_clients
from app.services.hdi_service import client_naming, document_type_names, units_from_stock_portions
from app.services.wz_service import naming_context, nazwa_wyrobu_na_wz
from tests.test_cennik_db import klient  # noqa: F401

FG = [{"product_type_id": t, "product_type_name": t, "recipe_id": "r1", "recipe_name": "CZERWONA", "kg_per_unit": 10}
      for t in ("t1", "t2")]


@pytest.fixture
def nazwany(klient):  # noqa: F811
    execute("INSERT INTO client_recipe_names VALUES ('c1','r1','CZERWONA WARZYWNA')")
    svc.zapisz_cennik("c1", "EUR", [
        {"product_type_id": "t1", "recipe_id": "r1", "price": 4.5, "name": " kebab tavuk  czerwony "}], "biuro")


def _hdi(client_id):
    tryb, nazwy = client_naming({"id": client_id})
    u = units_from_stock_portions([{"fg": f, "take": 1} for f in FG], {}, document_type_names(), tryb, nazwy)
    return [x["product_type_name"] for x in u]


def test_ta_sama_nazwa_na_wz_hdi_i_w_cenniku(nazwany):
    [p] = svc.cennik("c1")["items"]
    assert (p["name"], p["own_name"], p["price"]) == ("KEBAB TAVUK CZERWONY", "KEBAB TAVUK CZERWONY", 4.5)
    assert _hdi("c1") == ["KEBAB TAVUK CZERWONY", "KEBAB YAPRAK CZERWONA WARZYWNA"]   # drugi rodzaj po staremu
    tryb, nazwy, dok = naming_context("c1")
    assert nazwa_wyrobu_na_wz(FG[0], tryb, nazwy, dok) == "KEBAB TAVUK CZERWONY 10kg"


def test_inny_klient_bez_zmian(nazwany):
    assert _hdi("c2") == ["KEBAB MIX CZERWONA", "KEBAB YAPRAK CZERWONA"]


def test_sama_cena_nie_rusza_nazwy_a_pusta_nazwa_wraca_do_zwyklej(nazwany):
    poz = {"product_type_id": "t1", "recipe_id": "r1", "price": 5}
    assert svc.zapisz_cennik("c1", "EUR", [poz], "biuro")["items"][0]["own_name"] == "KEBAB TAVUK CZERWONY"
    assert svc.zapisz_cennik("c1", "EUR", [{**poz, "name": ""}], "biuro")["items"][0]["name"] == "KEBAB MIX CZERWONA WARZYWNA"
    assert query_all("SELECT 1 FROM client_product_names") == []


def test_kartoteka_podaje_nazwy_na_kartki(nazwany):
    c = next(x for x in list_clients() if x["id"] == "c1")
    assert c["product_names"] == [{"product_type_id": "t1", "recipe_id": "r1", "name": "KEBAB TAVUK CZERWONY"}]
