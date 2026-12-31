"""Na żywo: triggery bazy wysyłają temat; wątek nasłuchu doręcza go subskrybentom. Wymaga TEST_DATABASE_URL."""
import asyncio
import os
import select

import psycopg2
import pytest

from app.db import execute


def _sluchacz():
    c = psycopg2.connect(os.environ["DATABASE_URL"])
    c.autocommit = True
    c.cursor().execute("LISTEN mes_zmiany")
    return c


def _odbierz(c, timeout=1.0):
    """Zbiera powiadomienia przez `timeout` s (kilka triggerów jednej tabeli = kilka tematów)."""
    import time
    tematy, koniec = set(), time.time() + timeout
    while time.time() < koniec:
        if select.select([c], [], [], 0.1)[0]:
            c.poll()
            tematy |= {n.payload for n in c.notifies}
            c.notifies.clear()
    return tematy


@pytest.mark.parametrize("tabela,tematy", [
    ("deboning_entries", {"rozbior"}), ("deboning_take_weighings", {"rozbior"}), ("batch_byproducts", {"rozbior"}),
    ("vehicle_loading_orders", {"zaladunek", "wyjazdy"}), ("wyjazdy_sztuk", {"wyjazdy"}), ("wezwania_zaladunku", {"wyjazdy"}),
    ("order_pallets", {"zaladunek", "wyrob"}), ("stock_cartons", {"zaladunek", "wyrob"}),
    ("client_orders", {"zaladunek", "zamowienia"}), ("client_order_lines", {"zamowienia"}),
    ("wz_documents", {"zamowienia"}), ("dispatches", {"zamowienia"}), ("clients", {"zamowienia"}),
    # HDI powstaje po zamknięciu załadunku, w osobnej transakcji — bez własnego
    # sygnału panel Dokumenty nie widział go do restartu (zgłoszenie 19.12.2026).
    ("hdi_documents", {"zamowienia"}), ("cmr_documents", {"zamowienia"}),
    ("finished_goods", {"wyrob", "wyjazdy"}), ("cold_storage_positions", {"wyrob"}),
    ("production_plans", {"plan"}), ("production_plan_lines", {"plan"}), ("mixing_sessions", {"plan"}),
    ("seasoned_meat", {"plan"}), ("production_sessions", {"plan"}),
    ("receptions", {"przyjecia"}), ("reception_hall", {"przyjecia"}), ("reception_checks", {"przyjecia"}),
    ("raw_batches", {"przyjecia", "rozbior"}), ("meat_stock", {"plan", "przyjecia", "rozbior"}),
])
def test_trigger_wysyla_tematy(db, tabela, tematy):
    c = _sluchacz()
    try:
        execute(f"DELETE FROM {tabela} WHERE false")
        assert _odbierz(c) == tematy
    finally:
        c.close()


def test_hub_dorecza_temat_subskrybentowi(db):
    from app.services.live_service import hub

    async def t():
        q = hub.subscribe()
        try:
            await asyncio.wait_for(hub.gotowy(), 5)
            await asyncio.get_running_loop().run_in_executor(None, execute, "DELETE FROM order_pallets WHERE false")
            tematy = set()
            while "zaladunek" not in tematy:
                tematy.add(await asyncio.wait_for(q.get(), 5))
            return tematy
        finally:
            hub.unsubscribe(q)
    assert "zaladunek" in asyncio.run(t())
