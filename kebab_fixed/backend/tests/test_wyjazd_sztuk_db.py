"""Wyjazd pojedynczych sztuk i „Powiadom magazyn” (31.12.2026). Dane fikcyjne.

Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import orders_service, towary_service, wyjazd_sztuk_service as w
from app.services import wezwanie_zaladunku_service as wezwanie
from app.services.planowanie_service import potrzeby  # noqa: F401 (import = brak cyklu)
from app.services.wz_service import get_wz
from tests.test_finalize_loading_db import _firma, _pojazd, _receptura

X = "ALFA/Z/1/12/26"


def _wyrob(gid, qty, kg=50, partia="281226 802", nr="", cid="ca", klient="ALFA DONER", pk=""):
    execute("INSERT INTO finished_goods (id, batch_no, recipe_id, recipe_name, product_type_id, product_type_name, packaging_id, "
            " client_id, client_name, qty, kg_per_unit, total_kg, qty_available, qty_shipped, client_order_no, produced_date) "
            "VALUES (%s,%s,'r1','WROCŁAW','pt1','KEBAB UDO 100%%',%s,%s,%s,%s,%s,%s,%s,0,%s,'2026-12-28')",
            (gid, partia, pk, cid, klient, qty, kg, qty * kg, qty, nr))


def _zam(oid, nr, cid, klient, qty, kg=50):
    execute("INSERT INTO client_orders (id, order_no, client_id, client_name, order_date, created_at, status) "
            "VALUES (%s,%s,%s,%s,'2026-12-20','2026-12-20 08:00:00+00','confirmed')", (oid, nr, cid, klient))
    execute("INSERT INTO client_order_lines (id, order_id, recipe_id, recipe_name, product_type_id, qty, kg_per_unit, total_kg) "
            "VALUES (%s,%s,'r1','WROCŁAW','pt1',%s,%s,%s)", (f"{oid}-l", oid, qty, kg, qty * kg))


def _karton(pid, oid, qty, status="packed", nr=1432):
    execute("INSERT INTO order_pallets (id, order_id, pallet_no, notes, status, carton_no) VALUES (%s,%s,1,'',%s,%s)", (pid, oid, status, nr))
    execute("INSERT INTO order_pallet_items (id, pallet_id, order_line_id, qty) VALUES (%s,%s,%s,%s)", (f"{pid}-i", pid, f"{oid}-l", qty))


@pytest.fixture
def baza(db):
    _firma(); _pojazd(); _receptura(nazwa="WROCŁAW")
    execute("INSERT INTO client_groups (id, name) VALUES ('g1','ALFA') ON CONFLICT DO NOTHING")
    for cid, n, g in (("ca", "ALFA DONER", "g1"), ("cp", "ALFA DONER POŁUDNIE", "g1"), ("cb", "BETA BAR", None)):
        execute("INSERT INTO clients (id, code, name, display_name, group_id, nip, country) VALUES (%s,%s,%s,%s,%s,'1234563218','PL')", (cid, cid, n, n, g))


def _dto(poz=((2, 50),), towary=(), **kw):
    return {"client_id": "ca", "data": "2027-01-04", "plate": "kr 1test", "uwagi": "o 6:00", "faktura": "pozniej",
            "pozycje": [{"product_type_id": "pt1", "recipe_id": "r1", "kg_per_unit": kg, "qty": q} for q, kg in poz],
            "towary": [{"towar_id": t, "ilosc": i} for t, i in towary], **kw}


def _wyslany(**kw):
    return w.wyslij(w.zapisz(_dto(**kw), "biuro")["id"])


def _wez(x, nr=0, ile=None, goods=None, pallet=None):
    p = x["pozycje"][nr]
    z = next(o for o in w.szczegoly(x["id"])["pozycje"][nr]["zrodla"]
             if (goods is None or o["goods_id"] == goods) and o["pallet_id"] == pallet)
    return w.wybierz(x["id"], p["id"], z["goods_id"], pallet, ile or p["qty"])


def _odmowa(f, kod=409):
    with pytest.raises(HTTPException) as e:
        f()
    assert e.value.status_code == kod
    return e.value.detail


def _stan(gid):
    return query_one("SELECT qty_available AS n FROM finished_goods WHERE id=%s", (gid,))["n"]


def test_zapowiedz_nie_jest_zamowieniem_i_nie_rusza_stanu(baza):
    _wyrob("f1", 7)
    x = _wyslany()
    assert x["status"] == "wyslany" and x["plate"] == "KR 1TEST"
    assert x["pozycje"][0]["na_stanie"] == 7
    assert query_all("SELECT 1 FROM client_orders") == [] and _stan("f1") == 7
    assert [h["id"] for h in w.na_hale()] == [x["id"]]


def test_brak_na_stanie_widac_przy_wpisywaniu(baza):
    _wyrob("f1", 1); _wyrob("f2", 5, cid="cb", klient="BETA BAR")
    s = w.sprawdz_stan("ca", _dto()["pozycje"])
    assert s == [{"na_stanie": 1, "u_innych": 5}]


def test_zaladowany_wystawia_wm_i_hdi_i_zdejmuje_stan(baza):
    _wyrob("f1", 7)
    jogurt = towary_service.zapisz({"nazwa": "Jogurt", "jednostka": "szt"})["id"]
    bulki = towary_service.zapisz({"nazwa": "Bułki", "jednostka": "szt", "wlasciciel": "ca", "cena_pln": 5})
    assert bulki["wlasciciel"] == "g1" and bulki["cena_pln"] is None       # stan jest wspólny dla grupy i bez ceny
    towary_service.przyjmij(bulki["id"], {"ilosc": 480}, "biuro")
    x = _wyslany(towary=((jogurt, 3), (bulki["id"], 120)))
    _wez(x)
    for t in x["towary"]:
        w.ustaw_towar(x["id"], t["id"], True)
    r = w.zaladuj(x["id"], False, "Jan")
    assert r["status"] == "zaladowany" and r["dokumenty"]["wm"].startswith("WM/") and r["dokumenty"]["hdi"]
    assert query_one("SELECT SUM(qty_available) AS n FROM finished_goods")["n"] == 5
    o = query_one("SELECT * FROM client_orders")
    assert (o["rodzaj"], o["status"], o["client_id"]) == ("sztuki", "done", "ca")
    wm = get_wz(query_one("SELECT id FROM wz_documents")["id"])
    assert [(l["name"], l["qty"], l.get("wlasnosc_klienta", False)) for l in wm["lines"][1:]] == [("Jogurt", 3, False), ("Bułki", 120, True)]
    assert all(l.get("price") is None for l in wm["lines"][1:])
    assert wm["lines"][0]["batch_no"] == "281226 802" and wm["vehicle_plate"] == "KR 1TEST"
    assert towary_service.jeden(bulki["id"])["stan"] == 360
    assert [t["nazwa"] for t in towary_service.wysylki(o["id"], r["loading_id"], True)] == ["Jogurt"]
    assert query_all("SELECT 1 FROM cmr_documents") == [] and query_all("SELECT 1 FROM rozl_dokumenty") == []
    assert w.na_hale() == []


def test_drugie_klikniecie_to_ten_sam_wyjazd(baza):
    _wyrob("f1", 7)
    x = _wyslany(); _wez(x)
    a, b = w.zaladuj(x["id"], False, "Jan"), w.zaladuj(x["id"], False, "Jan")
    assert a["loading_id"] == b["loading_id"] and len(query_all("SELECT 1 FROM wz_documents")) == 1
    assert query_one("SELECT SUM(qty_available) AS n FROM finished_goods")["n"] == 5


def test_niepelny_wymaga_potwierdzenia_i_dokumenty_maja_to_co_pojechalo(baza):
    _wyrob("f1", 1)
    x = _wyslany(); _wez(x, ile=1)
    assert "brakuje" in _odmowa(lambda: w.zaladuj(x["id"], False, "Jan")).lower()
    r = w.zaladuj(x["id"], True, "Jan")
    assert query_one("SELECT total_units AS n FROM client_orders WHERE id=%s", (r["order_id"],))["n"] == 1


def test_partie_poda_biuro_dokumenty_czekaja(baza):
    _wyrob("f1", 7)
    x = _wyslany(); poz = x["pozycje"][0]["id"]
    w.bez_partii(x["id"], poz, 2)
    r = w.zaladuj(x["id"], False, "Jan")
    assert r["czeka_na_partie"] and r["dokumenty"] is None and query_all("SELECT 1 FROM client_orders") == []
    _odmowa(lambda: w.dokoncz(x["id"], "biuro"))
    _wez(x)
    r = w.dokoncz(x["id"], "biuro")
    assert not r["czeka_na_partie"] and r["dokumenty"]["wm"] and query_one("SELECT SUM(qty_available) AS n FROM finished_goods")["n"] == 5


def test_nie_da_sie_wziac_wiecej_niz_wolne_ani_zajetych_przez_drugi_wyjazd(baza):
    _wyrob("f1", 3)
    a, b = _wyslany(), _wyslany()
    _wez(a)
    assert w.szczegoly(b["id"])["pozycje"][0]["zrodla"][0]["szt"] == 1
    _odmowa(lambda: _wez(b, ile=2))
    _odmowa(lambda: _wez(a, ile=3))                # ponad zamówienie


def _wazenie(pid):
    execute("INSERT INTO cold_storage_weighings (id, container_kind, container_id, gross_kg, net_kg, diff_kg, ok, weigh_mode, lines, batches, pallet_type_id, "
            "pallet_type_name, tare_min_kg, tare_max_kg, margin_pct) VALUES (%s,'order',%s,320,300,0,true,'auto','[]','[]','e','EURO',20,20,1)", (f"w-{pid}", pid))


def test_karton_po_zabraniu_sztuk_idzie_do_poprawy(baza):
    """Właściciel 31.12.2026: karton do ponownego zważenia albo dołożenia sztuk, także gdy to karton tego klienta."""
    from app.services import ujecie_kartonu_service as ujecie
    _zam("o1", X, "cp", "ALFA DONER POŁUDNIE", 6); _wyrob("f1", 6, nr=X, cid="cp", klient="ALFA DONER POŁUDNIE"); _karton("p1", "o1", 6)
    _wazenie("p1")
    x = _wyslany()
    assert [(z["pallet_id"], z["karton"], z["szt"]) for z in w.szczegoly(x["id"])["pozycje"][0]["zrodla"]] == [("p1", "001432", 6)]
    _wez(x, pallet="p1")
    w.zaladuj(x["id"], False, "Jan")
    assert query_one("SELECT invalid_at FROM cold_storage_weighings")["invalid_at"]
    [u] = ujecie.otwarte(["p1"])["p1"]
    assert (u["tryb"], u["qty"], u["cartonNo"]) == ("dorob", 2, "001432")
    o = orders_service.get_order("o1")
    assert (o["lines"][0]["qty"], o["lines"][0]["qty_done"]) == (6, 4)
    # „Nie dokładamy”: karton i zamówienie maleją, numer zostaje, karton dalej czeka na wagę.
    ujecie.zmniejsz_przy_zaladunku("PAL|o1|1", "Jan")
    assert query_one("SELECT qty FROM order_pallet_items WHERE pallet_id='p1'")["qty"] == 4
    assert query_one("SELECT carton_no FROM order_pallets WHERE id='p1'")["carton_no"] == 1432
    o = orders_service.get_order("o1")
    assert (o["lines"][0]["qty"], o["lines"][0]["qty_done"]) == (4, 4)
    assert ujecie.otwarte(["p1"])["p1"][0]["tryb"] == "mniejszy"


def test_oprozniony_karton_klienta_znika(baza):
    _zam("o1", X, "ca", "ALFA DONER", 2); _wyrob("f1", 2, nr=X); _karton("p1", "o1", 2)
    x = _wyslany(); _wez(x, pallet="p1"); w.zaladuj(x["id"], False, "Jan")
    assert query_all("SELECT 1 FROM order_pallets") == []


def test_skan_sztuki_z_kartonu_pyta_z_ktorego_i_karton_do_poprawy(baza):
    from app.services import ujecie_kartonu_service as ujecie
    _zam("o1", X, "ca", "ALFA DONER", 6); _wyrob("f1", 6, nr=X); _karton("p1", "o1", 3)
    x = _wyslany()
    for i in (1, 2):
        _sztuka(f"{10 + i:020x}", "f1")
    kod = f"U|{11:020x}"
    r = w.skanuj(x["id"], kod)
    assert r["result"] == "KTORY_KARTON" and [(m["karton"], m["szt"]) for m in r["miejsca"]] == [("", 3), ("001432", 3)]
    for i in (1, 2):
        r = w.skanuj(x["id"], f"U|{10 + i:020x}", "p1")
    assert r["result"] == "OK" and {c["karton"] for c in r["wyjazd"]["pozycje"][0]["wybrane"]} == {"001432"}
    w.zaladuj(x["id"], False, "Jan")
    [u] = ujecie.otwarte(["p1"])["p1"]
    assert (u["tryb"], u["qty"]) == ("dorob", 2)


def test_jeden_mozliwy_karton_bez_pytania(baza):
    _zam("o1", X, "ca", "ALFA DONER", 3); _wyrob("f1", 3, nr=X); _karton("p1", "o1", 3); _sztuka(f"{11:020x}", "f1")
    r = w.skanuj(_wyslany()["id"], f"U|{11:020x}")
    assert r["result"] == "OK" and r["wyjazd"]["pozycje"][0]["wybrane"][0]["karton"] == "001432"


def test_cudzy_karton_dopiero_po_zgodzie_i_trzeba_dorobic(baza):
    _zam("o1", "BETA/Z/1/12/26", "cb", "BETA BAR", 6); _wyrob("f1", 6, nr="BETA/Z/1/12/26", cid="cb", klient="BETA BAR"); _karton("p1", "o1", 6)
    x = _wyslany()
    assert w.szczegoly(x["id"])["pozycje"][0]["zrodla"] == []
    _odmowa(lambda: w.wybierz(x["id"], x["pozycje"][0]["id"], "f1", "p1", 2))
    w.zgoda_na_cudze(x["id"], True)
    assert w.szczegoly(x["id"])["pozycje"][0]["zrodla"][0]["obcy"] == "BETA BAR"
    _wez(x, pallet="p1"); w.zaladuj(x["id"], False, "Jan")
    o = orders_service.get_order("o1")
    assert (o["lines"][0]["qty"], o["lines"][0]["qty_done"]) == (6, 4)     # BETA nadal ma dostać 6, 2 do dorobienia


def test_karton_na_aucie_nie_jest_do_wziecia(baza):
    _zam("o1", X, "ca", "ALFA DONER", 6); _wyrob("f1", 6, nr=X); _karton("p1", "o1", 6, status="loaded")
    assert w.szczegoly(_wyslany()["id"])["pozycje"][0]["zrodla"] == []


def _sztuka(uid, gid, status="produced", kg=50, pallet=None):
    execute("INSERT INTO finished_units (id, qr_code, batch_no, recipe_id, product_type_id, weight_kg, status, source_finished_goods_id, pallet_id, client_name) "
            "VALUES (%s,%s,'281226 802','r1','pt1',%s,%s,%s,%s,'ALFA DONER')", (uid, uid, kg, status, gid, pallet))


def test_skan_pilnuje_rodzaju_ilosci_i_powtorek(baza):
    _wyrob("f1", 3); _wyrob("f2", 3, kg=80)
    for i in range(1, 4):
        _sztuka(f"{10 + i:020x}", "f1")
    _sztuka("00000000000000000014", "f2", kg=80)
    x = _wyslany()
    skan = lambda u: w.skanuj(x["id"], f"U|{u}")["result"]
    assert [skan("0000000000000000000b"), skan("0000000000000000000b"), skan("00000000000000000014"), skan("00000000000000000063"), skan("0000000000000000000c"), skan("0000000000000000000d")] == \
        ["OK", "JUZ_JEST", "INNY_WYROB", "NIEZNANA", "OK", "NADMIAR"]
    r = w.zaladuj(x["id"], False, "Jan")
    assert {u["status"] for u in query_all("SELECT status FROM finished_units WHERE id IN ('0000000000000000000b','0000000000000000000c')")} == {"shipped"}
    assert query_one("SELECT status FROM finished_units WHERE id='0000000000000000000d'")["status"] == "produced"
    assert r["dokumenty"]["wm"] and query_one("SELECT SUM(qty_available) AS n FROM finished_goods WHERE kg_per_unit=50")["n"] == 1


def test_zagraniczny_czeka_na_okno_papierow(baza):
    execute("UPDATE clients SET country='DE', nip='DE123456789' WHERE id='ca'")
    _wyrob("f1", 7)
    x = _wyslany(); _wez(x)
    r = w.zaladuj(x["id"], False, "Jan")
    assert r["dokumenty"] is None and "CMR" in r["powod"]
    assert query_one("SELECT wz_status FROM loading_orders")["wz_status"] == "do_wystawienia"


def test_powtorz_ostatni_anulowanie_i_zmiana(baza):
    _wyrob("f1", 7)
    assert w.ostatni("ca") is None
    x = _wyslany(poz=((2, 50), (1, 80)))
    assert [(p["qty"], p["kg_per_unit"]) for p in w.ostatni("cp")["pozycje"]] == [(2, 50), (1, 80)]
    _wez(x)
    w.anuluj(x["id"])
    assert w.na_hale() == []
    _odmowa(lambda: w.zaladuj(x["id"], True, "Jan"))


def test_biuro_zmienia_ilosc_magazyn_dostaje_nowy_dzwonek(baza):
    _wyrob("f1", 7)
    x = _wyslany(poz=((2, 50), (1, 80))); _wez(x)
    y = w.zapisz(_dto(poz=((4, 50), (1, 80))), "Biuro", x["id"])
    assert (y["status"], y["pozycje"][0]["gotowe"], y["pozycje"][0]["qty"]) == ("wyslany", 2, 4)     # przygotowane zostaje
    assert y["dzwonek"] != x["dzwonek"] and y["zmiany"][0]["opis"] == "WROCŁAW 50 kg: 2 → 4 szt."
    z = w.zapisz(_dto(poz=((4, 50), (1, 80))), "Biuro", x["id"])
    assert z["dzwonek"] == y["dzwonek"]                              # bez zmian nie dzwoni
    z = w.zapisz(_dto(poz=((1, 50),)), "Biuro", x["id"])
    assert z["pozycje"][0]["gotowe"] == 0 and z["zmiany"][0]["opis"] == "WROCŁAW 50 kg: 4 → 1 szt.; bez WROCŁAW 80 kg"


def test_magazyn_zmienia_ilosc_z_powodem_i_biuro_to_widzi(baza):
    _wyrob("f1", 7)
    jogurt = towary_service.zapisz({"nazwa": "Jogurt", "jednostka": "szt"})["id"]
    x = _wyslany(poz=((4, 50), (1, 80)), towary=((jogurt, 3),))
    _odmowa(lambda: w.zmien_ilosc(x["id"], x["pozycje"][0]["id"], 3, "", "Jan"), 400)
    w.zmien_ilosc(x["id"], x["pozycje"][0]["id"], 3, "nie mogę znaleźć", "Jan")
    w.zmien_ilosc(x["id"], x["pozycje"][1]["id"], 0, "nie mogę znaleźć", "Jan")
    y = w.zmien_ilosc(x["id"], x["towary"][0]["id"], 0, "klient zmienił", "Jan")
    assert y["dzwonek"] == x["dzwonek"]                              # własna zmiana nie dzwoni na hali
    assert [(z["skad"], z["kto"], z["opis"]) for z in y["zmiany"]][-1] == ("magazyn", "Jan", "WROCŁAW 50 kg: 4 → 3 szt. (nie mogę znaleźć)")
    _wez(y)
    assert w.zaladuj(x["id"], False, "Jan")["dokumenty"]["wm"]       # po zmianie wyjazd jest pełny
    assert query_one("SELECT total_units AS n FROM client_orders")["n"] == 3


def test_niepelny_wyjazd_bez_partii_da_sie_dokonczyc_w_biurze(baza):
    _wyrob("f1", 7)
    x = _wyslany(poz=((4, 50),)); poz = x["pozycje"][0]
    w.wybierz(x["id"], poz["id"], "f1", None, 1); w.bez_partii(x["id"], poz["id"], 2)
    y = w.zaladuj(x["id"], True, "Jan")
    assert y["czeka_na_partie"] and y["pozycje"][0]["qty"] == 3 and y["zmiany"][0]["opis"] == "pojechało bez: 1 szt. 50 kg"
    _odmowa(lambda: w.wybierz(x["id"], poz["id"], "f1", None, 4), 409)
    w.wybierz(x["id"], poz["id"], "f1", None, 3)
    assert w.dokoncz(x["id"], "Biuro")["dokumenty"]["wm"] and _stan("f1") == 4


def test_zle_dane(baza):
    for zle in (_dto(poz=()), _dto(poz=((2, 50), (1, 50))), _dto(poz=((0, 50),)), {**_dto(), "client_id": "nie"}):
        _odmowa(lambda: w.zapisz(zle, "biuro"), 400)
    beta = towary_service.zapisz({"nazwa": "Bułki BETA", "jednostka": "szt", "wlasciciel": "cb"})["id"]
    assert "BETA" in _odmowa(lambda: w.zapisz(_dto(towary=((beta, 1),)), "biuro"), 400)


def test_powiadom_magazyn_kolejnosc_i_odbior(baza):
    for i, n in enumerate(("GAMMA", "BETA BAR", "ALFA DONER"), 1):
        _zam(f"o{i}", f"N{i}/Z/1/12/26", "cb", n, 4)
    wezwanie.powiadom("v1", ["o3", "o1", "o2"], "brama 2", "Biuro")
    [a] = wezwanie.oczekujace()
    assert [z["klient"] for z in a["zamowienia"]] == ["ALFA DONER", "GAMMA", "BETA BAR"] and a["uwagi"] == "brama 2"
    wezwanie.powiadom("v1", ["o1", "o3"], "", "Biuro")              # nowa kolejność i jedno zamówienie mniej
    assert [z["klient"] for z in wezwanie.oczekujace()[0]["zamowienia"]] == ["GAMMA", "ALFA DONER"]
    wezwanie.odbierz("v1", "Jan")
    assert wezwanie.oczekujace() == [] and wezwanie.dla_aut()["v1"]["odebral"] == "Jan"
    _odmowa(lambda: wezwanie.powiadom("v1", [], "", "Biuro"), 400)
