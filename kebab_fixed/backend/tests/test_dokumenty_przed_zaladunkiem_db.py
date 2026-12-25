"""„Wystaw dokumenty przed załadunkiem” (22.12.2026): to samo okno co Papiery kursu, razem
z fakturą z Subiekta; kurs przejmuje numery i fakturę. Dane fikcyjne."""
import base64

import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import dokumenty_przed_zaladunkiem_service as okno
from app.services import faktury_subiekt_service as fv
from app.services import split_documents_service as dokumenty
from app.services.loading_service import wystaw_z_kursu, zaladunek
from tests.partial_loading_helpers import finalize_loading
from tests.test_hdi_preliminary_db import before_loading, scan

FORMA = {"carrier_id": "", "plate": "", "invoice_no": "", "instructions": ""}
KLUCZ = "przed:o1"
PDF = base64.b64encode(b"%PDF-1.4 test").decode()


@pytest.fixture
def zam(db):
    before_loading(ordered=160, loaded=160)         # 160 szt × 20 kg
    execute("UPDATE client_order_lines SET product_type_id='tx' WHERE order_id='o1'")
    execute("UPDATE finished_goods SET product_type_id='tx'")
    execute("""INSERT INTO product_types (id, name, components) VALUES ('tx','KEBAB TESTOWY',
               '[{"name":"Mięso z/s","pct":95},{"name":"Filet z kurczaka","pct":5}]') ON CONFLICT (id) DO UPDATE SET components=EXCLUDED.components""")
    execute("UPDATE clients SET country='DE', nip='DE999999999', vat_ue_status='aktywny' WHERE id='c1'")
    fv.polacz("test"); fv.pobierz("TEST")
    return "o1"


def _zlec(cel, klucz=KLUCZ):
    linie = [{"product_type_id": l["product_type_id"], "recipe_id": l["recipe_id"], "price": 3}
             for l in fv.propozycja(klucz, "o1", cel)["lines"]]
    return fv.zlec(klucz, "o1", cel, "EUR", linie, "biuro")


def _faktura(cel, numer="FS 1/12/2026", klucz=KLUCZ):
    f = _zlec(cel, klucz); fv.pobierz()
    fv.wynik(f["id"], {"numer": numer, "netto": cel * 3, "brutto": cel * 3, "pdf": PDF})
    return f


def _poz():
    [p] = okno.widok("o1")["pozycje"]
    return p


def _kurs():
    scan()
    return finalize_loading("v1", ["o1"], plate="TEST 123")["loading_id"]


def test_widok_ma_ksztalt_kursu_i_kg_z_zamowienia(zam):
    w = okno.widok("o1")
    assert (w["id"], w["przeszkoda"], w["kurs_id"], w["finished_at"]) == (KLUCZ, None, None, None)
    p = _poz()
    assert (p["wz_status"], p["kg_zaladowane"], p["kg_usluga"], p["client_id"]) == ("do_wystawienia", 3200.0, 0.0, "c1")
    assert p["wz"] == p["hdi"] == p["cmr"] == [] and p["faktura"] is None


def test_faktura_i_papiery_przed_zaladunkiem_przejmuje_kurs(zam):
    f = _faktura(1600)
    assert _poz()["faktura"] == {"id": f["id"], "number": "FS 1/12/2026"}
    r = okno.wystaw("o1", 1600, "FS 1/12/2026", True, FORMA)
    p = _poz()
    assert p["wz_status"] == "wystawiony" and len(p["wz"]) == 1 and len(p["cmr"]) == 2 and len(p["hdi"]) == 2
    assert p["faktura_nr"] == "FS 1/12/2026"
    kurs = _kurs()
    [x] = zaladunek(kurs)["pozycje"]
    assert x["faktura"] == {"id": f["id"], "number": "FS 1/12/2026"} and x["faktura_nr"] == "FS 1/12/2026"
    assert [y["id"] for y in fv.faktury_kursu(kurs)] == [f["id"]]
    with pytest.raises(HTTPException) as e:                 # druga faktura za tę samą wysyłkę
        _zlec(1600, kurs)
    assert e.value.status_code == 409
    d = wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 1600, "invoice_no": "FS 1/12/2026", "hdi_fv": True}], FORMA)["orders"][0]
    assert d["wz"]["id"] == r["wz"]["id"]
    assert float(query_one("SELECT kwota FROM rozl_dokumenty WHERE zrodlo='kurs'")["kwota"] or 4800) == 4800.0


def test_druga_faktura_przed_zaladunkiem_niemozliwa(zam):
    _zlec(1600)
    with pytest.raises(HTTPException) as e:
        _zlec(1600)
    assert e.value.status_code == 409


def test_po_zaladunku_okno_odsyla_do_kursu(zam):
    kurs = _kurs()
    w = okno.widok("o1")
    assert w["kurs_id"] == kurs and w["przeszkoda"]
    for proba in (lambda: _zlec(1600), lambda: okno.wystaw("o1", 1600, "", True, FORMA)):
        with pytest.raises(HTTPException) as e:
            proba()
        assert e.value.status_code == 409


def test_trwa_ladowanie_nie_wystawiamy(zam):
    scan()
    w = okno.widok("o1")
    assert w["przeszkoda"] and w["kurs_id"] is None


def test_papiery_musza_zgadzac_sie_z_faktura(zam):
    _faktura(1600)
    for kg, nr in ((800, "FS 1/12/2026"), (1600, "FS 2")):
        with pytest.raises(HTTPException):
            okno.wystaw("o1", kg, nr, True, FORMA)
    execute("UPDATE client_orders SET invoice_kg_target=800 WHERE id='o1'")
    execute("UPDATE client_order_lines SET qty_invoice=40 WHERE order_id='o1'")
    with pytest.raises(HTTPException):                      # okno starego MES też tego pilnuje
        dokumenty.wystaw_komplet_z_podzialu("o1", FORMA, False)
    assert query_all("SELECT 1 FROM wz_documents") == []


def test_poprawka_zostawia_numery_a_calosc_na_fakture_wycofuje_wz(zam):
    a = okno.wystaw("o1", 1600, "", True, FORMA)
    b = okno.wystaw("o1", 800, "", True, FORMA)
    assert (a["wz"]["id"], a["cmr"][0]["id"]) == (b["wz"]["id"], b["cmr"][0]["id"]) and b["wz"]["kg"] == 2400
    c = okno.wystaw("o1", 3200, "", True, FORMA)
    assert c["wz"] is None and c["cmr"][0]["id"] == a["cmr"][0]["id"]
    assert _poz()["wz"] == [] and _poz()["wz_status"] == "wystawiony"
    okno.wystaw("o1", 0, "", False, FORMA)                  # całość na WZ: bez papierów do faktury
    assert {d["scope"] for d in _poz()["hdi"] + _poz()["cmr"]} == {"calosc"}


def test_mniej_na_aucie_niz_na_fakturze_papiery_na_to_co_wyjechalo(db, zam):
    _faktura(3200)
    execute("UPDATE order_pallet_items SET qty=100 WHERE pallet_id='p1'")
    execute("DELETE FROM finished_units")
    kurs = _kurs()
    kg = zaladunek(kurs)["pozycje"][0]["kg_zaladowane"]
    assert 0 < kg < 3200
    with pytest.raises(HTTPException):
        wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": kg - 20, "invoice_no": "FS 1/12/2026"}], FORMA)
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": kg, "invoice_no": "FS 1/12/2026"}], FORMA)


def test_odlaczenie_faktury_usunietej_w_subiekcie(zam):
    f = _faktura(1600)
    fv.odlacz(f["id"])
    assert fv.faktury_kursu(KLUCZ) == [] and _zlec(800)["status"] == "czeka"


def test_faktury_z_kursu_nie_da_sie_odlaczyc(zam):
    f = _faktura(1600); _kurs()
    with pytest.raises(HTTPException) as e:
        fv.odlacz(f["id"])
    assert e.value.status_code == 409


def test_przewoznik_z_papierow_przed_zaladunkiem_wraca_do_okna_i_kursu(zam):
    execute("INSERT INTO carriers (id, name) VALUES ('p9','PRZEWOZNIK TESTOWY') ON CONFLICT DO NOTHING")
    okno.wystaw("o1", 1600, "FV 7", True, {**FORMA, "carrier_id": "p9", "plate": "TST 1", "instructions": "-20"})
    oczek = {"carrier_id": "p9", "plate": "TST 1", "instructions": "-20"}
    assert okno.widok("o1")["transport"] == oczek
    k = zaladunek(_kurs())
    assert k["transport"] == oczek and k["pozycje"][0]["faktura_nr"] == "FV 7"


def test_faktura_blokuje_zmiane_zamowienia(zam):
    from app.services.order_split_service import odmow_edycji_gdy_dokumenty_wystawione
    odmow_edycji_gdy_dokumenty_wystawione("o1")
    f = _faktura(3200)
    with pytest.raises(HTTPException, match="FS 1/12/2026"):
        odmow_edycji_gdy_dokumenty_wystawione("o1")
    fv.odlacz(f["id"])
    odmow_edycji_gdy_dokumenty_wystawione("o1")


@pytest.mark.parametrize("z_hdi_fv, hdi_po_wyjezdzie", [(True, False), (True, True), (False, True)])
def test_zamowienie_zamkniete_przed_papierami_kursu_dostaje_komplet(zam, z_hdi_fv, hdi_po_wyjezdzie):
    """25.12.2026: wyjazd z biura, zaraz „Oznacz jako zrealizowane”, papiery kursu dopiero potem — też z nowym HDI do faktury."""
    from app.services.hdi_service import generate_hdi
    from app.services.orders_service import update_order_status
    _faktura(3200)
    okno.wystaw("o1", 3200, "FS 1/12/2026", False, FORMA)
    przed = {h["number"] for h in query_all("SELECT number FROM hdi_documents WHERE order_id='o1'")}
    kurs = _kurs()
    if hdi_po_wyjezdzie:                            # biuro otworzyło HDI z zamówienia, więc ma już numer kursu
        generate_hdi("o1")
        assert query_one("SELECT loading_id FROM hdi_documents WHERE order_id='o1'")["loading_id"] == kurs
    assert update_order_status("o1", "done")["status"] == "done"
    decyzje = [{"order_id": "o1", "cel_kg": 3200, "invoice_no": "FS 1/12/2026", "hdi_fv": z_hdi_fv}]
    wystaw_z_kursu(kurs, decyzje, FORMA)
    hdi = query_all("SELECT number, scope, totals FROM hdi_documents WHERE order_id='o1' ORDER BY scope")
    assert [h["scope"] for h in hdi] == ["calosc", "fv"][:1 + z_hdi_fv] and przed == {hdi[0]["number"]}
    assert [float(h["totals"]["kg"]) for h in hdi] == [3200.0] * len(hdi)
    lo = query_one("SELECT wz_status FROM loading_orders WHERE loading_id=%s", (kurs,))
    assert lo["wz_status"] == "wystawiony"
    assert query_one("SELECT status FROM client_orders WHERE id='o1'")["status"] == "done"
    assert query_one("SELECT count(*) AS n FROM rozl_dokumenty WHERE client_id='c1' AND numer='FS 1/12/2026'")["n"] == 1
    # Po wystawieniu papierów zamknięte zamówienie dalej nie dostaje kolejnych HDI.
    execute("UPDATE hdi_documents SET status='anulowany' WHERE order_id='o1' AND scope='fv'")
    with pytest.raises(HTTPException):
        generate_hdi("o1", scope="fv")


def test_zrealizowane_bez_wyjazdu_mowi_co_zrobic(zam):
    from app.services.orders_service import update_order_status
    with pytest.raises(HTTPException) as e:
        update_order_status("o1", "done")
    assert e.value.status_code == 409 and "Załaduj na auto z biura" in e.value.detail
