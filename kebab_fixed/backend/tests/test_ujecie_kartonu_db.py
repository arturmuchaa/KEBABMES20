"""Ujęcie sztuk ze spakowanego kartonu (właściciel 22.12.2026). Dane fikcyjne; wymaga TEST_DATABASE_URL."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import biuro_zamowienia_service as biuro
from app.services import pallets_service, ujecie_kartonu_service as svc
from app.services import vehicle_loading_service as auta
from app.services.mroznia_wazenie_service import sprawdz, zwaz_i_wstaw
from tests.test_biuro_zamowienia_db import _dwa_zamowienia

KOD = "PAL|o1|1"


def _ujmij(tryb, qty=3):
    return svc.ujmij("p1", "o2", [{"line_id": "o1-l1", "qty": qty}], tryb, "biuro-test")


def _stan():
    return {"karton": (query_one("SELECT qty FROM order_pallet_items WHERE pallet_id='p1'") or {}).get("qty"),
            "zam": query_one("SELECT qty FROM client_order_lines WHERE id='o1-l1'")["qty"],
            "status": query_one("SELECT status FROM order_pallets WHERE id='p1'")["status"],
            "stemple": {r["id"]: int(r["n"]) for r in query_all(
                "SELECT o.id, SUM(f.qty) AS n FROM finished_goods f JOIN client_orders o ON o.order_no=f.client_order_no "
                "GROUP BY 1")}}


def _na_auto(ujecie=None):
    return pallets_service.scan(KOD, "loaded", "Magazynier", "v1", ujecie=ujecie)


def test_opcje_pokazuja_tylko_zamowienia_ktorym_brakuje(db):
    _dwa_zamowienia()
    o = svc.opcje("p1")
    assert [(z["orderId"], z["brakuje"]) for z in o["orders"]] == [("o2", {"o1-l1": 3})]
    _ujmij("dorob")
    assert svc.opcje("p1")["orders"] == []


def test_dorob_karton_czeka_na_sztuki_i_nie_powstaje_nowy(db):
    _dwa_zamowienia()
    _ujmij("dorob")
    assert _stan() == {"karton": 10, "zam": 10, "status": "cold_storage",
                       "stemple": {"o1": 7, "o2": 3}}
    assert query_all("SELECT id FROM order_pallets WHERE order_id='o2'") == []
    assert query_one("SELECT client_id FROM finished_goods WHERE client_order_no=(SELECT order_no FROM client_orders WHERE id='o2')")["client_id"] == "c2"
    k = sprawdz(KOD)
    assert k["lastWeighing"] is None and [(u["qty"], u["tryb"]) for u in k["ujecia"]] == [(3, "dorob")]
    with pytest.raises(HTTPException) as e:
        zwaz_i_wstaw(KOD, "euro", 335, "auto", "Jan")
    assert e.value.detail["code"] == "MISSING_PIECES"
    w = zwaz_i_wstaw(KOD, "euro", 335, "auto", "Jan", dolozone=True)
    assert w["lines"][0]["qty"] == 10 and sprawdz(KOD)["ujecia"] == []


def test_mniejszy_zmniejsza_karton_i_zamowienie_do_nowej_kartki(db):
    _dwa_zamowienia()
    _ujmij("mniejszy")
    s = _stan()
    assert (s["karton"], s["zam"], s["status"]) == (7, 7, "cold_storage")
    assert sprawdz(KOD)["ujecia"][0]["tryb"] == "mniejszy"
    w = zwaz_i_wstaw(KOD, "euro", 245, "auto", "Jan")
    assert w["netKg"] == 210 and sprawdz(KOD)["ujecia"] == []


def test_zaladunek_ostrzega_a_magazyn_doklada(db):
    _dwa_zamowienia(); auta.add_order("v1", "o1")
    _ujmij("dorob")
    with pytest.raises(HTTPException) as e:
        _na_auto()
    d = e.value.detail
    assert d["code"] == "ERROR" and "brakuje: 3 ×" in d["message"] and d["ujecia"][0]["qty"] == 3 and d["qty"] == 10
    assert _stan()["status"] == "cold_storage"
    with pytest.raises(HTTPException):
        _na_auto("zgodne")
    assert _na_auto("dolozone")["result"] == "SUCCESS"
    assert _stan()["karton"] == 10
    execute("INSERT INTO workers (id, name, role) VALUES ('Magazynier', 'Jan Testowy', 'worker')")  # skan zapisuje id
    [u] = svc.dla_papierow("o1")
    assert (u["decyzja"], u["gdzie"], u["rozliczyl"]) == ("dolozone", "zaladunek", "Jan Testowy")


def test_zaladunek_mowi_od_razu_ze_produkcja_nie_zglosila_dorobionych(db):
    """Bez zgłoszenia zakończenie załadunku odmówi — magazyn ma wiedzieć to przy skanie, nie na końcu."""
    _dwa_zamowienia(); auta.add_order("v1", "o1")
    _ujmij("dorob")
    with pytest.raises(HTTPException) as e:
        _na_auto()
    assert e.value.detail["nieNaStanie"] == 3
    execute("UPDATE finished_goods SET qty=qty+3, qty_available=qty_available+3 WHERE client_order_no=(SELECT order_no FROM client_orders WHERE id='o1')")
    with pytest.raises(HTTPException) as e:
        _na_auto()
    assert e.value.detail["nieNaStanie"] == 0


def _zmniejsz_na_zaladunku():
    return svc.zmniejsz_przy_zaladunku(KOD, "Magazynier")


def test_zaladunek_nie_ma_z_czego_karton_wazony_ponownie_zanim_wjedzie(db):
    """Właściciel 22.12.2026: „jak nie dokładamy, biuro musi wydrukować kartkę z nową
    ilością i karton musi zostać zważony ponownie"."""
    _dwa_zamowienia(); auta.add_order("v1", "o1")
    _ujmij("dorob")
    k = _zmniejsz_na_zaladunku()
    s = _stan()
    assert (s["karton"], s["zam"], s["status"]) == (7, 7, "cold_storage")
    assert (k["qty"], k["ujecia"][0]["tryb"], k["nowaKartka"]) == (7, "mniejszy", True)
    for ujecie in (None, "dolozone", "zmniejsz", "zgodne"):            # bez ważenia nie wjedzie
        with pytest.raises(HTTPException):
            _na_auto(ujecie)
    assert _stan()["status"] == "cold_storage"
    [u] = svc.dla_papierow("o1")
    assert (u["decyzja"], u["gdzie"], u["rozliczyl"], u["rozliczone"]) == ("zmniejszony", "zaladunek", "Magazynier", None)

    zwaz_i_wstaw(KOD, "euro", 245, "auto", "Jan")
    assert _na_auto()["result"] == "SUCCESS"
    [u] = svc.dla_papierow("o1")                                       # biuro dalej widzi, że karton jest mniejszy
    assert (u["decyzja"], u["gdzie"], u["rozliczyl"]) == ("zmniejszony", "zaladunek", "Magazynier") and u["rozliczone"]
    kurs = biuro.zakoncz_kurs("v1", "biuro-test")      # wyjeżdża dokładnie 7 szt.
    from app.services.loading_service import zaladunek
    p = zaladunek(query_one("SELECT id FROM loadings")["id"])["pozycje"][0]
    assert kurs["ok"] and p["kg_zaladowane"] == 210 and p["ujecia"][0]["decyzja"] == "zmniejszony"


def test_zmniejszony_z_biura_tez_czeka_na_wazenie(db):
    _dwa_zamowienia(); auta.add_order("v1", "o1")
    _ujmij("mniejszy")
    with pytest.raises(HTTPException) as e:
        _na_auto("zgodne")
    assert "zważ go" in e.value.detail["message"] and e.value.detail["ujecia"][0]["tryb"] == "mniejszy"
    with pytest.raises(HTTPException):
        _zmniejsz_na_zaladunku()                                       # drugi raz nie zmniejszy
    assert _stan()["karton"] == 7


def _druk(kiedy):
    execute("INSERT INTO print_log (id, rodzaj, pallet_ids, at, operator) VALUES (%s, 'kartki', ARRAY['p1'], now() + %s::interval, 'Biuro')",
            ("d" + kiedy, kiedy))


def test_biuro_widzi_ze_kartka_jest_nieaktualna_az_wydrukuje_nowa(db):
    _dwa_zamowienia(); _druk("-1 hour")
    stara = lambda: pallets_service.list_pallets("o1")[0]["nowa_kartka"]
    assert stara() is False
    _ujmij("dorob")
    assert stara() is False                                            # ilość na kartce się nie zmienia
    svc.rozstrzygnij("p1", "zmniejsz", "biuro-test")
    assert stara() is True and sprawdz(KOD)["nowaKartka"] is True
    _druk("1 minute")
    assert stara() is False and sprawdz(KOD)["nowaKartka"] is False


def test_biuro_zmienia_zdanie_dorobic_na_mniejszy(db):
    _dwa_zamowienia()
    _ujmij("dorob")
    svc.rozstrzygnij("p1", "zmniejsz", "biuro-test")
    s = _stan()
    assert (s["karton"], s["zam"]) == (7, 7)
    assert pallets_service.list_pallets("o1")[0]["ujecia"][0]["tryb"] == "mniejszy"   # dalej czeka na kartkę


@pytest.mark.parametrize("przygotuj,qty", [
    (None, 4),                                                                    # drugie zamówienie potrzebuje tylko 3
    (None, 10),                                                                   # cała zawartość
    ("UPDATE order_pallets SET status='loaded', loaded_vehicle_id='v1' WHERE id='p1'", 3),
    ("UPDATE client_order_lines SET qty_invoice=5 WHERE id='o1-l1'", 3),
    ("UPDATE client_orders SET status='done' WHERE id='o2'", 3),
    ("DELETE FROM finished_goods", 3),                                            # nic na stanie
])
def test_odmowy_niczego_nie_zmieniaja(db, przygotuj, qty):
    _dwa_zamowienia()
    if przygotuj:
        execute(przygotuj)
    przed = _stan()
    with pytest.raises(HTTPException):
        _ujmij("dorob", qty)
    assert _stan() == przed and query_all("SELECT id FROM carton_ujecia") == []
    assert query_one("SELECT invalid_at FROM cold_storage_weighings WHERE id='w1'")["invalid_at"] is None


def test_zmniejszenie_na_aucie_odmawia_gdy_papiery_juz_wystawione(db):
    _dwa_zamowienia(); auta.add_order("v1", "o1")
    _ujmij("dorob")
    execute("UPDATE client_order_lines SET qty_invoice=5 WHERE id='o1-l1'")
    with pytest.raises(HTTPException) as e:
        _zmniejsz_na_zaladunku()
    assert "podział" in e.value.detail
    assert (_stan()["karton"], _stan()["status"]) == (10, "cold_storage")
