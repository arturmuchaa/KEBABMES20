"""Mięso dla panelu masowania: palety, partie i to, co zdjęły wsady."""
import pytest

from app.db import execute
from app.services import masownia_service as svc
from app.utils.ids import cuid

pytestmark = pytest.mark.usefixtures("db")


def _partia(lot_no, material="Mięso z/s", kg_free=1000.0, kg_reserved=0.0):
    ms_id = cuid()
    execute(
        "INSERT INTO meat_stock (id, lot_no, material_name, kg_initial, kg_available, "
        "kg_reserved, production_date, expiry_date) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
        (ms_id, lot_no, material, kg_free + kg_reserved, kg_free + kg_reserved,
         kg_reserved, "2026-09-17", "2026-10-01"),
    )
    return ms_id


def _paleta(pallet_no, kg_net, lots):
    pid = cuid()
    execute(
        "INSERT INTO meat_pallets (id, pallet_no, target_kg, kg_net, containers, "
        "production_date, expiry_date) VALUES (%s,%s,%s,%s,%s,%s,%s)",
        (pid, pallet_no, kg_net, kg_net, 0, "2026-09-17", "2026-10-01"),
    )
    for i, (lot_no, kg) in enumerate(lots):
        execute(
            "INSERT INTO meat_pallet_lots (id, pallet_id, lot_no, kg, seq) VALUES (%s,%s,%s,%s,%s)",
            (cuid(), pid, lot_no, kg, i),
        )
    return pid


def test_zwraca_palety_i_partie():
    _partia("511")
    _paleta("PAL/17/09/26/1", 200, [("511", 200)])
    out = svc.list_meat()
    assert [p["pallet_no"] for p in out["pallets"]] == ["PAL/17/09/26/1"]
    assert [l["lot_no"] for l in out["lots"]] == ["511"]


def test_partia_kupiona_z_zewnatrz_tez_jest_na_liscie():
    # Filet z mostka i indyk nie przechodzą przez rozbiór i nie jadą na paletach,
    # a mimo to je mieszamy — muszą być widoczne.
    _partia("524", material="Filet z mostka wołowego", kg_free=600.0)
    out = svc.list_meat()
    assert any(l["material_name"] == "Filet z mostka wołowego" for l in out["lots"])


def test_partia_w_calosci_zarezerwowana_NIE_znika():
    # Partia 524 na produkcji: kg_available=0 przy kg_reserved=600, bo biuro
    # zaplanowało ją w całości. Panel MUSI ją pokazać.
    _partia("524", material="Filet z mostka wołowego", kg_free=0.0, kg_reserved=600.0)
    out = svc.list_meat()
    assert [l["lot_no"] for l in out["lots"]] == ["524"]


def test_wsad_zdejmuje_kilogramy_z_palety():
    _partia("511")
    pid = _paleta("PAL/17/09/26/1", 200, [("511", 200)])
    ch = cuid()
    execute(
        "INSERT INTO mixing_charges (id, order_id, machine_id, kg_meat, status) "
        "VALUES (%s, NULL, 1, 140, 'mixing')",
        (ch,),
    )
    execute(
        "INSERT INTO mixing_charge_pallets (id, charge_id, pallet_id, lot_no, kg) "
        "VALUES (%s,%s,%s,%s,%s)",
        (cuid(), ch, pid, "511", 140),
    )
    assert svc.list_meat()["taken"][pid] == 140.0


def test_wsad_anulowany_oddaje_palete():
    _partia("511")
    pid = _paleta("PAL/17/09/26/1", 200, [("511", 200)])
    ch = cuid()
    execute(
        "INSERT INTO mixing_charges (id, order_id, machine_id, kg_meat, status) "
        "VALUES (%s, NULL, 1, 140, 'cancelled')",
        (ch,),
    )
    execute(
        "INSERT INTO mixing_charge_pallets (id, charge_id, pallet_id, lot_no, kg) "
        "VALUES (%s,%s,%s,%s,%s)",
        (cuid(), ch, pid, "511", 140),
    )
    assert svc.list_meat()["taken"] == {}


def test_paleta_zdjeta_nie_istnieje_dla_hali():
    _partia("511")
    pid = _paleta("PAL/17/09/26/9", 200, [("511", 200)])
    execute("UPDATE meat_pallets SET deleted_at=now() WHERE id=%s", (pid,))
    assert svc.list_meat()["pallets"] == []


def test_mieso_w_masownicy_znika_ze_stanu_panelu():
    # Wsad stoi w maszynie, ale ksiegowanie idzie dopiero przy odbiorze — bez
    # odjecia tych kilogramow panel oferowalby to samo mieso drugi raz.
    ms = _partia("511", kg_free=1000.0)
    ch = cuid()
    execute(
        "INSERT INTO mixing_charges (id, order_id, machine_id, kg_meat, status) "
        "VALUES (%s, NULL, 1, 200, 'mixing')",
        (ch,),
    )
    execute(
        "INSERT INTO mixing_charge_pallets (id, charge_id, pallet_id, lot_no, meat_stock_id, kg) "
        "VALUES (%s,%s,NULL,%s,%s,%s)",
        (cuid(), ch, "511", ms, 200),
    )
    lot = svc.list_meat()["lots"][0]
    assert lot["kg_free"] == 800.0


def test_wsad_odebrany_NIE_odejmuje_drugi_raz():
    # Po odbiorze kilogramy sa juz zdjete z meat_stock — odjecie ich jeszcze raz
    # zanizyloby magazyn o caly wsad.
    ms = _partia("511", kg_free=800.0)
    ch = cuid()
    execute(
        "INSERT INTO mixing_charges (id, order_id, machine_id, kg_meat, status) "
        "VALUES (%s, NULL, 1, 200, 'done')",
        (ch,),
    )
    execute(
        "INSERT INTO mixing_charge_pallets (id, charge_id, pallet_id, lot_no, meat_stock_id, kg) "
        "VALUES (%s,%s,NULL,%s,%s,%s)",
        (cuid(), ch, "511", ms, 200),
    )
    assert svc.list_meat()["lots"][0]["kg_free"] == 800.0


def test_partia_wzieta_w_calosci_do_masownicy_schodzi_do_zera():
    ms = _partia("511", kg_free=200.0)
    ch = cuid()
    execute(
        "INSERT INTO mixing_charges (id, order_id, machine_id, kg_meat, status) "
        "VALUES (%s, NULL, 1, 200, 'mixing')",
        (ch,),
    )
    execute(
        "INSERT INTO mixing_charge_pallets (id, charge_id, pallet_id, lot_no, meat_stock_id, kg) "
        "VALUES (%s,%s,NULL,%s,%s,%s)",
        (cuid(), ch, "511", ms, 200),
    )
    assert svc.list_meat()["lots"][0]["kg_free"] == 0.0


def test_zuzyte_partie_nie_zawyzaja_miesa_na_magazynie():
    """2.01.2027: panel pokazał 26 538 kg, na stanie było 7 292 — doliczał palety partii, których już nie ma."""
    def partia(nr, jest, rez, palety):
        ms = cuid()
        execute("INSERT INTO meat_stock (id, lot_no, material_name, kg_initial, kg_available, kg_reserved, production_date, expiry_date) "
                "VALUES (%s,%s,'Mięso z/s',1000,%s,%s,'2026-12-30','2027-01-05')", (ms, nr, jest, rez))
        for i in range(palety):
            pid = cuid()
            execute("INSERT INTO meat_pallets (id, pallet_no, target_kg, stack_kg, kg_net, production_date, expiry_date) "
                    "VALUES (%s,%s,200,200,200,'2026-12-30','2027-01-05')", (pid, f"PAL/{nr}/{i}"))
            execute("INSERT INTO meat_pallet_lots (id, pallet_id, lot_no, kg, seq) VALUES (%s,%s,%s,200,0)", (cuid(), pid, nr))
    partia("901", 0, 0, 3)
    partia("902", 450, 0, 2)
    partia("903", 0, 200, 1)  # w całości zarezerwowana przez biuro
    d = svc.list_meat()
    assert sorted(p["pallet_no"] for p in d["pallets"]) == ["PAL/902/0", "PAL/902/1", "PAL/903/0"]
    assert {l["lot_no"]: l["kg_stock"] for l in d["lots"]} == {"902": 450.0, "903": 0.0}
