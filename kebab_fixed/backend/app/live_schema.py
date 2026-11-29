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
    ),
    "zaladunek": (
        "order_pallets", "order_pallet_items", "stock_cartons", "vehicle_loading_orders",
        "client_orders", "vehicles",
    ),
}

_FUNKCJA = f"""CREATE OR REPLACE FUNCTION mes_zmiana() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('{KANAL}', TG_ARGV[0]);
  RETURN NULL;
END $$"""


def _trigger(tabela: str, temat: str) -> str:
    nazwa = f"mes_zmiana_{tabela}"
    return f"""DO $$ BEGIN
  IF to_regclass('public.{tabela}') IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pg_trigger WHERE tgname = '{nazwa}' AND tgrelid = 'public.{tabela}'::regclass) THEN
    CREATE TRIGGER {nazwa} AFTER INSERT OR UPDATE OR DELETE ON public.{tabela}
      FOR EACH STATEMENT EXECUTE FUNCTION mes_zmiana('{temat}');
  END IF;
END $$"""


SQL: list[str] = [_FUNKCJA, *[_trigger(t, temat) for temat, tabele in TEMATY.items() for t in tabele]]
