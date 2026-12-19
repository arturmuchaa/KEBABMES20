"""Palety zwrotne: ptaszek „zwrotna” w rodzajach palet i zapis na ważeniu (spec 2026-12-19)."""
import json

import pytest

from app.db import execute, query_one
from app.migrations import run_migrations
from app.services.mroznia_wazenie_service import zwaz_i_wstaw
from app.services.settings_service import get_pallet_types, save_pallet_types
from app.utils.wazenie_mrozni import normalize_pallet_types
from tests.test_mroznia_wazenie_db import _pelny_karton

BAZA = {"name": "X", "tareMinKg": 20, "tareMaxKg": 30, "marginPct": 1}


@pytest.fixture(autouse=True)
def _czyste_palety(db):
    execute("DELETE FROM app_settings WHERE key='magazyn_pallet_tares'")
    yield


def test_normalize_zachowuje_zwrotna():
    p = normalize_pallet_types([{**BAZA, "returnable": True, "assetType": "pallet_plastic"}])[0]
    assert p["returnable"] is True and p["assetType"] == "pallet_plastic"
    p = normalize_pallet_types([BAZA])[0]
    assert p["returnable"] is False and p["assetType"] == ""
    with pytest.raises(ValueError):
        normalize_pallet_types([{**BAZA, "returnable": True, "assetType": "e2"}])
    assert normalize_pallet_types([{**BAZA, "returnable": True}])[0]["assetType"] == "pallet_other"
    # Niezwrotna nie trzyma rodzaju w saldzie.
    assert normalize_pallet_types([{**BAZA, "returnable": False, "assetType": "pallet_euro"}])[0]["assetType"] == ""


def test_domyslnie_euro_zwrotna():
    euro = next(p for p in get_pallet_types() if p["id"] == "euro")
    assert euro["returnable"] is True and euro["assetType"] == "pallet_euro"
    assert next(p for p in get_pallet_types() if p["id"] == "jednorazowa")["returnable"] is False


def test_wazenie_zapisuje_zwrotnosc(db):
    k = _pelny_karton()
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "auto", "Jan")
    w = query_one("SELECT pallet_returnable, pallet_asset_type FROM cold_storage_weighings WHERE container_id=%s", (k["id"],))
    assert w["pallet_returnable"] is True and w["pallet_asset_type"] == "pallet_euro"
    # Zmiana ustawień po ważeniu nie przepisuje historii.
    save_pallet_types([{**p, "returnable": False} for p in get_pallet_types()])
    w = query_one("SELECT pallet_returnable, pallet_asset_type FROM cold_storage_weighings WHERE container_id=%s", (k["id"],))
    assert w["pallet_returnable"] is True and w["pallet_asset_type"] == "pallet_euro"


def test_migracja_backfill_euro(db):
    execute("DELETE FROM app_settings WHERE key='migracja_palety_zwrotne_wstecz'")
    k = _pelny_karton()
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "auto", "Jan")
    execute("UPDATE cold_storage_weighings SET pallet_returnable=false, pallet_asset_type=''")
    execute("""INSERT INTO cold_storage_weighings (id, container_kind, container_id, pallet_type_id, pallet_type_name,
               tare_min_kg, tare_max_kg, margin_pct, gross_kg, net_kg, diff_kg, ok, weigh_mode, operator)
               SELECT 'w-jedn', container_kind, 'inny', 'jednorazowa', 'Jednorazowa', 20, 30, 1, 70, 45, 0, true, 'auto', ''
               FROM cold_storage_weighings LIMIT 1""")
    # Ustawienia zapisane przed zmianą (bez pola returnable).
    execute("INSERT INTO app_settings (key, value) VALUES ('magazyn_pallet_tares', %s::jsonb)",
            (json.dumps({"pallets": [{"id": "euro", "name": "EURO", "tareMinKg": 33.25, "tareMaxKg": 36.75, "marginPct": 1},
                                     {"id": "jednorazowa", "name": "Drewniana", "tareMinKg": 20, "tareMaxKg": 30, "marginPct": 1}]}),))
    for _ in range(2):
        run_migrations()
    e = query_one("SELECT pallet_returnable, pallet_asset_type FROM cold_storage_weighings WHERE container_id=%s", (k["id"],))
    assert e["pallet_returnable"] is True and e["pallet_asset_type"] == "pallet_euro"
    j = query_one("SELECT pallet_returnable FROM cold_storage_weighings WHERE id='w-jedn'")
    assert j["pallet_returnable"] is False
    typy = {p["id"]: p for p in get_pallet_types()}
    assert typy["euro"]["returnable"] is True and typy["euro"]["assetType"] == "pallet_euro"
    assert typy["jednorazowa"]["returnable"] is False and typy["jednorazowa"]["name"] == "Drewniana"
    # Świadomie odznaczona euro zostaje odznaczona po kolejnej migracji.
    save_pallet_types([{**p, "returnable": False} for p in get_pallet_types()])
    run_migrations()
    assert {p["id"]: p for p in get_pallet_types()}["euro"]["returnable"] is False


def test_backfill_jednorazowy_nie_przepisuje_po_odznaczeniu(db):
    """Po pierwszym starcie biuro odznacza EURO — nowe ważenia EURO zostają niezwrotne po restarcie."""
    execute("DELETE FROM app_settings WHERE key='migracja_palety_zwrotne_wstecz'")
    run_migrations()
    k = _pelny_karton()
    save_pallet_types([{**p, "returnable": False} for p in get_pallet_types()])
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "auto", "Jan")
    run_migrations()
    w = query_one("SELECT pallet_returnable FROM cold_storage_weighings WHERE container_id=%s", (k["id"],))
    assert w["pallet_returnable"] is False


def test_migracja_plastikowa_zwrotna_z_prod(db):
    """Na prod jest już „PLASTIKOWA ZWROTNA” (id plastikowa-zwrotna) — właściciel: zwrotna, plastikowa w saldzie."""
    execute("DELETE FROM app_settings WHERE key='migracja_palety_zwrotne_wstecz'")
    k = _pelny_karton()
    save_pallet_types([*get_pallet_types(), {"id": "plastikowa-zwrotna", "name": "PLASTIKOWA ZWROTNA",
                                             "tareMinKg": 26, "tareMaxKg": 33, "marginPct": 1}])
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "plastikowa-zwrotna", 85.0, "auto", "Jan")
    # Stan sprzed wdrożenia: ustawienia bez pól zwrotności, ważenie bez flag.
    execute("""UPDATE app_settings SET value = jsonb_build_object('pallets', (SELECT jsonb_agg(p - 'returnable' - 'assetType')
               FROM jsonb_array_elements(value->'pallets') p)) WHERE key='magazyn_pallet_tares'""")
    execute("UPDATE cold_storage_weighings SET pallet_returnable=false, pallet_asset_type=''")
    run_migrations()
    typy = {p["id"]: p for p in get_pallet_types()}
    assert typy["plastikowa-zwrotna"]["returnable"] is True and typy["plastikowa-zwrotna"]["assetType"] == "pallet_plastic"
    assert typy["plastikowa"]["returnable"] is False
    w = query_one("SELECT pallet_returnable, pallet_asset_type FROM cold_storage_weighings WHERE container_id=%s", (k["id"],))
    assert w["pallet_returnable"] is True and w["pallet_asset_type"] == "pallet_plastic"
