"""Kości i grzbiety: ważone pojedynczo, na magazynie i na WZ jedna pozycja na partię."""
from app.db import execute, query_all, query_one
from app.services.stan_surowca_service import stan_surowca
from app.services.stock_card_service import stock_card
from app.services.wz_service import cancel_wz, create_manual_wz, stock_raw, update_wz_lines
import pytest
from fastapi import HTTPException


def _dane():
    for no in ("801", "802"):
        execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, kg_received, kg_available, status, "
                "material_type_id, material_name, created_at) VALUES (%s,%s,'DOSTAWCA TESTOWY',1000,0,'active',"
                "'mat-cwiartka','Ćwiartka z kurczaka',now())", (f"rb-{no}", no))
    for i, (lid, no, kind, kg, poj) in enumerate([
            ("k1", "801", "bones", 50, 3), ("k2", "801", "bones", 60, 4), ("k3", "801", "bones", 40, 2),
            ("g1", "801", "backs", 30, 2), ("k9", "802", "bones", 70, 4)]):
        execute("INSERT INTO byproduct_lots (id, raw_batch_id, raw_batch_no, kind, kg, status, containers_available, created_at)"
                " VALUES (%s,%s,%s,%s,%s,'open',%s,%s)", (lid, f"rb-{no}", no, kind, kg, poj, f"2026-12-22T10:0{i}:00+01:00"))
        execute("INSERT INTO stock_movements (id, product_type, batch_id, qty, movement_type, source_type, source_id, created_at)"
                " VALUES (%s,'byproduct',%s,%s,'IN','deboning_settlement','e',%s)", (f"in-{lid}", lid, kg, f"2026-12-22T10:0{i}:00+01:00"))


def _uboczne():
    return {(r["internal_batch_no"], r["name"]): r for r in stock_raw() if r["stock_type"] == "byproduct"}


def _wz(sid, qty, poj=0):
    return create_manual_wz(buyer={"name": "KLIENT", "address": "", "nip": ""}, valued=True, selections=[
        {"stock_type": "byproduct", "stock_id": sid, "name": "Kości", "unit": "kg", "qty": qty, "price": 1.0,
         "batch_no": "801", "containers": poj}])


def _kosci(no="801"):
    r = _uboczne().get((no, "Kości"))
    return (float(r["kg_available"]), r["containers"]) if r else None


def test_jedna_pozycja_na_partie_i_rodzaj(db):
    _dane()
    assert {k: (float(r["kg_available"]), r["containers"]) for k, r in _uboczne().items()} == {
        ("801", "Kości"): (150, 9), ("801", "Grzbiety"): (30, 2), ("802", "Kości"): (70, 4)}
    k = [p for p in stan_surowca()["pozycje"] if p["towar"] == "Kości" and p["partia"] == "801"]
    assert [(p["stanKg"], p["pojemniki"], p["ids"]) for p in k] == [(150, 9, [_uboczne()[("801", "Kości")]["id"]])]


def test_wz_na_cala_partie_to_jedna_linia_i_zeruje_partie(db):
    _dane()
    doc = _wz(_uboczne()[("801", "Kości")]["id"], 150, 9)
    assert len(doc["lines"]) == 1
    assert _kosci() is None
    assert _kosci("802") == (70, 4) and float(_uboczne()[("801", "Grzbiety")]["kg_available"]) == 30
    ruchy = query_all("SELECT batch_id, qty FROM stock_movements WHERE source_type='wz' ORDER BY batch_id")
    assert [(r["batch_id"], float(r["qty"])) for r in ruchy] == [("k1", -50), ("k2", -60), ("k3", -40)]


def test_wz_na_czesc_partii_i_anulowanie_oddaje_wszystko(db):
    _dane()
    doc = _wz(_uboczne()[("801", "Kości")]["id"], 100, 6)
    assert _kosci() == (50, 3)
    cancel_wz(doc["id"])
    assert _kosci() == (150, 9)
    assert {r["id"]: float(r["kg"]) for r in query_all("SELECT id, kg FROM byproduct_lots WHERE raw_batch_no='801' AND kind='bones'")} \
        == {"k1": 50, "k2": 60, "k3": 40}


def test_edycja_wz_w_gore_i_w_dol(db):
    _dane()
    doc = _wz(_uboczne()[("801", "Kości")]["id"], 100, 6)
    update_wz_lines(doc["id"], [{"index": 0, "qty": 140, "containers": 8}])
    assert _kosci() == (10, 1)
    update_wz_lines(doc["id"], [{"index": 0, "qty": 20, "containers": 2}])
    assert _kosci() == (130, 7)
    cancel_wz(doc["id"])
    assert _kosci() == (150, 9)


def test_wiecej_niz_partia_odmowa(db):
    _dane()
    with pytest.raises(HTTPException) as e:
        _wz("k1", 151)
    assert "150" in e.value.detail
    assert _kosci() == (150, 9)
    doc = _wz("k1", 100)
    with pytest.raises(HTTPException):
        update_wz_lines(doc["id"], [{"index": 0, "qty": 151}])


def test_stary_dokument_z_osobnymi_wazeniami_anuluje_sie_poprawnie(db):
    _dane()
    doc = create_manual_wz(buyer={"name": "KLIENT", "address": "", "nip": ""}, valued=False, selections=[
        {"stock_type": "byproduct", "stock_id": i, "name": "Kości", "unit": "kg", "qty": q, "batch_no": "801", "containers": c}
        for i, q, c in (("k1", 50, 3), ("k2", 60, 4))])
    assert _kosci() == (40, 2)
    cancel_wz(doc["id"])
    assert _kosci() == (150, 9)


def test_karta_partii_jedno_wazenie_i_wydania_razem(db):
    _dane()
    sid = _uboczne()[("801", "Kości")]["id"]
    _wz(sid, 100, 6)
    k = stock_card("byproduct", sid)
    assert (k["stock"]["kg_initial"], k["stock"]["kg_available"]) == (150, 50)
    assert [(m["movement_type"], m["qty"]) for m in k["movements"]] == [("IN", 150), ("OUT", -100)]
    assert query_one("SELECT count(*) n FROM byproduct_lots")["n"] == 5
