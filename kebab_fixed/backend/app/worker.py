"""Proces serwera (gunicorn + uvicorn) z limitem czekania przy odnawianiu.

Po `max_requests` proces kończy pracę i czeka na otwarte odpowiedzi. Strumień „na żywo”
trwa do 5 minut, więc gunicorn ubijał taki proces po 120 s (6 razy w dwa tygodnie, audyt
25.12.2026). Teraz po minucie zostają zerwane tylko te połączenia, które jeszcze wiszą —
ekran łączy się z innym procesem sam.
"""
import os

from uvicorn.workers import UvicornWorker


class MesWorker(UvicornWorker):
    CONFIG_KWARGS = {
        **UvicornWorker.CONFIG_KWARGS,
        "timeout_graceful_shutdown": int(os.environ.get("GUNICORN_RECYCLE_WAIT", "60")),
    }
