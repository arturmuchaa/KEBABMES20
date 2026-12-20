from app.main import app
from tests.trasy_helpers import sciezki_api


def test_trasy_zarejestrowane():
    s = set(sciezki_api(app))
    for p in ("/api/inwentaryzacja", "/api/inwentaryzacja/{spis_id}", "/api/inwentaryzacja/{spis_id}/wiersze/{wiersz_id}",
              "/api/inwentaryzacja/{spis_id}/wiersze", "/api/inwentaryzacja/{spis_id}/sekcje/{sekcja}/zero",
              "/api/inwentaryzacja/{spis_id}/roznice", "/api/inwentaryzacja/{spis_id}/zatwierdz"):
        assert p in s, p
