"""Na żywo (spec 2026-11-29): strumień SSE — scalanie tematów, ping, rozłączenie. Bez bazy."""
import asyncio
import threading
import time

from app.auth.permissions import permission_for_path
from app.services.live_service import strumien


def _zbierz(q, n, rozlaczony=lambda: False, ping_s=5.0, okno_s=0.05):
    async def go():
        async def disc():
            return rozlaczony()
        out = []
        async for c in strumien(q, disc, ping_s=ping_s, okno_s=okno_s, krok_s=0.02):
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
        async for c in strumien(q, disc, ping_s=0.05, okno_s=0.01, krok_s=0.02):
            out.append(c)
        return out
    assert len(asyncio.run(t())) == 1


def test_kazdy_zalogowany_moze_sluchac():
    assert permission_for_path("/api/live/zmiany") == "any"


def test_konczy_od_razu_gdy_serwer_sie_zamyka():
    async def t():
        z = threading.Event()
        async def disc():
            return False
        out = []
        threading.Timer(0.3, z.set).start()
        t0 = time.monotonic()
        async for c in strumien(asyncio.Queue(), disc, ping_s=20, zamykanie=z, krok_s=0.05):
            out.append(c)
        return out, time.monotonic() - t0
    out, trwalo = asyncio.run(t())
    assert len(out) == 1 and trwalo < 1.5


def test_konczy_po_maksymalnym_czasie_zycia():
    async def t():
        async def disc():
            return False
        return [c async for c in strumien(asyncio.Queue(), disc, ping_s=20, max_s=0.3, krok_s=0.05,
                                          zamykanie=threading.Event())]
    assert len(asyncio.run(t())) == 1


def test_sygnal_zamkniecia_ustawia_flage_i_woła_poprzedni_handler():
    import signal
    from app.services import live_service
    wolany = []
    stary = signal.signal(signal.SIGTERM, lambda s, f: wolany.append(s))
    try:
        live_service.zamykanie.clear()
        live_service.przechwyc_sygnaly()
        live_service.przechwyc_sygnaly()  # drugi raz bez podwójnego owinięcia
        signal.raise_signal(signal.SIGTERM)
        assert live_service.zamykanie.is_set()
        assert wolany == [signal.SIGTERM]
    finally:
        signal.signal(signal.SIGTERM, stary)
        live_service.zamykanie.clear()
