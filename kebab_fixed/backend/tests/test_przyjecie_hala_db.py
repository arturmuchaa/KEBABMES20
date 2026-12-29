"""Przyjęcie dostawy na HMI magazynu: kto czeka, co się zapisuje, czego nie wolno ruszyć."""
from datetime import date, timedelta

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.auth.permissions import permission_for_path
from app.db import execute, query_all, query_one
from app.models.reception_checks import PrzyjecieHalaIn, ReceptionCheckIn
from app.services import przyjecie_hala_service as svc
from app.services.reception_checks_service import get_check, save_check
from app.services.receptions_service import list_receptions
from app.services.signatures_service import sign, signatures_for
from app.utils.ids import now_iso
from app.utils.passwords import hash_secret

DANE = {"visual": "bz", "tempChamber": 2.5, "tempMeat": 0, "kgMatch": "bz", "verdict": "K",
        "retE2": 300, "retH1": 8, "workerId": "w-mag", "pin": "4321"}


def _dto(**k):
    return PrzyjecieHalaIn.model_validate({**DANE, **k})


def _osoba(wid="w-mag", wykonal=True):
    execute("INSERT INTO workers (id, name, full_name, role, active, pin_hash, can_sign_performed, can_sign_checked) "
            "VALUES (%s,%s,'Jan Testowy','WORKER',true,%s,%s,true)", (wid, wid, hash_secret("4321"), wykonal))
    execute("INSERT INTO signature_samples (worker_id, png, created_at) VALUES (%s,'data:image/png;base64,AA',%s)", (wid, now_iso()))


def _dostawa(rid="rec-h1", dni=0, status="active", created=None):
    execute("INSERT INTO receptions (id, reception_no, reception_seq, reception_period, received_date, "
            "supplier_id, supplier_name, created_at) VALUES (%s,%s,%s,'2026-12',%s,'sup-x','DROBEX TEST',%s)",
            (rid, f"7/{rid}", query_one("SELECT count(*) + 1 AS n FROM receptions")["n"], date.today() - timedelta(days=dni), created or now_iso()))
    execute("INSERT INTO raw_batches (id, internal_batch_no, internal_batch_seq, kg_received, kg_available, "
            "received_date, reception_id, containers_count, pallets_h1, status) "
            "VALUES (%s,%s,1,6000,6000,%s,%s,400,10,%s)", (f"b-{rid}", f"P-{rid}", date.today(), rid, status))
    execute("INSERT INTO reception_supplier_batches (id, reception_id, raw_batch_id, supplier_batch_no, kg, seq) "
            "VALUES (%s,%s,%s,'112819',6000,1)", (f"s-{rid}", rid, f"b-{rid}"))
    return rid


def test_nowa_dostawa_czeka_i_niesie_partie_i_nosniki(db):
    _dostawa()
    d, = svc.lista()["czekaja"]
    assert (d["supplier"], d["kg"], d["containers"], d["palletsH1"]) == ("DROBEX TEST", 6000, 400, 10)
    assert d["batches"][0]["supplierBatches"][0]["no"] == "112819"


def test_nie_czekaja_stare_anulowane_i_z_pelna_kontrola_biura(db):
    _dostawa("rec-stara", dni=5)
    _dostawa("rec-anul", status="cancelled")
    _dostawa("rec-biuro")
    save_check("rec-biuro", ReceptionCheckIn.model_validate(DANE))
    assert svc.lista()["czekaja"] == []


def test_dostawa_sprzed_wlaczenia_nie_mruga(db):
    _dostawa(created="2020-01-01T00:00:00+00:00")
    execute("INSERT INTO app_settings (key, value) VALUES (%s, to_jsonb(now()::text)) "
            "ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", (svc.PROG_KEY,))
    try:
        assert svc.lista()["czekaja"] == []
    finally:
        execute("DELETE FROM app_settings WHERE key=%s", (svc.PROG_KEY,))


def test_przyjecie_zapisuje_haccp_puste_i_podpis_bez_ruszania_stanu_i_salda(db):
    _osoba()
    rid = _dostawa()
    przed = query_all("SELECT kg_received, kg_available, containers_count FROM raw_batches")
    out = svc.przyjmij(rid, _dto())
    assert (out["hall"]["retE2"], out["hall"]["acceptedBy"], out["hall"]["checked"]) == (300, "Jan Testowy", False)
    k = get_check(rid)
    assert (k["tempMeat"], k["tempChamber"], k["status"]) == (0.0, 2.5, "komplet")
    p, = signatures_for("reception_check", rid)
    assert (p["role"], p["signerName"], p["active"]) == ("wykonal", "Jan Testowy", True)
    assert query_all("SELECT kg_received, kg_available, containers_count FROM raw_batches") == przed
    assert query_one("SELECT count(*) AS n FROM container_movements")["n"] == 0
    assert svc.lista()["czekaja"] == []
    sign("reception_check", rid, "sprawdzil", "w-mag", "4321")            # biuro zatwierdza
    assert svc.lista()["przyjete"][0]["hall"]["checked"]


def test_historia_pokazuje_zapisane_z_partiami_i_wynikiem_bez_czekajacych(db):
    _osoba()
    rid = _dostawa()
    _dostawa("rec-czeka")
    _dostawa("rec-biuro", dni=5)                                          # kontrola tylko z biura
    _dostawa("rec-anul", status="cancelled")
    _dostawa("rec-dawna", dni=svc.HISTORIA_DNI + 1)
    svc.przyjmij(rid, _dto(kgMatch="N", ncDescription="Brak 1 palety", ncAction="Przyjęto warunkowo"))
    h = svc.historia()
    assert [d["id"] for d in h] == [rid, "rec-biuro"]
    assert h[0]["batches"][0]["supplierBatches"][0]["no"] == "112819" and h[0]["batches"][0]["containers"] == 400
    assert (h[0]["check"]["tempMeat"], h[0]["check"]["tempChamber"], h[0]["check"]["ncDescription"]) == (0.0, 2.5, "Brak 1 palety")
    assert h[0]["hall"]["acceptedBy"] == "Jan Testowy"
    assert h[1]["hall"] is None and h[1]["check"]["tempMeat"] is None
    assert permission_for_path("/api/magazyn/przyjecia/historia") == "wydanie"


def test_zly_pin_i_brak_uprawnienia_nic_nie_zapisuja(db):
    _osoba(); _osoba("w-bez", wykonal=False)
    rid = _dostawa()
    for zmiana in ({"pin": "0000"}, {"workerId": "w-bez"}):
        with pytest.raises(HTTPException) as e:
            svc.przyjmij(rid, _dto(**zmiana))
        assert e.value.status_code == 403
    assert get_check(rid)["status"] == "brak" and len(svc.lista()["czekaja"]) == 1
    assert [o["id"] for o in svc.osoby()] == ["w-mag"]


def test_drugi_panel_nie_nadpisuje_temperatur(db):
    _osoba()
    rid = _dostawa()
    svc.przyjmij(rid, _dto())
    with pytest.raises(HTTPException) as e:
        svc.przyjmij(rid, _dto(tempMeat=3.9))
    assert e.value.status_code == 409 and get_check(rid)["tempMeat"] == 0.0


def test_niezgodnosc_wymaga_opisu_a_anulowanej_nie_da_sie_przyjac(db):
    _osoba()
    rid = _dostawa()
    with pytest.raises(HTTPException) as e:
        svc.przyjmij(rid, _dto(verdict="N"))
    assert e.value.status_code == 422
    assert svc.przyjmij(rid, _dto(verdict="N", ncAction="Zwrot do dostawcy"))["hall"]["verdict"] == "N"
    with pytest.raises(HTTPException) as e:
        svc.przyjmij(_dostawa("rec-an", status="cancelled"), _dto())
    assert e.value.status_code == 409


def test_bez_temperatury_nie_ma_przyjecia():
    with pytest.raises(ValidationError):
        PrzyjecieHalaIn.model_validate({k: v for k, v in DANE.items() if k != "tempMeat"})


def test_biuro_widzi_na_liscie_kto_przyjal_i_co_czeka(db):
    _osoba(); _dostawa("rec-a"); _dostawa("rec-b")
    svc.przyjmij("rec-a", _dto())
    w = {r["id"]: r for r in list_receptions()}
    assert w["rec-a"]["hall"]["retE2"] == 300 and not w["rec-a"]["hallPending"]
    assert w["rec-b"]["hall"] is None and w["rec-b"]["hallPending"]


def test_hala_ma_dostep_a_formularz_dostawy_zostaje_w_biurze():
    assert permission_for_path("/api/magazyn/przyjecia") == "wydanie"
    assert permission_for_path("/api/magazyn/przyjecia/x", "POST") == "wydanie"
    assert permission_for_path("/api/receptions/x", "PUT") == "office"
