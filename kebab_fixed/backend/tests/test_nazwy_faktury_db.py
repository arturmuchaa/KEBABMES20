"""Kartoteka towarów (2.01.2027): biuro samo ustawia, jak kebab nazywa się na fakturze i WZ. Dane fikcyjne."""
import pytest

from app.db import execute
from app.services import faktury_subiekt_service as svc, nazwy_faktury as n, towary_service
from tests.test_faktury_subiekt_db import kurs  # noqa: F401
from tests.test_wyjazd_sztuk_db import _odmowa

UDO = '[{"name":"Mięso z/s","pct":100}]'


@pytest.fixture
def rodzaje(db):
    execute("UPDATE product_types SET active=false")
    for i, nazwa, sklad in (("u1", "KEBAB UDO", UDO), ("u2", "KEBAB UDO EXTRA", UDO), ("x1", "KEBAB RYBA", '[{"name":"Ryba","pct":100}]')):
        execute("INSERT INTO product_types (id, name, components, active) VALUES (%s,%s,%s,true) ON CONFLICT (id) DO UPDATE SET active=true", (i, nazwa, sklad))


def _jeden(pid):
    return next(x for x in n.kartoteka() if x["id"] == pid)


def test_na_start_nazwy_wedlug_miesa(rodzaje):
    u = _jeden("u1")
    assert (u["symbol"], u["nazwa_faktury"], u["wlasna"]) == ("KEBAB KURCZAK", "Kebab mrożony kurczak / Frozen kebab chicken", False)
    assert u["razem_z"] == ["KEBAB UDO EXTRA"] and _jeden("x1")["nazwa_faktury"] == ""


def test_jeden_symbol_to_jedna_nazwa_u_wszystkich(rodzaje):
    n.zapisz("u1", "Kebab z kurczaka / Chicken kebab", "KEBAB KURCZAK", "Biuro")
    assert {_jeden(i)["nazwa_faktury"] for i in ("u1", "u2")} == {"Kebab z kurczaka / Chicken kebab"}


def test_wlasny_symbol_odlacza_rodzaj(rodzaje):
    n.zapisz("u2", "Kebab extra", "KEBAB EXTRA", "Biuro")
    assert _jeden("u1")["symbol"] == "KEBAB KURCZAK" and (_jeden("u2")["symbol"], _jeden("u2")["nazwa_faktury"]) == ("KEBAB EXTRA", "Kebab extra")
    n.zapisz("u2", "", "", "Biuro")                                 # puste = z powrotem nazwa według mięsa
    assert _jeden("u2")["symbol"] == "KEBAB KURCZAK" and not _jeden("u2")["wlasna"]


def test_nieznane_mieso_dostaje_nazwe_z_kartoteki(rodzaje):
    n.zapisz("x1", "Kebab rybny", "KEBAB RYBA", "Biuro")
    assert n.dla_rodzajow(["x1"])["x1"] == {"nazwa": "Kebab rybny", "symbol": "KEBAB RYBA"}


def test_odmowy(rodzaje):
    _odmowa(lambda: n.zapisz("u1", "x" * 51, "KEBAB KURCZAK", ""), 400)
    _odmowa(lambda: n.zapisz("u1", "Kebab", "S" * 21, ""), 400)
    _odmowa(lambda: n.zapisz("u1", "Kebab", "", ""), 400)
    _odmowa(lambda: n.zapisz("nie", "Kebab", "K", ""), 404)
    towary_service.zapisz({"nazwa": "Jogurt", "jednostka": "szt", "symbol": "JOGURT"})
    _odmowa(lambda: n.zapisz("u1", "Kebab", "jogurt", ""))          # ten symbol w Subiekcie to już inny towar
    n.zapisz("u2", "Kebab extra", "KEBAB EXTRA", "")
    assert "Kebab extra" in _odmowa(lambda: n.zapisz("u1", "Inna", "KEBAB EXTRA", ""))


def test_faktura_bierze_nazwe_z_kartoteki(kurs):  # noqa: F811
    l = svc.propozycja(kurs, "o1", 300)["lines"][0]
    n.zapisz(l["product_type_id"], "Kebab testowy", "KEBAB TEST", "Biuro")
    l = svc.propozycja(kurs, "o1", 300)["lines"][0]
    assert (l["invoice_name"], l["symbol"]) == ("Kebab testowy", "KEBAB TEST")
