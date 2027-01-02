"""Druk z telefonu na drukarce w biurze (właściciel 2.01.2027)."""
import pytest
from fastapi import HTTPException

from app.auth.permissions import can_access, permission_for_path
from app.db import execute, query_one
from app.services import druk_zdalny_service as druk


def _komputer(k="BIURO-1", nazwa="Biuro", subiekt=False):
    druk.potwierdz(k, nazwa, "Konica", subiekt, "Artur")
    druk.pobierz(k)
    return k


def _dok(url="/wz/w1/pdf", tytul="WZ/1/01/27", rodzaj="wz", kopie=1):
    return {"rodzaj": rodzaj, "tytul": tytul, "url": url, "kopie": kopie}


def _stany(paczka):
    return [z["stan"] for z in druk.paczka(paczka)]


def _blad(kod, f, *a, **k):
    with pytest.raises(HTTPException) as e:
        f(*a, **k)
    assert e.value.status_code == kod
    return e.value.detail


def test_na_liscie_tylko_potwierdzone_a_gotowy_to_ten_ktory_sie_odzywa(db):
    assert druk.pobierz("OBCY") == {"potwierdzony": False, "nazwa": "", "zlecenie": None}
    assert druk.komputery() == []
    druk.potwierdz("BIURO-1", " Biuro  ", "Konica", False, "Artur")
    _komputer("SUB", "Komputer z Subiektem", True)
    execute("UPDATE druk_komputery SET ostatnio = now() - interval '5 minutes' WHERE id='BIURO-1'")
    assert [(k["id"], k["nazwa"], k["subiekt"], k["gotowy"]) for k in druk.komputery()] == [
        ("SUB", "Komputer z Subiektem", True, True), ("BIURO-1", "Biuro", False, False)]
    druk.pobierz("BIURO-1")
    assert all(k["gotowy"] for k in druk.komputery())


def test_paczka_wychodzi_po_kolei_i_kazdy_dokument_raz(db):
    k = _komputer()
    druk.zlec(k, [_dok(rodzaj="faktura", url="/faktury-subiekt/f1/pdf", tytul="FS 1", kopie=2), _dok()], "Artur", "p1")
    a = druk.pobierz(k)["zlecenie"]
    assert (a["tytul"], a["rodzaj"], a["url"], a["kopie"]) == ("FS 1", "faktura", "/faktury-subiekt/f1/pdf", 2)
    assert _stany("p1") == ["drukuje", "czeka"]
    druk.wynik(a["id"], a["proba"], True, drukarka="Konica", zasobnik="Zasobnik 1", stron=1)
    b = druk.pobierz(k)["zlecenie"]
    assert b["tytul"] == "WZ/1/01/27"
    druk.wynik(b["id"], b["proba"], True, drukarka="Konica")
    assert druk.pobierz(k)["zlecenie"] is None
    assert _stany("p1") == ["wydrukowane", "wydrukowane"]
    r = query_one("SELECT tytul, kopie, operator, komputer, drukarka FROM print_log WHERE rodzaj='faktura'")
    assert dict(r) == {"tytul": "FS 1", "kopie": 2, "operator": "Artur (z telefonu)", "komputer": "BIURO-1", "drukarka": "Konica"}


def test_inny_komputer_nie_dostaje_cudzego_zlecenia(db):
    a, b = _komputer("A"), _komputer("B")
    druk.zlec(a, [_dok()], "Artur", "p1")
    assert druk.pobierz(b)["zlecenie"] is None
    assert druk.pobierz(a)["zlecenie"]


def test_dwa_dotkniecia_tej_samej_paczki_nie_drukuja_dwa_razy(db):
    k = _komputer()
    druk.zlec(k, [_dok()], "Artur", "p1")
    druk.zlec(k, [_dok()], "Artur", "p1")
    assert len(druk.paczka("p1")) == 1


def test_brak_wyniku_to_nie_wiadomo_i_samo_sie_nie_powtarza(db):
    k = _komputer()
    druk.zlec(k, [_dok()], "Artur", "p1")
    z = druk.pobierz(k)["zlecenie"]
    execute("UPDATE druk_zlecenia SET pobrano = now() - interval '4 minutes'")
    assert _stany("p1") == ["niepewne"]
    assert druk.pobierz(k)["zlecenie"] is None
    druk.ponow(z["id"])
    drugi = druk.pobierz(k)["zlecenie"]
    assert drugi["id"] == z["id"] and drugi["proba"] != z["proba"]
    druk.wynik(z["id"], z["proba"], True)          # spóźniona odpowiedź z pierwszej próby
    assert _stany("p1") == ["drukuje"]
    druk.wynik(drugi["id"], drugi["proba"], True)
    assert _stany("p1") == ["wydrukowane"]


def test_czlowiek_potwierdza_ze_papier_wyszedl(db):
    k = _komputer()
    druk.zlec(k, [_dok()], "Artur", "p1")
    z = druk.pobierz(k)["zlecenie"]
    _blad(409, druk.wyszlo, z["id"])               # jeszcze drukuje
    execute("UPDATE druk_zlecenia SET pobrano = now() - interval '4 minutes'")
    druk.wyszlo(z["id"])
    assert _stany("p1") == ["wydrukowane"]
    _blad(409, druk.ponow, z["id"])


def test_nieodebrane_wygasa_i_rano_nic_nie_wychodzi(db):
    k = _komputer()
    druk.zlec(k, [_dok()], "Artur", "p1")
    execute("UPDATE druk_zlecenia SET utworzono = now() - interval '11 minutes'")
    assert _stany("p1") == ["wygaslo"]
    assert druk.pobierz(k)["zlecenie"] is None
    druk.ponow(druk.paczka("p1")[0]["id"])
    assert _stany("p1") == ["czeka"]
    assert druk.pobierz(k)["zlecenie"]


def test_blad_drukarki_widac_z_powodem_a_reszta_paczki_idzie_dalej(db):
    k = _komputer()
    druk.zlec(k, [_dok(), _dok(tytul="HDI 1/01/27", rodzaj="hdi", url="/hdi/h1/pdf")], "Artur", "p1")
    z = druk.pobierz(k)["zlecenie"]
    druk.wynik(z["id"], z["proba"], False, powod="Drukarka „Konica” jest niedostępna")
    p = druk.paczka("p1")
    assert (p[0]["stan"], p[0]["powod"]) == ("blad", "Drukarka „Konica” jest niedostępna")
    assert druk.pobierz(k)["zlecenie"]["tytul"] == "HDI 1/01/27"


def test_anulowac_mozna_tylko_to_co_czeka(db):
    k = _komputer()
    druk.zlec(k, [_dok(), _dok(tytul="2")], "Artur", "p1")
    z = druk.pobierz(k)["zlecenie"]
    druk.anuluj("p1")
    assert _stany("p1") == ["drukuje", "anulowane"]
    druk.wynik(z["id"], z["proba"], True)
    assert druk.pobierz(k)["zlecenie"] is None


def test_wylaczony_komputer_znika_a_czekajace_nie_zostaja(db):
    k = _komputer()
    druk.zlec(k, [_dok()], "Artur", "p1")
    druk.wylacz(k)
    assert druk.komputery() == [] and druk.pobierz(k)["potwierdzony"] is False
    assert _stany("p1") == ["anulowane"]
    _blad(404, druk.zlec, k, [_dok()], "Artur", "p2")


def test_komputer_ktory_milczy_nie_przyjmuje_zlecen(db):
    k = _komputer()
    execute("UPDATE druk_komputery SET ostatnio = now() - interval '5 minutes'")
    assert "Biuro" in _blad(409, druk.zlec, k, [_dok()], "Artur", "p1")
    assert druk.paczka("p1") == []


@pytest.mark.parametrize("url", ["/auth/users", "/wz/w1", "/wz/../auth/pdf", "http://zly.example/wz/w1/pdf", "//zly/wz/w1/pdf",
                                 "/wz/w1/pdf/../../x", "/wz/w1/pdf#x", "/wz/a/b/pdf", ""])
def test_tylko_adresy_dokumentow(db, url):
    k = _komputer()
    _blad(400, druk.zlec, k, [_dok(url=url)], "Artur", "p1")


@pytest.mark.parametrize("url", ["/wz/w-1_a/pdf", "/hdi/h1/pdf", "/cmr/c1/pdf", "/containers/docs/d1/pdf", "/faktury-subiekt/f1/pdf",
                                 "/rozliczenia/klient/k1/zestawienie/pdf?na_dzien=2027-01-02", "/rozliczenia/klient/k1/historia/pdf?od=2027-01-01&do=2027-01-02"])
def test_adresy_wszystkich_papierow_z_telefonu(db, url):
    k = _komputer()
    druk.zlec(k, [_dok(url=url)], "Artur", "p1")
    assert druk.pobierz(k)["zlecenie"]["url"] == url


def test_etykiety_i_kartki_palet_drukuje_tylko_biuro(db):
    k = _komputer()
    for rodzaj in ("etykiety", "kartki-palet", "cokolwiek"):
        _blad(400, druk.zlec, k, [_dok(rodzaj=rodzaj)], "Artur", "p1")
    _blad(400, druk.zlec, k, [], "Artur", "p1")
    for kopie in (0, 11):
        _blad(400, druk.zlec, k, [_dok(kopie=kopie)], "Artur", "p1")


def test_gotowy_plik_z_serwera_znika_po_wydruku(db):
    k = _komputer()
    druk.zlec_plik(k, b"%PDF-1.4 x", "Stan magazynu", "Claude", "p1")
    z = druk.pobierz(k)["zlecenie"]
    assert z["url"] == f"/druk/zlecenia/{z['id']}/pdf" and druk.plik(z["id"]) == b"%PDF-1.4 x"
    druk.wynik(z["id"], z["proba"], True)
    _blad(404, druk.plik, z["id"])
    _blad(400, druk.zlec_plik, k, b"nie pdf", "x", "Claude", "p2")


def test_zleca_i_odbiera_tylko_biuro(db):
    hala = {"kind": "operator", "departments": ["wydanie"]}
    podglad = {"kind": "office", "role": "podglad"}
    biuro = {"kind": "office", "role": "office"}
    for m, p in (("POST", "/api/druk/zlecenia"), ("POST", "/api/druk/komputery/A/pobierz"), ("POST", "/api/druk/komputery/A")):
        w = permission_for_path(p, m)
        assert can_access(biuro, w, m, p) and not can_access(hala, w, m, p) and not can_access(podglad, w, m, p)
    assert can_access(hala, permission_for_path("/api/druk/rejestr", "POST"), "POST", "/api/druk/rejestr")
