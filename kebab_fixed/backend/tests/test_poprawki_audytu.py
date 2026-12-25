"""Poprawki po audycie 25.12.2026: uprawnienia hali, cofanie wersji, powód odmowy, odnawianie procesu."""
import asyncio

import httpx
import pytest
from fastapi import FastAPI, HTTPException

from app.auth import audit
from app.auth.permissions import can_access, permission_for_path

HALA = {"kind": "operator", "departments": ["rozbior", "produkcja", "magazyn", "masowanie"]}
BIURO = {"kind": "office", "role": "office"}


@pytest.mark.parametrize("metoda,sciezka", [
    ("POST", "/api/workers"), ("PUT", "/api/workers/w1"),
    ("POST", "/api/raw-batches"), ("PUT", "/api/raw-batches/b1"),
    ("PATCH", "/api/raw-batches/b1/cancel"), ("POST", "/api/raw-batches/b1/adjust"),
])
def test_hala_nie_zmienia_pracownikow_ani_partii(metoda, sciezka):
    wymagane = permission_for_path(sciezka, metoda)
    assert not can_access(HALA, wymagane, metoda, sciezka)
    assert can_access(BIURO, wymagane, metoda, sciezka)


@pytest.mark.parametrize("sciezka", ["/api/workers", "/api/raw-batches", "/api/raw-batches/next-number"])
def test_hala_dalej_czyta_listy(sciezka):
    assert can_access(HALA, permission_for_path(sciezka, "GET"), "GET", sciezka)


@pytest.mark.parametrize("kanal", ["magazyn", "masowanie", "produkcja", "rozbior-v10"])
def test_cofniecie_wersji_wymaga_zalogowania(kanal):
    p = f"/api/desktop-updates/{kanal}/rollback"
    assert not can_access(None, permission_for_path(p, "POST"), "POST", p)
    assert can_access(HALA, permission_for_path(p, "POST"), "POST", p)
    # pobieranie aktualizacji zostaje bez logowania
    assert permission_for_path(f"/api/desktop-updates/{kanal}/latest.json", "GET") == "public"


def test_stawki_tylko_dla_biura():
    from app.routes.workers import widok_dla
    w = [{"id": "w1", "name": "OSOBA A", "crew_size": 2, "rate_per_kg": 1, "rate_per_hour": 2, "rate_per_day": 3,
          "wrapping_rate_per_kg": 4, "sunday_bonus_per_hour": 5, "saturday_bonus_per_hour": 6,
          "employer_cost_amount": 7, "contract_type": "x"}]
    assert widok_dla(HALA, w) == [{"id": "w1", "name": "OSOBA A", "crew_size": 2}]
    assert widok_dla(BIURO, w) == w
    assert widok_dla(None, w) == w  # wydruk PDF (token renderowania) — bez sesji


def test_powod_odmowy_trafia_do_dziennika(monkeypatch):
    zapisane = []
    monkeypatch.setattr(audit, "execute", lambda sql, params: zapisane.append(params))
    app = FastAPI()
    app.middleware("http")(audit.audit_middleware)
    audit.zapamietuj_powody(app)

    @app.post("/api/x")
    def x():
        raise HTTPException(400, "Z partii 784 zostało 120.0 kg mięsa")

    @app.post("/api/y")
    def y():
        raise HTTPException(409, {"code": "ZAJETE", "message": "Karton zajęty"})

    @app.post("/api/z")
    def z(ile: int):
        return ile

    @app.post("/api/ok")
    def ok():
        return {}

    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
            return [await c.post(p) for p in ("/api/x", "/api/y", "/api/z", "/api/ok")]
    odp = asyncio.run(go())
    assert [r.status_code for r in odp] == [400, 409, 422, 200]
    assert odp[0].json() == {"detail": "Z partii 784 zostało 120.0 kg mięsa"}
    assert odp[1].json()["detail"]["code"] == "ZAJETE"
    powody = [p[-1] for p in zapisane]
    assert powody[0] == "Z partii 784 zostało 120.0 kg mięsa"
    assert powody[1] == "Karton zajęty"
    assert "ile" in powody[2]
    assert powody[3] is None


def test_proces_odnawia_sie_przed_limitem_gunicorna():
    from app import gunicorn_conf
    from app.worker import MesWorker
    assert gunicorn_conf.worker_class == "app.worker.MesWorker"
    assert 0 < MesWorker.CONFIG_KWARGS["timeout_graceful_shutdown"] < gunicorn_conf.timeout
