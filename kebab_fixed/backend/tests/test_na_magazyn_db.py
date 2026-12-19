"""„Odłóż na magazyn” i karton z magazynu z inną tuleją (część D, 19.12.2026).
Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services.dostawy_service import odloz_na_magazyn, propozycje_z_magazynu, przypisz_z_magazynu
from app.services.orders_service import create_order, delete_order
from app.services.pallet_transfer_service import list_orphans
from tests.test_pallet_transfer_db import _dto, _palety, _poz, _slownik, _z_paletami

pytestmark = pytest.mark.usefixtures("db")


def _linie(order_id):
    return [(r["packaging_id"], int(r["qty"])) for r in query_all(
        "SELECT packaging_id, qty FROM client_order_lines WHERE order_id=%s ORDER BY position", (order_id,))]


def _poz_t(kg, qty, tuleja, nazwa):
    return {**_poz(kg, qty), "packaging_id": tuleja, "packaging_name": nazwa}


def test_na_magazyn_trzyma_karton_i_mroznie():
    _slownik()
    o = _z_paletami([_poz(30, 20)], [[(0, 10)], [(0, 10)]])
    p = _palety(o["id"])
    execute("INSERT INTO cold_storage_positions (slot, pallet_id, revision) VALUES ('C4',%s,'r')", (p[1]["id"],))
    out = odloz_na_magazyn(o["id"], [p[1]["id"]], "dorob", "biuro")
    assert out == {"ok": True, "parked": 1}
    sieroty = list_orphans()
    assert [(s["cartonNo"], s["palletNo"]) for s in sieroty] == [(p[1]["carton_no"], p[1]["pallet_no"])]
    assert query_one("SELECT orphan_id FROM cold_storage_positions WHERE slot='C4'")["orphan_id"] == p[1]["id"]


def test_na_magazyn_zmniejsz_i_dorob():
    _slownik()
    o = _z_paletami([_poz(30, 20)], [[(0, 10)], [(0, 10)]])
    p = _palety(o["id"])
    odloz_na_magazyn(o["id"], [p[0]["id"]], "dorob", "biuro")
    assert _linie(o["id"]) == [("m65", 20)]
    odloz_na_magazyn(o["id"], [p[1]["id"]], "zmniejsz", "biuro")
    assert _linie(o["id"]) == [("m65", 10)]


def test_na_magazyn_wymaga_wyboru():
    _slownik()
    o = _z_paletami([_poz(30, 20)], [[(0, 10)], [(0, 10)]])
    with pytest.raises(HTTPException) as e:
        odloz_na_magazyn(o["id"], [_palety(o["id"])[0]["id"]], "", "biuro")
    assert e.value.status_code == 400


def test_odlozona_dolacza_do_nastepnego_zamowienia():
    _slownik()
    o = _z_paletami([_poz(30, 20)], [[(0, 10)], [(0, 10)]])
    p = _palety(o["id"])
    odloz_na_magazyn(o["id"], [p[1]["id"]], "zmniejsz", "biuro")
    nowe = create_order(_dto([_poz(30, 10)]))
    q = query_one("SELECT order_id, carton_no FROM order_pallets WHERE id=%s", (p[1]["id"],))
    assert (q["order_id"], q["carton_no"]) == (nowe["id"], p[1]["carton_no"])


def _sierota_60():
    """Karton 10 szt. METAL 60CM czeka na magazynie (zamówienie usunięte)."""
    _slownik()
    a = _z_paletami([_poz_t(30, 10, "m60", "METAL 60CM")], [[(0, 10)]])
    karton = _palety(a["id"])[0]
    delete_order(a["id"])
    return karton


def test_propozycja_tylko_przy_innej_tulei():
    karton = _sierota_60()
    b = create_order(_dto([_poz_t(30, 4, "m55", "METAL 55CM")]))
    c = create_order(_dto([_poz_t(25, 4, "m55", "METAL 55CM")]))
    prop = propozycje_z_magazynu(b["id"])
    assert len(prop) == 1
    assert prop[0]["orphanId"] == karton["id"] and prop[0]["cartonNo"] == karton["carton_no"]
    assert prop[0]["items"][0]["packagingName"] == "METAL 60CM" and prop[0]["linePackaging"] == "METAL 55CM"
    assert propozycje_z_magazynu(c["id"]) == []


def test_przypisz_zmienia_tuleje_gdy_karton_pokrywa_pozycje():
    karton = _sierota_60()
    b = create_order(_dto([_poz_t(30, 4, "m55", "METAL 55CM")]))
    line = query_one("SELECT id FROM client_order_lines WHERE order_id=%s", (b["id"],))["id"]
    out = przypisz_z_magazynu(b["id"], karton["id"], line, "biuro")
    assert out["ok"] is True and out["cartonNo"] == karton["carton_no"]
    assert _linie(b["id"]) == [("m60", 10)]
    assert query_one("SELECT order_id FROM order_pallets WHERE id=%s", (karton["id"],))["order_id"] == b["id"]
    assert list_orphans() == []


def test_przypisz_rozdziela_gdy_pozycja_wieksza():
    karton = _sierota_60()
    b = create_order(_dto([_poz_t(30, 20, "m55", "METAL 55CM")]))
    line = query_one("SELECT id FROM client_order_lines WHERE order_id=%s", (b["id"],))["id"]
    przypisz_z_magazynu(b["id"], karton["id"], line, "biuro")
    assert _linie(b["id"]) == [("m55", 10), ("m60", 10)]
    item = query_one("SELECT l.packaging_id, i.qty FROM order_pallet_items i JOIN client_order_lines l "
                     "ON l.id=i.order_line_id WHERE i.pallet_id=%s", (karton["id"],))
    assert (item["packaging_id"], item["qty"]) == ("m60", 10)
