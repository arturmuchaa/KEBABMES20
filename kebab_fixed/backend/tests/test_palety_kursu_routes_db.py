"""Druk palet w dokumentach kursu i zamówienia + trasy poprawki i PDF (spec 2026-12-19)."""
import pytest
from fastapi import HTTPException

from app.routes import containers as route
from app.routes import wz as wz_route
from app.services import loading_service as loading
from app.services import orders_service
from app.services.container_docs_service import settle_doc
from tests.test_palety_po_zaladunku_db import _baza, _kurs, _saldo

pytestmark = pytest.mark.usefixtures("db")


def _po_kursie():
    _baza(); _kurs(["euro", "euro"])
    return loading.finalize_loading("v1", ["o1"])


def test_dokumenty_zamowienia_maja_palety():
    _po_kursie()
    palety = orders_service.order_documents("o1")["palety"]
    assert len(palety) == 1
    p = palety[0]
    assert p["kind"] == "palety_kursu" and p["status"] == "oczekuje" and p["number"]
    assert p["lines"] == [{"asset_type": "pallet_euro", "in_qty": 2, "out_qty": 0}]
    assert p["balance_after"]["pallet_euro"] == -2 and p["date"]


def test_zaladunek_ma_palety():
    out = _po_kursie()
    poz = loading.zaladunek(out["loading_id"])["pozycje"][0]
    assert [p["id"] for p in poz["palety"]] == [out["orders"][0]["palety"]["doc_id"]]


def test_inny_klient_w_kursie_nie_widzi_cudzych_palet():
    _baza()
    from app.db import execute
    execute("INSERT INTO clients (id, code, name, display_name) VALUES ('c2','INN','Inna GmbH','INNA')")
    _kurs(["euro"], oid="o1")
    _kurs(["euro", "euro"], oid="o2", order_no="INNA/Z/1/12/26", cid="c2", gid="f2")
    out = loading.finalize_loading("v1", ["o1", "o2"])
    poz = {p["order_id"]: p for p in loading.zaladunek(out["loading_id"])["pozycje"]}
    assert poz["o1"]["palety"][0]["lines"][0]["in_qty"] == 1
    assert poz["o2"]["palety"][0]["lines"][0]["in_qty"] == 2


def test_popraw_wydane_route():
    out = _po_kursie()
    did = out["orders"][0]["palety"]["doc_id"]
    doc = route.popraw_wydane(did, {"liczby": {"pallet_euro": 1}})
    assert doc["lines"][0]["inQty"] == 1 and _saldo() == -1
    settle_doc(did, {"pallet_euro": 1})
    with pytest.raises(HTTPException) as e:
        route.popraw_wydane(did, {"liczby": {"pallet_euro": 2}})
    assert e.value.status_code == 409


def test_pdf_route_404_dla_nieistniejacego():
    with pytest.raises(HTTPException) as e:
        route.doc_pdf("nie-ma")
    assert e.value.status_code == 404


def test_podglad_druku_palet():
    assert wz_route.podglad_druku("pojemniki", "abc")["sciezka"].startswith("/office/pojemniki/abc/druk?pdf=1&render_token=")


def test_lista_drukow_palet_z_zamowieniami():
    out = _po_kursie()
    from app.services.container_docs_service import create_doc, list_docs
    from app.db import query_one
    pid = query_one("SELECT partner_id FROM container_docs WHERE kind='palety_kursu'")["partner_id"]
    create_doc(partner_id=pid, doc_date="2026-12-19", lines=[{"assetType": "e2", "inQty": 5, "outQty": 0}])
    lista = route.list_docs(partner_id="", kind="palety_kursu")
    assert [d["kind"] for d in lista] == ["palety_kursu"]
    assert lista[0]["orders"] == [{"id": "o1", "orderNo": "YALCIN/Z/4/09/26"}]
    assert len(list_docs()) == 2


def test_zestawienie_salda_pdf_z_tej_samej_strony_co_druk_biura(monkeypatch):
    _po_kursie()
    from app.db import query_one
    pid = query_one("SELECT partner_id FROM container_docs WHERE kind='palety_kursu'")["partner_id"]
    adresy = []
    monkeypatch.setattr("app.services.pdf_render.render_url_to_pdf", lambda u: adresy.append(u) or b"%PDF")
    r = route.statement_pdf(partner_id=pid, date_from="2026-12-01", date_to="2026-12-19")
    assert r.body == b"%PDF"
    assert adresy[0].endswith(f"/office/pojemniki/raport/druk?partnerId={pid}&from=2026-12-01&to=2026-12-19&pdf=1")
    assert "SALDO-PALET" in r.headers["content-disposition"]
    with pytest.raises(HTTPException) as e:
        route.statement_pdf(partner_id="nie-ma", date_from="2026-12-01", date_to="2026-12-19")
    assert e.value.status_code == 404
