"""Ile mięsa z rozbioru leży bez etykiety słupka — także z partii zakończonej."""
import pytest
from fastapi import HTTPException

from app.db import execute
from app.models.meat_pallets import BrakReszty, MeatPalletCreate
from app.services.meat_pallets_service import create_pallet, zglos_brak_reszty
from app.services import raw_batches_service as svc
from app.services.take_settlement_service import _manager_code


def _partia(nr, dala, stan, rozbior=True, kiedy="2026-12-28"):
    execute("INSERT INTO raw_batches (id, internal_batch_no, internal_batch_seq, kg_received, kg_available, status) "
            "VALUES (%s,%s,%s,1000,0,'used')", (f"b{nr}", nr, int(nr)))
    execute("INSERT INTO meat_stock (id, lot_no, raw_batch_id, kg_initial, kg_available) VALUES (%s,%s,%s,%s,%s)",
            (f"m{nr}", nr, f"b{nr}", dala, stan))
    if rozbior:
        execute("INSERT INTO deboning_entries (id, raw_batch_id, kg_quarter, kg_meat, created_at) VALUES (%s,%s,1000,%s,%s)",
                (f"e{nr}", f"b{nr}", dala, kiedy))


def _slupek(*lots):
    kg = sum(k for _, k in lots)
    return create_pallet(MeatPalletCreate.model_validate({
        "targetKg": 200, "kgNet": kg, "productionDate": "2026-12-25",
        "lots": [{"lotNo": n, "kg": k} for n, k in lots]}))


def _bez(nr):
    r = next(x for x in svc.list_meat_stock()["data"] if x["lot_no"] == nr)
    return None if r["kg_bez_etykiety"] is None else float(r["kg_bez_etykiety"])


def test_koncowka_zakonczonej_partii_zostaje_do_nastepnego_slupka(db):
    _partia("900", 650, 650); _partia("901", 346, 346)
    for _ in range(3):
        _slupek(("900", 200))
    assert (_bez("900"), _bez("901")) == (50, 346)
    _slupek(("900", 50), ("901", 150))
    assert (_bez("900"), _bez("901")) == (0, 196)


def test_mieso_zdjete_korekta_nie_wisi_jako_koncowka(db):
    _partia("900", 650, 230)
    _slupek(("900", 200))
    assert _bez("900") == 30


def test_slupek_zmasowany_zszedl_juz_ze_stanu(db):
    _partia("900", 650, 650)
    p = _slupek(("900", 200))
    execute("UPDATE meat_pallets SET consumed_at=now() WHERE id=%s", (p["id"],))
    execute("UPDATE meat_stock SET kg_available=450 WHERE lot_no='900'")
    assert _bez("900") == 450


def test_mieso_spoza_rozbioru_nie_potrzebuje_etykiety(db):
    _partia("902", 300, 300, rozbior=False)
    assert _bez("902") is None


def test_brak_reszty_wymaga_kodu_serwisowego(db):
    with pytest.raises(HTTPException):
        zglos_brak_reszty(BrakReszty(serviceCode="1", lotNos=["900"]))
    assert zglos_brak_reszty(BrakReszty(serviceCode=_manager_code(), lotNos=["900"])) == {"ok": True}


def test_mieso_rozebrane_przed_startem_nie_zatrzymuje_hali(db):
    _partia("903", 3000, 3000, kiedy="2026-12-23")
    assert _bez("903") is None
