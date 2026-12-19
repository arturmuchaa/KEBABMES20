"""Podział zamówienia na dostawy (część D, 19.12.2026): całe palety albo sztuki,
do nowego zamówienia z datą. Karton trzyma numer, mroźnię i ważenie.
Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import pallets_service
from app.services.dostawy_service import podziel_zamowienie
from tests.test_pallet_transfer_db import _kartka, _palety, _poz, _slownik, _z_paletami

pytestmark = pytest.mark.usefixtures("db")


def _linie(order_id):
    return [(float(r["kg_per_unit"]), int(r["qty"]), r["packaging_id"]) for r in query_all(
        "SELECT kg_per_unit, qty, packaging_id FROM client_order_lines WHERE order_id=%s ORDER BY position", (order_id,))]


def _zam():
    """Pozycja 30 kg × 25 (P1 10 szt., P2 10 szt., 5 nierozpisane) + 15 kg × 12 (P3)."""
    _slownik()
    o = _z_paletami([_poz(30, 25), _poz(15, 12)], [[(0, 10)], [(0, 10)], [(1, 12)]])
    execute("UPDATE client_orders SET status='confirmed' WHERE id=%s", (o["id"],))
    return o


def test_podzial_paletami_trzyma_karton_mroznie_wazenie():
    o = _zam()
    p = _palety(o["id"])
    pallets_service.scan(_kartka(o["id"], 2), "cold_storage")
    execute("INSERT INTO cold_storage_positions (slot, pallet_id, revision) VALUES ('C4',%s,'r')", (p[1]["id"],))
    execute("INSERT INTO cold_storage_weighings (id, container_kind, container_id, gross_kg, net_kg, ok) "
            "VALUES ('wp2','order',%s,320,300,true)", (p[1]["id"],))
    out = podziel_zamowienie(o["id"], [p[1]["id"]], {}, "2026-12-22", "biuro")
    nowe = out["targetOrderId"]
    q = query_one("SELECT order_id, carton_no, status FROM order_pallets WHERE id=%s", (p[1]["id"],))
    assert (q["order_id"], q["carton_no"], q["status"]) == (nowe, p[1]["carton_no"], "cold_storage")
    assert query_one("SELECT slot FROM cold_storage_positions WHERE pallet_id=%s", (p[1]["id"],))["slot"] == "C4"
    assert query_one("SELECT invalid_at FROM cold_storage_weighings WHERE id='wp2'")["invalid_at"] is None
    assert pallets_service.lookup(_kartka(o["id"], 2))["id"] == p[1]["id"]
    z = query_one("SELECT status, delivery_date FROM client_orders WHERE id=%s", (nowe,))
    assert z["status"] == "confirmed" and str(z["delivery_date"]) == "2026-12-22"
    assert _linie(o["id"]) == [(30.0, 15, "m65"), (15.0, 12, "m65")]
    assert _linie(nowe) == [(30.0, 10, "m65")]


def test_podzial_sztukami_bez_palet():
    o = _zam()
    l30 = o["lines"][0]["id"]
    out = podziel_zamowienie(o["id"], [], {l30: 5}, "2026-12-22", "biuro")
    assert _linie(out["targetOrderId"]) == [(30.0, 5, "m65")]
    assert _linie(o["id"]) == [(30.0, 20, "m65"), (15.0, 12, "m65")]
    assert out["units"] == 5


def test_podzial_sztukami_nie_zabiera_sztuk_z_palet():
    o = _zam()
    with pytest.raises(HTTPException) as e:
        podziel_zamowienie(o["id"], [], {o["lines"][0]["id"]: 6}, "2026-12-22", "biuro")
    assert e.value.status_code == 409 and "nierozpisanych" in str(e.value.detail)


def test_podzial_kopiuje_usluge():
    o = _zam()
    execute("UPDATE client_order_lines SET usluga=true WHERE id=%s", (o["lines"][1]["id"],))
    p = _palety(o["id"])
    out = podziel_zamowienie(o["id"], [p[2]["id"]], {}, "2026-12-22", "biuro")
    assert query_one("SELECT usluga FROM client_order_lines WHERE order_id=%s", (out["targetOrderId"],))["usluga"] is True


def test_podzial_calosci_odmowa():
    o = _zam()
    p = _palety(o["id"])
    with pytest.raises(HTTPException) as e:
        podziel_zamowienie(o["id"], [x["id"] for x in p], {o["lines"][0]["id"]: 5}, "2026-12-22", "biuro")
    assert e.value.status_code == 409
    assert e.value.detail == "To całe zamówienie — zmień datę wyjazdu zamiast dzielić"


def test_podzial_wymaga_daty():
    o = _zam()
    with pytest.raises(HTTPException) as e:
        podziel_zamowienie(o["id"], [_palety(o["id"])[0]["id"]], {}, "", "biuro")
    assert e.value.status_code == 400 and e.value.detail == "Podaj datę wyjazdu następnej dostawy"


def test_podzial_przepina_niedokonczony_plan():
    o = _zam()
    l30 = o["lines"][0]["id"]
    execute("INSERT INTO production_plans (id, plan_no, status) VALUES ('pl1','PL/1','in_progress')")
    execute("INSERT INTO production_plan_lines (id, plan_id, qty, kg_per_unit, client_order_id, client_order_no, "
            " client_order_line_id, qty_done) VALUES ('pll1','pl1',5,30,%s,%s,%s,0)", (o["id"], o["order_no"], l30))
    out = podziel_zamowienie(o["id"], [], {l30: 5}, "2026-12-22", "biuro")
    nowa = query_one("SELECT id FROM client_order_lines WHERE order_id=%s", (out["targetOrderId"],))["id"]
    pl = query_one("SELECT client_order_id, client_order_no, client_order_line_id FROM production_plan_lines WHERE id='pll1'")
    assert (pl["client_order_id"], pl["client_order_no"], pl["client_order_line_id"]) == (out["targetOrderId"], out["targetOrderNo"], nowa)
