"""Jedna wysyłka na dwóch fakturach, reszta na WZ (właściciel 2.01.2027). Dane fikcyjne."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import faktury_subiekt_service as svc, zmiana_podzialu_service as zmiana
from app.services.loading_service import wystaw_z_kursu, zaladunek
from tests.test_faktury_subiekt_db import FORMA, PDF, kurs  # noqa: F401

KG = [90.0, 120.0]                          # wyjechało 300 kg (10 × 30), 90 kg zostaje na WZ
CEL = 210.0


def _zlec(k, czesci=KG, cel=CEL, cena=3.2):
    linie = [{"product_type_id": l["product_type_id"], "recipe_id": l["recipe_id"], "price": cena} for l in svc.propozycja(k, "o1", cel)["lines"]]
    return svc.zlec(k, "o1", cel, "EUR", linie, "biuro", czesci=czesci)


def _wystaw(numer, kwota):
    z = svc.pobierz("TEST")
    svc.wynik(z["id"], {"numer": numer, "netto": kwota, "brutto": kwota, "pdf": PDF})
    return z


def test_propozycja_dzieli_sztuki_na_dwie_faktury(kurs):  # noqa: F811
    p = svc.propozycja(kurs, "o1", CEL, czesci=KG)
    assert p["kg"] == CEL and [f["kg"] for f in p["faktury"]] == KG
    assert [sum(l["kg"] for l in f["lines"]) for f in p["faktury"]] == KG
    assert svc.propozycja(kurs, "o1", CEL)["faktury"] == []


@pytest.mark.parametrize("czesci", [[90.0], [90.0, 90.0], [0.0, 210.0], [-30.0, 240.0], [30.0] * 7])
def test_zle_czesci_odrzucone(kurs, czesci):  # noqa: F811
    with pytest.raises(HTTPException) as e:
        svc.propozycja(kurs, "o1", CEL, czesci=czesci)
    assert e.value.status_code == 400


def test_dwie_faktury_jedne_papiery_i_dwie_pozycje_w_saldzie(kurs):  # noqa: F811
    execute("UPDATE clients SET settlement_currency='EUR' WHERE id='c1'")
    f = _zlec(kurs)
    assert f["status"] == "czeka" and f["kg"] == CEL and len(f["czesci"]) == 2
    assert [p["kg"] for p in _wystaw("FS 1/01/2027", 288)["pozycje"]] == [90.0]
    [w] = svc.faktury_kursu(kurs)
    assert w["status"] == "czeka" and w["invoice_no"] == "FS 1/01/2027"
    with pytest.raises(HTTPException):                       # papiery czekają na obie
        wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": CEL, "invoice_no": "FS 1/01/2027"}], FORMA)
    assert [p["kg"] for p in _wystaw("FS 2/01/2027", 384)["pozycje"]] == [120.0]
    assert svc.pobierz("TEST") is None
    [w] = svc.faktury_kursu(kurs)
    assert (w["status"], w["invoice_no"], float(w["invoice_gross"])) == ("wystawiona", "FS 1/01/2027, FS 2/01/2027", 672.0)
    with pytest.raises(HTTPException) as e:                  # trzeciej nie będzie
        _zlec(kurs)
    assert e.value.status_code == 409

    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": CEL, "invoice_no": w["invoice_no"]}], FORMA)
    poz = zaladunek(kurs)["pozycje"][0]
    assert sorted([poz["faktura"]["number"], *(x["number"] for x in poz["faktury"])]) == ["FS 1/01/2027", "FS 2/01/2027"]
    sald = query_all("SELECT numer, kwota::float AS kwota, kg::float AS kg FROM rozl_dokumenty WHERE zrodlo='kurs' ORDER BY numer")
    assert sald == [{"numer": "FS 1/01/2027", "kwota": 288.0, "kg": 90.0}, {"numer": "FS 2/01/2027", "kwota": 384.0, "kg": 120.0}]
    cmr = query_all("SELECT payload->'attachments'->>'invoice_no' AS nr FROM cmr_documents WHERE order_id='o1'")
    assert cmr and {c["nr"] for c in cmr} == {"FS 1/01/2027, FS 2/01/2027"}
    wz = query_one("SELECT lines FROM wz_documents WHERE source_id='o1' AND split_scope='wz_klienta'")
    assert sum(l["total_kg"] if "total_kg" in l else l["qty"] * 30 for l in wz["lines"]) == 90.0


def test_odmowa_drugiej_ponawia_tylko_druga(kurs):  # noqa: F811
    _zlec(kurs); _wystaw("FS 1/01/2027", 288)
    svc.blad(svc.pobierz("TEST")["id"], "Subiekt odmówił", False)
    [w] = svc.faktury_kursu(kurs)
    assert w["status"] == "blad" and "Faktura 2 z 2" in w["error"] and w["invoice_no"] == "FS 1/01/2027"
    with pytest.raises(HTTPException) as e:                  # bez drugiej papiery nie wychodzą
        wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": CEL, "invoice_no": "FS 1/01/2027"}], FORMA)
    assert e.value.status_code == 409
    p = svc.propozycja(kurs, "o1", CEL)
    assert [(f["kg"], f["numer"]) for f in p["faktury"]] == [(90.0, "FS 1/01/2027"), (120.0, "")]
    assert _zlec(kurs, czesci=None)["status"] == "czeka"
    assert [x["kg"] for x in _wystaw("FS 3/01/2027", 384)["pozycje"]] == [120.0]
    assert svc.pobierz("TEST") is None
    assert svc.faktury_kursu(kurs)[0]["invoice_no"] == "FS 1/01/2027, FS 3/01/2027"


def test_druga_wystawiona_recznie_w_subiekcie(kurs):  # noqa: F811
    _zlec(kurs); _wystaw("FS 1/01/2027", 288)
    svc.blad(svc.pobierz("TEST")["id"], "Subiekt odmówił", False)
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": CEL, "invoice_no": "FS 1/01/2027, FS 9/01/2027"}], FORMA)
    assert query_all("SELECT numer, kg::float AS kg FROM rozl_dokumenty WHERE zrodlo='kurs' ORDER BY numer") == [
        {"numer": "FS 1/01/2027", "kg": 90.0}, {"numer": "FS 9/01/2027", "kg": 120.0}]


def test_wycofana_druga_zostaje_do_wystawienia(kurs):  # noqa: F811
    f = _zlec(kurs); _wystaw("FS 1/01/2027", 288)
    svc.anuluj(svc.faktury_kursu(kurs)[0]["id"])
    [w] = svc.faktury_kursu(kurs)
    assert w["status"] == "blad" and w["kg"] == CEL and f["id"]
    assert _zlec(kurs, czesci=None)["status"] == "czeka"


def test_wycofanie_zanim_cokolwiek_powstalo_zwalnia_calosc(kurs):  # noqa: F811
    _zlec(kurs)
    svc.anuluj(svc.faktury_kursu(kurs)[0]["id"])
    assert svc.faktury_kursu(kurs) == [] and svc.pobierz("TEST") is None
    assert _zlec(kurs, czesci=None)["czesci"] == []


def test_zmiana_podzialu_po_papierach_koryguje_obie(kurs):  # noqa: F811
    _zlec(kurs); _wystaw("FS 1/01/2027", 288); _wystaw("FS 2/01/2027", 384)
    obie = "FS 1/01/2027, FS 2/01/2027"
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": CEL, "invoice_no": obie}], FORMA)
    assert zmiana.stan(kurs, "o1")["faktura"] == obie
    assert zmiana.zmien(kurs, "o1", 150.0, operator="biuro", korekta=True)["do_korekty"] == obie
    assert {r["status"] for r in query_all("SELECT status FROM faktury_subiekt")} == {"korygowana"}
    zmiana.wpisz_numer(kurs, "o1", "FS 3/01/2027")
    assert [r["numer"] for r in query_all("SELECT numer FROM rozl_dokumenty WHERE zrodlo='kurs' AND usuniety_at IS NULL")] == ["FS 3/01/2027"]


def test_wyscig_inny_plan_nie_dokleja_faktury(kurs):  # noqa: F811
    _zlec(kurs); svc.pobierz("TEST")
    assert [c["kg"] for c in _zlec_po_probie(kurs)] == KG


def _zlec_po_probie(k):
    with pytest.raises(HTTPException):
        _zlec(k, czesci=[60.0, 150.0])
    return svc.faktury_kursu(k)[0]["czesci"]
