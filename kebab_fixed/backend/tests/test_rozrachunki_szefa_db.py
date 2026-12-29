"""Rozrachunki dla szefa (24.12.2026): faktury i WZ osobno na liście, kwoty faktur z Subiekta. Dane fikcyjne."""
from datetime import date, timedelta

import pytest

from app.db import execute, query_one
from app.services import faktury_subiekt_service as svc
from app.services.rozliczenia_service import karta, lista
from tests.test_rozliczenia_odczyt_db import _faktura, _klient, _wplata

DZIS = date(2026, 12, 24)


def _dok(cid, ksiega, numer, data, kwota, termin, kg, waluta="EUR", zrodlo="reczna", stan="aktywny"):
    did = f"{ksiega}-{cid}-{numer}"
    execute("INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, numer, data_dok, kwota, waluta, termin, forma, kg, stan_zrodla) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,'przelew',%s,%s)", (did, cid, ksiega, zrodlo, numer, data, kwota, waluta, termin, kg, stan))
    return did


@pytest.fixture
def klient(db):
    return _klient("szef1", "DONER TESTOWY", nip="DE999999999", waluta="EUR")


def test_lista_dzieli_na_faktury_i_wz(klient):
    _dok(klient, "fv", "1/12", date(2026, 12, 1), 1000, date(2026, 12, 14), 300)      # 10 dni po terminie
    _dok(klient, "fv", "2/12", date(2026, 12, 20), 500, date(2026, 12, 28), 100)      # za 4 dni
    _dok(klient, "wz", "WZ 3", date(2026, 11, 10), 200, date(2026, 11, 12), 60)       # 42 dni po terminie, inny miesiąc
    _dok(klient, "wz", "WZ 4", date(2026, 12, 21), 90, date(2027, 1, 20), 40)         # poza tygodniem
    _wplata(klient, "fv", 400, date(2026, 12, 15))
    w = lista(dzis=DZIS, od=date(2026, 12, 1), do=date(2026, 12, 31))
    [k] = w["kontrahenci"]
    assert (k["fv"]["do_zaplaty"], k["fv"]["po_terminie"], k["fv"]["najstarsza_dni"], k["fv"]["kg"]) == (1100.0, 600.0, 10, 400.0)
    assert (k["wz"]["do_zaplaty"], k["wz"]["po_terminie"], k["wz"]["najstarsza_dni"], k["wz"]["kg"]) == (290.0, 200.0, 42, 40.0)
    assert k["ostatnia_wplata"] == "2026-12-15"
    s = w["podsumowanie"]["EUR"]
    assert (s["fv_do_zaplaty"], s["wz_do_zaplaty"], s["kg_fv"], s["kg_wz"], s["kg"]) == (1100.0, 290.0, 400.0, 40.0, 440.0)
    assert s["fv_do_zaplaty"] + s["wz_do_zaplaty"] == s["naleznosci"] and s["fv_po_terminie"] + s["wz_po_terminie"] == s["po_terminie"]
    assert (s["do_7_dni"], s["wplynelo"]) == (500.0, 400.0)
    assert (s["wiek_7"], s["wiek_30"], s["wiek_ponad_30"]) == (0.0, 600.0, 200.0)


def test_karta_ma_te_same_liczby_i_mowi_jak_klient_placi(klient):
    for i, spoznienie in enumerate((4, 6, 8), start=1):
        t = date(2026, 11, 10 + i)
        f = _faktura(klient, f"{i}/11", t - timedelta(days=1), 100, termin=t)
        _wplata(klient, "fv", 100, t + timedelta(days=spoznienie), dokument_id=f)
    k = karta(klient, dzis=DZIS)
    assert k["jak_placi"] == {"dni": 6, "z_ilu": 3}
    assert k["ksiegi"]["fv"]["do_zaplaty"] == 0.0
    execute("DELETE FROM rozl_wplaty WHERE kwota=100 AND data > '2026-11-18'")
    assert karta(klient, dzis=DZIS)["jak_placi"] is None        # za mało, żeby coś mówić


@pytest.mark.parametrize("numer,oczekiwane", [
    ("FV 7/01/2027", ["FS 7/01/2027", "FS 7/1/2027"]), ("70/12/2026", ["FS 70/12/2026"]), ("fs 5 / 12 / 2026", ["FS 5/12/2026"]),
    ("FV 7/13/2026", []), ("bez faktury", []), ("", [])])
def test_numer_w_subiekcie(numer, oczekiwane):
    assert svc.numery_w_subiekcie(numer) == oczekiwane


@pytest.fixture
def bez_kwoty(klient):
    return _dok(klient, "fv", "FV 70/12/2026", date(2026, 12, 20), None, date(2026, 12, 27), 500, zrodlo="kurs", stan="czeka_na_kwote")


DANE = {"jest": True, "nip": "999999999", "waluta": "EUR", "brutto": "2500,00", "termin": "2027-01-03"}


def test_kwota_z_subiekta_wchodzi_do_salda(klient, bez_kwoty):
    assert svc.kwoty_do_sprawdzenia() == [{"id": bez_kwoty, "numery": ["FS 70/12/2026"]}]
    assert svc.kwoty_do_sprawdzenia() == []                     # to samo pytanie nie leci w każdym obiegu
    assert svc.kwota_z_subiekta(bez_kwoty, DANE)["wpisana"] is True
    d = query_one("SELECT kwota, termin, stan_zrodla FROM rozl_dokumenty WHERE id=%s", (bez_kwoty,))
    assert (float(d["kwota"]), d["termin"], d["stan_zrodla"]) == (2500.0, date(2027, 1, 3), "aktywny")
    assert svc.kwota_z_subiekta(bez_kwoty, {**DANE, "brutto": 9})["wpisana"] is False     # wpisanej nie rusza
    assert float(query_one("SELECT kwota FROM rozl_dokumenty WHERE id=%s", (bez_kwoty,))["kwota"]) == 2500.0


@pytest.mark.parametrize("zmiana,slowo", [({"nip": "DE111111111"}, "innego klienta"), ({"nip": ""}, "innego klienta"),
                                          ({"waluta": "PLN"}, "innej walucie"), ({"jest": False}, "nie ma jej")])
def test_niepewna_faktura_nie_wchodzi_do_salda(klient, bez_kwoty, zmiana, slowo):
    svc.kwoty_do_sprawdzenia()
    assert svc.kwota_z_subiekta(bez_kwoty, {**DANE, **zmiana})["wpisana"] is False
    assert query_one("SELECT kwota FROM rozl_dokumenty WHERE id=%s", (bez_kwoty,))["kwota"] is None
    assert slowo in karta(klient, dzis=DZIS)["subiekt"][bez_kwoty]
    assert svc.kwoty_do_sprawdzenia() == []
    assert svc.sprawdz_kwoty_teraz() == {"ile": 1, "polaczony": False} and len(svc.kwoty_do_sprawdzenia()) == 1


def test_stary_program_nie_dostaje_pytan_o_kwoty(bez_kwoty):
    from app.routes.faktury_subiekt import Zgloszenie, pobierz
    assert pobierz(Zgloszenie(podmiot="T", gotowka=True)) == {"zlecenie": None, "kwoty": [], "otworz": False, "pdfy": []}
    assert len(pobierz(Zgloszenie(podmiot="T", gotowka=True, kwoty=True))["kwoty"]) == 1


def test_prosba_biura_otwiera_subiekta_tylko_raz(bez_kwoty):
    from app.routes.faktury_subiekt import Zgloszenie, pobierz
    svc.polacz("test"); z = Zgloszenie(podmiot="T", kwoty=False)
    assert pobierz(z)["otworz"] is False
    svc.sprawdz_kwoty_teraz()
    assert [pobierz(z)["otworz"], pobierz(z)["otworz"]] == [True, False]
