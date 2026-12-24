"""Wydruk WZ: zbiorczo albo wszystkie pozycje, własne nazwy, jogurt z ręki (24.12.2026)."""
import json

import pytest
from fastapi import HTTPException

from app.db import execute, query_one
from app.services.split_documents_service import _zachowaj_wpisane, wystaw_wz_klienta, wystaw_wz_wewnetrzny
from app.services.wz_pozycje_dodatkowe import dopisz_pozycje
from app.services.wz_service import get_wz, update_wz_prices
from app.services.wz_wydruk import ustaw_wydruk
from tests.conftest_split import _przygotuj_z_podzialem


def _wzk():
    _przygotuj_z_podzialem(cel_kg=300.0)
    wystaw_wz_wewnetrzny("o1")
    return wystaw_wz_klienta("o1")["id"]


def _suma(l):
    return (sum(d["qty"] for d in l["szczegoly"]), sum(d["total_kg"] for d in l["szczegoly"]))


def test_pozycja_zbiorcza_niesie_rozbicie_na_wagi(db):
    for l in get_wz(_wzk())["lines"]:
        assert _suma(l) == (l["qty"], l["total_kg"])
        assert all(d["kg_per_unit"] > 0 for d in l["szczegoly"])


def test_starsza_wz_dostaje_rozbicie_z_zamowienia_tylko_gdy_sie_zgadza(db):
    wid = _wzk()
    linie = [{k: v for k, v in l.items() if k != "szczegoly"} for l in get_wz(wid)["lines"]]
    execute("UPDATE wz_documents SET lines=%s::jsonb WHERE id=%s", (json.dumps(linie), wid))
    assert all(_suma(l) == (l["qty"], l["total_kg"]) for l in get_wz(wid)["lines"])
    linie[0]["qty"] += 1
    execute("UPDATE wz_documents SET lines=%s::jsonb WHERE id=%s", (json.dumps(linie), wid))
    assert "szczegoly" not in get_wz(wid)["lines"][0]


def test_wybor_i_nazwy_osobno_dla_obu_wersji_bez_zmiany_pozycji(db):
    wid = _wzk()
    przed = get_wz(wid)["lines"]
    ustaw_wydruk(wid, "zbiorczo", [{"klucz": "A", "nazwa": "  Kebab   świąteczny "}, {"klucz": "B", "nazwa": ""}])
    doc = ustaw_wydruk(wid, "wszystkie", [{"klucz": "KEBAB MIX", "nazwa": "Kebab mix"}])
    assert doc["wydruk"] == {"tryb": "wszystkie", "nazwy": [
        {"tryb": "zbiorczo", "klucz": "A", "nazwa": "Kebab świąteczny"},
        {"tryb": "wszystkie", "klucz": "KEBAB MIX", "nazwa": "Kebab mix"}]}
    assert doc["lines"] == przed


def test_odmowy(db):
    wid = _wzk()
    for zle in (lambda: ustaw_wydruk(wid, "inny", []), lambda: ustaw_wydruk(wid, "zbiorczo", "x"),
                lambda: ustaw_wydruk(wid, "zbiorczo", [{"klucz": "A", "nazwa": "x" * 121}])):
        with pytest.raises(HTTPException) as e:
            zle()
        assert e.value.status_code == 400
    execute("UPDATE wz_documents SET status='anulowany' WHERE id=%s", (wid,))
    with pytest.raises(HTTPException) as e:
        ustaw_wydruk(wid, "zbiorczo", [])
    assert e.value.status_code == 409


def test_jogurt_i_ceny_przezywaja_przeliczenie_po_skanie(db):
    wid = _wzk()
    update_wz_prices(wid, [{"index": 0, "price": 10}])
    dopisz_pozycje(wid, {"rodzaj": "reczna", "lineId": "j1", "name": "Jogurt naturalny", "qty": 20, "unit": "szt", "price": 5})
    stare = query_one("SELECT lines FROM wz_documents WHERE id=%s", (wid,))["lines"]
    nowe = [{**{k: v for k, v in l.items() if k not in ("price", "value")}, "price": None, "value": None}
            for l in stare if not l.get("line_id")]
    linie, razem = _zachowaj_wpisane(stare, nowe)
    assert [l["name"] for l in linie][-1] == "Jogurt naturalny"
    assert linie[0]["value"] == round(linie[0]["total_kg"] * 10, 2)
    assert razem == round(sum(float(l["value"] or 0) for l in linie), 2)
