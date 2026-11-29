"""Na żywo (spec 2026-11-29): nasłuch LISTEN w wątku + strumień SSE dla PROTRIMA.

Na proces (worker gunicorna) jedno osobne połączenie z LISTEN, start leniwy przy pierwszym
subskrybencie (po forku — preload_app=True). Po zerwaniu połączenia wątek wznawia nasłuch
i wysyła temat "*" (= odśwież wszystko), bo zmiany z przerwy przepadły.
"""
import asyncio
import select
import threading
import time
from typing import AsyncIterator, Awaitable, Callable, Optional

import psycopg2

from app.config import settings
from app.live_schema import KANAL
from app.logging_config import get_logger

logger = get_logger(__name__)


class _Hub:
    def __init__(self) -> None:
        self._subs: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()
        self._lock = threading.Lock()
        self._watek: Optional[threading.Thread] = None
        self._gotowy = threading.Event()

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=1000)
        with self._lock:
            self._subs.add((asyncio.get_running_loop(), q))
            if self._watek is None or not self._watek.is_alive():
                self._watek = threading.Thread(target=self._nasluch, name="mes-live", daemon=True)
                self._watek.start()
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        with self._lock:
            self._subs = {s for s in self._subs if s[1] is not q}

    async def gotowy(self) -> None:
        """Czeka, aż wątek słucha (testy)."""
        while not self._gotowy.is_set():
            await asyncio.sleep(0.02)

    def _rozeslij(self, tematy: set[str]) -> None:
        with self._lock:
            subs = list(self._subs)
        for loop, q in subs:
            for t in tematy:
                try:
                    loop.call_soon_threadsafe(_wloz, q, t)
                except RuntimeError:  # pętla zamknięta — subskrybent już nie żyje
                    self.unsubscribe(q)

    def _nasluch(self) -> None:
        przerwa, pierwszy = 1.0, True
        while True:
            conn = None
            try:
                conn = psycopg2.connect(settings.database_url)
                conn.autocommit = True
                conn.cursor().execute(f"LISTEN {KANAL}")
                self._gotowy.set()
                if not pierwszy:
                    self._rozeslij({"*"})
                pierwszy, przerwa = False, 1.0
                while True:
                    with self._lock:
                        if not self._subs:
                            logger.info("live.nasluch.stop")
                            self._watek = None
                            self._gotowy.clear()
                            return
                    if select.select([conn], [], [], 5.0)[0]:
                        conn.poll()
                        tematy = {n.payload for n in conn.notifies}
                        conn.notifies.clear()
                        if tematy:
                            self._rozeslij(tematy)
            except Exception as exc:  # noqa: BLE001 — wątek nie może umrzeć
                self._gotowy.clear()
                logger.warning("live.nasluch.blad", extra={"error": str(exc)})
                time.sleep(przerwa)
                przerwa = min(przerwa * 2, 15.0)
            finally:
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:  # noqa: BLE001
                        pass


def _wloz(q: asyncio.Queue, t: str) -> None:
    if not q.full():
        q.put_nowait(t)


hub = _Hub()


async def strumien(q: asyncio.Queue, rozlaczony: Callable[[], Awaitable[bool]],
                   ping_s: float = 20.0, okno_s: float = 0.25) -> AsyncIterator[str]:
    """SSE: powitanie, potem tematy (scalane w oknie `okno_s`), `: ping` przy ciszy."""
    yield "retry: 2000\nevent: hello\ndata: ok\n\n"
    loop = asyncio.get_running_loop()
    while True:
        if await rozlaczony():
            return
        try:
            t = await asyncio.wait_for(q.get(), timeout=ping_s)
        except asyncio.TimeoutError:
            yield ": ping\n\n"
            continue
        tematy = [t]
        koniec = loop.time() + okno_s
        while (zostalo := koniec - loop.time()) > 0:
            try:
                x = await asyncio.wait_for(q.get(), timeout=zostalo)
            except asyncio.TimeoutError:
                break
            if x not in tematy:
                tematy.append(x)
        for x in tematy:
            yield f"data: {x}\n\n"
