"""Na żywo (spec 2026-11-29): strumień SSE — scalanie tematów, ping, rozłączenie. Bez bazy."""
import asyncio

from app.auth.permissions import permission_for_path
from app.services.live_service import strumien


def _zbierz(q, n, rozlaczony=lambda: False, ping_s=5.0, okno_s=0.05):
    async def go():
        async def disc():
            return rozlaczony()
        out = []
        async for c in strumien(q, disc, ping_s=ping_s, okno_s=okno_s):
            out.append(c)
            if len(out) >= n:
                break
        return out
    return go()


def test_powitanie_i_tematy_scalone_w_oknie():
    async def t():
        q = asyncio.Queue()
        for x in ("rozbior", "rozbior", "zaladunek", "rozbior"):
            q.put_nowait(x)
        return await _zbierz(q, 3)
    out = asyncio.run(t())
    assert out[0].startswith("retry: 2000\nevent: hello\n")
    assert out[1:] == ["data: rozbior\n\n", "data: zaladunek\n\n"]


def test_ping_gdy_cisza():
    async def t():
        return await _zbierz(asyncio.Queue(), 2, ping_s=0.05)
    assert asyncio.run(t())[1] == ": ping\n\n"


def test_konczy_po_rozlaczeniu():
    async def t():
        q = asyncio.Queue()
        out = []
        async def disc():
            return True
        async for c in strumien(q, disc, ping_s=0.05, okno_s=0.01):
            out.append(c)
        return out
    assert len(asyncio.run(t())) == 1


def test_kazdy_zalogowany_moze_sluchac():
    assert permission_for_path("/api/live/zmiany") == "any"
