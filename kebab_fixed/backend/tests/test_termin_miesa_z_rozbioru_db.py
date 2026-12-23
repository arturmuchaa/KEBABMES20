"""Mięso z rozbioru ma termin PARTII z przyjęcia, nie „przyjęcie + 7 dni".

Prod 23.12.2026: partia z terminem 26.12 drukowała na zawieszce słupka 29.12,
bo rozbiór liczył 7 dni od przyjęcia. Rozbiór nie przedłuża ważności mięsa.
Testy DB — wymagają TEST_DATABASE_URL (patrz conftest), inaczej skip."""
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from app.db import execute, query_one
from app.models.deboning import DeboningEntryCreate
from app.services.deboning_service import (
    complete_deboning_take, create_deboning_entry, create_deboning_take, weigh_part_deboning_take)
from app.utils.ids import now_iso


def _partia(termin):
    execute(
        "INSERT INTO raw_batches (id, internal_batch_no, internal_batch_seq, supplier_name, kg_received, "
        "kg_available, status, material_type_id, material_name, received_date, expiry_date, created_at) "
        "VALUES ('rb1','441',441,'Dostawca',1000,1000,'active','mat-cwiartka','Ćwiartka z kurczaka',%s,%s,%s)",
        (date.today(), termin, now_iso()))


def _dwa_etapy(meat_type):
    e = create_deboning_take(SimpleNamespace(raw_batch_id="rb1", worker_id="w1", worker_name="DENYS",
                                             kg_taken=15.0, kg_quarter=None, session_id=None))
    return e["id"], SimpleNamespace(kg_meat=7.5, kg_gross=None, tare_cart_kg=None, tare_e2_kg=None,
                                    e2_count=None, weigh_mode="auto", meat_type=meat_type)


def _domkniecie():
    complete_deboning_take(*_dwa_etapy("zs"))


def _domkniecie_bs():
    complete_deboning_take(*_dwa_etapy("bs"))


def _porcja():
    weigh_part_deboning_take(*_dwa_etapy("zs"))


def _jednym_zapisem():
    create_deboning_entry(DeboningEntryCreate(
        rawBatchId="rb1", workerId="w1", workerName="DENYS", kgTaken=75.0, kgMeat=50.0,
        kgGross=56.0, tareE2Kg=6.0, e2Count=3, weighMode="auto"))


@pytest.mark.parametrize("rozbior", [_domkniecie, _domkniecie_bs, _porcja, _jednym_zapisem])
def test_mieso_ma_termin_partii_z_przyjecia(db, rozbior):
    termin = date.today() + timedelta(days=4)
    _partia(termin)
    rozbior()
    assert str(query_one("SELECT expiry_date FROM meat_stock")["expiry_date"])[:10] == termin.isoformat()


def test_partia_bez_terminu_dostaje_przyjecie_plus_7(db):
    _partia(None)
    _domkniecie()
    assert str(query_one("SELECT expiry_date FROM meat_stock")["expiry_date"])[:10] == \
        (date.today() + timedelta(days=7)).isoformat()
