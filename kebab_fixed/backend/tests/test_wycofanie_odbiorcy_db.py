"""Wycofanie z rynku — edycja sprawy, odbiorcy, bilans, termin 24 h, zakończenie, test 4 h (dane fikcyjne)."""
import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.db import execute, query_all
from app.models.wycofanie import NowyOdbiorcaDto, OdbiorcaDto, SprawaDto
from app.services.wycofanie import sprawy


@pytest.fixture
def s(db):
    execute("DELETE FROM sequences WHERE key LIKE 'recall_%%'")
    execute("INSERT INTO recipes (id, name, active, shelf_life_days) VALUES ('r1','TEST',true,364)")
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name) VALUES ('rb743','743','X','Mięso')")
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, qty, qty_available, qty_shipped, kg_per_unit, total_kg, produced_date) "
            "VALUES ('f1','271126 743','r1','TEST',30,10,20,20,600,'2026-11-27')")
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, status, items, issue_date, scope) VALUES "
            "('h1','52/11/26',52,'2026-11','Klient Testowy','wstepny',%s,'27.11.2026','calosc')",
            (json.dumps([{"kg": 400, "qty": 20, "name": "KEBAB", "batches": [{"partia": "271126 743", "qty": 20}]}]),))
    return sprawy.zaloz("partia_wyrobu", "271126 743", "wycofanie", "am")


def test_edycja_sprawy_zapisuje_zdarzenie(s):
    out = sprawy.zmien(s["id"], SprawaDto(reason_kind="biologiczna", reason_text="Listeria w próbce", phone_24h="+48 600 111 222"), "am")
    assert out["reason_kind"] == "biologiczna" and out["phone_24h"] == "+48 600 111 222"
    assert any("Przyczyna" in z["text"] for z in out["zdarzenia"])


def test_bilans_z_odbiorcow_i_zakladu(s):
    [o] = s["odbiorcy"]
    sprawy.zmien_odbiorce(s["id"], o["id"], OdbiorcaDto(returned_szt=12, utilized_szt=5, unrecoverable_szt=3), "am")
    out = sprawy.zmien(s["id"], SprawaDto(plant_blocked_szt=10), "am")
    b = out["bilans"]
    assert (b["wyprodukowano"], b["u_odbiorcow_zwrocono"], b["u_odbiorcow_zutylizowano"], b["nieodzyskiwalne"], b["w_zakladzie_zablokowano"], b["nierozliczone"]) == (30, 12, 5, 3, 10, 0)


def test_ujemne_ilosci_odrzucone(s):
    with pytest.raises(ValidationError):
        OdbiorcaDto(returned_szt=-1)


def test_termin_24h_liczony_od_wyslania(s):
    [o] = s["odbiorcy"]
    sprawy.zmien_odbiorce(s["id"], o["id"], OdbiorcaDto(notified_at=(datetime.now(timezone.utc) - timedelta(hours=23)).isoformat(), notified_how="telefon"), "am")
    assert sprawy.sprawa(s["id"])["odbiorcy"][0]["po_terminie"] is False
    sprawy.zmien_odbiorce(s["id"], o["id"], OdbiorcaDto(notified_at=(datetime.now(timezone.utc) - timedelta(hours=25)).isoformat()), "am")
    assert sprawy.sprawa(s["id"])["odbiorcy"][0]["po_terminie"] is True
    sprawy.zmien_odbiorce(s["id"], o["id"], OdbiorcaDto(confirmed_at=datetime.now(timezone.utc).isoformat(), confirmed_by="p. Nowak"), "am")
    assert sprawy.sprawa(s["id"])["odbiorcy"][0]["po_terminie"] is False


def test_dopisanie_odbiorcy(s):
    out = sprawy.dopisz_odbiorce(s["id"], NowyOdbiorcaDto(name="Hurtownia Dodatkowa", phone="+48 700 000 000", shipped_szt=0), "am")
    assert [o["name"] for o in out["odbiorcy"]] == ["Klient Testowy", "Hurtownia Dodatkowa"]
    assert any("Dopisano odbiorcę Hurtownia Dodatkowa" in z["text"] for z in out["zdarzenia"])


def test_zakonczenie_nierozliczonej_wymaga_wyjasnienia(s):
    with pytest.raises(HTTPException) as e:
        sprawy.zakoncz(s["id"], None, "am")
    assert e.value.status_code == 409 and e.value.detail["nierozliczone"] == 30 and e.value.detail["wymaga_uwag"] is True
    out = sprawy.zakoncz(s["id"], "towar skonsumowany, potwierdzone telefonicznie", "am")
    assert out["status"] == "zakonczona" and out["close_note"].startswith("towar")
    with pytest.raises(HTTPException) as e2:
        sprawy.zmien(s["id"], SprawaDto(reason_text="x"), "am")
    assert e2.value.status_code == 409


def test_zakonczenie_rozliczonej_bez_uwag(s):
    [o] = s["odbiorcy"]
    sprawy.zmien_odbiorce(s["id"], o["id"], OdbiorcaDto(returned_szt=20), "am")
    sprawy.zmien(s["id"], SprawaDto(plant_blocked_szt=10), "am")
    assert sprawy.zakoncz(s["id"], None, "am")["status"] == "zakonczona"


def test_czas_testu(db):
    execute("DELETE FROM sequences WHERE key LIKE 'recall_%%'")
    execute("INSERT INTO recipes (id, name, active) VALUES ('r1','TEST',true)")
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, qty, qty_available, qty_shipped, kg_per_unit, total_kg, produced_date) "
            "VALUES ('f1','271126 743','r1','TEST',5,5,0,20,100,'2026-11-27')")
    t = sprawy.zaloz("partia_wyrobu", "271126 743", "test", "am")
    execute("UPDATE recall_cases SET started_at = now() - interval '3 hours' WHERE id=%s", (t["id"],))
    sprawy.zmien(t["id"], SprawaDto(plant_blocked_szt=5), "am")
    out = sprawy.zakoncz(t["id"], None, "am")
    assert 179 <= out["czas_min"] <= 181 and out["w_terminie"] is True
    execute("UPDATE recall_cases SET started_at = closed_at - interval '5 hours' WHERE id=%s", (t["id"],))
    assert sprawy.sprawa(t["id"])["w_terminie"] is False
