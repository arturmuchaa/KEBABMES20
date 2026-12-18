"""Karton trzyma numer przy przenoszeniu (zgłoszenie właściciela 18.12.2026).

„Karton już spakowany i zważony dostaje nowy numer, a nie powinien — gubi się
w mroźni, trzeba zmieniać kartki." Przeniesienie CAŁEJ zawartości kartonu
przenosi ten sam karton; część sztuk dostaje nowy karton, źródło trzyma numer.
Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import biuro_zamowienia_service as biuro
from app.services import pallets_service
from tests.test_biuro_zamowienia_db import _dwa_zamowienia, _paleta


def _caly(dst_line="o2-l1", zrodlo="zmniejsz"):
    return biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": dst_line}],
                                 zrodlo, "biuro-test")


# ── Cały karton ───────────────────────────────────────────────────────────

def test_caly_karton_trzyma_numer_mroznie_i_wazenie(db):
    _dwa_zamowienia(cel_qty=10)
    execute("INSERT INTO cold_storage_positions (slot, pallet_id, revision) VALUES ('A1','p1','r1')")
    w = _caly()
    p = query_one("SELECT order_id, carton_no, status, cold_storage_at FROM order_pallets WHERE id='p1'")
    assert (p["order_id"], p["carton_no"], p["status"]) == ("o2", 931, "cold_storage")
    assert p["cold_storage_at"] is not None
    assert query_one("SELECT count(*) AS n FROM order_pallets")["n"] == 1          # żadnego nowego kartonu
    assert query_one("SELECT order_line_id, qty FROM order_pallet_items WHERE pallet_id='p1'") == \
        {"order_line_id": "o2-l1", "qty": 10}
    waz = query_one("SELECT invalid_at, order_no FROM cold_storage_weighings WHERE id='w1'")
    assert waz == {"invalid_at": None, "order_no": "KEVN-GMBH/Z/1/11/26"}
    assert query_one("SELECT pallet_id FROM cold_storage_positions WHERE slot='A1'")["pallet_id"] == "p1"
    assert w["wholeCarton"] is True and w["cartonNo"] == w["sourceCartonNo"] == "000931"
    assert w["sourceWithdrawnFromColdStorage"] is False and w["labelClientChanged"] is True
    assert (w["targetOrderId"], w["palletId"]) == ("o2", "p1")


def test_caly_karton_stara_kartka_skanuje_sie_pod_nowym_adresem(db):
    _dwa_zamowienia(cel_qty=11)
    _paleta(pid="p9", oid="o2", nr=1, qty=1, line="o2-l1", carton=990)   # nr 1 w celu zajęty
    w = _caly()
    assert w["palletNo"] == 2
    assert pallets_service.resolve_code("PAL|o1|1") == ("o2", 2)
    assert query_one("SELECT carton_no FROM order_pallets WHERE id='p1'")["carton_no"] == 931


def test_caly_karton_ze_sztukami_qr_przechodzi(db):
    _dwa_zamowienia(cel_qty=10)
    execute("INSERT INTO finished_units (id, qr_code, order_id, weight_kg, status, pallet_id) "
            "VALUES ('u1','UNIT|1','o1',30,'packed','p1')")
    _caly(zrodlo="dorob")
    assert query_one("SELECT order_id FROM finished_units WHERE id='u1'")["order_id"] == "o2"


def test_czesc_sztuk_qr_dalej_odmawia(db):
    _dwa_zamowienia()
    execute("INSERT INTO finished_units (id, qr_code, order_id, weight_kg, status, pallet_id) "
            "VALUES ('u1','UNIT|1','o1',30,'packed','p1')")
    with pytest.raises(HTTPException) as e:
        biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 3, "target_line_id": "o2-l1"}],
                              "dorob", "biuro-test")
    assert "QR" in str(e.value.detail)


def test_czesc_sztuk_zrodlo_trzyma_numer_nowy_karton_dla_czesci(db):
    _dwa_zamowienia()
    w = biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 3, "target_line_id": "o2-l1"}],
                              "dorob", "biuro-test")
    assert w["wholeCarton"] is False and w["sourceCartonNo"] == "000931" and w["cartonNo"] != "000931"
    assert query_one("SELECT carton_no, order_id FROM order_pallets WHERE id='p1'") == \
        {"carton_no": 931, "order_id": "o1"}
    assert query_one("SELECT notes FROM order_pallets WHERE order_id='o2'")["notes"].startswith("z kartonu 000931 (")


def _druga_pozycja():
    for oid, qty in (("o1", 4), ("o2", 4)):
        execute("INSERT INTO client_order_lines (id, order_id, recipe_id, product_type_id, qty, kg_per_unit, "
                " total_kg, packaging_id, packaging_name, position) "
                "VALUES (%s,%s,'r1','pt1',%s,15,%s,'pk65','METAL 65CM',1)", (f"{oid}-l2", oid, qty, qty * 15))
    execute("INSERT INTO order_pallet_items (id, pallet_id, order_line_id, qty) VALUES ('p1-i2','p1','o1-l2',4)")


def test_karton_z_dwiema_pozycjami_jedna_cala_to_czesc(db):
    _dwa_zamowienia(cel_qty=10); _druga_pozycja()
    w = biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"}],
                              "dorob", "biuro-test")
    assert w["wholeCarton"] is False
    assert query_one("SELECT order_id FROM order_pallets WHERE id='p1'")["order_id"] == "o1"
    assert query_all("SELECT order_line_id, qty FROM order_pallet_items WHERE pallet_id='p1'") == \
        [{"order_line_id": "o1-l2", "qty": 4}]


def test_karton_z_dwiema_pozycjami_obie_pelne_to_caly(db):
    _dwa_zamowienia(cel_qty=10); _druga_pozycja()
    w = biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"},
                                           {"line_id": "o1-l2", "qty": 4, "target_line_id": "o2-l2"}],
                              "dorob", "biuro-test")
    assert w["wholeCarton"] is True
    assert query_one("SELECT order_id FROM order_pallets WHERE id='p1'")["order_id"] == "o2"
    assert {r["order_line_id"] for r in query_all(
        "SELECT order_line_id FROM order_pallet_items WHERE pallet_id='p1'")} == {"o2-l1", "o2-l2"}


def test_zrodlo_nigdy_nie_zostaje_puste(db):
    _dwa_zamowienia(cel_qty=10)
    _caly(zrodlo="dorob")
    assert query_all("SELECT p.id FROM order_pallets p WHERE NOT EXISTS "
                     "(SELECT 1 FROM order_pallet_items i WHERE i.pallet_id=p.id AND i.qty>0)") == []


def test_cele_przeniesienia_maja_klienta(db):
    _dwa_zamowienia()
    c = biuro.cele_przeniesienia("p1")
    assert c["clientId"] == "c1"
    assert next(o for o in c["orders"] if o["orderId"] == "o2")["clientId"] == "c2"


# ── Inna tuleja: wyraźne pytanie (właściciel 18.12) ───────────────────────

def test_tuleja_tak_karton_pokrywa_czesc_pozycji_rozdziela(db):
    _dwa_zamowienia(cel_qty=25, cel_tuleja=("pk60", "METAL 60CM"))   # karton 10 szt. METAL 65CM
    biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1",
                                        "change_packaging": True}], "dorob", "biuro-test")
    linie = {(r["packaging_name"], int(r["qty"])) for r in query_all(
        "SELECT packaging_name, qty FROM client_order_lines WHERE order_id='o2'")}
    assert linie == {("METAL 60CM", 15), ("METAL 65CM", 10)}
    assert query_one("SELECT l.packaging_name FROM order_pallet_items i JOIN client_order_lines l "
                     "ON l.id=i.order_line_id WHERE i.pallet_id='p1'")["packaging_name"] == "METAL 65CM"
    assert int(query_one("SELECT total_units FROM client_orders WHERE id='o2'")["total_units"]) == 25


def test_tuleja_tak_karton_pokrywa_cala_pozycje_zmienia_ja(db):
    _dwa_zamowienia(cel_qty=10, cel_tuleja=("pk60", "METAL 60CM"))
    biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1",
                                        "change_packaging": True}], "dorob", "biuro-test")
    assert [(r["id"], r["packaging_name"]) for r in query_all(
        "SELECT id, packaging_name FROM client_order_lines WHERE order_id='o2'")] == [("o2-l1", "METAL 65CM")]


def test_tuleja_bez_odpowiedzi_odmawia_bez_zmian(db):
    _dwa_zamowienia(cel_qty=10, cel_tuleja=("pk60", "METAL 60CM"))
    with pytest.raises(HTTPException) as e:
        biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"}],
                              "dorob", "biuro-test")
    assert "Tuleje się różnią" in str(e.value.detail)
    assert query_one("SELECT order_id, status FROM order_pallets WHERE id='p1'") == \
        {"order_id": "o1", "status": "cold_storage"}


def test_caly_karton_dwie_pozycje_tak_i_nowa_pozycja(db):
    """Review Focus 1: jedna pozycja do innej tulei z „Tak” (rozdział), druga dopisana — jeden karton."""
    _dwa_zamowienia(cel_qty=25, cel_tuleja=("pk60", "METAL 60CM")); _druga_pozycja()
    execute("DELETE FROM client_order_lines WHERE id='o2-l2'")
    w = biuro.przenies_sztuki("p1", "o2", [
        {"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1", "change_packaging": True},
        {"line_id": "o1-l2", "qty": 4, "target_line_id": ""}], "dorob", "biuro-test")
    assert w["wholeCarton"] is True and w["cartonNo"] == "000931"
    assert query_one("SELECT count(*) AS n FROM order_pallets")["n"] == 1
    w_kartonie = {(r["packaging_name"], float(r["kg_per_unit"]), int(r["qty"])) for r in query_all(
        "SELECT l.packaging_name, l.kg_per_unit, i.qty FROM order_pallet_items i "
        "JOIN client_order_lines l ON l.id=i.order_line_id WHERE i.pallet_id='p1' AND l.order_id='o2'")}
    assert w_kartonie == {("METAL 65CM", 30.0, 10), ("METAL 65CM", 15.0, 4)}
    assert int(query_one("SELECT qty FROM client_order_lines WHERE id='o2-l1'")["qty"]) == 15


# ── Poprawki po przeglądzie końcowym ──────────────────────────────────────

def test_caly_karton_do_innego_klienta_wazenie_i_sztuki_qr_maja_nowego_klienta(db):
    _dwa_zamowienia(cel_qty=10)
    execute("UPDATE client_orders SET client_name='KEVN GMBH' WHERE id='o2'")
    execute("INSERT INTO finished_units (id, qr_code, order_id, client_name, weight_kg, status, pallet_id) "
            "VALUES ('u1','UNIT|1','o1','YBM Gastro GmbH',30,'packed','p1')")
    _caly(zrodlo="dorob")
    assert query_one("SELECT client_name FROM cold_storage_weighings WHERE id='w1'")["client_name"] == "KEVN GMBH"
    assert query_one("SELECT client_name FROM finished_units WHERE id='u1'")["client_name"] == "KEVN GMBH"


def test_tuleja_rozdzial_zachowuje_pozycje_uslugowa(db):
    _dwa_zamowienia(cel_qty=25, cel_tuleja=("pk60", "METAL 60CM"))
    execute("UPDATE client_order_lines SET usluga=true WHERE id='o2-l1'")
    biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1",
                                        "change_packaging": True}], "dorob", "biuro-test")
    assert {r["packaging_name"]: r["usluga"] for r in query_all(
        "SELECT packaging_name, usluga FROM client_order_lines WHERE order_id='o2'")} == \
        {"METAL 60CM": True, "METAL 65CM": True}


def test_przeniesienie_odmawia_gdy_zamowienie_ma_podzial_wz_faktura(db):
    _dwa_zamowienia(cel_qty=25, cel_tuleja=("pk60", "METAL 60CM"))
    execute("UPDATE client_order_lines SET qty_invoice=20 WHERE id='o2-l1'")
    with pytest.raises(HTTPException) as e:
        biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1",
                                            "change_packaging": True}], "dorob", "biuro-test")
    assert e.value.status_code == 409 and "podział WZ/faktura" in str(e.value.detail)
    assert query_one("SELECT order_id FROM order_pallets WHERE id='p1'")["order_id"] == "o1"
