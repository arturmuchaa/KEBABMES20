"""Trasy śledzenia muszą być zarejestrowane (lista modułów w main.py jest zaszyta na sztywno)."""
from app.main import app


def test_router_zarejestrowany():
    sciezki = set(app.openapi()["paths"])
    assert "/api/sledzenie/szukaj" in sciezki
    assert "/api/sledzenie/wynik" in sciezki
