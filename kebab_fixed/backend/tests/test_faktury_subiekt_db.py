"""Faktury przez Subiekta GT z papierów kursu (22.12.2026). Dane fikcyjne."""
import base64
from datetime import date, timedelta

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.db import execute, query_all, query_one
from app.services import cennik_service, faktury_subiekt_service as svc
from app.services.loading_service import wystaw_z_kursu
from tests.test_finalize_loading_db import _FORMA_CMR, _kurs_do_wystawienia

FORMA = {**_FORMA_CMR, "invoice_no": ""}
PDF = base64.b64encode(b"%PDF-1.4 test").decode()
TERMIN = date.today() + timedelta(days=7)


@pytest.fixture
def kurs(db):
    k = _kurs_do_wystawienia()      # 10 szt × 30 kg, klient c1
    execute("INSERT INTO product_types (id, name) VALUES ('tx','KEBAB TESTOWY') ON CONFLICT DO NOTHING")
    execute("INSERT INTO recipes (id, name) VALUES ('r1','CZERWONA') ON CONFLICT DO NOTHING")
    execute("""UPDATE product_types SET components='[{"name":"Mięso z/s","pct":95},{"name":"Filet z kurczaka","pct":5}]' """)
    execute("UPDATE clients SET country='DE', nip='DE999999999', vat_ue_status='aktywny' WHERE id='c1'")
    svc.polacz("test")
    svc.pobierz("TEST")             # znak życia programu
    return k


def _poz(k, cel=300.0):
    [l] = svc.propozycja(k, "o1", cel)["lines"]
    return {"product_type_id": l["product_type_id"], "recipe_id": l["recipe_id"]}


def _zlec(k, cel=300.0, cena=3.2, **kw):
    return svc.zlec(k, "o1", cel, "EUR", [{**_poz(k, cel), "price": cena, **kw}], "biuro")


def test_propozycja_bierze_kg_z_zaladunku_i_nic_nie_zapisuje(kurs):
    przed = query_one("SELECT document_snapshot FROM loading_orders WHERE order_id='o1'")
    p = svc.propozycja(kurs, "o1", 180.0)
    assert p["kg"] == 180.0 and p["wdt"] is True and p["currency"] == "EUR"
    assert [(l["kg"], l["price"]) for l in p["lines"]] == [(180.0, None)]
    assert query_one("SELECT document_snapshot FROM loading_orders WHERE order_id='o1'") == przed


@pytest.mark.parametrize("kraj,status,wdt", [("PL", "", False), ("DE", "nieaktywny", False), ("DE", "aktywny", True)])
def test_wdt_tylko_dla_aktywnego_vat_ue(kurs, kraj, status, wdt):
    execute("UPDATE clients SET country=%s, vat_ue_status=%s WHERE id='c1'", (kraj, status))
    assert svc.propozycja(kurs, "o1", 300)["wdt"] is wdt


@pytest.mark.parametrize("kraj,status", [("DE", ""), ("CH", "")])
def test_bez_sprawdzonego_vat_ue_i_poza_unia_odmowa(kurs, kraj, status):
    execute("UPDATE clients SET country=%s, vat_ue_status=%s WHERE id='c1'", (kraj, status))
    with pytest.raises(HTTPException) as e:
        svc.propozycja(kurs, "o1", 300)
    assert e.value.status_code == 409


def test_od_zlecenia_do_papierow_i_salda(kurs):
    execute("UPDATE clients SET settlement_currency='EUR' WHERE id='c1'")
    f = _zlec(kurs)
    assert f["status"] == "czeka" and float(f["net_value"]) == 960.0
    z = svc.pobierz("TEST")
    assert z["id"] == f["id"] and z["wdt"] and z["klient"]["nip"] == "DE999999999" and z["pozycje"][0]["kg"] == 300.0
    assert svc.pobierz("TEST") is None                      # wydane tylko raz
    dane = {"numer": "FS 1/12/2026", "netto": 960, "brutto": "960,00", "termin": TERMIN.isoformat(), "pdf": PDF}
    svc.wynik(f["id"], dane)
    svc.wynik(f["id"], dane)                                # powtórka po zerwanym połączeniu
    [w] = svc.faktury_kursu(kurs)
    assert (w["status"], w["invoice_no"], w["has_pdf"]) == ("wystawiona", "FS 1/12/2026", True)
    assert svc.pdf(f["id"])["pdf"].startswith(b"%PDF")
    from app.services.loading_service import zaladunek
    assert zaladunek(kurs)["pozycje"][0]["faktura"] == {"id": f["id"], "number": "FS 1/12/2026"}  # do druku z kompletem

    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 300.0, "invoice_no": "FS 1/12/2026"}], FORMA)
    [r] = query_all("SELECT numer, kwota, termin, stan_zrodla, kg FROM rozl_dokumenty WHERE zrodlo='kurs'")
    assert (r["numer"], float(r["kwota"]), r["termin"], r["stan_zrodla"], float(r["kg"])) == \
        ("FS 1/12/2026", 960.0, TERMIN, "aktywny", 300.0)


def test_faktura_gotowkowa_z_wczoraj_dostaje_kwote(kurs):
    """Termin sprzed daty papierów odrzucał całą kwotę i faktura po cichu zostawała bez niej."""
    execute("UPDATE clients SET settlement_currency='EUR' WHERE id='c1'")
    f = _zlec(kurs); svc.pobierz()
    svc.wynik(f["id"], {"numer": "FS 1/12/2026", "netto": 960, "brutto": 960, "termin": (date.today() - timedelta(days=1)).isoformat()})
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 300.0, "invoice_no": "FS 1/12/2026"}], FORMA)
    r = query_one("SELECT kwota, termin, data_dok FROM rozl_dokumenty WHERE zrodlo='kurs'")
    assert float(r["kwota"]) == 960.0 and r["termin"] == r["data_dok"]


def test_kwota_w_innej_walucie_nie_trafia_do_salda(kurs):
    execute("UPDATE clients SET settlement_currency='PLN' WHERE id='c1'")
    f = _zlec(kurs); svc.pobierz()
    svc.wynik(f["id"], {"numer": "FS 1/12/2026", "netto": 960, "brutto": 960})
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 300.0, "invoice_no": "FS 1/12/2026"}], FORMA)
    assert query_one("SELECT kwota FROM rozl_dokumenty WHERE zrodlo='kurs'")["kwota"] is None


def test_druga_faktura_za_te_sama_wysylke_niemozliwa(kurs):
    f = _zlec(kurs)
    for krok in (lambda: None, svc.pobierz, lambda: svc.wynik(f["id"], {"numer": "FS 1", "netto": 960, "brutto": 960})):
        krok()
        with pytest.raises(HTTPException) as e:
            _zlec(kurs)
        assert e.value.status_code == 409
    assert query_one("SELECT count(*) n FROM faktury_subiekt")["n"] == 1


def test_przerwane_polaczenie_wymaga_czlowieka_i_nie_ponawia_sie(kurs):
    f = _zlec(kurs); svc.pobierz()
    execute("UPDATE faktury_subiekt SET claimed_at=now()-interval '1 hour'")
    assert svc.faktury_kursu(kurs)[0]["status"] == "do_sprawdzenia"
    assert svc.pobierz() is None
    with pytest.raises(HTTPException):
        svc.anuluj(f["id"])
    assert svc.rozstrzygnij(f["id"], "FS 5/12/2026", "960")["invoice_no"] == "FS 5/12/2026"


def test_nie_ma_jej_w_subiekcie_mozna_zlecic_ponownie(kurs):
    f = _zlec(kurs); svc.pobierz(); svc.blad(f["id"], "Zgasł prąd", True)
    svc.rozstrzygnij(f["id"], None)
    assert _zlec(kurs)["status"] == "czeka"


def test_blad_przed_zapisem_pozwala_ponowic(kurs):
    f = _zlec(kurs); svc.pobierz(); svc.blad(f["id"], "Nie ma klienta o tym NIP", False)
    assert svc.faktury_kursu(kurs)[0]["error"] == "Nie ma klienta o tym NIP"
    assert _zlec(kurs)["status"] == "czeka"


def test_cena_wymagana_i_zapis_do_cennika_tylko_na_zyczenie(kurs):
    with pytest.raises(HTTPException) as e:
        _zlec(kurs, cena=None)
    assert e.value.status_code == 400 and query_all("SELECT 1 FROM faktury_subiekt") == []
    svc.anuluj(_zlec(kurs, cena=3.2)["id"])
    assert query_all("SELECT 1 FROM client_prices") == []
    _zlec(kurs, cena=3.3, zapisz=True)
    assert float(query_one("SELECT price FROM client_prices")["price"]) == 3.3


def test_bez_polaczenia_nie_przyjmuje_zlecen(kurs):
    execute("UPDATE subiekt_polaczenie SET last_seen_at=now()-interval '10 minutes'")
    with pytest.raises(HTTPException) as e:
        _zlec(kurs)
    assert "nie jest połączony" in e.value.detail


def test_papiery_musza_zgadzac_sie_z_faktura(kurs):
    f = _zlec(kurs, cel=180.0)
    with pytest.raises(HTTPException) as e:
        wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 180.0}], FORMA)
    assert "w trakcie" in e.value.detail
    svc.pobierz(); svc.wynik(f["id"], {"numer": "FS 1", "netto": 576, "brutto": 576})
    for zle in ({"cel_kg": 300.0, "invoice_no": "FS 1"}, {"cel_kg": 180.0, "invoice_no": "FS 2"}):
        with pytest.raises(HTTPException):
            wystaw_z_kursu(kurs, [{"order_id": "o1", **zle}], FORMA)
    assert query_all("SELECT 1 FROM wz_documents WHERE doc_series='WM'") == []
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 180.0, "invoice_no": "FS 1"}], FORMA)


@pytest.mark.parametrize("zle", [{"numer": ""}, {"brutto": 0}, {"brutto": "x"}, {"pdf": "%%%"},
                                 {"pdf": base64.b64encode(b"MZ").decode()}, {"termin": "jutro"}])
def test_niepoprawna_odpowiedz_programu_jest_odrzucana(kurs, zle):
    f = _zlec(kurs); svc.pobierz()
    with pytest.raises(HTTPException) as e:
        svc.wynik(f["id"], {"numer": "FS 1", "netto": 960, "brutto": 960, **zle})
    assert e.value.status_code == 400


def test_trasy_programu_wymagaja_kodu_a_biura_logowania(kurs):
    from app.main import app
    c = TestClient(app)
    for naglowki in ({}, {"X-Subiekt-Token": "zly"}):
        assert c.post("/api/subiekt-agent/pobierz", json={}, headers=naglowki).status_code == 401
    kod = svc.polacz("test")["token"]
    assert kod not in str(query_one("SELECT * FROM subiekt_polaczenie"))
    r = c.post("/api/subiekt-agent/pobierz", json={"podmiot": "TEST"}, headers={"X-Subiekt-Token": kod})
    assert r.status_code == 200 and r.json() == {"zlecenie": None, "kwoty": [], "otworz": False, "pdfy": []}
    assert c.get("/api/faktury-subiekt/stan").status_code == 401
    assert svc.stan()["polaczony"] is True


@pytest.mark.parametrize("rodzaj,sklad,symbol", [
    ("KEBAB MIX", [("Mięso z/s", 80), ("Filet z kurczaka", 20)], "KEBAB KURCZAK MIX"),
    ("KEBAB UDO", [("MIĘSO Z/S", 100)], "KEBAB KURCZAK"),
    ("KEBAB SEBZELI", [("Mięso z/s", 100)], "KEBAB SEBZELI"),
    ("KEBAB FILET", [("Filet z kurczaka", 100)], "KEBAB KURCZAK"),
    ("KEBAB TAVUK HINDI", [("Mięso z/s", 90), ("Mięso z indyka", 10)], "KEBAB KURCZAK-INDYK"),
    ("KEBAB HINDI-DANA", [("Mięso z indyka", 95), ("Filet z mostka wołowego", 5)], "KEBAB DANA-HINDI"),
    ("KEBAB HINDI", [("Mięso z indyka", 100)], "KEBAB INDYK"),
    ("KEBAB KIYMA", [("Wołowina 80/20", 100)], "KEBAB WOLOWINA"),
    ("KEBAB YAPRAK", [("Filet z mostka wołowego", 100)], "KEBAB YAPRAK"),
    ("NOWY", [("Ryba", 100)], None), ("NOWY", [], None),
])
def test_nazwa_na_fakturze_wedlug_miesa(rodzaj, sklad, symbol):
    from app.services.nazwy_faktury import nazwa_na_fakturze
    n = nazwa_na_fakturze(rodzaj, [{"name": a, "pct": b} for a, b in sklad])
    assert (n or {}).get("symbol") == symbol


def test_nazwy_mieszcza_sie_w_subiekcie():
    from app.services.nazwy_faktury import NAZWY
    assert all(len(n["nazwa"]) <= 50 and len(n["symbol"]) <= 20 for n in NAZWY.values())


def test_program_dostaje_nazwe_z_faktury_a_nieznane_mieso_zatrzymuje(kurs):
    assert svc.propozycja(kurs, "o1", 300)["lines"][0]["invoice_name"] == "Kebab mrożony kurczak mix udo/filet / Chicken mix"
    _zlec(kurs)
    [p] = svc.pobierz()["pozycje"]
    assert (p["symbol"], p["nazwa"]) == ("KEBAB KURCZAK MIX", "Kebab mrożony kurczak mix udo/filet / Chicken mix")
    execute("UPDATE product_types SET components='[]'")
    with pytest.raises(HTTPException) as e:
        svc.propozycja(kurs, "o1", 300)
    assert e.value.status_code == 409


def test_platnosc_termin_z_okna_i_gotowka(db, kurs):
    p = svc.propozycja(kurs, "o1", 300.0)
    assert p["termin_dni"] == 7
    linie = [{**_poz(kurs, 300.0), "price": 3.2}]

    def zlec(**kw):
        return svc.zlec(kurs, "o1", 300.0, "EUR", linie, "biuro", **kw)

    f = zlec(termin_dni=21)
    z = svc.pobierz("TEST", gotowka=True)
    assert (z["termin_dni"], z["gotowka"]) == (21, False)
    svc.blad(f["id"], "x", False)
    # Bez podanego terminu (starsza PROTRIMA) — termin z karty klienta.
    f = zlec()
    assert svc.pobierz("TEST", gotowka=True)["termin_dni"] == 7
    svc.blad(f["id"], "x", False)
    zlec(gotowka=True, termin_dni=21)
    z = svc.pobierz("TEST", gotowka=True)
    assert (z["termin_dni"], z["gotowka"]) == (0, True)


@pytest.mark.parametrize("dni", [-1, 366])
def test_zly_termin_odrzucony(db, kurs, dni):
    with pytest.raises(HTTPException) as e:
        svc.zlec(kurs, "o1", 300.0, "EUR", [{**_poz(kurs, 300.0), "price": 3.2}], "biuro", termin_dni=dni)
    assert e.value.status_code == 400


def test_starszy_program_przy_subiekcie_nie_dostanie_gotowki(db, kurs):
    """Program sprzed gotówki wystawiłby ją jako przelew na dziś."""
    svc.pobierz("TEST")
    with pytest.raises(HTTPException) as e:
        svc.zlec(kurs, "o1", 300.0, "EUR", [{**_poz(kurs, 300.0), "price": 3.2}], "biuro", gotowka=True)
    assert e.value.status_code == 409 and "PROTRIM" in e.value.detail


# ── PDF ułożony na drukarce etykiet (29.12.2026) ──
def _strona(w, h):
    return base64.b64encode(f"%PDF-1.4\n13 0 obj\n[0 0 1 1 ]\nendobj\n3 0 obj\n[0 0 {w} {h} ]\nendobj\n/MediaBox 3 0 R".encode()).decode()


def _wystawiona(kurs, pdf):
    f = _zlec(kurs); svc.pobierz()
    svc.wynik(f["id"], {"numer": "FS 1/12/2026", "netto": 960, "brutto": 960, "pdf": pdf})
    return svc.faktury_kursu(kurs)[0]


def test_pdf_w_rozmiarze_etykiety_nie_trafia_do_papierow(kurs):
    f = _wystawiona(kurs, _strona(216, 144))
    assert (f["status"], f["invoice_no"], f["has_pdf"]) == ("wystawiona", "FS 1/12/2026", False)
    assert "PDF" in f["error"]


def test_pdf_ponownie_podmienia_plik_i_nie_wystawia_drugiej_faktury(kurs):
    f = _wystawiona(kurs, _strona(216, 144))
    svc.pobierz("TEST", pdfy=True)
    svc.popros_o_pdf(f["id"])
    assert svc.faktury_kursu(kurs)[0]["pdf_czeka"] is True
    assert svc.pdfy_do_zrobienia() == [{"id": f["id"], "numer": "FS 1/12/2026", "waluta": "EUR"}]
    assert svc.pdfy_do_zrobienia() == []            # program dostaje prośbę raz
    svc.nowy_pdf(f["id"], "FS 1/12/2026", _strona(595, 841), "")
    [w] = svc.faktury_kursu(kurs)
    assert (w["has_pdf"], w["pdf_czeka"], w["error"], w["status"]) == (True, False, "", "wystawiona")
    assert len(query_all("SELECT id FROM faktury_subiekt")) == 1 and svc.pobierz() is None


@pytest.mark.parametrize("numer,pdf,uwaga", [("FS 1/12/2026", None, "w Subiekcie nie ma tej faktury"),
                                             ("FS 1/12/2026", _strona(216, 144), ""), ("FS 2/12/2026", _strona(595, 841), "")])
def test_nieudany_pdf_ponownie_zostawia_stary_plik_i_mowi_dlaczego(kurs, numer, pdf, uwaga):
    f = _wystawiona(kurs, _strona(595, 841)); svc.pobierz("TEST", pdfy=True); svc.popros_o_pdf(f["id"])
    svc.nowy_pdf(f["id"], numer, pdf, uwaga)
    [w] = svc.faktury_kursu(kurs)
    assert w["has_pdf"] and not w["pdf_czeka"] and "PDF" in w["error"]


def test_pdf_ponownie_wymaga_nowego_programu_i_wystawionej_faktury(kurs):
    f = _zlec(kurs); svc.pobierz("TEST", pdfy=True)
    with pytest.raises(HTTPException) as e:
        svc.popros_o_pdf(f["id"])
    assert e.value.status_code == 409
    svc.wynik(f["id"], {"numer": "FS 1/12/2026", "netto": 960, "brutto": 960}); svc.pobierz("TEST")
    with pytest.raises(HTTPException) as e:
        svc.popros_o_pdf(f["id"])
    assert e.value.status_code == 409 and "PROTRIM" in e.value.detail
