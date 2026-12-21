"""Papiery z podziału przed załadunkiem (właściciel 21.12.2026): WZ klienta, HDI i CMR
z rozpisu, bez WM i bez ruchu stanu; po skanie Papiery kursu przejmują te same numery."""
import pytest
from fastapi import HTTPException

from app.db import query_all, query_one
from app.services import order_split_service as podzial
from app.services import split_documents_service as dokumenty
from tests.test_hdi_preliminary_db import before_loading, scan, warehouse_state
from tests.partial_loading_helpers import finalize_loading
from tests.test_partial_shipment_documents_db import issue


def _stan_magazynu():
    return {t: query_all(f"SELECT * FROM {t} ORDER BY id") for t in (
        "finished_goods", "finished_units", "stock_movements", "order_pallets")}


def test_komplet_bez_skanu_daje_papiery_bez_wm_i_bez_ruchu_stanu(db):
    before_loading(ordered=160, loaded=160)
    podzial.zapisz_podzial("o1", 1600)
    przed = _stan_magazynu()
    r = dokumenty.wystaw_komplet_z_podzialu("o1", {}, True)
    assert r["przedZaladunkiem"] is True
    assert r["wm"] is None
    assert r["wz"]["number"] and r["hdi_calosc"]["number"] and r["hdi_fv"]["number"]
    assert len(r["cmr"]) == 2
    assert _stan_magazynu() == przed
    assert query_one("SELECT status FROM client_orders WHERE id='o1'")["status"] != "done"
    wz = query_one("SELECT przed_zaladunkiem, loading_id, doc_series FROM wz_documents WHERE id=%s", (r["wz"]["id"],))
    assert (wz["przed_zaladunkiem"], wz["loading_id"], wz["doc_series"]) == (True, None, "WZ")
    assert query_all("SELECT id FROM wz_documents WHERE doc_series='WM'") == []
    # drugi klik — te same numery
    r2 = dokumenty.wystaw_komplet_z_podzialu("o1", {}, True)
    assert r2["wz"]["id"] == r["wz"]["id"]
    assert [c["id"] for c in r2["cmr"]] == [c["id"] for c in r["cmr"]]
    assert r2["hdi_calosc"]["id"] == r["hdi_calosc"]["id"]


def test_bez_zapisanego_podzialu_odmowa(db):
    before_loading(ordered=160, loaded=160)
    with pytest.raises(HTTPException, match="podział"):
        dokumenty.wystaw_komplet_z_podzialu("o1", {}, False)


def test_po_skanie_papiery_kursu_przejmuja_te_same_numery_i_zdejmuja_stan(db):
    before_loading(ordered=160, loaded=160)
    podzial.zapisz_podzial("o1", 1600)
    wstepne = dokumenty.wystaw_komplet_z_podzialu("o1", {}, True)
    scan()
    kurs = finalize_loading("v1", ["o1"], plate="TEST 123")
    docs = issue(kurs["loading_id"], kg=1600)
    assert docs["wz"]["id"] == wstepne["wz"]["id"]
    assert sorted(c["id"] for c in docs["cmr"]) == sorted(c["id"] for c in wstepne["cmr"])
    assert docs["hdi_calosc"]["id"] == wstepne["hdi_calosc"]["id"]
    assert docs["hdi_fv"]["id"] == wstepne["hdi_fv"]["id"]
    assert docs["wm"]["number"]
    wz = query_one("SELECT przed_zaladunkiem, loading_id FROM wz_documents WHERE id=%s", (docs["wz"]["id"],))
    assert (wz["przed_zaladunkiem"], wz["loading_id"]) == (False, kurs["loading_id"])
    cmr = query_all("SELECT przed_zaladunkiem, loading_id FROM cmr_documents ORDER BY id")
    assert all((c["przed_zaladunkiem"], c["loading_id"]) == (False, kurs["loading_id"]) for c in cmr)
    assert len(query_all("SELECT id FROM wz_documents WHERE doc_series='WZ'")) == 1
    assert query_all("SELECT id FROM stock_movements") != []


def test_zaladunek_w_toku_idzie_zwykla_sciezka(db):
    before_loading(ordered=160, loaded=160)
    podzial.zapisz_podzial("o1", 1600)
    scan()                                   # palety na aucie, kurs niezakończony
    r = dokumenty.wystaw_komplet_z_podzialu("o1", {}, True)
    assert r.get("przedZaladunkiem") is not True
    assert r["wm"]["number"]


def test_papiery_kursu_podpowiadaja_kg_fv_z_zapisanego_podzialu(db):
    from app.services import loading_service as loading
    before_loading(ordered=160, loaded=160)
    podzial.zapisz_podzial("o1", 1600)
    dokumenty.wystaw_komplet_z_podzialu("o1", {}, True)
    scan()
    kurs = finalize_loading("v1", ["o1"], plate="TEST 123")
    poz = loading.zaladunek(kurs["loading_id"])["pozycje"][0]
    assert poz["kg_fv_podzial"] == 1600


def test_anulowanie_papierow_przed_zaladunkiem_pozwala_poprawic_podzial(db):
    before_loading(ordered=160, loaded=160)
    podzial.zapisz_podzial("o1", 1600)
    r = dokumenty.wystaw_komplet_z_podzialu("o1", {}, True)
    with pytest.raises(HTTPException):
        podzial.zapisz_podzial("o1", 800)      # papiery wystawione — najpierw anuluj
    przed = _stan_magazynu()
    dokumenty.anuluj_dokumenty_podzialu("o1")
    assert query_one("SELECT status FROM wz_documents WHERE id=%s", (r["wz"]["id"],))["status"] == "anulowany"
    assert _stan_magazynu() == przed
    podzial.zapisz_podzial("o1", 800)
    r2 = dokumenty.wystaw_komplet_z_podzialu("o1", {}, True)
    assert r2["wz"]["id"] != r["wz"]["id"]


def test_papiery_przed_zaladunkiem_nie_zawyzaja_pokrycia_zamowienia(db):
    from app.services.orders_service import _pokrycie_zamowien
    before_loading(ordered=160, loaded=160)
    podzial.zapisz_podzial("o1", 1600)
    przed = _pokrycie_zamowien()
    dokumenty.wystaw_komplet_z_podzialu("o1", {}, True)
    assert _pokrycie_zamowien() == przed
