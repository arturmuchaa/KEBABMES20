"""Poprawka wyjazdu sztuk PO załadunku (właściciel 2.01.2027): inna partia, inna ilość, inne towary.
Te same numery WM i HDI, stan magazynu jak po prawdziwym wyjeździe. Dane fikcyjne.
"""
import json

import pytest

from app.db import execute, query_all, query_one
from app.services import faktury_zbiorcze_service as zbiorcze, poprawka_wyjazdu_service as p, towary_service, wyjazd_sztuk_service as w
from tests.test_wyjazd_sztuk_db import _karton, _odmowa, _wez, _wyrob, _wyslany, _zam, baza  # noqa: F401

A, B = "281226 802", "311226 809"


def _j(v):
    return json.loads(v) if isinstance(v, str) else v


@pytest.fixture
def wyjazd(baza):  # noqa: F811
    _wyrob("f1", 10, partia=A); _wyrob("f2", 8, partia=B)
    execute("UPDATE finished_goods SET produced_date='2026-12-31' WHERE id='f2'")
    bulki = towary_service.zapisz({"nazwa": "Bułki", "jednostka": "opak.", "wlasciciel": "ca"})["id"]
    x = _wyslany(towary=((bulki, 5),)); _wez(x, goods="f1")
    w.ustaw_towar(x["id"], x["towary"][0]["id"], True)
    return {**w.zaladuj(x["id"], False, "Jan"), "bulki": bulki}


def _partie(x, *wybor, towary=None):
    """`wybor`: (goods_id, sztuki) dla pierwszej pozycji; `towary` None = bez zmian."""
    return {"pozycje": [{"id": x["pozycje"][0]["id"], "partie": [{"goods_id": g, "pallet_id": None, "qty": n} for g, n in wybor]}],
            "towary": [{"towar_id": t["towar_id"], "ilosc": t["ilosc"]} for t in x["towary"]] if towary is None else
                      [{"towar_id": t, "ilosc": i} for t, i in towary]}


def _wolne():
    return {r["batch_no"]: int(r["n"]) for r in query_all("SELECT batch_no, SUM(qty_available) AS n FROM finished_goods GROUP BY 1")}


def _wydane():
    return {r["batch_no"]: int(r["n"]) for r in query_all("SELECT batch_no, SUM(qty_shipped) AS n FROM finished_goods GROUP BY 1 HAVING SUM(qty_shipped)>0")}


def _wm():
    return _j(query_one("SELECT lines FROM wz_documents WHERE doc_series='WM' AND COALESCE(status,'')<>'anulowany'")["lines"])


def _hdi():
    return query_one("SELECT * FROM hdi_documents WHERE COALESCE(status,'')<>'anulowany'")


def test_inna_partia_i_ilosc_bulek_te_same_numery(wyjazd):
    przed = wyjazd["dokumenty"]
    r = p.popraw(wyjazd["id"], _partie(wyjazd, ("f2", 2), towary=((wyjazd["bulki"], 6),)), "Biuro")
    assert r["dokumenty"] == przed
    assert _wolne() == {A: 10, B: 6} and _wydane() == {B: 2}
    assert [(l["batch_no"], l["qty"]) for l in _wm()] == [(B, 2), (None, 6)]
    assert B in json.dumps(_j(_hdi()["items"])) and A not in json.dumps(_j(_hdi()["items"]))
    assert towary_service.jeden(wyjazd["bulki"])["stan"] == -6
    wm = query_one("SELECT loading_status, loading_diff FROM wz_documents WHERE doc_series='WM'")
    assert wm["loading_status"] == "potwierdzony" and A not in json.dumps(_j(wm["loading_diff"]))
    kurs = query_one("SELECT pozycje, document_snapshot FROM loading_orders")
    assert A not in json.dumps([_j(kurs["pozycje"]), _j(kurs["document_snapshot"])])
    assert [(c["partia"], c["qty"]) for c in r["pozycje"][0]["wybrane"]] == [(B, 2)]
    assert "809" in r["zmiany"][0]["opis"] and "5 → 6" in r["zmiany"][0]["opis"] and r["zmiany"][0]["skad"] == "biuro"


def test_mniej_i_wiecej_sztuk_zmienia_zamowienie_i_hdi(wyjazd):
    p.popraw(wyjazd["id"], _partie(wyjazd, ("f1", 3), ("f2", 1)), "Biuro")
    assert _wolne() == {A: 7, B: 7} and _wydane() == {A: 3, B: 1}
    o = query_one("SELECT total_units, total_kg::float AS kg FROM client_orders")
    assert (o["total_units"], o["kg"]) == (4, 200) and query_one("SELECT SUM(qty) AS n FROM client_order_lines")["n"] == 4
    assert _j(_hdi()["totals"])["qty"] == 4
    r = p.popraw(wyjazd["id"], _partie(wyjazd, ("f1", 1)), "Biuro")
    assert _wolne() == {A: 9, B: 8} and _wydane() == {A: 1} and r["szt"] == 1
    assert sum(l["qty"] for l in _wm() if l["batch_no"]) == 1
    # Każdy ruch ma swoje odbicie: suma ruchów to tyle, ile naprawdę wyjechało.
    assert float(query_one("SELECT SUM(qty) AS n FROM stock_movements WHERE product_type='finished_goods'")["n"]) == -50


def test_cala_partia_zabrana_w_calosci_wraca_na_stan(baza):  # noqa: F811
    _wyrob("f1", 2, partia=A); _wyrob("f2", 8, partia=B)
    x = _wyslany(); _wez(x, goods="f1")
    r = w.zaladuj(x["id"], False, "Jan")
    p.popraw(x["id"], _partie(r, ("f2", 2)), "Biuro")
    assert _wolne() == {A: 2, B: 6} and _wydane() == {B: 2}
    assert query_one("SELECT client_order_no AS n FROM finished_goods WHERE id='f1'")["n"] in (None, "")


def test_okno_pokazuje_co_pojechalo_i_co_mozna_wziac(wyjazd):
    o = p.okno(wyjazd["id"])
    assert o["przeszkoda"] == ""
    assert {(z["partia"], z["szt"], z["max"]) for z in o["pozycje"][0]["partie"]} == {(A, 2, 10), (B, 0, 8)}


def test_dodany_i_zdjety_towar(wyjazd):
    jogurt = towary_service.zapisz({"nazwa": "Jogurt", "jednostka": "szt"})["id"]
    p.popraw(wyjazd["id"], _partie(wyjazd, ("f1", 2), towary=((jogurt, 3),)), "Biuro")
    assert [(l["name"], l["qty"]) for l in _wm() if not l["batch_no"]] == [("Jogurt", 3)]
    assert towary_service.jeden(wyjazd["bulki"])["stan"] == 0 and towary_service.jeden(jogurt)["stan"] == -3
    assert [(t["nazwa"], t["ilosc"]) for t in w.szczegoly(wyjazd["id"])["towary"] if t["ilosc"]] == [("Jogurt", 3)]


def test_odmowy(wyjazd):
    _odmowa(lambda: p.popraw(wyjazd["id"], _partie(wyjazd, ("f1", 2)), "Biuro"))           # bez zmian
    _odmowa(lambda: p.popraw(wyjazd["id"], _partie(wyjazd), "Biuro"), 400)                 # nic by nie pojechało
    assert "8" in _odmowa(lambda: p.popraw(wyjazd["id"], _partie(wyjazd, ("f2", 9)), "Biuro"))
    assert _wolne() == {A: 8, B: 8}                                                        # odmowa niczego nie rusza
    y = _wyslany(); _odmowa(lambda: p.popraw(y["id"], _partie(y, ("f1", 1)), "Biuro"))     # jeszcze nie wyjechał


def test_na_fakturze_juz_nie_mozna(wyjazd):
    r = wyjazd
    execute("INSERT INTO faktury_subiekt (id, loading_id, order_id, client_id, currency, wdt, cel_kg, kg, lines, net_value, status, invoice_no) "
            "VALUES ('fa','zbiorcza:fa','','ca','PLN',false,100,100,'[]',1,'wystawiona','FS 1/01/2027')")
    execute("INSERT INTO faktury_dostawy (faktura_id, order_id, loading_id, product_type_id, recipe_id, kg_per_unit, ilosc) VALUES ('fa',%s,%s,'pt1','r1',50,2)",
            (r["order_id"], r["loading_id"]))
    assert "FS 1/01/2027" in p.okno(r["id"])["przeszkoda"]
    assert r["faktury"] == [] and w.szczegoly(r["id"])["faktury"] == ["FS 1/01/2027"]
    assert "FS 1/01/2027" in _odmowa(lambda: p.popraw(r["id"], _partie(r, ("f2", 2)), "Biuro"))


def test_sztuki_z_kartonu_tego_klienta(baza):  # noqa: F811
    _zam("o1", "ALFA/Z/1/12/26", "ca", "ALFA DONER", 4)
    _wyrob("f1", 4, partia=A); _wyrob("f2", 4, partia=B, nr="ALFA/Z/1/12/26"); _karton("p1", "o1", 4)
    x = _wyslany(); _wez(x, goods="f1")
    r = w.zaladuj(x["id"], False, "Jan")
    dto = _partie(r)
    dto["pozycje"][0]["partie"] = [{"goods_id": "f2", "pallet_id": "p1", "qty": 2}]
    p.popraw(x["id"], dto, "Biuro")
    assert _wolne() == {A: 4, B: 2} and _wydane() == {B: 2}
    assert query_one("SELECT SUM(qty) AS n FROM carton_ujecia WHERE pallet_id='p1'")["n"] == 2      # karton do poprawy jak przy zwykłym załadunku


def test_faktura_widzi_poprawione_ilosci(wyjazd):
    p.popraw(wyjazd["id"], _partie(wyjazd, ("f1", 1), ("f2", 2)), "Biuro")
    d = zbiorcze.do_wystawienia()[0]["dostawy"][0]
    assert [(x["kg_per_unit"], x["zostalo"]) for x in d["pozycje"]] == [(50, 3)]


def test_zeskanowana_sztuka_wraca_na_stan(baza):  # noqa: F811
    _wyrob("f1", 5, partia=A)
    execute("INSERT INTO finished_units (id, qr_code, product_type_id, recipe_id, weight_kg, status, source_finished_goods_id) "
            "SELECT 'u'||n, 'Q'||n, 'pt1', 'r1', 50, 'produced', 'f1' FROM generate_series(1,2) n")
    x = _wyslany()
    for n in (1, 2):
        execute("INSERT INTO wyjazdy_sztuk_partie (id, pozycja_id, goods_id, unit_id, qty) VALUES (%s,%s,'f1',%s,1)", (f"c{n}", x["pozycje"][0]["id"], f"u{n}"))
    r = w.zaladuj(x["id"], False, "Jan")
    p.popraw(x["id"], _partie(r, ("f1", 1)), "Biuro")
    assert _wolne() == {A: 4} and _wydane() == {A: 1}
    assert sorted(u["status"] for u in query_all("SELECT status FROM finished_units")) == ["produced", "shipped"]
    wolna = query_one("SELECT order_id, source_finished_goods_id AS g FROM finished_units WHERE status='produced'")
    assert wolna == {"order_id": None, "g": "f1"}
