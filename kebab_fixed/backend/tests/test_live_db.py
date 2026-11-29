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


def _odbierz(c, timeout=3.0):
    tematy = set()
    if select.select([c], [], [], timeout)[0]:
        c.poll()
        tematy = {n.payload for n in c.notifies}
        c.notifies.clear()
    return tematy


@pytest.mark.parametrize("tabela,temat", [
    ("deboning_entries", "rozbior"), ("deboning_take_weighings", "rozbior"), ("batch_byproducts", "rozbior"),
    ("order_pallets", "zaladunek"), ("stock_cartons", "zaladunek"), ("vehicle_loading_orders", "zaladunek"),
    ("client_orders", "zaladunek"),
])
def test_trigger_wysyla_temat(db, tabela, temat):
    c = _sluchacz()
    try:
        execute(f"DELETE FROM {tabela} WHERE false")
        assert _odbierz(c) == {temat}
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
