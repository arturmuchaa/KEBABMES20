"""Trasy kart PK muszą być zarejestrowane w aplikacji (schemat OpenAPI —
patrz test_rozrachunki_router_zarejestrowany: lista modułów w main.py jest
zaszyta na sztywno, a brak wpisu = cały moduł 404)."""
from app.main import app


def test_router_zarejestrowany():
    sciezki = set(app.openapi()["paths"])
    for s in ("/api/production-cards/days", "/api/production-cards/{card_id}/confirm",
              "/api/production-cards/opening", "/api/production-cards/lots",
              "/api/production-cards/lot-balance", "/api/production-cards/{dzien}/{recipe_id}",
              "/api/production-cards/{card_id}/reopen", "/api/production-cards/{card_id}"):
        assert s in sciezki, s
