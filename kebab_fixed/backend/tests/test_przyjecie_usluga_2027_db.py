"""Od 2027 roku towar na usługę dostaje zwykły numer partii i przyjęcia (właściciel 2.01.2027).

Seria z literą „U” jest wygaszona: zostaje tylko przy dostawach z datą do końca 2026.
Cudzy towar nie ma ceny zakupu, więc nie zaniża średnich i nie udaje kosztu 0 zł.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.models.receptions import ReceptionCreate, ReceptionUpdate
from app.services.raw_batches_service import cancel_batch, next_batch_number
from app.services.receptions_service import create_reception, next_delivery_number, update_reception
from app.services.stan_surowca_service import ceny_zakupu
from app.utils.ids import now_iso


@pytest.fixture(autouse=True)
def _dostawca(db):
    execute("INSERT INTO suppliers (id, code, name, nip, active, created_at) "
            "VALUES ('sup1','SUP1','KLIENT USŁUGOWY','5130064478',true,%s)", (now_iso(),))


def _grupa(**kw):
    return dict(dict(kgReceived=700.0, supplierBatches=[dict(
        supplierBatchNo="P1", kg=700.0, slaughterDate="2027-01-01", expiryDate="2027-01-08")]), **kw)


def _przyjmij(usluga=True, **kw):
    dto = dict(receivedDate="2027-01-02", supplierId="sup1", materialTypeId="mat-mieso-zs",
               pricePerKg=0 if usluga else 10, isService=usluga, groups=[_grupa()])
    dto.update(kw)
    return create_reception(ReceptionCreate.model_validate(dto))


def _edytuj(out, **kw):
    dto = dict(receivedDate="2027-01-02", materialTypeId="mat-mieso-zs", pricePerKg=0,
               groups=[_grupa(batchId=b["id"]) for b in out["batches"]])
    dto.update(kw)
    return update_reception(out["reception"]["id"], ReceptionUpdate.model_validate(dto))


def _nr(out):
    return out["reception"]["reception_no"], out["batches"][0]["internal_batch_no"]


def test_usluga_idzie_w_jednej_serii_ze_zwyklymi_dostawami(db):
    assert _nr(_przyjmij(usluga=False)) == ("1/01", "1")
    assert next_batch_number(is_service=True, dzien="2027-01-02")["suggestedBatchNo"] == "2"
    assert next_delivery_number("2027-01-02", True)["nextNo"] == "2/01"
    out = _przyjmij()
    assert _nr(out) == ("2/01", "2")
    assert out["reception"]["is_service"] is True and out["batches"][0]["is_service"] is True
    assert _nr(_przyjmij(usluga=False)) == ("3/01", "3")
    assert query_one("SELECT lot_no FROM meat_stock WHERE lot_no='2'")


def test_usluga_nie_ma_ceny_nawet_gdy_ktos_ja_przysle(db):
    out = _przyjmij(pricePerKg=9)
    assert out["batches"][0]["price_per_kg"] is None
    assert ceny_zakupu() == {}


def test_usluga_na_kazdym_surowcu(db):
    assert _nr(_przyjmij(materialTypeId="mat-cwiartka")) == ("1/01", "1")


def test_numery_z_litera_u_sa_wygaszone(db):
    with pytest.raises(HTTPException) as e:
        _przyjmij(receptionNo="1/01U")
    assert e.value.status_code == 400
    with pytest.raises(HTTPException) as e:
        _przyjmij(groups=[_grupa(internalBatchNo="1U")])
    assert e.value.status_code == 400
    assert not query_all("SELECT 1 FROM raw_batches")


def test_reczny_numer_nie_powtorzy_sie_miedzy_usluga_a_zwykla(db):
    _przyjmij(receptionNo="1/01")
    with pytest.raises(HTTPException) as e:
        _przyjmij(usluga=False, receptionNo="1/01")
    assert e.value.status_code == 409


def test_anulowana_usluga_oddaje_numery_wspolnej_serii(db):
    out = _przyjmij()
    cancel_batch(out["batches"][0]["id"])
    assert _nr(_przyjmij(usluga=False)) == ("1/01", "1")


def test_zapomniany_znacznik_mozna_dolozyc_i_zdjac_w_edycji(db):
    out = _przyjmij(usluga=False)
    bid = out["batches"][0]["id"]
    stan = lambda: query_one("SELECT b.is_service AS b, r.is_service AS r, b.price_per_kg AS cena, b.internal_batch_no AS nr "
                             "FROM raw_batches b JOIN receptions r ON r.id=b.reception_id WHERE b.id=%s", (bid,))
    _edytuj(out, isService=True)
    assert (stan()["b"], stan()["r"], stan()["cena"], stan()["nr"]) == (True, True, None, "1")
    # Starszy program nie przysyła znacznika — nic się nie zmienia, także brak ceny.
    _edytuj(out, pricePerKg=0)
    assert (stan()["b"], stan()["cena"]) == (True, None)
    _edytuj(out, isService=False, pricePerKg=10)
    assert (stan()["b"], stan()["r"], float(stan()["cena"])) == (False, False, 10.0)


def test_znacznik_mozna_dolozyc_takze_gdy_mieso_poszlo_do_masowania(db):
    out = _przyjmij(usluga=False)
    execute("UPDATE meat_stock SET kg_available=500, kg_used=200 WHERE lot_no='1'")
    _edytuj(out, isService=True)
    b = query_one("SELECT is_service, price_per_kg, kg_received FROM raw_batches WHERE id=%s", (out["batches"][0]["id"],))
    assert (b["is_service"], b["price_per_kg"], float(b["kg_received"])) == (True, None, 700.0)


def test_dostawa_z_2026_zostaje_w_starej_serii(db):
    out = _przyjmij(receivedDate="2026-12-31")
    assert _nr(out) == ("1/12U", "48U")
    with pytest.raises(HTTPException) as e:
        _edytuj(out, receivedDate="2026-12-31", isService=False, pricePerKg=10)
    assert e.value.status_code == 400
