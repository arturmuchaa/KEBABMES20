"""Druk palet z kursu: wydanie −N pod źródłem kurs_palety, zwrot +N, poprawka, anulowanie (spec 2026-12-19)."""
import pytest
from fastapi import HTTPException

from app.db import query_all, query_one, transaction
from app.services.container_docs_service import cancel_doc, get_doc, settle_doc
from app.services.container_ledger_service import partner_balance_cx
from app.services.palety_kursu_service import popraw_wydane, wystaw_palety_kursu
from tests.test_container_docs_db import _partner


def _wystaw(pid, liczby, bez=0, kurs="k1"):
    with transaction() as conn:
        return wystaw_palety_kursu(conn, loading_id=kurs, partner_id=pid, liczby=liczby, bez_wazenia=bez,
                                   vehicle="WGM 12345", data="2026-12-19", kto="test")


def _saldo(pid):
    with transaction() as conn:
        return partner_balance_cx(conn, pid)


def test_wystawienie_ksieguje_minus(db):
    pid = _partner()
    d = _wystaw(pid, {"pallet_euro": 15})
    assert _saldo(pid)["pallet_euro"] == -15
    doc = get_doc(d["id"])
    assert doc["status"] == "oczekuje" and doc["kind"] == "palety_kursu"
    assert doc["balanceAfter"]["pallet_euro"] == -15
    assert [(l["assetType"], l["inQty"], l["outQty"]) for l in doc["lines"]] == [("pallet_euro", 15, 0)]
    assert doc["vehicle"] == "WGM 12345"


def test_ponowne_wystawienie_aktualizuje(db):
    pid = _partner()
    a = _wystaw(pid, {"pallet_euro": 15})
    b = _wystaw(pid, {"pallet_euro": 17})
    assert a["id"] == b["id"]
    assert len(query_all("SELECT id FROM container_docs WHERE kind='palety_kursu'")) == 1
    assert _saldo(pid)["pallet_euro"] == -17
    assert get_doc(a["id"])["balanceAfter"]["pallet_euro"] == -17


def test_inny_kurs_osobny_dokument(db):
    pid = _partner()
    a = _wystaw(pid, {"pallet_euro": 5}, kurs="k1")
    b = _wystaw(pid, {"pallet_euro": 3}, kurs="k2")
    assert a["id"] != b["id"] and _saldo(pid)["pallet_euro"] == -8
    assert get_doc(b["id"])["balanceAfter"]["pallet_euro"] == -8


def test_zwrot_zmniejsza_dlug(db):
    pid = _partner()
    d = _wystaw(pid, {"pallet_euro": 15})
    settle_doc(d["id"], {"pallet_euro": 10})
    assert _saldo(pid)["pallet_euro"] == -5
    assert get_doc(d["id"])["status"] == "rozliczony"


def test_popraw_wydane(db):
    pid = _partner()
    d = _wystaw(pid, {"pallet_euro": 15})
    popraw_wydane(d["id"], {"pallet_euro": 12}, "biuro")
    assert _saldo(pid)["pallet_euro"] == -12
    assert get_doc(d["id"])["lines"][0]["inQty"] == 12
    settle_doc(d["id"], {"pallet_euro": 0})
    with pytest.raises(HTTPException) as e:
        popraw_wydane(d["id"], {"pallet_euro": 10}, "biuro")
    assert e.value.status_code == 409


def test_anulowanie_cofa(db):
    pid = _partner()
    d = _wystaw(pid, {"pallet_euro": 15})
    cancel_doc(d["id"])
    assert _saldo(pid)["pallet_euro"] == 0


def test_bez_wazenia_w_uwagach(db):
    pid = _partner()
    d = _wystaw(pid, {"pallet_euro": 3}, bez=2)
    assert "2 kart. bez ważenia" in get_doc(d["id"])["notes"]


def test_zero_bez_dokumentu(db):
    pid = _partner()
    assert _wystaw(pid, {}) is None
    assert query_one("SELECT count(*) AS n FROM container_docs")["n"] == 0


def test_numeracja_pal_osobna_od_poj(db):
    from app.services.container_docs_service import create_doc
    pid = _partner()
    poj = create_doc(partner_id=pid, doc_date="2026-12-19", lines=[{"assetType": "e2", "inQty": 5, "outQty": 0}])
    a = get_doc(_wystaw(pid, {"pallet_euro": 3}, kurs="k1")["id"])
    b = get_doc(_wystaw(pid, {"pallet_euro": 2}, kurs="k2")["id"])
    poj2 = create_doc(partner_id=pid, doc_date="2026-12-19", lines=[{"assetType": "e2", "inQty": 1, "outQty": 0}])
    assert (poj["number"], poj2["number"]) == ("POJ/1/12/26", "POJ/2/12/26")
    assert (a["number"], b["number"]) == ("PAL/1/12/26", "PAL/2/12/26")
