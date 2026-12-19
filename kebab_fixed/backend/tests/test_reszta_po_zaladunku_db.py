"""Reszta po niepełnym załadunku (część D, 19.12.2026).

Potwierdzony niepełny kurs: pozycje zamówienia maleją do tego, co pojechało,
a reszta (spakowane palety, które nie pojechały + niewyprodukowane sztuki)
przechodzi do szkicu następnej dostawy bez daty. Biuro ustawia datę i potwierdza.
Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
import pytest

from app.db import execute, query_all, query_one
from app.services import loading_service as loading
from app.services import pallets_service
from tests.partial_loading_helpers import finalize_loading
from tests.test_finalize_loading_db import _firma, _klient, _paleta, _pojazd, _receptura, _wyrob, _zamowienie

pytestmark = pytest.mark.usefixtures("db")

POMINIETA = "WZ była wystawiona na całość, a pojechała część — popraw WZ i podziel zamówienie w biurze"


def _seed(qty=23, na_aucie=10, w_mrozni=8):
    """Zamówienie 23 × 30 kg: P1 (10) na aucie v1, P2 (8, karton 001200) w mroźni, 5 nierozpisane."""
    _firma(); _pojazd(); _klient(); _receptura()
    _zamowienie(qty=qty)
    _wyrob(qty=qty)
    _paleta()
    execute("INSERT INTO order_pallet_items(id,pallet_id,order_line_id,qty) VALUES ('i1','p1','o1-l1',%s)", (na_aucie,))
    if w_mrozni:
        _paleta(pid="p2", nr=2, status="cold_storage")
        execute("UPDATE order_pallets SET carton_no=1200 WHERE id='p2'")
        execute("INSERT INTO order_pallet_items(id,pallet_id,order_line_id,qty) VALUES ('i2','p2','o1-l1',%s)", (w_mrozni,))


def _szkice():
    return query_all("SELECT * FROM client_orders WHERE status='draft' ORDER BY created_at")


def _qty(order_id):
    return sorted(int(r["qty"]) for r in query_all("SELECT qty FROM client_order_lines WHERE order_id=%s", (order_id,)))


def test_niepelny_zaladunek_robi_szkic_reszty():
    _seed()
    out = finalize_loading("v1", ["o1"], request_id="r1")
    szkice = _szkice()
    assert len(szkice) == 1
    s = szkice[0]
    assert s["delivery_date"] is None and s["client_id"] == "c1"
    assert s["notes"].startswith("Reszta z YALCIN/Z/4/09/26 (kurs KR 12345, ")
    assert _qty(s["id"]) == [13]
    p2 = query_one("SELECT order_id, carton_no, status FROM order_pallets WHERE id='p2'")
    assert (p2["order_id"], p2["carton_no"], p2["status"]) == (s["id"], 1200, "cold_storage")
    assert pallets_service.lookup("PAL|o1|2")["id"] == "p2"
    zr = query_one("SELECT status, notes FROM client_orders WHERE id='o1'")
    assert zr["status"] == "confirmed"
    assert f"Reszta przeszła do {s['order_no']}" in (zr["notes"] or "")
    assert _qty("o1") == [10]
    r = out["orders"][0]
    assert r["reszta"] == {"orderId": s["id"], "orderNo": s["order_no"]} and r["resztaPominieta"] is None


def test_reszta_zawiera_niewyprodukowane_sztuki():
    _seed(qty=30, na_aucie=20, w_mrozni=0)
    finalize_loading("v1", ["o1"])
    s = _szkice()[0]
    assert _qty(s["id"]) == [10]
    assert query_all("SELECT id FROM order_pallets WHERE order_id=%s", (s["id"],)) == []


def test_po_wystawieniu_dokumentow_zrodlo_sie_zamyka():
    _seed()
    kurs = finalize_loading("v1", ["o1"])["loading_id"]
    loading.wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 300, "hdi_fv": True}], {})
    assert query_one("SELECT status FROM client_orders WHERE id='o1'")["status"] == "done"


def test_pelny_zaladunek_bez_reszty():
    _seed(qty=10, na_aucie=10, w_mrozni=0)
    out = loading.finalize_loading("v1", ["o1"])
    assert _szkice() == [] and out["orders"][0]["reszta"] is None


def test_wz_wczesniej_bez_reszty_z_komunikatem():
    _seed()
    execute("INSERT INTO wz_documents (id, number, seq, year_month, valued, status, currency, pallets_h1, "
            " pallets_other, source_type, source_id, lines, created_at) "
            "VALUES ('wz1','WZ/1/12/26',1,'2026-12',false,'wystawiony','EUR',0,0,'order','o1','[]'::jsonb,now())")
    out = finalize_loading("v1", ["o1"])
    assert _szkice() == []
    assert out["orders"][0]["reszta"] is None and out["orders"][0]["resztaPominieta"] == POMINIETA
    assert _qty("o1") == [23]


def test_palety_na_innym_aucie_zostaja():
    _seed()
    _pojazd(vid="v2", plate="KR 2")
    execute("UPDATE order_pallets SET status='loaded', loaded_vehicle_id='v2', loaded_at=now() WHERE id='p2'")
    finalize_loading("v1", ["o1"])
    s = _szkice()[0]
    assert _qty(s["id"]) == [5]
    assert query_one("SELECT order_id FROM order_pallets WHERE id='p2'")["order_id"] == "o1"
    assert _qty("o1") == [18]


def test_ponowienie_kursu_jedna_reszta():
    _seed()
    a = finalize_loading("v1", ["o1"], request_id="raz")
    b = loading.finalize_loading("v1", ["o1"], request_id="raz")
    assert len(_szkice()) == 1 and a["orders"][0]["reszta"] == b["orders"][0]["reszta"]


def test_karton_magazynowy_niezaladowany_wraca_na_magazyn():
    _seed()
    execute("INSERT INTO stock_cartons (id, carton_no, recipe_id, kg_per_unit, target_qty, packed_qty, status, "
            " linked_order_id) VALUES ('sc1','001300','r1',30,3,3,'closed','o1')")
    finalize_loading("v1", ["o1"])
    assert query_one("SELECT linked_order_id FROM stock_cartons WHERE id='sc1'")["linked_order_id"] is None


def _ostemplowane(order_no):
    return int(query_one("SELECT COALESCE(SUM(qty_available),0) AS n FROM finished_goods WHERE client_order_no=%s",
                         (order_no,))["n"])


def test_reszta_nie_zabiera_stempli_wydanego_towaru():
    """Wyrób 18 szt. ostemplowany zamówieniem (10 pojechało, 8 na P2), 5 niewyprodukowanych.
    Do szkicu przechodzi stempel tylko 8 szt. z P2 — 10 wydanych (WZ jeszcze ich nie zdjęła)
    zostaje przy źródle, inaczej pokrycie źródła pokazałoby brak."""
    _seed()
    execute("UPDATE finished_goods SET qty=18, qty_available=18, total_kg=540, client_order_no='YALCIN/Z/4/09/26'")
    finalize_loading("v1", ["o1"])
    s = _szkice()[0]
    assert _ostemplowane("YALCIN/Z/4/09/26") == 10
    assert _ostemplowane(s["order_no"]) == 8


def test_reszta_nie_zabiera_partii_ktora_pojechala():
    """Dwie partie ze stemplem: fa 10 (najstarsza — pojechała), fb 8 (na P2). Do szkicu
    idzie stempel 8 szt. (P2) z fb; fa zostaje przy źródle pod WZ z kursu."""
    _seed()
    execute("UPDATE finished_goods SET qty=10, qty_available=10, total_kg=300, client_order_no='YALCIN/Z/4/09/26', "
            "produced_date='2026-09-01' WHERE id='f1'")
    _wyrob(gid="fb", qty=8)
    execute("UPDATE finished_goods SET client_order_no='YALCIN/Z/4/09/26', produced_date='2026-09-05' WHERE id='fb'")
    finalize_loading("v1", ["o1"])
    s = _szkice()[0]
    assert query_one("SELECT client_order_no FROM finished_goods WHERE id='f1'")["client_order_no"] == "YALCIN/Z/4/09/26"
    assert _ostemplowane(s["order_no"]) == 8


def test_blad_reszty_nie_blokuje_kursu(monkeypatch):
    from fastapi import HTTPException
    from app.services import dostawy_service

    def zle(*a, **k):
        raise HTTPException(409, "coś nie tak")
    monkeypatch.setattr(dostawy_service, "podziel_na_dostawy_cx", zle)
    _seed()
    out = finalize_loading("v1", ["o1"])
    assert out["ok"] is True and out["orders"][0]["reszta"] is None
    assert out["orders"][0]["resztaPominieta"].startswith("Reszty nie udało się wydzielić automatycznie")
    assert query_one("SELECT status FROM order_pallets WHERE id='p1'")["status"] == "shipped"
    assert query_one("SELECT order_id FROM order_pallets WHERE id='p2'")["order_id"] == "o1"
    assert _szkice() == []


def test_pominieta_reszta_widoczna_w_biurze():
    _seed()
    execute("INSERT INTO wz_documents (id, number, seq, year_month, valued, status, currency, pallets_h1, "
            " pallets_other, source_type, source_id, lines, created_at) "
            "VALUES ('wz1','WZ/1/12/26',1,'2026-12',false,'wystawiony','EUR',0,0,'order','o1','[]'::jsonb,now())")
    finalize_loading("v1", ["o1"])
    assert POMINIETA in query_one("SELECT notes FROM client_orders WHERE id='o1'")["notes"]
