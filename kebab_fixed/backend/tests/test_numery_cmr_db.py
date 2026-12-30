"""Numery CMR, komplet bez CMR i numer auta na papierach (30.12.2026). Dane fikcyjne."""
import pytest
from fastapi import HTTPException

from app.auth.permissions import permission_for_path
from app.db import execute, query_all, query_one
from app.services import cmr_service, dokumenty_przed_zaladunkiem_service as okno, loading_service, zmiana_podzialu_service as zmiana
from app.services.loading_service import wystaw_z_kursu, zaladunek
from tests.conftest_split import _przygotuj_bez_podzialu
from tests.test_dokumenty_przed_zaladunkiem_db import FORMA as PUSTA, _kurs as _zaladuj, _poz, zam  # noqa: F401
from tests.test_finalize_loading_db import _FORMA_CMR, _kurs_do_wystawienia

FORMA = {**_FORMA_CMR, "plate": ""}


def _numery():
    return {r["scope"]: r["number"] for r in query_all("SELECT scope, number FROM cmr_documents")}


def _wystaw(kurs, forma=FORMA, **d):
    return wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 180.0, "invoice_no": "FS 7", **d}], forma)["orders"][0]


def test_cmr_do_faktury_bierze_kolejny_numer_a_na_droge_ten_sam_z_jedynka(db):
    kurs = _kurs_do_wystawienia()
    d = _wystaw(kurs)
    n = _numery()
    assert n["calosc"] == f"{n['fv']}/1" and n["fv"].startswith("1/") and n["fv"].count("/") == 2
    assert [c["scope"] for c in d["cmr"]] == ["calosc", "fv"]
    ym = query_one("SELECT year_month AS y FROM cmr_documents WHERE scope='fv'")["y"]
    assert query_one("SELECT COALESCE(max(seq),0) AS m FROM cmr_documents WHERE year_month=%s", (ym,))["m"] == 1   # następny oficjalny: 2


def test_calosc_na_wz_nie_zabiera_numeru_oficjalnego(db):
    _wystaw(_kurs_do_wystawienia(), cel_kg=0.0, invoice_no="")
    assert list(_numery()) == ["calosc"] and _numery()["calosc"].startswith("D1/")


def test_bez_podzialu_numer_oficjalny_jak_dotad(db):
    _przygotuj_bez_podzialu()
    assert cmr_service.generate_cmr("o1", {})["number"].startswith("1/")


def test_komplet_bez_cmr_nie_bierze_numeru_a_numer_faktury_zostaje(db):
    kurs = _kurs_do_wystawienia()
    d = _wystaw(kurs, cmr=False)
    assert d["cmr"] == [] and _numery() == {} and d["wz"] and d["wm"]
    assert zmiana._numer_na_cmr("o1", kurs) == "FS 7"
    r = zmiana.zmien(kurs, "o1", 60.0, operator="biuro", korekta=True)
    assert r["kg_fv"] == 60.0 and _numery() == {}
    assert zmiana._numer_na_cmr("o1", kurs) == ""


@pytest.mark.parametrize("nip,kraj,pytanie", [("PL 526-000-12-46", "PL", "nie"), ("5260001246", "", "nie"),
                                              ("", "PL", "tak"), ("DE999999999", "DE", None), ("SK2020000000", "PL", None)])
def test_pytanie_o_cmr_tylko_dla_polskich(db, nip, kraj, pytanie):
    kurs = _kurs_do_wystawienia()
    execute("UPDATE clients SET nip=%s, country=%s WHERE id='c1'", (nip, kraj))
    assert zaladunek(kurs)["pozycje"][0]["cmr_pytanie"] == pytanie


def test_numer_auta_wpisany_w_oknie_trafia_na_kurs_i_wszystkie_hdi(db):
    kurs = _kurs_do_wystawienia()
    execute("UPDATE loadings SET plate='' WHERE id=%s", (kurs,))
    execute("UPDATE hdi_documents SET header=header-'reg_number'")
    _wystaw(kurs, {**FORMA, "plate": "kr 1test"}, hdi_fv=True)
    assert zaladunek(kurs)["plate"] == "KR 1TEST"
    assert [h["n"] for h in query_all("SELECT header->>'reg_number' AS n FROM hdi_documents")] == ["KR 1TEST"] * 2
    assert {w["vehicle_plate"] for w in query_all("SELECT vehicle_plate FROM wz_documents")} == {"KR 1TEST"}


def test_hdi_do_faktury_ma_numer_auta_z_zaladunku(db):
    _wystaw(_kurs_do_wystawienia(), hdi_fv=True)
    assert query_one("SELECT header->>'reg_number' AS n FROM hdi_documents WHERE scope='fv'")["n"] == "KR 99999"


def test_poprawka_numeru_po_wystawieniu(db):
    kurs = _kurs_do_wystawienia()
    _wystaw(kurs, hdi_fv=True)
    execute("UPDATE cmr_documents SET carrier_id='p1' WHERE scope='fv'")
    loading_service.ustaw_numer_auta(kurs, " kr 2test ")
    assert {h["n"] for h in query_all("SELECT header->>'reg_number' AS n FROM hdi_documents")} == {"KR 2TEST"}
    cmr = {c["scope"]: c["p"] for c in query_all("SELECT scope, payload->'carrier'->>'plate' AS p FROM cmr_documents")}
    assert cmr["fv"] == "KR 2TEST" and cmr["calosc"] != "KR 2TEST"          # bez przewoźnika pole 16 zostaje puste
    for zly in ("", "  "):
        with pytest.raises(HTTPException):
            loading_service.ustaw_numer_auta(kurs, zly)
    with pytest.raises(HTTPException):
        loading_service.ustaw_numer_auta("nie-ma", "KR 1")
    assert permission_for_path(f"/api/pallets/zaladunki/{kurs}/numer-auta", "POST") == "office"


def test_przed_zaladunkiem_bez_cmr_i_numer_auta_przechodza_na_kurs(zam):  # noqa: F811
    execute("UPDATE clients SET nip='5260001246', country='PL' WHERE id='c1'")
    assert _poz()["cmr_pytanie"] == "nie"
    okno.wystaw("o1", 1600, "FS 9", True, {**PUSTA, "plate": "KR 3TEST"}, z_cmr=False)
    p = _poz()
    assert (p["wz_status"], p["cmr"], p["faktura_nr"], p["hdi_fv"]) == ("wystawiony", [], "FS 9", True)
    assert {h["n"] for h in query_all("SELECT header->>'reg_number' AS n FROM hdi_documents")} == {"KR 3TEST"}
    k = zaladunek(_zaladuj())
    [x] = k["pozycje"]
    assert (x["cmr_pytanie"], x["faktura_nr"], k["transport"]["plate"]) == ("nie", "FS 9", "KR 3TEST")
