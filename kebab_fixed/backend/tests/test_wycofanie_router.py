"""Trasy wycofania muszą być zarejestrowane (lista modułów w main.py zaszyta na sztywno)."""
from app.main import app


def test_router_zarejestrowany():
    sciezki = set(app.openapi()["paths"])
    for s in ("/api/wycofanie", "/api/wycofanie/{case_id}", "/api/wycofanie/{case_id}/odbiorcy",
              "/api/wycofanie/{case_id}/odbiorcy/{rid}", "/api/wycofanie/{case_id}/zakoncz"):
        assert s in sciezki, s
