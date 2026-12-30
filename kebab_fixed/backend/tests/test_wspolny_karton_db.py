"""Wspólny karton (30.12.2026): jedno pudło, jeden numer, kilku klientów, osobne dokumenty.

Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import biuro_zamowienia_service as biuro
from app.services import loading_service as loading
from app.services import mroznia_lokalizacje_service as mroznia
from app.services import mroznia_wazenie_service as waga
from app.services import pallets_service, wspolny_karton_service as wspolny
from app.services import vehicle_loading_service as auta
from app.services.loading_service import finalize_loading
from app.services.palety_kursu_service import policz_palety_zwrotne_cx
from app.services.settings_service import save_pallet_types
from app.db import transaction
from tests.test_finalize_loading_db import _firma, _pojazd, _receptura

ALFA, BETA, GAMMA = "ALFA/Z/1/12/26", "BETA/Z/1/12/26", "GAMMA/Z/1/12/26"


def _zam(oid, nr, cid, nazwa, qty, kg=40):
    execute("INSERT INTO client_orders (id, order_no, client_id, client_name, order_date, delivery_date, created_at, status) "
            "VALUES (%s,%s,%s,%s,'2026-12-28','2026-12-30','2026-12-28 08:00:00+00','confirmed')", (oid, nr, cid, nazwa))
    execute("INSERT INTO client_order_lines (id, order_id, recipe_id, recipe_name, product_type_id, product_type_name, "
            " packaging_id, packaging_name, qty, kg_per_unit, total_kg) "
            "VALUES (%s,%s,'r1','KIRMIZI','pt1','KEBAB UDO','pk65','KARTON 65CM',%s,%s,%s)",
            (f"{oid}-l1", oid, qty, kg, qty * kg))


def _wyrob(gid, qty, nr, partia="291226 803"):
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, product_type_id, product_type_name, "
            " packaging_id, packaging_name, qty, kg_per_unit, total_kg, qty_available, qty_shipped, client_order_no, produced_date) "
            "VALUES (%s,%s,'r1','KIRMIZI','pt1','KEBAB UDO','pk65','KARTON 65CM',%s,40,%s,%s,0,%s,'2026-12-29')",
            (gid, partia, qty, qty * 40, qty, nr))


def _paleta(pid, oid, qty, status="created", carton=1308, nr=1):
    execute("INSERT INTO order_pallets (id, order_id, pallet_no, notes, status, carton_no, cold_storage_at) "
            "VALUES (%s,%s,%s,'',%s,%s,CASE WHEN %s='cold_storage' THEN now() END)", (pid, oid, nr, status, carton, status))
    execute("INSERT INTO order_pallet_items (id, pallet_id, order_line_id, qty) VALUES (%s,%s,%s,%s)",
            (f"{pid}-i", pid, f"{oid}-l1", qty))


@pytest.fixture
def baza(db):
    _firma(); _pojazd(); _pojazd("v2", "KR 2"); _receptura()
    for cid, n in (("ca", "ALFA"), ("cb", "BETA"), ("cg", "GAMMA")):
        execute("INSERT INTO clients (id, code, name, display_name) VALUES (%s,%s,%s,%s)", (cid, n, n, n))
    save_pallet_types([{"id": "euro", "name": "EURO", "tareMinKg": 20, "tareMaxKg": 25, "marginPct": 2,
                        "returnable": True, "assetType": "pallet_euro"}])


@pytest.fixture
def z_kartonu(baza):
    """Jak w zakładzie: karton 1308 z 20 szt. zapisany na jednego klienta, zważony, w mroźni na B2."""
    _zam("oa", ALFA, "ca", "ALFA", 20); _zam("ob", BETA, "cb", "BETA", 9)
    _wyrob("f1", 20, ALFA)
    _paleta("pa", "oa", 20)
    waga.zwaz_i_wstaw("PAL|oa|1", "euro", 823, "manual", "op")
    mroznia.save("order", "pa", "B2", 0, None)


def _dolacz():
    return wspolny.dolacz("pa", "ob", [{"line_id": "oa-l1", "qty": 9, "target_line_id": "ob-l1"}],
                          "z_kartonu", "zmniejsz", "biuro")


def _p(pid):
    return query_one("SELECT * FROM order_pallets WHERE id=%s", (pid,))


def _drugi():
    return query_one("SELECT * FROM order_pallets WHERE order_id='ob'")


def test_sztuki_z_gotowego_kartonu_numer_mroznia_i_wazenie_zostaja(z_kartonu):
    w = _dolacz()
    assert w["cartonNo"] == "001308"
    a, b = _p("pa"), _drugi()
    assert (a["carton_no"], b["carton_no"]) == (1308, 1308)
    assert a["wspolny_id"] and a["wspolny_id"] == b["wspolny_id"]
    assert (a["status"], b["status"]) == ("cold_storage", "cold_storage")
    assert query_one("SELECT qty FROM client_order_lines WHERE id='oa-l1'")["qty"] == 11
    assert {r["client_order_no"]: r["n"] for r in query_all(
        "SELECT client_order_no, SUM(qty)::int AS n FROM finished_goods GROUP BY 1")} == {ALFA: 11, BETA: 9}

    for kod in ("PAL|oa|1", f"PAL|ob|{b['pallet_no']}"):
        k = waga.sprawdz(kod)
        assert (k["qty"], k["netKg"], k["cartonNo"], k["clientName"]) == (20, 800, "001308", "ALFA + BETA")
        assert k["location"]["slot"] == "B2" and k["lastWeighing"]["grossKg"] == 823
        assert [(c["clientName"], c["orderNo"], c["qty"], c["kg"]) for c in k["wspolny"]] == \
            [("ALFA", ALFA, 11, 440), ("BETA", BETA, 9, 360)]

    plan = mroznia.plan()["cartons"]
    assert [(c["cartonNo"], c["clientName"], c["location"]["slot"], sum(l["qty"] for l in c["lines"])) for c in plan] == \
        [("001308", "ALFA + BETA", "B2", 20)]
    lista = pallets_service.pallets_in_cold_storage()
    assert [(r["client_name"], r["total_qty"], r["total_kg"], r["parts"]) for r in lista] == \
        [("ALFA + BETA", 20, 800, [{"qty": 20, "kg_per_unit": 40}])]


def test_caly_karton_to_nie_wspolny(z_kartonu):
    execute("UPDATE client_order_lines SET qty=20 WHERE id='ob-l1'")
    with pytest.raises(HTTPException) as e:
        wspolny.dolacz("pa", "ob", [{"line_id": "oa-l1", "qty": 20, "target_line_id": "ob-l1"}], "z_kartonu", "zmniejsz")
    assert "Przenieś sztuki" in e.value.detail
    assert _drugi() is None


def test_planowanie_dokladam_sztuki_i_jedno_wazenie(baza):
    _zam("oa", ALFA, "ca", "ALFA", 11); _zam("ob", BETA, "cb", "BETA", 9)
    _paleta("pa", "oa", 11)
    wspolny.dolacz("pa", "ob", [{"line_id": "ob-l1", "qty": 9}], "dokladam", operator="biuro")
    assert query_one("SELECT qty FROM client_order_lines WHERE id='oa-l1'")["qty"] == 11
    k = waga.sprawdz("PAL|oa|1")
    assert k["qty"] == 20 and k["scannerless"] and k["lines"] == [
        {"qty": 20, "kgPerUnit": 40, "recipeName": "KIRMIZI", "productTypeName": "KEBAB UDO",
         "packagingName": "KARTON 65CM", "source": "plan"}]
    w = waga.zwaz_i_wstaw(f"PAL|ob|{_drugi()['pallet_no']}", "euro", 823, "manual", "op")
    assert w["ok"] and w["netKg"] == 800 and w["clientName"] == "ALFA + BETA"
    assert {_p("pa")["status"], _drugi()["status"]} == {"cold_storage"}
    # Paleta zwrotna pod kartonem jest jedna.
    with transaction() as conn:
        assert policz_palety_zwrotne_cx(conn, ["pa", _drugi()["id"]]) == ({"pallet_euro": 1}, 0)


def test_dokladam_do_kartonu_w_mrozni_wyjezdza_i_waga_traci_waznosc(baza):
    _zam("oa", ALFA, "ca", "ALFA", 11); _zam("ob", BETA, "cb", "BETA", 9)
    _paleta("pa", "oa", 11)
    waga.zwaz_i_wstaw("PAL|oa|1", "euro", 463, "manual", "op")
    w = wspolny.dolacz("pa", "ob", [{"line_id": "ob-l1", "qty": 9}], "dokladam")
    assert w["withdrawnFromColdStorage"] is True
    assert _p("pa")["status"] == "created" and _p("pa")["cold_storage_at"] is None
    assert waga.ostatnie_wazenie("pa") is None


def test_nie_wiecej_niz_wolne_sztuki(baza):
    _zam("oa", ALFA, "ca", "ALFA", 11); _zam("ob", BETA, "cb", "BETA", 9)
    _paleta("pa", "oa", 11); _paleta("pb", "ob", 5, carton=1309)
    with pytest.raises(HTTPException) as e:
        wspolny.dolacz("pa", "ob", [{"line_id": "ob-l1", "qty": 9}], "dokladam")
    assert e.value.status_code == 409 and "4" in e.value.detail


def test_trzeci_klient_i_dolozenie_do_juz_dopisanego(baza):
    _zam("oa", ALFA, "ca", "ALFA", 11); _zam("ob", BETA, "cb", "BETA", 9); _zam("og", GAMMA, "cg", "GAMMA", 2)
    _paleta("pa", "oa", 11)
    wspolny.dolacz("pa", "ob", [{"line_id": "ob-l1", "qty": 5}], "dokladam")
    wspolny.dolacz("pa", "ob", [{"line_id": "ob-l1", "qty": 4}], "dokladam")
    wspolny.dolacz(_drugi()["id"], "og", [{"line_id": "og-l1", "qty": 2}], "dokladam")
    assert [(c["clientName"], c["qty"]) for c in waga.sprawdz("PAL|oa|1")["wspolny"]] == \
        [("ALFA", 11), ("BETA", 9), ("GAMMA", 2)]
    assert query_one("SELECT COUNT(*) AS n FROM order_pallets")["n"] == 3


def test_auto_bez_drugiego_klienta_odmawia_i_mowi_kogo_dodac(z_kartonu):
    _dolacz()
    auta.add_order("v1", "oa")
    with pytest.raises(HTTPException) as e:
        pallets_service.scan("PAL|oa|1", "loaded", vehicle_id="v1")
    assert e.value.detail["code"] == "ERROR"          # ten kod pokazuje treść także na starszym kiosku
    assert "BETA" in e.value.detail["message"] and BETA in e.value.detail["message"]
    assert {_p("pa")["status"], _drugi()["status"]} == {"cold_storage"}


def test_jeden_skan_jeden_kurs_osobne_dokumenty(z_kartonu):
    _dolacz()
    auta.add_order("v1", "oa"); auta.add_order("v1", "ob")
    b = _drugi()
    r = pallets_service.scan(f"PAL|ob|{b['pallet_no']}", "loaded", operator="op", vehicle_id="v1")
    assert r["result"] == "SUCCESS" and [c["clientName"] for c in r["wspolny"]] == ["ALFA", "BETA"]
    assert {(_p(p)["status"], _p(p)["loaded_vehicle_id"]) for p in ("pa", b["id"])} == {("loaded", "v1")}
    assert pallets_service.scan("PAL|oa|1", "loaded", vehicle_id="v1")["result"] == "ALREADY_SCANNED"

    stan = auta.vehicle_state("v1")
    assert (stan["totals"]["total_pallets"], stan["totals"]["loaded_pallets"], stan["totals"]["loaded_kg"]) == (1, 1, 800)
    assert [c["clientName"] for c in stan["orders"][0]["pallets"][0]["wspolny"]] == ["ALFA", "BETA"]
    zywo = biuro.zaladunek_na_zywo()[0]
    assert (zywo["unitsLoaded"], zywo["unitsToLoad"], zywo["kgLoaded"]) == (1, 1, 800)

    with pytest.raises(HTTPException) as e:           # nie da się zakończyć tylko dla jednego
        finalize_loading("v1", ["oa"])
    assert "BETA" in str(e.value.detail)
    wynik = finalize_loading("v1", ["oa", "ob"], operator="op", expected_ids=["pa", b["id"]])
    assert {o["order_no"] for o in wynik["orders"]} == {ALFA, BETA}
    assert {_p("pa")["status"], _drugi()["status"]} == {"shipped"}

    # Papiery: każdy klient dostaje swoje sztuki i swoją partię, nic z cudzych.
    kurs = query_one("SELECT id FROM loadings")["id"]
    loading.wystaw_z_kursu(kurs, [{"order_id": "oa", "cel_kg": 440, "hdi_fv": True},
                                  {"order_id": "ob", "cel_kg": 0, "hdi_fv": False}], {})
    wm = {r["source_id"]: r["lines"] for r in query_all(
        "SELECT source_id, lines FROM wz_documents WHERE split_scope='calosc' OR split_scope IS NULL")}
    assert {o: sum(l["qty"] for l in linie) for o, linie in wm.items()} == {"oa": 11, "ob": 9}
    hdi = query_all("SELECT order_id, (totals->>'kg')::float AS kg FROM hdi_documents WHERE COALESCE(status,'')<>'anulowany'")
    assert {(h["order_id"], h["kg"]) for h in hdi} == {("oa", 440.0), ("ob", 360.0)}
    assert query_one("SELECT SUM(qty_available)::int AS n FROM finished_goods")["n"] == 0


def test_cofniecie_skanu_zdejmuje_caly_karton(z_kartonu):
    _dolacz(); auta.add_order("v1", "oa"); auta.add_order("v1", "ob")
    pallets_service.scan("PAL|oa|1", "loaded", vehicle_id="v1")
    pallets_service.scan("PAL|oa|1", "undo", vehicle_id="v1")
    assert {(_p(p)["status"], _p(p)["loaded_vehicle_id"]) for p in ("pa", _drugi()["id"])} == {("cold_storage", None)}


def test_wyjazd_z_mrozni_calego_kartonu(z_kartonu):
    _dolacz()
    assert waga.wyjedz_z_mrozni("PAL|oa|1", "op")["result"] == "SUCCESS"
    assert {_p("pa")["status"], _drugi()["status"]} == {"created"}
    assert mroznia.plan()["cartons"] == []


def test_miejsce_w_mrozni_wskazane_kartka_drugiego_klienta(z_kartonu):
    _dolacz()
    b = _drugi()
    rev = waga.sprawdz(f"PAL|ob|{b['pallet_no']}")["location"]["revision"]
    mroznia.save("order", b["id"], "C3", 0, rev)
    assert [r["slot"] for r in query_all("SELECT slot FROM cold_storage_positions")] == ["C3"]
    assert waga.sprawdz("PAL|oa|1")["location"]["slot"] == "C3"


def test_wyjazd_z_biura_zabiera_oba_zamowienia(z_kartonu):
    _dolacz()
    wynik = biuro.wyjazd_z_biura("oa", "v1", ["pa"], "biuro")
    assert {o["order_no"] for o in wynik["orders"]} == {ALFA, BETA}
    assert {_p("pa")["status"], _drugi()["status"]} == {"shipped"}


def test_rozdzielenie_pierwszy_trzyma_numer(z_kartonu):
    _dolacz()
    w = wspolny.rozdziel(_drugi()["id"], "biuro")
    a, b = _p("pa"), _drugi()
    assert a["carton_no"] == 1308 and b["carton_no"] not in (1308, None)
    assert (a["wspolny_id"], b["wspolny_id"]) == (None, None)
    assert (a["status"], b["status"]) == ("created", "created")
    assert waga.ostatnie_wazenie("pa") is None and waga.ostatnie_wazenie(b["id"]) is None
    assert w["cartonNo"] == "001308" and [n["orderNo"] for n in w["nowe"]] == [BETA]
    assert waga.sprawdz("PAL|oa|1")["wspolny"] == []


@pytest.mark.parametrize("co", ["przenies", "palety", "ujmij", "anuluj", "magazyn"])
def test_reszta_dzialan_wymaga_rozdzielenia(z_kartonu, co):
    from app.services import orders_service, ujecie_kartonu_service as ujecie
    from app.services.dostawy_service import odloz_na_magazyn
    from app.services.order_pallet_move_service import przenies_palety
    _dolacz(); _zam("og", GAMMA, "cg", "GAMMA", 5)
    with pytest.raises(HTTPException) as e:
        if co == "przenies":
            biuro.przenies_sztuki("pa", "og", [{"line_id": "oa-l1", "qty": 1, "target_line_id": "og-l1"}], "zmniejsz")
        elif co == "palety":
            przenies_palety("oa", ["pa"], new_delivery_date="2027-01-05")
        elif co == "ujmij":
            ujecie.ujmij("pa", "og", [{"line_id": "oa-l1", "qty": 1}], "dorob")
        elif co == "anuluj":
            orders_service.update_order_status("oa", "cancelled")
        else:
            odloz_na_magazyn("oa", ["pa"], "zmniejsz")
    assert "Rozdziel karton" in str(e.value.detail)
    assert _p("pa")["wspolny_id"]


def test_lista_palet_biura_pokazuje_sklad_i_nowa_kartke(z_kartonu):
    execute("INSERT INTO print_log (id, rodzaj, pallet_ids, at) VALUES ('d1','kartki-palet',ARRAY['pa'], now() - interval '1 hour')")
    assert pallets_service.list_pallets("oa")[0]["nowa_kartka"] is False
    _dolacz()
    p = pallets_service.list_pallets("oa")[0]
    assert [(c["clientName"], c["qty"], c["lines"][0]["qty"], c["lines"][0]["kgPerUnit"]) for c in p["wspolny"]] == \
        [("ALFA", 11, 11, 40), ("BETA", 9, 9, 40)]
    assert p["nowa_kartka"] is True and p["wazenie"]["net_kg"] == 800


def test_karton_ze_skanowanymi_sztukami_sztuki_ida_za_klientem(z_kartonu):
    for i in range(20):
        execute("INSERT INTO finished_units (id, qr_code, order_id, client_name, product_type_id, recipe_id, weight_kg, "
                " batch_no, status, pallet_id, source_finished_goods_id) "
                "VALUES (%s,%s,'oa','ALFA','pt1','r1',40,'803','packed','pa','f1')", (f"u{i}", f"UNIT|u{i}"))
    _dolacz()
    assert {r["client_name"]: r["n"] for r in query_all(
        "SELECT client_name, COUNT(*)::int AS n FROM finished_units GROUP BY 1")} == {"ALFA": 11, "BETA": 9}
    k = waga.sprawdz("PAL|oa|1")
    assert k["full"] and k["qty"] == 20 and k["batches"] == [{"batchNo": "291226 803", "qty": 20}]


def test_pakowanie_mowi_z_kim_wspolny_i_liczy_karton_raz(baza):
    from app.services import magazyn_pakowanie_service as pak
    _zam("oa", ALFA, "ca", "ALFA", 11); _zam("ob", BETA, "cb", "BETA", 9)
    _paleta("pa", "oa", 11)
    wspolny.dolacz("pa", "ob", [{"line_id": "ob-l1", "qty": 9}], "dokladam")
    assert {k["clientName"]: k["wspolnyZ"] for k in pak.otwarte_kontenery()} == {"ALFA": "BETA", "BETA": "ALFA"}


def test_zmiana_rozpisu_jednego_klienta_wymaga_nowej_wspolnej_kartki(baza):
    from app.models.orders import PalletDto
    _zam("oa", ALFA, "ca", "ALFA", 11); _zam("ob", BETA, "cb", "BETA", 9)
    _paleta("pa", "oa", 11)
    wspolny.dolacz("pa", "ob", [{"line_id": "ob-l1", "qty": 9}], "dokladam")
    przed = _p("pa")["wspolny_at"]
    b = _drugi()
    pallets_service.save_pallets("ob", [PalletDto(id=b["id"], pallet_no=b["pallet_no"], notes="",
                                                  items=[{"order_line_id": "ob-l1", "qty": 7}])])
    assert _p("pa")["wspolny_at"] > przed
    assert [c["qty"] for c in waga.sprawdz("PAL|oa|1")["wspolny"]] == [11, 7]


def test_przez_trasy_biura(baza):
    from app.routes import biuro as trasy
    from types import SimpleNamespace
    req = SimpleNamespace(state=SimpleNamespace(subject={"name": "Biuro Test"}))
    _zam("oa", ALFA, "ca", "ALFA", 11); _zam("ob", BETA, "cb", "BETA", 9)
    _paleta("pa", "oa", 11)
    w = trasy.wspolny_dolacz("pa", trasy.WspolnyKarton(target_order_id="ob", sposob="dokladam",
                                                       items=[{"line_id": "ob-l1", "qty": 9}]), req)
    assert [c["qty"] for c in w["wspolny"]] == [11, 9]
    r = trasy.wspolny_rozdziel("pa", req)
    assert r["cartonNo"] == "001308" and r["nowe"][0]["cartonNo"] != "001308"
