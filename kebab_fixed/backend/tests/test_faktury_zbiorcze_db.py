"""Faktura z kilku dostaw i podział na firmy z grupy (31.12.2026). Dane fikcyjne."""
import base64

import pytest

from app.db import execute, query_all, query_one
from app.services import faktury_subiekt_service as svc, faktury_zbiorcze_service as z
from app.services import towary_service, wyjazd_sztuk_service as w, zmiana_podzialu_service
from app.services.loading_service import wystaw_z_kursu  # noqa: F401 (import = brak cyklu)
from tests.test_wyjazd_sztuk_db import _odmowa, _wez, _wyrob, _wyslany, baza  # noqa: F401

PDF = base64.b64encode(b"%PDF-1.4 test").decode()
PT, R = "pt1", "r1"


@pytest.fixture
def dostawy(baza):  # noqa: F811
    execute("""UPDATE product_types SET components='[{"name":"Mięso z/s","pct":100}]' """)
    svc.polacz("test")
    svc.pobierz("TEST", True, True, True, True)
    _wyrob("f1", 50)
    jogurt = towary_service.zapisz({"nazwa": "Jogurt", "jednostka": "szt", "cena_pln": "8"})["id"]
    bulki = towary_service.zapisz({"nazwa": "Bułki", "jednostka": "szt", "wlasciciel": "ca"})["id"]
    out = []
    for data, ile, towary in (("2027-01-04", 4, [(jogurt, 3), (bulki, 120)]), ("2027-01-05", 4, []), ("2027-01-07", 2, [])):
        x = _wyslany(poz=((ile, 50),), towary=towary, data=data)
        _wez(x)
        for t in x["towary"]:
            w.ustaw_towar(x["id"], t["id"], True)
        out.append(w.zaladuj(x["id"], False, "Magazyn"))
    return {"d": out, "jogurt": jogurt, "ids": [x["order_id"] for x in out], "wm": [x["dokumenty"]["wm"] for x in out]}


def _f(cid, szt, cena=17, jogurt=None, **kw):
    il = [{"product_type_id": PT, "recipe_id": R, "kg_per_unit": 50, "ilosc": szt}]
    ceny = [{"product_type_id": PT, "recipe_id": R, "price": cena}]
    if jogurt:
        il.append({"product_type_id": "towar", "recipe_id": jogurt[0], "kg_per_unit": 0, "ilosc": jogurt[1]})
        ceny.append({"product_type_id": "towar", "recipe_id": jogurt[0], "price": 9})
    return {"client_id": cid, "currency": "PLN", "gotowka": False, "termin_dni": 7, "ilosci": il, "lines": ceny, **kw}


def _uwagi(fid):
    return query_one("SELECT uwagi FROM faktury_subiekt WHERE id=%s", (fid,))["uwagi"]


def test_lista_pokazuje_dostawy_bez_towaru_klienta(dostawy):
    [k] = z.do_wystawienia()
    assert [f["nazwa"] for f in k["firmy"]] == ["ALFA DONER", "ALFA DONER POŁUDNIE"]
    assert [d["wm"] for d in k["dostawy"]] == dostawy["wm"]
    assert [(p["nazwa"], p["zostalo"]) for p in k["dostawy"][0]["pozycje"]] == [("KEBAB UDO 100% WROCŁAW", 4), ("Jogurt", 3)]


def test_trzy_dostawy_na_dwie_firmy_z_numerami_wm_w_uwagach(dostawy):
    a, b = z.zlec(dostawy["ids"], [_f("ca", 7, jogurt=(dostawy["jogurt"], 3)), _f("cp", 3)], "biuro")
    assert (float(a["kg"]), float(a["net_value"])) == (350.0, 350 * 17 + 27) and float(b["kg"]) == 150.0
    wm = dostawy["wm"]
    assert _uwagi(a["id"]) == f"Dotyczy: {wm[0]}, {wm[1]}"
    assert _uwagi(b["id"]) == f"Dotyczy: {wm[1]}, {wm[2]}"
    assert z.do_wystawienia() == []
    zl = svc.pobierz("TEST", True, True, True, True)
    assert zl["uwagi"] == _uwagi(zl["id"]) and zl["klient"]["nip"]


def test_data_zakonczenia_dostawy_to_ostatnia_wm_z_tej_faktury(dostawy):
    for wm, dzien in zip(dostawy["wm"], ("2027-01-04", "2027-01-05", "2027-01-07")):
        execute("UPDATE wz_documents SET issued_date=%s, release_date=%s WHERE number=%s", (dzien, dzien, wm))
    podpowiedz = z.propozycje(dostawy["ids"], [_f("ca", 8), _f("cp", 2)])
    assert [(p["data_dostawy"], p["wm"]) for p in podpowiedz] == [("2027-01-05", dostawy["wm"][:2]), ("2027-01-07", dostawy["wm"][2:])]
    z.zlec(dostawy["ids"], [_f("ca", 8), _f("cp", 2)], "biuro")          # druga firma bierze resztę: tylko ostatnia dostawa
    assert [svc.pobierz("TEST", True, True, True, True)["data_dostawy"] for _ in range(2)] == ["2027-01-05", "2027-01-07"]
    assert z.wystawione()[0]["status"] == "w_toku"


def test_ta_sama_sztuka_nie_trafi_na_dwie_faktury(dostawy):
    z.zlec(dostawy["ids"], [_f("ca", 7)], "biuro")
    assert "3" in _odmowa(lambda: z.zlec(dostawy["ids"], [_f("ca", 7)], "biuro"))
    _odmowa(lambda: z.zlec(dostawy["ids"], [_f("ca", 2), _f("cp", 2)], "biuro"))
    assert len(query_all("SELECT 1 FROM faktury_subiekt")) == 1
    [k] = z.do_wystawienia()
    assert sum(p["zostalo"] for d in k["dostawy"] for p in d["pozycje"] if not p["jm"]) == 3


def test_wycofana_faktura_zwalnia_sztuki(dostawy):
    [f] = z.zlec(dostawy["ids"], [_f("ca", 10)], "biuro")
    svc.anuluj(f["id"])
    assert sum(p["zostalo"] for d in z.do_wystawienia()[0]["dostawy"] for p in d["pozycje"] if not p["jm"]) == 10


def test_tylko_firma_z_tej_samej_grupy(dostawy):
    _odmowa(lambda: z.zlec(dostawy["ids"], [_f("cb", 1)], "biuro"), 400)


def test_starszy_program_bez_uwag_nie_dostaje_zlecenia(dostawy):
    svc.pobierz("TEST", True, True, True)
    assert "Zaktualizuj" in _odmowa(lambda: z.zlec(dostawy["ids"], [_f("ca", 1)], "biuro"))


def test_wystawiona_trafia_do_rozrachunkow_z_kwota_i_terminem(dostawy):
    [f] = z.zlec(dostawy["ids"], [_f("cp", 10)], "biuro")
    svc.pobierz("TEST", True, True, True, True)
    dane = {"numer": "FS 7/01/2027", "netto": 8500, "brutto": 8925, "termin": "2027-01-14", "pdf": PDF}
    svc.wynik(f["id"], dane)
    svc.wynik(f["id"], dane)
    [d] = query_all("SELECT client_id, numer, kwota, ksiega, kg, termin FROM rozl_dokumenty WHERE ksiega='fv'")
    assert (d["client_id"], d["numer"], float(d["kwota"]), float(d["kg"])) == ("cp", "FS 7/01/2027", 8925.0, 500.0)
    [x] = z.wystawione()
    assert x["wm"] == dostawy["wm"] and x["has_pdf"]
    from app.services.orders_service import order_documents
    assert [q["number"] for q in order_documents(dostawy["ids"][0])["faktury"]] == ["FS 7/01/2027"]


def test_usunieta_w_subiekcie_oddaje_sztuki_i_saldo_a_nowa_moze_miec_ten_sam_numer(dostawy):
    dane = {"numer": "FS 7/01/2027", "netto": 8500, "brutto": 8925, "termin": "2027-01-14", "pdf": PDF}
    for _ in range(2):
        [f] = z.zlec(dostawy["ids"], [_f("cp", 10)], "biuro")
        svc.pobierz("TEST", True, True, True, True)
        svc.wynik(f["id"], dane)
        assert len(query_all("SELECT 1 FROM rozl_dokumenty WHERE ksiega='fv' AND usuniety_at IS NULL")) == 1
        assert svc.odlacz(f["id"])["status"] == "anulowana"
        assert not query_all("SELECT 1 FROM rozl_dokumenty WHERE ksiega='fv' AND usuniety_at IS NULL")
        assert sum(p["zostalo"] for d in z.do_wystawienia()[0]["dostawy"] for p in d["pozycje"] if not p["jm"]) == 10


def test_brakujacy_towar_w_subiekcie_i_ponowienie_na_te_same_dostawy(dostawy):
    [f] = z.zlec(dostawy["ids"], [_f("ca", 7, jogurt=(dostawy["jogurt"], 3))], "biuro")
    svc.pobierz("TEST", True, True, True, True)
    symbol = next(l["symbol"] for l in query_one("SELECT lines FROM faktury_subiekt")["lines"] if l.get("jm"))
    svc.blad(f["id"], "W Subiekcie nie ma jeszcze: Jogurt", False, [symbol])
    n = svc.zaloz_i_wystaw(f["id"], [{"id": dostawy["jogurt"], "nazwa": "Jogurt naturalny", "vat": 5}], 0, None, "biuro")
    assert n["status"] == "czeka" and _uwagi(n["id"]) == _uwagi(f["id"])
    assert svc.pobierz("TEST", True, True, True, True)["pozycje"][1]["zaloz_vat"] == 5
    _odmowa(lambda: z.ponow(f["id"], "biuro"))


def test_dostawa_na_fakturze_blokuje_zmiane_podzialu_i_druga_fakture_z_papierow(dostawy):
    z.zlec(dostawy["ids"], [_f("ca", 10)], "biuro")
    x = dostawy["d"][0]
    assert "faktur" in _odmowa(lambda: zmiana_podzialu_service.zmien(x["loading_id"], x["order_id"], 50, None, "biuro"))
    _odmowa(lambda: svc.zlec(x["loading_id"], x["order_id"], 200, "PLN", [{"product_type_id": PT, "recipe_id": R, "price": 17}], "biuro"))
