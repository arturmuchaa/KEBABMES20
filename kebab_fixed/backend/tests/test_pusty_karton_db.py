"""Pusty karton: skan mówi, gdzie są sztuki; pusta paleta nie blokuje zakończenia załadunku.

Prod 4.12.2026 (ISSA Z/6/11/26, karton 001002): stara kartka wskazywała karton
opróżniony przez „Przenieś sztuki". Magazyn go zeskanował, kiosk ukrył pustą
paletę (poprawka 30.11), a `finalize_loading` liczył ją w `expected_ids` —
409 „Zawartość auta zmieniła się" przy każdej próbie. Kiosk 1.0.30 pokazuje
treść odmowy tylko dla kodu ERROR, więc odmowa idzie z tym kodem.
Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_one
from app.services import loading_service, pallets_service
from app.services import vehicle_loading_service as vehicles
from tests.test_finalize_loading_db import _firma, _klient, _pojazd, _przygotuj, _receptura, _zamowienie


def _karton(pid, oid, nr, carton, status="cold_storage", notes="", qty=0, vid=None):
    execute("INSERT INTO order_pallets (id, order_id, pallet_no, carton_no, status, notes, loaded_vehicle_id, "
            " cold_storage_at, loaded_at) VALUES (%s,%s,%s,%s,%s,%s,%s,now(),%s)",
            (pid, oid, nr, carton, status, notes, vid, "now()" if vid else None))
    if qty:
        execute("INSERT INTO order_pallet_items (id, pallet_id, order_line_id, qty) VALUES (%s,%s,%s,%s)",
                (f"{pid}-i", pid, f"{oid}-l1", qty))


def _sidlo():
    _firma(); _pojazd(); _klient(); _receptura()
    _zamowienie(oid="o1", order_no="SIDLO-MEPA/Z/1/12/26", qty=20)
    _zamowienie(oid="o2", order_no="SIDLO-MEPA/Z/2/12/26", qty=20)
    vehicles.add_order("v1", "o1")
    _karton("p1", "o1", 1, 1014)                                        # widmo: 0 szt.
    _karton("p2", "o2", 1, 1038, status="created", notes="z kartonu 001014 (SIDLO-MEPA/Z/1/12/26)", qty=20)


def test_skan_pustego_kartonu_wskazuje_karton_z_towarem(db):
    _sidlo()
    with pytest.raises(HTTPException) as e:
        pallets_service.scan("PAL|o1|1", "loaded", "", "v1")
    d = e.value.detail
    assert e.value.status_code == 409 and d["code"] == "ERROR"
    assert d["message"] == ("Karton 001014 jest pusty — jego sztuki są w kartonie 001038 "
                            "(SIDLO-MEPA/Z/2/12/26). Zeskanuj właściwą kartkę albo wydrukuj nową.")
    assert len(d["message"]) <= 220
    assert query_one("SELECT status FROM order_pallets WHERE id='p1'")["status"] == "cold_storage"


def test_skan_pustego_kartonu_lancuch_przeniesien(db):
    _firma(); _pojazd(); _klient(); _receptura()
    for oid, nr in (("o1", "YALCIN/Z/7/11/26"), ("o2", "KEVN/Z/1/11/26"), ("o3", "YALCIN/Z/8/11/26")):
        _zamowienie(oid=oid, order_no=nr)
    vehicles.add_order("v1", "o1")
    _karton("a", "o1", 1, 995)
    _karton("b", "o2", 1, 1069, notes="z kartonu 000995 (YALCIN/Z/7/11/26)")
    _karton("c", "o3", 1, 1070, notes="z kartonu 001069 (KEVN/Z/1/11/26)", qty=8)
    with pytest.raises(HTTPException) as e:
        pallets_service.scan("PAL|o1|1", "loaded", "", "v1")
    assert "w kartonie 001070 (YALCIN/Z/8/11/26)" in e.value.detail["message"]


def test_skan_pustego_kartonu_bez_sladu(db):
    _firma(); _pojazd(); _klient(); _receptura(); _zamowienie(oid="o1", order_no="SIDLO-MEPA/Z/1/12/26")
    vehicles.add_order("v1", "o1")
    _karton("p1", "o1", 1, 1014)
    with pytest.raises(HTTPException) as e:
        pallets_service.scan("PAL|o1|1", "loaded", "", "v1")
    assert e.value.detail["message"] == "Karton 001014 jest pusty. Zeskanuj właściwą kartkę albo wydrukuj nową."


def test_skan_pustego_kartonu_do_mrozni_tez_odmawia(db):
    _sidlo()
    execute("UPDATE order_pallets SET status='created', cold_storage_at=NULL WHERE id='p1'")
    with pytest.raises(HTTPException) as e:
        pallets_service.scan("PAL|o1|1", "cold_storage")
    assert e.value.status_code == 409 and e.value.detail["code"] == "ERROR"
    assert "jest pusty" in e.value.detail["message"]


def test_cofniecie_skanu_pustej_palety_dziala(db):
    _sidlo()
    execute("UPDATE order_pallets SET status='loaded', loaded_vehicle_id='v1', loaded_at=now() WHERE id='p1'")
    pallets_service.scan("PAL|o1|1", "undo", "", "v1")
    assert query_one("SELECT loaded_vehicle_id FROM order_pallets WHERE id='p1'")["loaded_vehicle_id"] is None


def test_zakonczenie_zaladunku_ignoruje_pusta_palete_na_aucie(db):
    _przygotuj()                        # p1 loaded na v1, 10 szt. QR
    vehicles.add_order("v1", "o1")
    execute("INSERT INTO order_pallets (id,order_id,pallet_no,status,loaded_vehicle_id,carton_no) "
            "VALUES ('pusty','o1',2,'loaded','v1',1002)")
    w = loading_service.finalize_loading("v1", ["o1"], request_id="pusta-paleta", expected_ids=["p1"])
    assert w["ok"]
    assert query_one("SELECT status FROM order_pallets WHERE id='p1'")["status"] == "shipped"


def test_paleta_ze_sztukami_qr_nie_jest_pusta(db):
    """Paleta pakowana skanem sztuk QR (bez pozycji rozpisu) to nie widmo — skan przechodzi."""
    _przygotuj()                        # p1: 10 szt. QR, bez order_pallet_items
    vehicles.add_order("v1", "o1")
    execute("UPDATE order_pallets SET status='created', loaded_vehicle_id=NULL WHERE id='p1'")
    w = pallets_service.scan("PAL|o1|1", "loaded", "", "v1")
    assert w["result"] == "SUCCESS"


def test_lista_auta_pokazuje_palete_ze_sztukami_qr_a_nie_pusta(db):
    """Kiosk wysyła w expected_ids to, co widzi na liście auta — lista i zakończenie liczą tak samo."""
    _przygotuj()
    vehicles.add_order("v1", "o1")
    execute("INSERT INTO order_pallets (id,order_id,pallet_no,status,loaded_vehicle_id,carton_no) "
            "VALUES ('pusty','o1',2,'loaded','v1',1002)")
    ids = {p["id"] for p in vehicles.vehicle_state("v1")["orders"][0]["pallets"]}
    assert ids == {"p1"}
