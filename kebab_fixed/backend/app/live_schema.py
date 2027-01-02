"""Na żywo (spec 2026-11-29): triggery bazy ogłaszają temat zmiany przez pg_notify.

Trigger FOR EACH STATEMENT — jedno powiadomienie na polecenie, nie na wiersz; PostgreSQL
scala identyczne powiadomienia w obrębie transakcji. Kanał niesie tylko nazwę tematu,
dane klient pobiera jak dotąd przez REST (z tymi samymi uprawnieniami).

Trigger tworzony tylko, gdy tabela istnieje i triggera jeszcze nie ma — bez blokady
tabel przy każdym starcie workera.
"""

KANAL = "mes_zmiany"

TEMATY: dict[str, tuple[str, ...]] = {
    "rozbior": (
        "deboning_entries", "deboning_take_weighings", "deboning_settlement_weighings",
        "batch_byproducts", "deboning_entry_corrections", "byproduct_weighing_corrections",
        "raw_batches", "meat_stock", "meat_pallets",
    ),
    "zaladunek": (
        "order_pallets", "order_pallet_items", "stock_cartons", "vehicle_loading_orders",
        "client_orders", "vehicles",
    ),
    # Etap 2: reszta PROTRIMA (zamówienia, wyrób gotowy, plany, przyjęcia).
    "zamowienia": (
        "client_orders", "client_order_lines", "clients", "wz_documents", "dispatches",
        "loadings", "loading_orders", "cmr_documents",
        # HDI powstaje po zamknięciu załadunku (osobna transakcja) — własny sygnał,
        # inaczej panel Dokumenty nie widział go do restartu (19.12.2026).
        "hdi_documents",
        "faktury_subiekt", "faktury_dostawy",
        "towary", "towary_ruchy", "zamowienie_towary",
    ),
    "wyrob": (
        "finished_goods", "finished_units", "stock_cartons", "stock_carton_lines",
        "order_pallets", "order_pallet_items", "cold_storage_positions", "cold_storage_weighings",
        "plan_line_pallets", "seasoned_pallets", "carton_ujecia",
    ),
    "plan": (
        "production_plans", "production_plan_lines", "plan_line_pallets", "plan_batch_balance",
        "production_sessions", "mixing_orders", "mixing_order_lots", "mixing_sessions",
        "mixing_session_lots", "mixing_charges", "seasoned_meat", "seasoned_pallets",
        "meat_stock", "meat_pallets", "zamkniecie_dnia_wpisy", "zamkniecie_dnia",
    ),
    "zaloga": ("workers", "worker_hours", "worker_deductions", "payroll_settlements", "payroll_kg_adjustments"),
    # Wołanie magazynu: wyjazd sztuk i auto pod rampą (31.12.2026).
    "wyjazdy": (
        "wyjazdy_sztuk", "wyjazdy_sztuk_pozycje", "wyjazdy_sztuk_partie", "wyjazdy_sztuk_towary", "wyjazdy_sztuk_zmiany",
        "wezwania_zaladunku", "vehicle_loading_orders", "finished_goods", "towary_ruchy",
    ),
    "opakowania": (
        "packaging", "ingredients", "ingredient_stock", "ingredient_receptions",
        "ingredient_reception_packaging", "document_signatures",
    ),
    # Druk z telefonu: nowe zlecenie dla komputera w biurze i wynik dla telefonu (2.01.2027).
    "druk": ("druk_zlecenia",),
    "przyjecia": (
        "receptions", "reception_checks", "reception_hall", "reception_supplier_batches", "raw_batches",
        "meat_stock", "meat_pallets",
    ),
}

# Triggery z etapu 1 mają nazwę bez tematu — zostają (sprawdzanie po nazwie);
# każda dalsza para (tabela, temat) dostaje nazwę z tematem.
_ETAP1 = {
    **{t: "rozbior" for t in ("deboning_entries", "deboning_take_weighings", "deboning_settlement_weighings",
                              "batch_byproducts", "deboning_entry_corrections", "byproduct_weighing_corrections")},
    **{t: "zaladunek" for t in ("order_pallets", "order_pallet_items", "stock_cartons", "vehicle_loading_orders",
                                "client_orders", "vehicles")},
}

_FUNKCJA = f"""CREATE OR REPLACE FUNCTION mes_zmiana() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('{KANAL}', TG_ARGV[0]);
  RETURN NULL;
END $$"""


def _trigger(tabela: str, temat: str) -> str:
    nazwa = f"mes_zmiana_{tabela}" if _ETAP1.get(tabela) == temat else f"mes_zmiana_{tabela}_{temat}"
    assert len(nazwa) <= 63, nazwa
    return f"""DO $$ BEGIN
  IF to_regclass('public.{tabela}') IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pg_trigger WHERE tgname = '{nazwa}' AND tgrelid = 'public.{tabela}'::regclass) THEN
    CREATE TRIGGER {nazwa} AFTER INSERT OR UPDATE OR DELETE ON public.{tabela}
      FOR EACH STATEMENT EXECUTE FUNCTION mes_zmiana('{temat}');
  END IF;
END $$"""


SQL: list[str] = [_FUNKCJA, *[_trigger(t, temat) for temat, tabele in TEMATY.items() for t in tabele]]
