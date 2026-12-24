"""Inne towary przy zamówieniu: magazyn, WZ, faktura, CMR, drugi kurs (24.12.2026). Dane fikcyjne."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one, transaction
from app.models.orders import ClientOrderCreate
from app.services import dokumenty_przed_zaladunkiem_service as przed, faktury_subiekt_service as fak, orders_service, towary_service as svc
from app.services.loading_service import wystaw_z_kursu, zaladunek
from app.services.wz_service import get_wz
from tests.test_dokumenty_przed_zaladunkiem_db import _kurs, zam  # noqa: F401 (fixture)
from tests.test_faktury_subiekt_db import FORMA, kurs  # noqa: F401 (fixture)


def _towar(nazwa="Jogurt naturalny", **kw):
    return svc.zapisz({"nazwa": nazwa, "jednostka": "szt", "kg_szt": "1", "cena_eur": "4,5", "cena_pln": 19, **kw})


def _w_zamowieniu(towar_id, ilosc=20, order_id="o1", kurs_id=None):
    """Kurs z fixture powstał wcześniej, więc towar dopisujemy do niego tą samą drogą co załadunek."""
    with transaction() as conn:
        svc.zapisz_w_zamowieniu_cx(conn, order_id, [{"towar_id": towar_id, "ilosc": ilosc}])
        if kurs_id:
            svc.przejmij_do_kursu_cx(conn, kurs_id, [order_id])
    return query_one("SELECT id FROM zamowienie_towary WHERE order_id=%s ORDER BY loading_id NULLS FIRST", (order_id,))["id"]


def _wzk():
    r = query_one("SELECT id FROM wz_documents WHERE split_scope='wz_klienta' AND COALESCE(status,'')<>'anulowany'")
    return get_wz(r["id"])["lines"] if r else None


def _cmr(scope):
    return query_one("SELECT payload FROM cmr_documents WHERE scope=%s", (scope,))["payload"]["goods"]


def _zlec(k, cel, zapisz=False, cena=4.4):
    p = fak.propozycja(k, "o1", cel)
    return fak.zlec(k, "o1", cel, "EUR", [{**l, "price": cena if l.get("jm") else 3.2, "zapisz": zapisz} for l in p["lines"]], "biuro")


def test_magazyn_przyjecie_spis_i_historia(db):
    t = _towar()
    assert (t["stan"], t["liczony"], t["symbol"], t["nazwa_faktury"]) == (0, False, "JOGURT NATURALNY", "Jogurt naturalny")
    assert svc.przyjmij(t["id"], {"ilosc": "100", "dostawca": "Mleczarnia", "dokument": "WZ 1"}, "biuro")["stan"] == 100
    assert svc.spis(t["id"], 93, "stłuczone", "biuro")["stan"] == 93
    assert [(h["rodzaj"], h["ilosc"]) for h in svc.historia(t["id"])] == [("korekta", -7), ("przyjecie", 100)]
    for zle in (lambda: svc.przyjmij(t["id"], {"ilosc": "1,5"}, ""), lambda: svc.przyjmij(t["id"], {"ilosc": 0}, ""),
                lambda: _towar("jogurt NATURALNY"), lambda: _towar("X", jednostka="litr"), lambda: _towar("X", symbol="S" * 21),
                lambda: svc.zapisz({**t, "jednostka": "kg"}, t["id"])):
        with pytest.raises(HTTPException) as e:
            zle()
        assert e.value.status_code in (400, 409)


def test_zamowienie_zapisuje_zmienia_i_nie_rusza_gdy_starszy_formularz(kurs):
    t, d = _towar(), _towar("Tortilla", jednostka="opak.")
    dto = {"client_id": "c1", "order_date": "2026-12-24", "lines": [
        {"qty": 5, "kg_per_unit": 30, "recipe_id": "r1", "product_type_id": "tx"}]}
    o = orders_service.create_order(ClientOrderCreate(**dto, towary=[{"towar_id": t["id"], "ilosc": 20}, {"towar_id": d["id"], "ilosc": 3}]))
    assert [(x["nazwa"], x["ilosc"]) for x in o["towary"]] == [("Jogurt naturalny", 20), ("Tortilla", 3)]
    assert orders_service.update_order(o["id"], ClientOrderCreate(**dto))["towary"] == o["towary"]
    zm = orders_service.update_order(o["id"], ClientOrderCreate(**dto, towary=[{**{k: o["towary"][0][k] for k in ("id", "towar_id")}, "ilosc": 25}]))
    assert [(x["id"], x["ilosc"]) for x in zm["towary"]] == [(o["towary"][0]["id"], 25)]
    assert next(x for x in orders_service.list_orders(None) if x["id"] == o["id"])["towary"] == zm["towary"]
    assert svc.jeden(t["id"])["zamowione"] == 25
    assert len(zm["lines"]) == 1 and zm["total_units"] == 5          # kebab liczy się bez jogurtu
    with pytest.raises(HTTPException):
        orders_service.update_order(o["id"], ClientOrderCreate(**dto, towary=[{"towar_id": t["id"], "ilosc": 1}, {"towar_id": t["id"], "ilosc": 2}]))
    orders_service.delete_order(o["id"])
    assert query_all("SELECT 1 FROM zamowienie_towary") == []


def test_wszystko_na_wz_jogurt_z_cena_stan_i_cmr(kurs):
    t = _towar()
    execute("UPDATE clients SET settlement_currency='EUR' WHERE id='c1'")
    _w_zamowieniu(t["id"], kurs_id=kurs)
    assert svc.jeden(t["id"])["stan"] == -20
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 0, "invoice_no": ""}], FORMA)
    j = _wzk()[-1]
    assert (j["name"], j["qty"], j["unit"], j["price"], j["value"]) == ("Jogurt naturalny", 20, "szt", 4.5, 90)
    assert [(g["name"], g["qty"], g["kg"]) for g in _cmr("calosc")][-1] == ("Jogurt naturalny", 20, 20.0)


def test_na_fakturze_nie_ma_go_na_wz_i_cena_zostaje_przy_kliencie(kurs):
    t = _towar()
    _w_zamowieniu(t["id"], kurs_id=kurs)
    fak.pobierz("TEST", towary=True)
    p = fak.propozycja(kurs, "o1", 180.0)
    assert [(l["name"], l.get("ilosc"), l.get("jm"), l["price"]) for l in p["lines"]][-1] == ("Jogurt naturalny", 20, "szt", 4.5)
    assert p["kg"] == 180.0
    f = _zlec(kurs, 180.0, zapisz=True)
    assert float(f["net_value"]) == 180 * 3.2 + 20 * 4.4
    z = fak.pobierz("TEST", towary=True)
    assert [(x["symbol"], x["kg"], x["jm"], x["cena"]) for x in z["pozycje"]][-1] == ("JOGURT NATURALNY", 20, "szt", 4.4)
    assert z["pozycje"][0]["jm"] == "kg"
    assert svc.ceny("c1", "EUR", svc.wysylki("o1", kurs, True)) == {t["id"]: 4.4}
    fak.wynik(f["id"], {"numer": "FS 1", "netto": 664, "brutto": 664})
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 180.0, "invoice_no": "FS 1"}], FORMA)
    assert "Jogurt naturalny" not in [l["name"] for l in _wzk()]
    assert _cmr("fv")[-1]["name"] == _cmr("calosc")[-1]["name"] == "Jogurt naturalny"


def test_kebab_na_fakturze_jogurt_na_wz(kurs):
    pid = _w_zamowieniu(_towar()["id"], kurs_id=kurs)
    svc.ustaw_strone("o1", kurs, {pid: "wz"})
    assert zaladunek(kurs)["pozycje"][0]["towary"][0]["strona"] == "wz"
    assert len(fak.propozycja(kurs, "o1", 300)["lines"]) == 1
    f = _zlec(kurs, 300)
    with pytest.raises(HTTPException) as e:
        svc.ustaw_strone("o1", kurs, {pid: "fv"})                      # faktura już poszła bez jogurtu
    assert e.value.status_code == 409
    fak.pobierz()
    fak.wynik(f["id"], {"numer": "FS 1", "netto": 960, "brutto": 960})
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 300, "invoice_no": "FS 1"}], FORMA)
    assert [l["name"] for l in _wzk()] == ["Jogurt naturalny"]
    assert [g["name"] for g in _cmr("fv")] != [] and "Jogurt naturalny" not in [g["name"] for g in _cmr("fv")]


def test_starszy_program_przy_subiekcie_dostaje_jasna_odmowe(kurs):
    _w_zamowieniu(_towar()["id"], kurs_id=kurs)
    with pytest.raises(HTTPException) as e:
        _zlec(kurs, 300)
    assert e.value.status_code == 409 and "zaktualizuj" in e.value.detail and query_all("SELECT 1 FROM faktury_subiekt") == []


def test_drugi_kurs_nie_bierze_towaru_pierwszego(kurs):
    t = _towar()
    pid = _w_zamowieniu(t["id"], kurs_id=kurs)
    with transaction() as conn:
        svc.przejmij_do_kursu_cx(conn, "kurs-2", ["o1"])
    assert svc.wysylki("o1", "kurs-2", True) == [] and svc.jeden(t["id"])["stan"] == -20
    with pytest.raises(HTTPException), transaction() as conn:         # wyjechał — zamówienie go nie zmieni
        svc.zapisz_w_zamowieniu_cx(conn, "o1", [{"id": pid, "towar_id": t["id"], "ilosc": 5}])
    with pytest.raises(HTTPException), transaction() as conn:
        svc.zapisz_w_zamowieniu_cx(conn, "o1", [])
    with transaction() as conn:                                       # dowóz drugim autem = nowa pozycja
        svc.zapisz_w_zamowieniu_cx(conn, "o1", [{"id": pid, "towar_id": t["id"], "ilosc": 20}, {"towar_id": t["id"], "ilosc": 7}])
        svc.przejmij_do_kursu_cx(conn, "kurs-2", ["o1"])
    assert [p["ilosc"] for p in svc.wysylki("o1", "kurs-2", True)] == [7] and svc.jeden(t["id"])["stan"] == -27


def test_przed_zaladunkiem_zmiana_strony_przestawia_wz_a_kurs_przejmuje(zam):
    pid = _w_zamowieniu(_towar()["id"], order_id="o1")
    przed.wystaw("o1", 0, "", False, FORMA)
    przed.wystaw("o1", 0, "", False, FORMA)
    assert [l["name"] for l in _wzk()].count("Jogurt naturalny") == 1
    kg = przed.widok("o1")["pozycje"][0]["kg_zaladowane"]
    svc.ustaw_strone("o1", None, {pid: "wz"})
    przed.wystaw("o1", kg, "FV 1", False, FORMA)
    assert [l["name"] for l in _wzk()] == ["Jogurt naturalny"]
    svc.ustaw_strone("o1", None, {pid: "fv"})
    przed.wystaw("o1", kg, "FV 1", False, FORMA)
    assert _wzk() is None                                             # wszystko na fakturze = nie ma WZ
    assert przed.widok("o1")["pozycje"][0]["towary"][0]["strona"] == "fv"


def test_po_skanie_wz_sprzed_zaladunku_ma_jogurt_raz(zam):
    t = _towar()
    _w_zamowieniu(t["id"], order_id="o1")
    przed.wystaw("o1", 0, "", False, FORMA)
    k = _kurs()
    assert svc.jeden(t["id"])["stan"] == -20
    wystaw_z_kursu(k, [{"order_id": "o1", "cel_kg": 0, "invoice_no": ""}], FORMA)
    assert [l["name"] for l in _wzk()].count("Jogurt naturalny") == 1


@pytest.fixture
def kurs_nbp(monkeypatch):
    monkeypatch.setattr("app.services.fx_service.nbp_eur_rate", lambda on=None: {"rate": 4.0, "date": "2026-12-23"})


def test_brakujacy_towar_zaklada_sie_po_zgodzie_a_nazwa_zostaje(kurs):
    t = _towar()
    _w_zamowieniu(t["id"], kurs_id=kurs)
    fak.pobierz("TEST", towary=True)
    f = _zlec(kurs, 300)
    assert fak.pobierz("TEST", towary=True)["pozycje"][-1]["zaloz_vat"] is None
    fak.blad(f["id"], "W Subiekcie nie ma jeszcze: Jogurt naturalny", False, ["JOGURT NATURALNY"])
    assert fak.faktury_kursu(kurs)[0]["brak_towarow"] == ["JOGURT NATURALNY"]
    for zle in ([], [{"id": t["id"], "nazwa": "Jogurt", "vat": 7}], [{"id": t["id"], "nazwa": " ", "vat": 5}],
                [{"id": "obcy", "nazwa": "X", "vat": 5}]):
        with pytest.raises(HTTPException) as e:
            fak.zaloz_i_wystaw(f["id"], zle, 300, None, "biuro")
        assert e.value.status_code == 400
    n = fak.zaloz_i_wystaw(f["id"], [{"id": t["id"], "nazwa": "Jogurt grecki 1 kg", "vat": 5}], 300, None, "biuro")
    assert n["net_value"] == f["net_value"]
    z = fak.pobierz("TEST", towary=True)["pozycje"]
    assert (z[-1]["nazwa"], z[-1]["zaloz_vat"], z[-1]["inny"], z[-1]["cena"]) == ("Jogurt grecki 1 kg", 5, True, 4.4)
    assert (z[0]["zaloz_vat"], z[0]["inny"]) == (None, False)            # kebabu nigdy nie zakładamy
    assert (svc.jeden(t["id"])["nazwa_faktury"], svc.jeden(t["id"])["vat"]) == ("Jogurt grecki 1 kg", 5)
    with pytest.raises(HTTPException) as e:                              # drugie kliknięcie = nadal jedna faktura
        fak.zaloz_i_wystaw(f["id"], [{"id": t["id"], "nazwa": "Jogurt", "vat": 5}], 300, None, "biuro")
    assert e.value.status_code == 409
    fak.blad(n["id"], "padł prąd", True, ["JOGURT NATURALNY"])           # niepewna faktura: rozstrzyga człowiek
    assert fak.faktury_kursu(kurs)[0]["brak_towarow"] is None


def test_marza_na_wz_i_na_fakturze(kurs, kurs_nbp):
    t = _towar(cena_zakupu="20", cena_eur="4,5")
    _w_zamowieniu(t["id"], kurs_id=kurs)
    p = zaladunek(kurs)["pozycje"][0]["towary"][0]
    w_eur = p["waluta"] == "EUR"
    assert (p["cena"], p["zakup"]) == ((4.5, 5.0) if w_eur else (19, 20))    # w obu walutach poniżej zakupu
    assert fak.propozycja(kurs, "o1", 300)["lines"][-1]["zakup"] == {"PLN": 20, "EUR": 5.0}
    assert svc.ustaw_cene("o1", t["id"], "6,20", "biuro")["cena"] == 6.2
    assert zaladunek(kurs)["pozycje"][0]["towary"][0]["cena"] == 6.2
    wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 0, "invoice_no": ""}], FORMA)
    w = query_one("SELECT id FROM wz_documents WHERE split_scope='wz_klienta' AND COALESCE(status,'')<>'anulowany'")["id"]
    jog = [l for l in get_wz(w)["lines"] if l["name"] == "Jogurt naturalny"][0]
    assert jog["price"] == 6.2 and "zakup" not in str(get_wz(w))             # zakup nie wychodzi na dokument
    assert svc.zakup_na_wz(w) == {jog["line_id"]: 20.0}


def test_przyjecie_ustawia_cene_zakupu_a_bez_kursu_nie_zgadujemy(db, monkeypatch):
    t = _towar()
    assert t["cena_zakupu"] is None
    assert svc.przyjmij(t["id"], {"ilosc": 10, "cena_zakupu": "7,25"}, "biuro")["cena_zakupu"] == 7.25
    assert svc.przyjmij(t["id"], {"ilosc": 10}, "biuro")["cena_zakupu"] == 7.25
    assert [h["cena_zakupu"] for h in svc.historia(t["id"])] in ([None, 7.25], [7.25, None])
    monkeypatch.setattr("app.services.fx_service.nbp_eur_rate", lambda on=None: None)
    assert (svc.zakup_w(7.25, "EUR"), svc.zakup_w(7.25, "PLN")) == (None, 7.25)
