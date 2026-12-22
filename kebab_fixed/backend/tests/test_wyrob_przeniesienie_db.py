"""Przeniesienie pojedynczych sztuk wyrobu gotowego do innego zamówienia — BEZ kartonu.

Właściciel 22.12.2026: „chcę po prostu przenieść pojedyncze sztuki z wyrobu
gotowego i nie tworzyć kartonu". Dane fikcyjne; wymaga TEST_DATABASE_URL.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import orders_service
from app.services import wyrob_przeniesienie_service as svc
from tests.test_biuro_zamowienia_db import _baza, _paleta, _tuleja, _wyrob, _zamowienie

SRC, DST = "YALCIN/Z/4/09/26", "TESTOWY/Z/1/12/26"


def _dwa(cel_qty=5, tuleja=("pk65", "METAL 65CM")):
    """o1 (klient c1) ma 10 szt. na stanie; o2 (inny klient, c2) potrzebuje kilku."""
    _baza(); _zamowienie(); _tuleja("o1"); _wyrob()
    execute("INSERT INTO clients (id, code, name) VALUES ('c2','TST','TESTOWY BAR')")
    _zamowienie(oid="o2", order_no=DST, cid="c2", qty=cel_qty)
    execute("UPDATE client_orders SET client_name='TESTOWY' WHERE id='o2'")
    _tuleja("o2", *tuleja)


def _stan(order_no):
    return query_all("SELECT qty, qty_available, total_kg::float AS kg, client_id, client_name, batch_no, produced_date "
                     "FROM finished_goods WHERE client_order_no=%s ORDER BY qty", (order_no,))


def _odmowa(kod, items, cel="o2"):
    przed = query_all("SELECT id, qty, qty_available, client_order_no FROM finished_goods ORDER BY id")
    with pytest.raises(HTTPException) as e:
        svc.przenies_wyrob(cel, items, "biuro-test")
    assert e.value.status_code == kod
    assert query_all("SELECT id, qty, qty_available, client_order_no FROM finished_goods ORDER BY id") == przed
    return e.value.detail


def test_czesc_partii_przechodzi_bez_kartonu(db):
    _dwa(); _paleta(status="created")
    w = svc.przenies_wyrob("o2", [{"goods_id": "f1", "qty": 5}], "biuro-test")
    assert w["qty"] == 5 and w["targetOrderNo"] == DST
    [src], [dst] = _stan(SRC), _stan(DST)
    assert (src["qty"], src["qty_available"], src["kg"]) == (5, 5, 150)
    assert (dst["qty"], dst["qty_available"], dst["kg"]) == (5, 5, 150)
    assert (dst["client_id"], dst["client_name"]) == ("c2", "TESTOWY")
    assert (dst["batch_no"], dst["produced_date"]) == (src["batch_no"], src["produced_date"])
    # Kartony i zamówienie źródłowe nietknięte: brakujące sztuki się dorabia.
    assert query_all("SELECT id, order_id, status FROM order_pallets") == \
        [{"id": "p1", "order_id": "o1", "status": "created"}]
    assert query_one("SELECT qty FROM order_pallet_items")["qty"] == 10
    assert query_one("SELECT qty FROM client_order_lines WHERE id='o1-l1'")["qty"] == 10


def test_pokrycie_zamowien_widzi_przeniesione_sztuki(db):
    _dwa()
    svc.przenies_wyrob("o2", [{"goods_id": "f1", "qty": 5}], "biuro-test")
    linie = {o["id"]: o["lines"][0] for o in orders_service.list_orders(None)}
    assert linie["o2"]["qty_stock"] == 5
    assert linie["o1"]["qty_stock"] == 5


def test_cala_partia_zmienia_tylko_zamowienie_i_klienta(db):
    _dwa(cel_qty=10)
    svc.przenies_wyrob("o2", [{"goods_id": "f1", "qty": 10}], "biuro-test")
    assert query_all("SELECT id, client_order_no, client_id, qty FROM finished_goods") == \
        [{"id": "f1", "client_order_no": DST, "client_id": "c2", "qty": 10}]


def test_kilka_partii_naraz(db):
    _dwa(cel_qty=8); _wyrob(gid="f2", qty=4)
    w = svc.przenies_wyrob("o2", [{"goods_id": "f1", "qty": 5}, {"goods_id": "f2", "qty": 3}], "biuro-test")
    assert w["qty"] == 8
    assert [r["qty"] for r in _stan(DST)] == [3, 5]


def test_wolny_wyrob_bez_zamowienia(db):
    _dwa(); execute("UPDATE finished_goods SET client_order_no=NULL")
    svc.przenies_wyrob("o2", [{"goods_id": "f1", "qty": 5}], "biuro-test")
    assert [r["qty"] for r in _stan(DST)] == [5]


def test_wiecej_niz_na_stanie_odmowa(db):
    _dwa(cel_qty=20)
    assert "10 szt." in _odmowa(409, [{"goods_id": "f1", "qty": 11}])


def test_ta_sama_partia_dwa_razy_liczy_sie_razem(db):
    _dwa(cel_qty=20)
    _odmowa(409, [{"goods_id": "f1", "qty": 6}, {"goods_id": "f1", "qty": 6}])


def test_wiecej_niz_potrzebuje_zamowienie_odmowa(db):
    _dwa(cel_qty=3)
    assert "3 szt." in _odmowa(409, [{"goods_id": "f1", "qty": 5}])


def test_potrzeba_pomniejszona_o_to_co_juz_przypisane(db):
    _dwa(cel_qty=5)
    svc.przenies_wyrob("o2", [{"goods_id": "f1", "qty": 4}], "biuro-test")
    _odmowa(409, [{"goods_id": "f1", "qty": 2}])


def test_inna_tuleja_odmowa(db):
    _dwa(tuleja=("pk80", "METAL 80CM"))
    assert "METAL 65CM" in _odmowa(409, [{"goods_id": "f1", "qty": 5}])


def test_inna_waga_odmowa(db):
    _dwa(); execute("UPDATE client_order_lines SET kg_per_unit=25 WHERE order_id='o2'")
    _odmowa(409, [{"goods_id": "f1", "qty": 5}])


@pytest.mark.parametrize("status", ["packed", "cold_storage", "loaded", "shipped"])
def test_sztuki_w_spakowanym_kartonie_nie_do_ruszenia(db, status):
    _dwa(); _paleta(status=status, qty=8)
    assert "2 szt." in _odmowa(409, [{"goods_id": "f1", "qty": 5}])
    svc.przenies_wyrob("o2", [{"goods_id": "f1", "qty": 2}], "biuro-test")
    assert [r["qty"] for r in _stan(DST)] == [2]


def test_zamkniete_zamowienie_docelowe_odmowa(db):
    _dwa(); execute("UPDATE client_orders SET status='done' WHERE id='o2'")
    _odmowa(409, [{"goods_id": "f1", "qty": 5}])


@pytest.mark.parametrize("oid", ["o1", "o2"])
def test_wystawione_dokumenty_odmowa(db, oid):
    _dwa()
    execute("INSERT INTO wz_documents (id, number, source_type, source_id, status) "
            "VALUES ('w1','WZ/1/12/26','order',%s,'wystawiony')", (oid,))
    assert "WZ/1/12/26" in _odmowa(409, [{"goods_id": "f1", "qty": 5}])


def test_to_samo_zamowienie_i_puste_odmowa(db):
    _dwa()
    _odmowa(400, [{"goods_id": "f1", "qty": 5}], cel="o1")
    _odmowa(400, [{"goods_id": "f1", "qty": 0}])
    _odmowa(404, [{"goods_id": "nie-ma", "qty": 1}])
