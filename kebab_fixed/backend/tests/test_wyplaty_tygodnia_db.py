"""Wypłaty tygodnia i wpisywanie godzin w PROTRIMA (24.12.2026). Dane zmyślone."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.models.workers import KgAdjustmentDto, WorkerDeductionDto
from app.models.wyplaty import DzienPracy, OsobaDoRozliczenia, RozliczDto, ZmianaDnia
from app.services import work_hours_service as godz
from app.services import workers_service as w_svc
from app.services import wyplaty_service as svc
from tests.test_worker_deductions_db import _deb_day, _worker

OD, DO = "2026-08-03", "2026-08-09"      # poniedziałek–niedziela


def _ogolny(wid="g1", name="JAN", stawka=30, **kw):
    execute("INSERT INTO workers (id,name,role,rate_per_hour,active,pay_mode,rate_per_day,saturday_bonus_enabled,saturday_bonus_per_hour)"
            " VALUES (%s,%s,'WORKER_GENERAL',%s,true,%s,%s,%s,%s)",
            (wid, name, stawka, kw.get("tryb", "hourly"), kw.get("dzien", 0), bool(kw.get("sob")), kw.get("sob", 0)))


def _dzien(wid, data, *zmiany, status="work"):
    return DzienPracy(worker_id=wid, work_date=data, status=status, zmiany=[ZmianaDnia(od=a, do=b) for a, b in zmiany])


def _osoba(wid):
    return next(o for o in svc.tydzien(OD, DO)["osoby"] if o["id"] == wid)


def _rozlicz(wid, dni, netto, potr=()):
    return svc.rozlicz(RozliczDto(od=OD, do=DO, osoby=[OsobaDoRozliczenia(worker_id=wid, dni=dni, potracenia=list(potr), netto=netto)]))


def _potr(wid, data, kwota, kind="deduction"):
    return w_svc.create_worker_deduction(WorkerDeductionDto(worker_id=wid, deduction_date=data, description="Zaliczka", amount=kwota, kind=kind))["id"]


def test_godziny_z_dwiema_zmianami_i_dodatkiem_za_sobote(db):
    _ogolny(sob=5)
    godz.zapisz_dni([_dzien("g1", "2026-08-03", ("6", "14,5"), ("18", "20")), _dzien("g1", "2026-08-08", ("6", "10"))], "biuro")
    o = _osoba("g1")
    assert [(d["ile"], d["zmiany"]) for d in o["dni"]] == [(10.5, ["6:00–14:30", "18:00–20:00"]), (4.0, ["6:00–10:00"])]
    w = _rozlicz("g1", ["2026-08-03", "2026-08-08"], 14.5 * 30 + 4 * 5)
    assert w["bledy"] == [] and w["razem"] == 455
    s = w_svc.get_settlement(w["rozliczone"][0]["id"])
    assert (float(s["net_amount"]), float(s["saturday_hours"]), s["date_from"], s["date_to"]) == (455, 4, OD, DO)
    o = _osoba("g1")
    assert all(d["rozliczony"] for d in o["dni"]) and o["rozliczenia"][0]["netto"] == 455
    assert _rozlicz("g1", ["2026-08-03"], 315)["bledy"][0]["blad"] == "Dzień 2026-08-03 jest już rozliczony"


def test_zalegly_dzien_i_potracenie_widac_i_mozna_dolaczyc(db):
    _worker()
    _deb_day("w1", "2026-07-15", 100); _deb_day("w1", "2026-08-04", 1000)
    stare, nowe, dodatek = _potr("w1", "2026-07-01", 50), _potr("w1", "2026-08-05", 100), _potr("w1", "2026-08-05", 20, "credit")
    _potr("w1", "2026-08-20", 999)                                  # przyszłe czeka na swój tydzień
    o = _osoba("w1")
    assert [d["data"] for d in o["zalegle"]] == ["2026-07-15"] and [p["id"] for p in o["zaleglePotracenia"]] == [stare]
    assert {p["id"] for p in o["potracenia"]} == {nowe, dodatek}
    w = _rozlicz("w1", ["2026-07-15", "2026-08-04"], 1100 * 0.55 - 50 - 100 + 20, [stare, nowe, dodatek])
    assert w["razem"] == 475
    s = w_svc.get_settlement(w["rozliczone"][0]["id"])
    assert (s["date_from"], s["date_to"], len(s["deductions"])) == ("2026-07-15", DO, 3)
    assert _osoba("w1")["zalegle"] == [] and _osoba("w1")["rozliczenia"][0]["dni"] == 2
    w_svc.undo_settlement(s["id"])                                  # cofnięcie oddaje dni i potrącenia
    assert len(_osoba("w1")["zalegle"]) == 1 and len(_osoba("w1")["zaleglePotracenia"]) == 1


def test_zmiana_po_wyswietleniu_nie_przechodzi_na_starej_kwocie(db):
    _worker(); _deb_day("w1", "2026-08-04", 1000)
    w_svc.create_kg_adjustment(KgAdjustmentDto(worker_id="w1", work_date="2026-08-04", kg_delta=100, reason="nieważone"))
    w = _rozlicz("w1", ["2026-08-04"], 550)
    assert w["rozliczone"] == [] and "605,00 zł" in w["bledy"][0]["blad"]
    assert query_all("SELECT * FROM payroll_settlements") == []
    d = _osoba("w1")["dni"][0]
    assert (d["ile"], d["zwazone"], d["korekta"]) == (1100, 1000, 100)


def test_odmowy_i_jedna_osoba_nie_blokuje_reszty(db):
    _worker(); _deb_day("w1", "2026-08-04", 100); _ogolny()
    godz.zapisz_dni([_dzien("g1", "2026-08-04", ("6", "")), _dzien("g1", "2026-08-05", status="vacation")])
    p = _potr("w1", "2026-08-05", 500)
    assert "większe niż zarobek" in _rozlicz("w1", ["2026-08-04"], -445, [p])["bledy"][0]["blad"]
    assert "nie ma już pracy" in _rozlicz("g1", ["2026-08-05"], 0)["bledy"][0]["blad"]
    w = svc.rozlicz(RozliczDto(od=OD, do=DO, osoby=[OsobaDoRozliczenia(worker_id="g1", dni=["2026-08-04"], netto=0),
                                                    OsobaDoRozliczenia(worker_id="w1", dni=["2026-08-04"], netto=55)]))
    assert (w["razem"], [b["workerId"] for b in w["bledy"]]) == (55, ["g1"]) and "godziny końca" in w["bledy"][0]["blad"]
    assert [b["data"] for b in godz.bez_konca("2026-08-10")] == ["2026-08-04"] and godz.bez_konca("2026-08-04") == []
    for zle in (("2026-08-09", "2026-08-03"), ("2026-01-01", "2026-08-03"), ("x", DO)):
        with pytest.raises(HTTPException):
            svc.tydzien(*zle)


def test_dniowka_i_zwolniony(db):
    _ogolny("d1", "OLA", 0, tryb="daily", dzien=150)
    godz.zapisz_dni([_dzien("d1", "2026-08-03"), _dzien("d1", "2026-08-04", status="absent")])
    assert [d["ile"] for d in _osoba("d1")["dni"]] == [1, 0]
    execute("UPDATE workers SET active=false WHERE id='d1'")
    assert _osoba("d1")["aktywny"] is False                         # ostatni tydzień zwolnionego trzeba domknąć
    assert _rozlicz("d1", ["2026-08-03"], 150)["razem"] == 150
    assert len(svc.historia("d1")) == 1 and svc.paski([svc.historia("d1")[0]["id"]])[0]["worker_name"] == "OLA"


def test_zapis_dni_wszystko_albo_nic(db):
    _ogolny(); _ogolny("g2", "ADAM"); _worker()
    for zly in (_dzien("g2", "2026-08-03", ("6", "14"), ("13", "15")), _dzien("g2", "2026-08-03", ("6", ""), ("18", "20")),
                _dzien("g2", "2026-08-03", ("25", "26")), _dzien("g2", "2026-08-03"), _dzien("w1", "2026-08-03", ("6", "14"))):
        with pytest.raises(HTTPException):
            godz.zapisz_dni([_dzien("g1", "2026-08-03", ("6", "14")), zly])
    assert query_all("SELECT * FROM worker_hours") == []
    godz.zapisz_dni([_dzien("g1", "2026-08-03", ("22", "6"))])      # nocka przez północ
    assert float(query_one("SELECT hours FROM worker_hours")["hours"]) == 8
    godz.zapisz_dni([_dzien("g1", "2026-08-03", status="")])        # puste pole czyści dzień
    assert query_all("SELECT * FROM worker_hours") == []


def test_wyplata_raz_w_miesiacu_obejmuje_caly_miesiac(db):
    from app.models.workers import WorkerCreate, WorkerUpdate
    w = w_svc.create_worker(WorkerCreate(name="MIESIĘCZNA", role="WORKER_GENERAL", rate_per_hour=30, pay_period="monthly"))
    dni = [f"2026-07-{d:02d}" for d in range(1, 32)]
    godz.zapisz_dni([_dzien(w["id"], d, ("6", "14")) for d in dni], "biuro")
    o = next(x for x in svc.tydzien("2026-07-01", "2026-07-31")["osoby"] if x["id"] == w["id"])
    assert o["miesiecznie"] is True and len(o["dni"]) == 31
    wynik = svc.rozlicz(RozliczDto(od="2026-07-01", do="2026-07-31", osoby=[OsobaDoRozliczenia(worker_id=w["id"], dni=dni, potracenia=[], netto=31 * 8 * 30)]))
    assert wynik["bledy"] == []
    pasek = svc.paski([wynik["rozliczone"][0]["id"]])[0]
    assert (str(pasek["date_from"]), str(pasek["date_to"]), len(pasek["work_dates_detail"])) == ("2026-07-01", "2026-07-31", 31)
    w_svc.update_worker(w["id"], WorkerUpdate(pay_period="weekly"))
    assert next(x for x in svc.tydzien("2026-07-01", "2026-07-31")["osoby"] if x["id"] == w["id"])["miesiecznie"] is False
