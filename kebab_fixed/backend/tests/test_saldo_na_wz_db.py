"""Saldo na WZ do wyboru (właściciel 18.12.2026): „do wz wybrania czy drukować
saldo dla klienta na wz czy bez salda”. Wybór pamiętany przy kliencie
(`clients.rozl_saldo_na_wz`, domyślnie tak). Testy DB — bez TEST_DATABASE_URL skip.
"""
from __future__ import annotations

from datetime import date

import pytest
from fastapi import HTTPException

from app.db import query_all
from app.services.rozliczenia_service import (karta, rozliczenia_otwarte, ustaw_klienta,
                                              ustaw_otwarcie, zestawienie_dla_wz)
from app.services.rozliczenia_wz import synchronizuj_wz
from tests.test_rozliczenia_odczyt_db import _klient, przywroc_start  # noqa: F401
from tests.test_rozliczenia_wz_db import _wz


def _otworz(cid):
    ustaw_otwarcie(cid, "wz", kwota=0, zalegle_od=None, uwagi="", kto="biuro")


def _klient_z_wz():
    _klient("k", "KLIENT")
    _wz("w1", "k", numer="WZ 1/11", release_date="2026-11-10", buyer_name="KLIENT")
    synchronizuj_wz()
    _otworz("k")


def test_domyslnie_saldo_na_wz(db):
    _klient_z_wz()
    assert zestawienie_dla_wz("w1") is not None
    assert karta("k")["klient"]["saldo_na_wz"] is True


def test_bez_salda_wz_nie_ma_tabelki(db):
    _klient_z_wz()
    ustaw_klienta("k", {"saldo_na_wz": False}, "biuro")
    assert zestawienie_dla_wz("w1") is None
    assert rozliczenia_otwarte("k") is True
    assert karta("k")["klient"]["saldo_na_wz"] is False


def test_powrot_do_salda(db):
    _klient_z_wz()
    ustaw_klienta("k", {"saldo_na_wz": False}, "biuro")
    ustaw_klienta("k", {"saldo_na_wz": True}, "biuro")
    assert zestawienie_dla_wz("w1") is not None


def test_saldo_na_wz_musi_byc_tak_albo_nie(db):
    _klient("k", "KLIENT")
    with pytest.raises(HTTPException) as e:
        ustaw_klienta("k", {"saldo_na_wz": "nie"}, "biuro")
    assert e.value.status_code == 400


def test_zmiana_salda_na_wz_w_historii(db):
    _klient("k", "KLIENT")
    ustaw_klienta("k", {"saldo_na_wz": False}, "biuro")
    h = query_all("SELECT opis, przed, po FROM rozl_historia WHERE client_id='k' AND obiekt='klient'")
    assert [r["opis"] for r in h] == ["saldo na WZ: drukowane → bez salda"]
    assert h[0]["przed"] == {"saldo_na_wz": True} and h[0]["po"] == {"saldo_na_wz": False}


def test_dokumenty_zamowienia_niosa_saldo_na_wz(db):
    from app.services import orders_service
    from tests.test_finalize_loading_db import _klient as _k, _receptura, _zamowienie
    _k(); _receptura(); _zamowienie()
    assert orders_service.order_documents("o1")["saldo_na_wz"] is True
    ustaw_klienta("c1", {"saldo_na_wz": False}, "biuro")
    assert orders_service.order_documents("o1")["saldo_na_wz"] is False


def test_pozycja_kursu_niesie_saldo_na_wz(db):
    from app.services.loading_service import zaladunek, zaladunki_do_wydruku
    from tests.partial_loading_helpers import finalize_loading
    from tests.test_finalize_loading_db import _przygotuj
    _przygotuj()
    finalize_loading("v1", ["o1"], plate="KR 99999")
    kurs = zaladunki_do_wydruku()[0]["id"]
    assert zaladunek(kurs)["pozycje"][0]["saldo_na_wz"] is True
    ustaw_klienta("c1", {"saldo_na_wz": False}, "biuro")
    assert zaladunek(kurs)["pozycje"][0]["saldo_na_wz"] is False


def test_karta_mowi_ktory_dokument_ma_pdf(db):
    from tests.test_order_documents_db import _faktura_subiekt
    from tests.test_rozliczenia_odczyt_db import _faktura
    _klient_z_wz()
    for n in ("FS 1/11/2026", "FS 2/11/2026"):
        _faktura("k", n, date(2026, 11, 10), 100, waluta="PLN")
    _faktura_subiekt("f1", "FS 1/11/2026", client="k")
    _faktura_subiekt("fx", "FS 2/11/2026", client="inny")        # ten sam numer u kogo innego to nie nasz papier
    d = karta("k")["dokumenty"]
    assert [w["pdf"] for w in d["wz"]] == [{"rodzaj": "wz", "id": "w1"}]
    assert {w["numer"]: w["pdf"] for w in d["fv"]} == {"FS 1/11/2026": {"rodzaj": "faktura", "id": "f1"}, "FS 2/11/2026": None}


def test_wplata_zmienia_wydruk_wz_z_zapasu(db):
    from app.services import pdf_zapas
    from tests.test_rozliczenia_odczyt_db import _wplata
    _klient_z_wz()
    klucz = lambda: pdf_zapas._klucz("wz", "w1", pdf_zapas._dane_wz("w1"))
    przed = klucz()
    assert klucz() == przed
    _wplata("k", "wz", 10, date(2026, 11, 11), waluta="PLN")
    assert klucz() != przed


# ── Które saldo na WZ (właściciel 31.12.2026): całe, tylko WZ, tylko faktury, bez salda ──

def _klient_z_dlugiem_w_obu():
    from tests.test_rozliczenia_odczyt_db import _faktura
    _klient_z_wz()
    _wz("w0", "k", numer="WZ 9/10", release_date="2026-11-09", buyer_name="KLIENT")
    synchronizuj_wz()
    _faktura("k", "FS 1/11/2026", date(2026, 11, 9), 100, waluta=karta("k")["klient"]["waluta"])


def _numery(z, ks):
    return sorted(p["numer"] for p in z[ks]["pozycje"])


def test_zakres_domyslnie_wszystko(db):
    _klient_z_dlugiem_w_obu()
    z = zestawienie_dla_wz("w1")
    assert z["zakres"] == "wszystko" and karta("k")["klient"]["saldo_zakres"] == "wszystko"
    assert _numery(z, "wz") == ["WZ 1/11", "WZ 9/10"] and _numery(z, "fv") == ["FS 1/11/2026"]


def test_zakres_tylko_wz_nie_pokazuje_faktur(db):
    _klient_z_dlugiem_w_obu()
    ustaw_klienta("k", {"saldo_zakres": "wz"}, "biuro")
    z = zestawienie_dla_wz("w1")
    assert z["zakres"] == "wz" and _numery(z, "wz") == ["WZ 1/11", "WZ 9/10"]
    assert z["fv"] == {"pozycje": [], "razem": 0.0} and z["nadplata_fv"] == 0
    assert z["razem"] == z["wz"]["razem"]


def test_zakres_tylko_fv_zostawia_z_wz_tylko_te_jedna(db):
    _klient_z_dlugiem_w_obu()
    ustaw_klienta("k", {"saldo_zakres": "fv"}, "biuro")
    z = zestawienie_dla_wz("w1")
    assert z["zakres"] == "fv" and _numery(z, "wz") == ["WZ 1/11"] and _numery(z, "fv") == ["FS 1/11/2026"]
    assert z["wz"]["razem"] == z["wz"]["pozycje"][0]["pozostalo"] and z["nadplata_wz"] == 0
    assert z["razem"] == round(z["wz"]["razem"] + 100, 2)


def test_zakres_brak_i_powrot_oraz_stara_wersja_programu(db):
    _klient_z_dlugiem_w_obu()
    ustaw_klienta("k", {"saldo_zakres": "wz"}, "biuro")
    ustaw_klienta("k", {"saldo_zakres": "brak"}, "biuro")
    assert zestawienie_dla_wz("w1") is None
    assert karta("k")["klient"]["saldo_zakres"] == "brak" and karta("k")["klient"]["saldo_na_wz"] is False
    # PROTRIMA sprzed 0.42.1 zna tylko tak/nie: „tak” wraca do ostatnio wybranego zakresu.
    ustaw_klienta("k", {"saldo_na_wz": True}, "biuro")
    assert zestawienie_dla_wz("w1")["zakres"] == "wz"


def test_nieznany_zakres_odrzucony(db):
    _klient("k", "KLIENT")
    with pytest.raises(HTTPException) as e:
        ustaw_klienta("k", {"saldo_zakres": "cos"}, "biuro")
    assert e.value.status_code == 400


def test_zakres_przy_zamowieniu_i_kursie(db):
    from app.services import orders_service
    from app.services.loading_service import zaladunek, zaladunki_do_wydruku
    from tests.partial_loading_helpers import finalize_loading
    from tests.test_finalize_loading_db import _przygotuj
    _przygotuj()
    finalize_loading("v1", ["o1"], plate="KR 99999")
    kurs = zaladunki_do_wydruku()[0]["id"]
    for z in ("wszystko", "fv", "brak"):
        ustaw_klienta("c1", {"saldo_zakres": z}, "biuro")
        assert orders_service.order_documents("o1")["saldo_zakres"] == z
        assert zaladunek(kurs)["pozycje"][0]["saldo_zakres"] == z
