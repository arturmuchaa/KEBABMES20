"""Druk z telefonu na drukarce w biurze (właściciel 2.01.2027)."""
import pytest
from fastapi import HTTPException

from app.auth.permissions import can_access, permission_for_path
from app.db import execute, query_one
from app.services import druk_zdalny_service as druk


def _komputer(k="BIURO-1", subiekt=False, drukarka="Konica", kto="Iwona"):
    druk.pobierz(k, drukarka, subiekt, kto)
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


def test_lista_to_komputery_z_otwarta_i_zalogowana_protrima(db):
    assert druk.komputery() == []
    _komputer("BIURO-1")
    _komputer("SUB", True, kto="Artur")
    _komputer("NOWY", drukarka="")
    assert [dict(k) for k in druk.komputery()] == [
        {"id": "SUB", "subiekt": True, "drukarka": "Konica", "kto": "Artur"},
        {"id": "BIURO-1", "subiekt": False, "drukarka": "Konica", "kto": "Iwona"},
        {"id": "NOWY", "subiekt": False, "drukarka": "", "kto": "Iwona"}]
    execute("UPDATE druk_komputery SET ostatnio = now() - interval '1 minute' WHERE id='SUB'")   # program zamknięty
    assert [k["id"] for k in druk.komputery()] == ["BIURO-1", "NOWY"]
    _komputer("SUB", True)
    assert druk.komputery()[0]["id"] == "SUB"


def test_paczka_wychodzi_po_kolei_i_kazdy_dokument_raz(db):
    k = _komputer()
    druk.zlec(k, [_dok(rodzaj="faktura", url="/faktury-subiekt/f1/pdf", tytul="FS 1", kopie=2), _dok()], "Artur", "p1")
    a = druk.pobierz(k)
    assert (a["tytul"], a["rodzaj"], a["url"], a["kopie"]) == ("FS 1", "faktura", "/faktury-subiekt/f1/pdf", 2)
    assert _stany("p1") == ["drukuje", "czeka"]
    druk.wynik(a["id"], a["proba"], True, drukarka="Konica", zasobnik="Zasobnik 1", stron=1)
    b = druk.pobierz(k)
    assert b["tytul"] == "WZ/1/01/27"
    druk.wynik(b["id"], b["proba"], True, drukarka="Konica")
    assert druk.pobierz(k) is None
    assert _stany("p1") == ["wydrukowane", "wydrukowane"]
    r = query_one("SELECT tytul, kopie, operator, komputer, drukarka FROM print_log WHERE rodzaj='faktura'")
    assert dict(r) == {"tytul": "FS 1", "kopie": 2, "operator": "Artur (z telefonu)", "komputer": "BIURO-1", "drukarka": "Konica"}


def test_inny_komputer_nie_dostaje_cudzego_zlecenia(db):
    a, b = _komputer("A"), _komputer("B")
    druk.zlec(a, [_dok()], "Artur", "p1")
    assert druk.pobierz(b) is None
    assert druk.pobierz(a)


def test_dwa_dotkniecia_tej_samej_paczki_nie_drukuja_dwa_razy(db):
    k = _komputer()
    druk.zlec(k, [_dok()], "Artur", "p1")
    druk.zlec(k, [_dok()], "Artur", "p1")
    assert len(druk.paczka("p1")) == 1


def test_brak_wyniku_to_nie_wiadomo_i_samo_sie_nie_powtarza(db):
    k = _komputer()
    druk.zlec(k, [_dok()], "Artur", "p1")
    z = druk.pobierz(k)
    execute("UPDATE druk_zlecenia SET pobrano = now() - interval '4 minutes'")
    assert _stany("p1") == ["niepewne"]
    assert druk.pobierz(k) is None
    druk.ponow(z["id"])
    drugi = druk.pobierz(k)
    assert drugi["id"] == z["id"] and drugi["proba"] != z["proba"]
    druk.wynik(z["id"], z["proba"], True)          # spóźniona odpowiedź z pierwszej próby
    assert _stany("p1") == ["drukuje"]
    druk.wynik(drugi["id"], drugi["proba"], True)
    assert _stany("p1") == ["wydrukowane"]


def test_czlowiek_potwierdza_ze_papier_wyszedl(db):
    k = _komputer()
    druk.zlec(k, [_dok()], "Artur", "p1")
    z = druk.pobierz(k)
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
    assert druk.pobierz(k) is None
    druk.ponow(druk.paczka("p1")[0]["id"])
    assert _stany("p1") == ["czeka"]
    assert druk.pobierz(k)


def test_blad_drukarki_widac_z_powodem_a_reszta_paczki_idzie_dalej(db):
    k = _komputer()
    druk.zlec(k, [_dok(), _dok(tytul="HDI 1/01/27", rodzaj="hdi", url="/hdi/h1/pdf")], "Artur", "p1")
    z = druk.pobierz(k)
    druk.wynik(z["id"], z["proba"], False, powod="Drukarka „Konica” jest niedostępna")
    p = druk.paczka("p1")
    assert (p[0]["stan"], p[0]["powod"]) == ("blad", "Drukarka „Konica” jest niedostępna")
    assert druk.pobierz(k)["tytul"] == "HDI 1/01/27"


def test_anulowac_mozna_tylko_to_co_czeka(db):
    k = _komputer()
    druk.zlec(k, [_dok(), _dok(tytul="2")], "Artur", "p1")
    z = druk.pobierz(k)
    druk.anuluj("p1")
    assert _stany("p1") == ["drukuje", "anulowane"]
    druk.wynik(z["id"], z["proba"], True)
    assert druk.pobierz(k) is None


def test_komputer_ktory_milczy_nie_przyjmuje_zlecen(db):
    k = _komputer()
    execute("UPDATE druk_komputery SET ostatnio = now() - interval '5 minutes'")
    assert "BIURO-1" in _blad(409, druk.zlec, k, [_dok()], "Artur", "p1")
    _blad(409, druk.zlec, "NIEZNANY", [_dok()], "Artur", "p1")
    _blad(409, druk.zlec, _komputer("NOWY", drukarka=""), [_dok()], "Artur", "p1")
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
    assert druk.pobierz(k)["url"] == url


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
    z = druk.pobierz(k)
    assert z["url"] == f"/druk/zlecenia/{z['id']}/pdf" and druk.plik(z["id"]) == b"%PDF-1.4 x"
    druk.wynik(z["id"], z["proba"], True)
    _blad(404, druk.plik, z["id"])
    _blad(400, druk.zlec_plik, k, b"nie pdf", "x", "Claude", "p2")


def test_zleca_i_odbiera_tylko_biuro(db):
    hala = {"kind": "operator", "departments": ["wydanie"]}
    podglad = {"kind": "office", "role": "podglad"}
    biuro = {"kind": "office", "role": "office"}
    for m, p in (("POST", "/api/druk/zlecenia"), ("POST", "/api/druk/komputery/A/pobierz")):
        w = permission_for_path(p, m)
        assert can_access(biuro, w, m, p) and not can_access(hala, w, m, p) and not can_access(podglad, w, m, p)
    assert can_access(hala, permission_for_path("/api/druk/rejestr", "POST"), "POST", "/api/druk/rejestr")


def test_samo_pytanie_o_zlecenie_nikogo_nie_budzi(db):
    """Trigger działa na polecenie, nie na wiersz: pusty UPDATE też by wysłał sygnał i komputery pytałyby w kółko."""
    import os, select
    import psycopg2
    from app.live_schema import KANAL
    k = _komputer()
    c = psycopg2.connect(os.environ["TEST_DATABASE_URL"]); c.autocommit = True
    try:
        c.cursor().execute(f"LISTEN {KANAL}")

        def sygnaly():
            select.select([c], [], [], 0.5); c.poll()
            out = [n.payload for n in c.notifies]; c.notifies.clear()
            return out
        druk.pobierz(k, "Konica", False, "Iwona")
        assert sygnaly() == []
        druk.zlec(k, [_dok()], "Artur", "p1")
        assert "druk" in sygnaly()
        druk.pobierz(k)
        assert "druk" in sygnaly()
        druk.komputery()                            # telefon szuka komputerów: to ma je obudzić
        assert sygnaly() == ["druk"]
    finally:
        c.close()
