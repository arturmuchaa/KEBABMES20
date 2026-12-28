"""Zmiana podziału na fakturę i WZ po wystawieniu papierów (28.12.2026). Dane fikcyjne."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import faktury_subiekt_service as svc, zmiana_podzialu_service as zmiana
from app.services.loading_service import wystaw_z_kursu
from app.services.rozliczenia_wz import synchronizuj_wz
from tests.test_faktury_subiekt_db import FORMA, _zlec, kurs  # noqa: F401


def _faktura(f, numer, kwota):
    svc.pobierz("TEST")
    svc.wynik(f["id"], {"numer": numer, "netto": kwota, "brutto": kwota})


@pytest.fixture
def wystawiony(kurs):  # noqa: F811
    execute("UPDATE clients SET settlement_currency='EUR' WHERE id='c1'")
    _faktura(_zlec(kurs, 180.0), "FS 1/12/2026", 576)
    l = query_one("SELECT product_type_id, recipe_id FROM client_order_lines WHERE order_id='o1'")
    ceny = {"waluta": "EUR", "ceny": {f"{l['product_type_id']}|{l['recipe_id']}": 3.0}}
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 180.0, "invoice_no": "FS 1/12/2026", "ceny_wz": ceny}], FORMA, hdi_fv=True)
    return kurs


def _stan():
    return (query_all("SELECT id, qty_available, qty_shipped FROM finished_goods ORDER BY id"),
            query_all("SELECT id, number, lines FROM wz_documents WHERE doc_series='WM'"),
            query_all("SELECT id, items, totals FROM hdi_documents WHERE scope='calosc'"),
            query_one("SELECT count(*) n FROM stock_movements")["n"])


def _cmr():
    return {r["scope"]: (r["payload"]["gross_kg"], r["payload"]["attachments"]["invoice_no"], r["number"])
            for r in query_all("SELECT scope, payload, number FROM cmr_documents WHERE COALESCE(status,'')<>'anulowany'")}


def test_mniej_na_fakture_te_same_numery_stan_nietkniety_i_nowa_faktura(wystawiony):
    przed, cmr = _stan(), _cmr()
    wz = query_one("SELECT id, number FROM wz_documents WHERE doc_series='WZ'")
    with pytest.raises(HTTPException) as e:
        zmiana.zmien(wystawiony, "o1", 60.0)
    assert e.value.status_code == 409 and "FS 1/12/2026" in e.value.detail
    r = zmiana.zmien(wystawiony, "o1", 60.0, operator="biuro", korekta=True)
    assert (r["kg_fv"], r["do_korekty"], r["wz"]["number"]) == (60.0, "FS 1/12/2026", wz["number"])
    w = query_one("SELECT * FROM wz_documents WHERE id=%s", (wz["id"],))
    assert (w["valued"], float(w["total_value"]), w["lines"][0]["total_kg"]) == (True, 720.0, 240.0)
    [h] = query_all("SELECT totals FROM hdi_documents WHERE scope='fv'")
    assert h["totals"]["kg"] == 60.0 and _stan() == przed
    assert _cmr() == {"calosc": (300.0, "", cmr["calosc"][2]), "fv": (60.0, "", cmr["fv"][2])}
    synchronizuj_wz()
    ksiega = "SELECT numer, kwota FROM rozl_dokumenty WHERE usuniety_at IS NULL ORDER BY ksiega, numer"
    assert [(d["numer"], float(d["kwota"])) for d in query_all(ksiega)] == [("FS 1/12/2026", 576.0), (wz["number"], 720.0)]

    with pytest.raises(HTTPException):
        _zlec(wystawiony, 90.0)                     # faktura musi mieć te same sztuki co papiery
    _faktura(_zlec(wystawiony, 60.0), "FS 2/12/2026", 192)
    assert {v[1] for v in _cmr().values()} == {"FS 2/12/2026"}
    assert [(d["numer"], float(d["kwota"])) for d in query_all(ksiega)] == [("FS 2/12/2026", 192.0), (wz["number"], 720.0)]
    with pytest.raises(HTTPException):
        _zlec(wystawiony, 60.0)                     # nadal nigdy dwie faktury


def test_wszystko_na_wz_a_potem_z_powrotem_na_fakture(wystawiony):
    r = zmiana.zmien(wystawiony, "o1", 0.0, korekta=True)
    assert r["kg_fv"] == 0 and set(_cmr()) == {"calosc"} and r["hdi"] is None
    assert query_all("SELECT 1 FROM rozl_dokumenty WHERE ksiega='fv' AND usuniety_at IS NULL") == []
    r = zmiana.zmien(wystawiony, "o1", 300.0)
    assert r["wz"] is None and _cmr()["fv"][0] == 300.0
    assert query_all("SELECT 1 FROM wz_documents WHERE doc_series='WZ' AND status<>'anulowany'") == []


def test_faktura_spoza_protrimy_numer_wpisany_recznie(kurs):  # noqa: F811
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 180.0, "invoice_no": "FS 7/12/2026"}], FORMA, hdi_fv=True)
    assert zmiana.stan(kurs, "o1")["faktura"] == "FS 7/12/2026"
    with pytest.raises(HTTPException):
        zmiana.zmien(kurs, "o1", 60.0)
    assert zmiana.zmien(kurs, "o1", 60.0, korekta=True)["do_korekty"] == "FS 7/12/2026"
    k = zmiana.dla_kursu(kurs)["o1"]
    assert (k["stare"], k["kg"], k["czeka"]) == (["FS 7/12/2026"], 60.0, True)
    with pytest.raises(HTTPException):
        zmiana.wpisz_numer(kurs, "o1", "FS 7/12/2026")
    zmiana.wpisz_numer(kurs, "o1", "FS 8/12/2026")
    assert {v[1] for v in _cmr().values()} == {"FS 8/12/2026"} and zmiana.dla_kursu(kurs)["o1"]["czeka"] is False
    assert [r["numer"] for r in query_all("SELECT numer FROM rozl_dokumenty WHERE ksiega='fv' AND usuniety_at IS NULL")] == ["FS 8/12/2026"]
    with pytest.raises(HTTPException):
        _zlec(kurs, 60.0)                           # numer już jest, druga faktura nie powstanie


def test_stan_okna_i_nowa_cena_na_wz(wystawiony):
    s = zmiana.stan(wystawiony, "o1")
    [rodzaj] = {l["rodzaj"] for l in s["linie"]}
    assert (s["kg"], s["kg_fv"], s["faktura"], s["cennik"]["ceny"]["EUR"][rodzaj]) == (300.0, 180.0, "FS 1/12/2026", 3.0)
    r = zmiana.zmien(wystawiony, "o1", 60.0, korekta=True, ceny_wz={"waluta": "EUR", "ceny": {rodzaj: 2.5}, "kurs": 4.2})
    assert float(r["wz"]["total_value"]) == 600.0


def test_ten_sam_podzial_i_niewystawione_papiery_odrzucone(wystawiony):
    with pytest.raises(HTTPException) as e:
        zmiana.zmien(wystawiony, "o1", 180.0, korekta=True)
    assert "taki sam" in e.value.detail and svc.faktury_kursu(wystawiony)[0]["status"] == "wystawiona"
    execute("UPDATE loading_orders SET wz_status='do_wystawienia'")
    with pytest.raises(HTTPException):
        zmiana.zmien(wystawiony, "o1", 60.0, korekta=True)
