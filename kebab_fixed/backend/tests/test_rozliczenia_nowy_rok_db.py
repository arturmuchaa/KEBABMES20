"""Rozrachunki od 1.01.2027: robocze stany klientów i jedno przejście na nowy rok."""
from __future__ import annotations

from datetime import date

import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import rozliczenia_nowy_rok as nr
from app.services.rozliczenia_service import dodaj_fakture, karta, lista, zestawienie
from app.services.rozliczenia_wz import data_startu
from tests.test_rozliczenia_odczyt_db import (_faktura, _klient, _otwarcie, _poz, _wplata,  # noqa: F401
                                              przywroc_start)
from tests.test_rozliczenia_wz_db import _wz

SYLWESTER, STYCZEN = date(2026, 12, 31), date(2027, 1, 4)


@pytest.fixture
def alfa(db, przywroc_start):
    """EUR: WZ 3000 (1000 wpłacone), WZ bez cen, FV 500, FV zapłacona, FV z kursu bez kwoty."""
    _klient("alfa", "ALFA TEST", nip="DE000000000", waluta="EUR")
    _wz("w1", "alfa", numer="WZ/1/12/26", release_date="2026-12-10", lines=_poz(3000), currency="EUR")
    _wz("w2", "alfa", numer="WZ/2/12/26", release_date="2026-12-20", lines=_poz(0), valued=False, currency="EUR")
    _faktura("alfa", "FS 1", date(2026, 12, 5), 500)
    _faktura("alfa", "FS 2", date(2026, 12, 6), 700, fid="fv2")
    _wplata("alfa", "fv", 700, date(2026, 12, 8), dokument_id="fv2")
    _wplata("alfa", "wz", 1000, date(2026, 12, 12))
    execute("INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, source_id, numer, data_dok, kwota, waluta, "
            "termin, forma, stan_zrodla) VALUES ('fv3','alfa','fv','kurs','l1','FS 3','2026-12-21',NULL,'EUR',"
            "'2026-12-28','przelew','czeka_na_kwote')")
    return "alfa"


def _k(cid="alfa", dzis=SYLWESTER):
    return next(k for k in nr.stan(dzis)["klienci"] if k["id"] == cid)


def _zapisz(cid="alfa", kwoty=None, dopisz=(), nadplata=None):
    k = _k(cid)
    docs = [{**d, "zostalo": (kwoty or {}).get(d["numer"], d["zostalo"])} for d in k["dokumenty"]]
    return nr.zapisz(cid, {"odcisk": k["odcisk"], "dokumenty": docs + list(dopisz),
                           "nadplata": nadplata or k["nadplata"]}, "biuro")


def _odmowa(fn, *a, **kw):
    with pytest.raises(HTTPException) as e:
        fn(*a, **kw)
    return e.value


KWOTY = {"WZ/2/12/26": 900, "FS 3": 1200}
STARSZY = {"ksiega": "fv", "numer": "FS 90/11", "data": "2026-11-02", "termin": "", "zostalo": 250.5}


def test_podstawia_znane_dokumenty_z_tym_co_zostalo(alfa):
    k = _k()
    assert (k["stan"], k["waluta"]) == ("czeka", "EUR")
    assert {d["numer"]: (d["kwota"], d["zostalo"]) for d in k["dokumenty"]} == {
        "FS 1": (500.0, 500.0), "FS 2": (700.0, 0.0), "FS 3": (None, None),
        "WZ/1/12/26": (3000.0, 2000.0), "WZ/2/12/26": (None, None)}


def test_styczniowe_dokumenty_i_wplaty_nie_wchodza_do_stanu(alfa):
    _faktura("alfa", "FS 1/2027", date(2027, 1, 2), 999)
    _wplata("alfa", "wz", 2000, date(2027, 1, 3))
    d = {x["numer"]: x["zostalo"] for x in _k(dzis=STYCZEN)["dokumenty"]}
    assert "FS 1/2027" not in d and d["WZ/1/12/26"] == 2000.0


def test_zapis_roboczy_nie_rusza_sald(alfa):
    przed = lista(dzis=SYLWESTER)
    k = _zapisz(kwoty=KWOTY, dopisz=[STARSZY])
    assert k["stan"] == "wpisany"
    assert _k()["dokumenty"] == k["dokumenty"]
    reczny = next(d for d in k["dokumenty"] if d["reczny"])
    assert (reczny["numer"], reczny["termin"], reczny["zostalo"]) == ("FS 90/11", "2026-11-09", 250.5)
    assert lista(dzis=SYLWESTER) == przed and data_startu() == date(2026, 11, 9)


def test_bledne_wpisy(alfa):
    k = _k()
    assert "WZ/2/12/26: wpisz, ile zostało" in _odmowa(_zapisz, kwoty={"FS 3": 1}).detail
    assert _odmowa(_zapisz, kwoty={**KWOTY, "FS 1": -5}).status_code == 400
    assert "sprzed 01.01.2027" in _odmowa(_zapisz, kwoty=KWOTY, dopisz=[{**STARSZY, "data": "2027-01-01"}]).detail
    assert "dwa razy" in _odmowa(_zapisz, kwoty=KWOTY, dopisz=[{**STARSZY, "numer": "FS 1"}]).detail
    assert "Brakuje dokumentu" in _odmowa(nr.zapisz, "alfa", {"odcisk": k["odcisk"], "dokumenty": []}, "b").detail
    assert _odmowa(nr.zapisz, "alfa", {"odcisk": "stary", "dokumenty": []}, "b").status_code == 409


def test_nowa_wplata_po_zapisie_cofa_klienta_do_sprawdzenia(alfa):
    _zapisz(kwoty=KWOTY, dopisz=[STARSZY])
    _wplata("alfa", "wz", 500, date(2026, 12, 30))
    k = _k()
    d = {x["numer"]: x for x in k["dokumenty"]}
    assert k["stan"] == "sprawdz"
    assert (d["WZ/1/12/26"]["zostalo"], d["WZ/1/12/26"]["nowy"]) == (1500.0, True)
    assert (d["FS 3"]["zostalo"], d["FS 3"]["nowy"]) == (1200.0, False)
    assert d["FS 90/11"]["reczny"]
    assert _odmowa(nr.zacznij, "biuro", STYCZEN).status_code == 409


def test_start_dopiero_od_1_stycznia_i_gdy_wszyscy_wpisani(alfa):
    _zapisz(kwoty=KWOTY)
    assert "dopiero 1 stycznia" in _odmowa(nr.zacznij, "biuro", SYLWESTER).detail
    _klient("beta", "BETA TEST")
    _otwarcie("beta", "wz", -100)
    assert "BETA TEST" in _odmowa(nr.zacznij, "biuro", STYCZEN).detail
    assert data_startu() == date(2026, 11, 9)


def test_start_przenosi_stany_i_nic_nie_liczy_dwa_razy(alfa):
    _klient("beta", "BETA TEST")
    _otwarcie("beta", "wz", -100)               # stare saldo jedną kwotą, w całości spłacone
    execute("INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, numer, data_dok, kwota, waluta, termin, forma) "
            "VALUES ('stary','beta','fv','otwarcie','FS 7/10','2026-10-07',80,'PLN','2026-10-14','przelew')")
    _faktura("alfa", "FS 1/2027", date(2027, 1, 2), 999)
    _wplata("alfa", "fv", 200, date(2027, 1, 3), dokument_id="fv3")
    _zapisz(kwoty=KWOTY, dopisz=[STARSZY])
    b = _k("beta")
    nr.zapisz("beta", {"odcisk": b["odcisk"], "dokumenty": [{**d, "zostalo": 0} for d in b["dokumenty"]],
                       "nadplata": {"wz": 40, "fv": 0}}, "biuro")

    assert nr.zacznij("biuro", STYCZEN) == {"klienci": 2}

    assert data_startu() == date(2027, 1, 1)
    k = karta("alfa", dzis=STYCZEN)
    fv = {d["numer"]: d["zostalo"] for d in k["dokumenty"]["fv"]}
    assert fv == {"FS 1": 500.0, "FS 3": 1000.0, "FS 90/11": 250.5, "FS 1/2027": 999.0}
    assert {d["numer"]: d["zostalo"] for d in k["dokumenty"]["wz"]} == {"WZ/1/12/26": 2000.0, "WZ/2/12/26": 900.0}
    assert k["saldo"]["lacznie"] == -(500 + 1000 + 250.5 + 999 + 2900)
    assert karta("beta", dzis=STYCZEN)["saldo"]["lacznie"] == 40.0
    assert zestawienie("alfa", na_dzien=STYCZEN)["wz"]["razem"] == 2900.0
    # Stare dokumenty zostają w bazie.
    assert query_one("SELECT count(*) n FROM rozl_dokumenty WHERE id IN ('fv2','fv3','stary')")["n"] == 3
    assert query_all("SELECT 1 FROM rozl_historia WHERE client_id='alfa' AND obiekt='otwarcie'")
    # Drugi raz się nie da, a zwykła praca idzie dalej.
    assert nr.stan(STYCZEN)["rozpoczety"] is True
    assert _odmowa(nr.zacznij, "biuro", STYCZEN).status_code == 409
    assert dodaj_fakture("alfa", numer="FS 2/2027", data=STYCZEN, kwota=10, termin=None, forma=None, uwagi="", kto="b")


def test_blad_w_trakcie_startu_nie_zmienia_niczego(alfa, monkeypatch):
    _zapisz(kwoty=KWOTY)
    monkeypatch.setattr(nr, "historia", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("x")))
    with pytest.raises(RuntimeError):
        nr.zacznij("biuro", STYCZEN)
    assert data_startu() == date(2026, 11, 9)
    assert not query_all("SELECT 1 FROM rozl_dokumenty WHERE zrodlo='otwarcie' OR usuniety_at IS NOT NULL")


def test_pokazuje_co_mogloby_zginac(alfa):
    _faktura("alfa", "FS PLN", date(2026, 12, 9), 10, waluta="PLN")
    _wz("w9", None, numer="WZ/9/12/26", release_date="2026-12-11", buyer_name="NIEZNANY ODBIORCA")
    s = nr.stan(SYLWESTER)
    assert s["bez_kontrahenta"] == ["WZ/9/12/26"]
    assert _k()["inna_waluta"] == ["FS PLN"]
