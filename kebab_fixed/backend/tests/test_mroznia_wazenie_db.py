"""Ważenie pełnego kartonu przy wjeździe do mroźni (spec 2026-09-29).

Pełny karton → ważenie zapisane + karton w mroźni. Niezgodna waga NIE
blokuje (tylko werdykt). Niepełny się nie waży. Rozpisana paleta bez
skanu sztuk nie ma czego porównać — `full` fałszywe.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services.magazyn_pakowanie_service import skanuj_sztuke
from app.services.mroznia_wazenie_service import ostatnie_wazenie, sprawdz, zwaz_i_wstaw
from app.services.settings_service import get_pallet_types, save_pallet_types
from app.utils.unit_codes import unit_qr
from tests.test_magazyn_pakowanie_db import _karton, _paleta, _receptury, _sztuka


@pytest.fixture(autouse=True)
def _domyslne_palety(db):
    # app_settings nie jest w TRUNCATE conftestu — lista z innego testu by przeciekła.
    execute("DELETE FROM app_settings WHERE key='magazyn_pallet_tares'")
    yield


def _pelny_karton(n=3, kg=15.0):
    _receptury()
    k = _karton("YALCIN", qty=n, kg=kg)
    for i in range(n):
        _sztuka(f"u{i}", kg=kg)
        skanuj_sztuke(unit_qr(f"u{i}"), k["id"])
    return k


def test_pelny_karton_magazynowy_sprawdz(db):
    k = _pelny_karton()
    info = sprawdz(f"SCARTON|{k['id']}")
    assert info["result"] == "OK" and info["kind"] == "stock"
    assert info["full"] is True and info["inColdStorage"] is False
    assert info["netKg"] == 45.0
    assert info["lines"] == [{"qty": 3, "kgPerUnit": 15.0, "recipeName": "KIRMIZI", "productTypeName": "", "packagingName": "METAL 80"}]


def test_zwazenie_zgodne_wstawia_do_mrozni(db):
    k = _pelny_karton()
    w = zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "auto", "Jan")
    assert w["ok"] is True and w["grossKg"] == 80.0 and w["netKg"] == 45.0
    assert w["palletTypeName"] == "EURO" and w["operator"] == "Jan" and w["weighMode"] == "auto"
    assert w["lines"][0]["qty"] == 3 and w["code"] == f"SCARTON|{k['id']}"
    assert query_one("SELECT cold_storage_at FROM stock_cartons WHERE id=%s", (k["id"],))["cold_storage_at"]


def test_niezgodna_tez_wjezdza(db):
    k = _pelny_karton()
    w = zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 120.0, "manual")
    assert w["ok"] is False and w["diffKg"] == 40.0 and w["weighMode"] == "manual"
    assert query_one("SELECT cold_storage_at FROM stock_cartons WHERE id=%s", (k["id"],))["cold_storage_at"]


def test_ponowne_wazenie_dopisuje_ostatnie_wygrywa(db):
    k = _pelny_karton()
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 120.0, "auto")
    assert sprawdz(f"SCARTON|{k['id']}")["inColdStorage"] is True
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "auto")
    assert len(query_all("SELECT id FROM cold_storage_weighings WHERE container_id=%s", (k["id"],))) == 2
    assert ostatnie_wazenie(k["id"])["grossKg"] == 80.0


def test_niepelny_karton_sie_nie_wazy(db):
    _receptury()
    k = _karton("YALCIN", qty=3)
    _sztuka("u1")
    skanuj_sztuke(unit_qr("u1"), k["id"])
    assert sprawdz(f"SCARTON|{k['id']}")["full"] is False
    assert sprawdz(f"SCARTON|{k['id']}")["open"] is True
    with pytest.raises(HTTPException) as e:
        zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "auto")
    assert e.value.status_code == 409
    assert query_one("SELECT cold_storage_at FROM stock_cartons WHERE id=%s", (k["id"],))["cold_storage_at"] is None


def test_paleta_zamowienia_pelna_i_rozpisana(db):
    _receptury()
    pid = _paleta("o1", "YALCIN", qty=2)
    kod = "PAL|o1|1"
    # rozpisana, bez sztuk — nie ma czego ważyć, wjeżdża starym skanem
    assert sprawdz(kod)["full"] is False and sprawdz(kod)["open"] is False
    _sztuka("p0")
    skanuj_sztuke(unit_qr("p0"), pid)
    assert sprawdz(kod)["open"] is True and sprawdz(kod)["full"] is False
    _sztuka("p1")
    skanuj_sztuke(unit_qr("p1"), pid)
    info = sprawdz(kod)
    assert info["full"] is True and info["netKg"] == 30.0 and info["orderNo"] == "YALCIN/Z/1"
    w = zwaz_i_wstaw(kod, "jednorazowa", 55.0, "auto", "Ola")
    assert w["ok"] is True and w["containerKind"] == "order" and w["code"] == kod
    assert query_one("SELECT status FROM order_pallets WHERE id=%s", (pid,))["status"] == "cold_storage"


def test_zla_paleta_i_zla_waga(db):
    k = _pelny_karton()
    with pytest.raises(HTTPException):
        zwaz_i_wstaw(f"SCARTON|{k['id']}", "nie-ma", 80.0, "auto")
    with pytest.raises(HTTPException):
        zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 0, "auto")
    assert query_one("SELECT cold_storage_at FROM stock_cartons WHERE id=%s", (k["id"],))["cold_storage_at"] is None


def test_nieznany_kod(db):
    assert sprawdz("SCARTON|" + "a" * 20)["result"] == "INVALID"
    assert sprawdz("cokolwiek")["result"] == "INVALID"


def test_palety_z_biura(db):
    assert [p["id"] for p in get_pallet_types()] == ["jednorazowa", "euro", "plastikowa"]
    save_pallet_types([{"id": "euro", "name": "EURO", "tareMinKg": 34, "tareMaxKg": 36, "marginPct": 2}])
    assert get_pallet_types() == [{"id": "euro", "name": "EURO", "tareMinKg": 34.0, "tareMaxKg": 36.0, "marginPct": 2.0, "returnable": False, "assetType": ""}]


@pytest.mark.parametrize('kind', ['stock', 'order'])
def test_wazenie_bez_skanow_z_rozpisu_nie_udaje_sztuk_ani_partii(db, kind):
    _receptury()
    if kind == 'stock':
        cid = _karton('YALCIN', qty=3)['id']
        code = f'SCARTON|{cid}'
    else:
        cid = _paleta('o1', 'YALCIN', qty=3)
        code = 'PAL|o1|1'
    info = sprawdz(code)
    assert info['scannerless'] is True
    assert info['full'] is False
    assert info['netKg'] == 45
    assert info['batches'] == []
    w = zwaz_i_wstaw(code, 'euro', 80, 'manual', 'Jan')
    assert w['scannerless'] is True and w['netKg'] == 45 and w['grossKg'] == 80
    assert w['lines'][0]['source'] == 'plan'
    assert w['batches'] == []
    assert sprawdz(code)['inColdStorage'] is True
    assert query_one('SELECT count(*) AS n FROM finished_units')['n'] == 0
    assert ostatnie_wazenie(cid)['scannerless'] is True
    if kind == 'stock':
        c = query_one('SELECT status,packed_qty FROM stock_cartons WHERE id=%s', (cid,))
        assert c == {'status': 'open', 'packed_qty': 0}
        from app.services.magazyn_pakowanie_service import kartony_w_mrozni
        assert kartony_w_mrozni()[0]['kg'] == 45


def test_karton_oprozniony_korekta_nie_udaje_trybu_bez_skanera(db):
    _receptury()
    k = _karton('YALCIN', qty=3)
    execute("INSERT INTO warehouse_events (id,container_id,action,operator) VALUES ('e',%s,'unpack','Jan')", (k['id'],))
    assert not sprawdz(f"SCARTON|{k['id']}")['scannerless']
    with pytest.raises(HTTPException):
        zwaz_i_wstaw(f"SCARTON|{k['id']}", 'euro', 80, 'auto')


@pytest.mark.parametrize('state', ['loaded', 'shipped'])
def test_paleta_bez_skanow_na_aucie_lub_wydana_nie_moze_byc_wazona(db, state):
    _receptury()
    cid = _paleta('o1', 'YALCIN', qty=3)
    execute('UPDATE order_pallets SET status=%s WHERE id=%s', (state, cid))
    with pytest.raises(HTTPException) as exc:
        zwaz_i_wstaw('PAL|o1|1', 'euro', 80, 'auto')
    assert exc.value.detail['code'] == 'GONE'


def test_wykaz_partii_w_kartonie_i_w_wazeniu(db):
    """Właściciel 29.09.2026: etykieta ma rozpisać partie — „3 szt 290926 591,
    12 szt 290926 592". Liczone ze SZTUK w kartonie, zapisane z ważeniem."""
    k = _pelny_karton(n=3)
    execute("UPDATE finished_units SET batch_no='290926 592' WHERE id IN ('u0','u1')")
    execute("UPDATE finished_units SET batch_no='290926 591' WHERE id='u2'")
    info = sprawdz(f"SCARTON|{k['id']}")
    assert info["batches"] == [{"batchNo": "290926 591", "qty": 1}, {"batchNo": "290926 592", "qty": 2}]
    w = zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "auto")
    assert w["batches"] == info["batches"]
    # dodruk czyta zapis z chwili ważenia, nie żywy stan
    execute("UPDATE finished_units SET batch_no='X' WHERE id='u2'")
    assert ostatnie_wazenie(k["id"])["batches"][0]["batchNo"] == "290926 591"


# ── Wyjazd z mroźni (cofnięcie na poprawki) — 29.09.2026 ──────────────────
from app.services.mroznia_wazenie_service import wazenia_w_mrozni, wyjedz_z_mrozni


def test_wyjazd_kartonu_magazynowego_wraca_do_pakowania(db):
    k = _pelny_karton()
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "auto")
    w = wyjedz_z_mrozni(f"SCARTON|{k['id']}", "Jan")
    assert w["result"] == "SUCCESS"
    assert query_one("SELECT cold_storage_at FROM stock_cartons WHERE id=%s", (k["id"],))["cold_storage_at"] is None
    # pełny karton poza mroźnią → przy ponownym wjeździe znów ważenie
    info = sprawdz(f"SCARTON|{k['id']}")
    assert info["full"] is True and info["inColdStorage"] is False


def test_wyjazd_palety_zamowienia_pelnej_wraca_jako_spakowana(db):
    _receptury()
    pid = _paleta("o1", "YALCIN", qty=1)
    _sztuka("p1")
    skanuj_sztuke(unit_qr("p1"), pid)
    zwaz_i_wstaw("PAL|o1|1", "euro", 50.0, "auto")
    assert wyjedz_z_mrozni("http://h/m/p/o1/1")["result"] == "SUCCESS"
    assert query_one("SELECT status, cold_storage_at FROM order_pallets WHERE id=%s", (pid,)) == \
        {"status": "packed", "cold_storage_at": None}


def test_wyjazd_kartonu_spoza_mrozni_to_NOT_IN(db):
    k = _pelny_karton()
    assert wyjedz_z_mrozni(f"SCARTON|{k['id']}")["result"] == "NOT_IN_COLD"
    assert wyjedz_z_mrozni("cokolwiek")["result"] == "INVALID"


def test_wazenia_w_mrozni_mowia_ktory_niezwazony(db):
    k = _pelny_karton()
    from app.services.magazyn_pakowanie_service import wstaw_karton_do_mrozni
    wstaw_karton_do_mrozni(f"SCARTON|{k['id']}")          # „zważ później"
    assert wazenia_w_mrozni() == {}
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 120.0, "auto")
    stan = wazenia_w_mrozni()
    assert stan[k["id"]]["ok"] is False and stan[k["id"]]["grossKg"] == 120.0


def test_status_kartonu_na_karte(db):
    """Karta kartonu (skan kartonu z mroźni) pokazuje status, skład i partie."""
    _receptury()
    k = _karton("YALCIN", qty=2)
    assert sprawdz(f"SCARTON|{k['id']}")["status"] == "packing"
    for i in range(2):
        _sztuka(f"u{i}")
        skanuj_sztuke(unit_qr(f"u{i}"), k["id"])
    assert sprawdz(f"SCARTON|{k['id']}")["status"] == "full"
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 65.0, "auto")
    info = sprawdz(f"SCARTON|{k['id']}")
    assert info["status"] == "cold_storage" and info["batches"] == [{"batchNo": "200926 1", "qty": 2}]
    assert info["lastWeighing"]["grossKg"] == 65.0
    execute("UPDATE stock_cartons SET loaded_vehicle_id='v1' WHERE id=%s", (k["id"],))
    na_aucie = sprawdz(f"SCARTON|{k['id']}")
    assert na_aucie["result"] == "GONE" and na_aucie["status"] == "loaded" and na_aucie["qty"] == 2


def test_rozpisana_paleta_to_planned(db):
    _receptury()
    _paleta("o1", "YALCIN", qty=2)
    assert sprawdz("PAL|o1|1")["status"] == "planned"



def test_partie_pelnym_numerem_gdy_sztuka_ma_sam_numer(db):
    """Produkcja: finished_units.batch_no = „598", pełny numer z daty produkcji."""
    k = _pelny_karton(n=2)
    execute("UPDATE finished_units SET batch_no='598', produced_date='2026-09-29'")
    assert sprawdz(f"SCARTON|{k['id']}")["batches"] == [{"batchNo": "290926 598", "qty": 2}]



def test_stare_wazenie_z_krotkim_numerem_dodruk_pelny(db):
    """Produkcja 29.09: dwa ważenia kartonu 297 zapisały „598" — dodruk ma pełny numer."""
    k = _pelny_karton(n=2)
    execute("UPDATE finished_units SET batch_no='598', produced_date='2026-09-29'")
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 70.0, "auto")
    execute("""UPDATE cold_storage_weighings SET batches='[{"qty": 2, "batchNo": "598"}]'::jsonb""")
    assert ostatnie_wazenie(k["id"])["batches"] == [{"qty": 2, "batchNo": "290926 598"}]


def test_lista_mrozni_mowi_kto_kiedy_i_czy_pelny(db):
    """Właściciel 30.09.2026: lista mroźni — pełny/niepełny, zważony kiedy i przez kogo."""
    from app.services.magazyn_pakowanie_service import kartony_w_mrozni
    from app.services.pallets_service import pallets_in_cold_storage
    k = _pelny_karton()
    zwaz_i_wstaw(f"SCARTON|{k['id']}", "euro", 80.0, "manual", "Jan")
    w = wazenia_w_mrozni()[k["id"]]
    assert w["operator"] == "Jan" and w["weighMode"] == "manual" and w["weighedAt"]
    karton = next(x for x in kartony_w_mrozni() if x["id"] == k["id"])
    assert karton["full"] is True and karton["packedQty"] == karton["targetQty"] == 3

    pid = _paleta("o1", "YALCIN", qty=2)
    _sztuka("p0")
    skanuj_sztuke(unit_qr("p0"), pid)
    execute("UPDATE order_pallets SET status='cold_storage' WHERE id=%s", (pid,))
    paleta = next(p for p in pallets_in_cold_storage() if p["pallet_id"] == pid)
    assert paleta["total_qty"] == 2 and paleta["scanned_qty"] == 1


def test_paleta_z_poczekalni_nie_jest_nieznana_kartka(db):
    """Prod 12.11.2026: 14 palet w poczekalni po usuniętych zamówieniach;
    kiosk mroźni pokazywał dla nich „tej kartki nie ma w systemie"."""
    from app.db import execute
    from app.services import mroznia_wazenie_service as mw
    execute("INSERT INTO orphan_pallets (id, source_order_id, source_order_no, client_id, client_name, "
            " pallet_no, status, items, reason) VALUES ('op1','0123456789abcdef0123','OYCHE/Z/1/11/26','c9','OYCHE',"
            " 3,'created','[]'::jsonb,'usunięcie zamówienia')")
    w = mw.sprawdz("PAL|0123456789abcdef0123|3")
    assert w["result"] == "WAITING"
    assert "czeka na nowe zamówienie" in w["message"]
    assert "id" not in w  # jeszcze nie w mroźni — nie ma czego ustawiać na rzucie
    assert mw.sprawdz("PAL|ffffffffffffffffffff|9") == {"result": "INVALID"}
    # Stoi w mroźni → kiosk dostaje, czym jest, i może wskazać miejsce na rzucie.
    execute("INSERT INTO orphan_pallets (id, source_order_id, source_order_no, client_id, client_name, "
            " pallet_no, carton_no, status, items, reason) VALUES ('op2','0123456789abcdef0123','ISSA/Z/3/11/26','c9','ISSA',"
            " 1,616,'cold_storage','[]'::jsonb,'anulowanie zamówienia')")
    m = mw.sprawdz("PAL|0123456789abcdef0123|1")
    assert (m["result"], m["kind"], m["id"], m["cartonNo"], m["clientName"]) == ("WAITING", "waiting", "op2", "000616", "ISSA")
    assert m["location"] is None
