"""Ważenie z hali w historii palet (właściciel 18.12.2026: „przy reklamacjach
byłoby to przydatne”). Lista palet zamówienia niesie ostatnie WAŻNE ważenie.
Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
from app.db import execute
from app.services import pallets_service
from tests.test_biuro_zamowienia_db import _dwa_zamowienia


def _lista():
    return {p["id"]: p for p in pallets_service.list_pallets("o1")}


def test_lista_palet_niesie_ostatnie_wazne_wazenie(db):
    _dwa_zamowienia()
    execute("UPDATE cold_storage_weighings SET weighed_at='2026-12-01 08:00+00', operator='Ala' WHERE id='w1'")
    execute("INSERT INTO cold_storage_weighings (id, container_kind, container_id, carton_no, gross_kg, net_kg, "
            " diff_kg, ok, pallet_type_name, operator, weighed_at) "
            "VALUES ('w2','order','p1',931,378.4,351.2,2.4,false,'EURO','Jan','2026-12-02 09:30+00')")
    w = _lista()["p1"]["wazenie"]
    assert (float(w["net_kg"]), float(w["gross_kg"]), float(w["diff_kg"]), w["ok"]) == (351.2, 378.4, 2.4, False)
    assert (w["operator"], w["pallet_type_name"]) == ("Jan", "EURO")
    assert w["weighed_at"] is not None


def test_uniewaznione_wazenie_nie_liczy_sie(db):
    _dwa_zamowienia()
    execute("UPDATE cold_storage_weighings SET invalid_at=now() WHERE id='w1'")
    assert _lista()["p1"]["wazenie"] is None


def test_paleta_bez_wazenia(db):
    _dwa_zamowienia()
    execute("DELETE FROM cold_storage_weighings")
    assert _lista()["p1"]["wazenie"] is None
