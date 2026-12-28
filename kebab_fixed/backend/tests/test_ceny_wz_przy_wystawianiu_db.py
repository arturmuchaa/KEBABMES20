"""Ceny na WZ klienta wpisane przy wystawianiu papierów (właściciel 28.12.2026):
trafiają na WZ (nie na WM) i zostają w cenniku klienta. Dane fikcyjne."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import ceny_wz_service, fx_service
from app.services import dokumenty_przed_zaladunkiem_service as okno
from app.services.loading_service import wystaw_z_kursu, zaladunek
from app.services.wz_service import get_wz, update_wz_prices
from tests.test_dokumenty_przed_zaladunkiem_db import FORMA, _kurs, _poz, zam  # noqa: F401


@pytest.fixture(autouse=True)
def kurs_nbp(monkeypatch):
    monkeypatch.setattr(fx_service, "nbp_eur_rate", lambda on=None: {"rate": 4.25, "date": "2026-12-28", "table": "A"})


def _rodzaj():
    l = query_one("SELECT product_type_id, recipe_id FROM client_order_lines WHERE order_id='o1'")
    return f"{l['product_type_id']}|{l['recipe_id']}"


def _ceny(cena, waluta="EUR"):
    return {"waluta": waluta, "ceny": {_rodzaj(): cena}}


def _dec(cel, **kw):
    return [{"order_id": "o1", "cel_kg": cel, "invoice_no": "", **kw}]


def test_kurs_ceny_na_wz_klienta_i_w_cenniku_a_wm_bez_cen(zam):  # noqa: F811
    kurs = _kurs()
    [p] = zaladunek(kurs)["pozycje"]
    assert p["cennik"] == {"waluta": "EUR", "ceny": {"PLN": {}, "EUR": {}}}
    d = wystaw_z_kursu(kurs, _dec(1600, ceny_wz=_ceny(3.25)), FORMA)["orders"][0]
    wz, wm = get_wz(d["wz"]["id"]), get_wz(d["wm"]["id"])
    assert (wz["valued"], wz["currency"], float(wz["eur_rate"]), float(wz["total_value"])) == (True, "EUR", 4.25, 5200.0)
    assert [(l["price"], l["value"]) for l in wz["lines"]] == [(3.25, 5200.0)]
    assert wm["valued"] is False and all(l["price"] is None for l in wm["lines"])
    assert ceny_wz_service.do_papierow("c1")["ceny"]["EUR"] == {_rodzaj(): 3.25}
    assert [w["valued"] for w in zaladunek(kurs)["pozycje"][0]["wz"]] == [False, True]


def test_przed_zaladunkiem_poprawka_ceny_i_kurs_je_zachowuje(zam):  # noqa: F811
    okno.wystaw("o1", 0, "", False, FORMA, None, _ceny(3.1))
    assert _poz()["cennik"]["ceny"]["EUR"] == {_rodzaj(): 3.1}
    r = okno.wystaw("o1", 0, "", False, FORMA, None, _ceny(3.4))
    assert float(get_wz(r["wz"]["id"])["total_value"]) == 10880.0
    kurs = _kurs()
    d = wystaw_z_kursu(kurs, _dec(0), FORMA)["orders"][0]           # starsza PROTRIMA nie wysyła cen
    wz = get_wz(d["wz"]["id"])
    assert (wz["id"], wz["valued"], float(wz["total_value"]), wz["currency"]) == (r["wz"]["id"], True, 10880.0, "EUR")


def test_kurs_nadpisuje_cene_sprzed_zaladunku(zam):  # noqa: F811
    okno.wystaw("o1", 0, "", False, FORMA, None, _ceny(3.1))
    d = wystaw_z_kursu(_kurs(), _dec(0, ceny_wz=_ceny(3.5)), FORMA)["orders"][0]
    assert float(get_wz(d["wz"]["id"])["total_value"]) == 11200.0


def test_bez_cen_jak_dotad_i_nbp_nie_blokuje(zam, monkeypatch):  # noqa: F811
    monkeypatch.setattr(fx_service, "nbp_eur_rate", lambda on=None: None)
    r = okno.wystaw("o1", 0, "", False, FORMA, None, {"waluta": "EUR", "ceny": {}})
    assert get_wz(r["wz"]["id"])["valued"] is False
    r = okno.wystaw("o1", 0, "", False, FORMA, None, _ceny(3))
    wz = get_wz(r["wz"]["id"])
    assert wz["valued"] is True and wz["eur_rate"] is None


@pytest.mark.parametrize("ceny,kod", [({"waluta": "USD", "ceny": {}}, 400), ({"waluta": "EUR", "ceny": {"x|y": 3.255}}, 400), ({"waluta": "EUR", "ceny": {"x|y": -1}}, 400)])
def test_zla_cena_albo_waluta_nic_nie_wystawia(zam, ceny, kod):  # noqa: F811
    with pytest.raises(HTTPException) as e:
        wystaw_z_kursu(_kurs(), _dec(0, ceny_wz=ceny), FORMA)
    assert e.value.status_code == kod
    assert query_all("SELECT 1 FROM wz_documents WHERE source_id='o1'") == []


def test_calosc_na_fakture_nie_zapisuje_cen(zam):  # noqa: F811
    wystaw_z_kursu(_kurs(), _dec(3200, ceny_wz=_ceny(3.25)), FORMA)
    assert query_all("SELECT 1 FROM client_prices WHERE client_id='c1'") == []


def test_inna_waluta_zostaje_na_nastepny_raz_a_waluta_faktur_bez_zmian(zam):  # noqa: F811
    execute("UPDATE clients SET invoice_currency='EUR' WHERE id='c1'")
    wystaw_z_kursu(_kurs(), _dec(0, ceny_wz=_ceny(14, "PLN")), FORMA)
    p = ceny_wz_service.do_papierow("c1")
    assert (p["waluta"], p["ceny"]) == ("PLN", {"PLN": {_rodzaj(): 14.0}, "EUR": {}})
    assert query_one("SELECT invoice_currency FROM clients WHERE id='c1'")["invoice_currency"] == "EUR"


def test_cen_nie_da_sie_wpisac_na_wm_a_na_wz_zapamietuje_klienta(zam):  # noqa: F811
    d = wystaw_z_kursu(_kurs(), _dec(0), FORMA)["orders"][0]
    with pytest.raises(HTTPException) as e:
        update_wz_prices(d["wm"]["id"], [{"index": 0, "price": 3}], "EUR", 4.25)
    assert e.value.status_code == 409 and "WZ dla klienta" in e.value.detail
    update_wz_prices(d["wz"]["id"], [{"index": 0, "price": 3.3}], "EUR", 4.25)
    assert ceny_wz_service.do_papierow("c1")["ceny"]["EUR"] == {_rodzaj(): 3.3}


def test_okno_cen_dostaje_zapamietane_ceny_klienta(zam):  # noqa: F811
    from app.routes.wz import get
    execute("INSERT INTO client_prices (client_id, product_type_id, recipe_id, currency, price, updated_by) "
            "VALUES ('c1', %s, %s, 'EUR', 3.2, 'biuro')", tuple(_rodzaj().split("|")))
    d = wystaw_z_kursu(_kurs(), _dec(0), FORMA)["orders"][0]
    doc = get(d["wz"]["id"])
    assert doc["cennik"]["ceny"]["EUR"][doc["lines"][0]["rodzaj"]] == 3.2 and doc["cennik"]["waluta"] == "EUR"
    assert "cennik" not in get(d["wm"]["id"])


def test_wz_potracana_z_wyplaty_jest_oznaczona(zam):  # noqa: F811
    from app.routes.wz import get
    wz = wystaw_z_kursu(_kurs(), _dec(0), FORMA)["orders"][0]["wz"]["id"]
    assert get(wz)["z_wyplaty"] is False
    execute("INSERT INTO workers (id, name, role, active) VALUES ('wp', 'Osoba Testowa', 'BIURO', true) ON CONFLICT DO NOTHING")
    execute("INSERT INTO worker_deductions (id, worker_id, deduction_date, description, amount, source_type, source_id, status) "
            "VALUES ('pt', 'wp', '2026-12-28', 'zakup', 10, 'wz', %s, 'pending')", (wz,))
    assert get(wz)["z_wyplaty"] is True
