"""Wyprodukowano / na faktury / na WZ (właściciel 25.12.2026). Tylko czyta; dane fikcyjne."""
import json
from datetime import date

import pytest
from fastapi import HTTPException

from app.db import execute
from app.services import wyrob_ruch_service as svc

OD, DO = date(2027, 1, 1), date(2027, 1, 31)


def _wyrob(id_, szt, kg, dzien='2027-01-04', rodzaj='KEBAB UDO', wolne=None):
    execute("INSERT INTO finished_goods (id, batch_no, product_type_name, qty, kg_per_unit, total_kg, qty_available, produced_date) "
            "VALUES (%s,'P1',%s,%s,%s,%s,%s,%s)", (id_, rodzaj, szt, kg, szt * kg, szt if wolne is None else wolne, dzien))


def _wm(id_, linie, dzien='2027-01-05', status='potwierdzony', snapshot=True, order=None):
    """Wysyłka z kursu: WM na całość i zamrożony podział na fakturę oraz WZ."""
    order = order or f"o-{id_}"
    doc = [{"stock_type": "fg", "qty": l["qty"], "kg_per_unit": l["kg_per_unit"], "total_kg": l["qty"] * l["kg_per_unit"],
            "name": l["product_type_name"]} for l in linie]
    execute("INSERT INTO wz_documents (id, number, source_type, source_id, doc_series, split_scope, lines, issued_date, release_date, status, year_month) "
            "VALUES (%s,%s,'order',%s,'WM','calosc',%s::jsonb,%s,%s,%s,%s)", (id_, f"WM/{id_}", order, json.dumps(doc), dzien, dzien, status, id_))
    execute("INSERT INTO loadings (id, finished_at) VALUES (%s, %s)", (f"k-{id_}", f"{dzien} 10:00+01"))
    execute("INSERT INTO loading_orders (loading_id, order_id, wz_id, wz_status, document_snapshot) VALUES (%s,%s,%s,'wystawiony',%s::jsonb)",
            (f"k-{id_}", order, id_, json.dumps({"lines": linie}) if snapshot else None))


def _l(szt, kg, fv, rodzaj='KEBAB UDO', usluga=False):
    return {"id": "x", "qty": szt, "kg_per_unit": kg, "qty_invoice": fv, "product_type_name": rodzaj, "usluga": usluga}


def _wz(id_, typ, szt, kg, zrodlo='manual', zakres=None, dzien='2027-01-06', status='potwierdzony'):
    execute("INSERT INTO wz_documents (id, number, source_type, source_id, doc_series, split_scope, lines, issued_date, release_date, status, year_month) "
            "VALUES (%s,%s,%s,'z','WZ',%s,%s::jsonb,%s,%s,%s,%s)",
            (id_, f"WZ/{id_}", zrodlo, zakres, json.dumps([{"stock_type": typ, "qty": szt, "kg_per_unit": kg, "total_kg": szt * kg,
                                                          "name": "KEBAB UDO TEST"}]), dzien, dzien, status, id_))


def _kg(r, k):
    return r["razem"][k]["kg"]


def test_reczny_wpis_w_wyrobie_liczy_sie_jako_produkcja_w_dniu_produkcji(db):
    _wyrob('a', 10, 20); _wyrob('b', 5, 40, dzien='2027-01-05', rodzaj='KEBAB MIX')
    _wyrob('stare', 100, 20, dzien='2026-12-31')
    r = svc.ruch(OD, DO)
    assert r["razem"]["produkcja"] == {"kg": 400, "szt": 15}
    assert [(d["data"], d["produkcja"]["kg"]) for d in r["dni"]] == [('2027-01-05', 200), ('2027-01-04', 200)]
    assert {x["nazwa"]: x["produkcja"]["kg"] for x in r["rodzaje"]} == {'KEBAB UDO': 200, 'KEBAB MIX': 200}


def test_wysylka_dzieli_sie_na_fakture_wz_i_usluge_bez_podwojnego_liczenia(db):
    _wm('1', [_l(10, 20, 6), _l(3, 10, 0, 'KEBAB MIX', usluga=True)])
    # WZ klienta z podziału to część tej samej wysyłki — nie dokłada kilogramów.
    _wz('kl', 'fg', 4, 20, zrodlo='order', zakres='wz_klienta', dzien='2027-01-05')
    r = svc.ruch(OD, DO)
    assert (_kg(r, 'faktury'), _kg(r, 'wz'), _kg(r, 'usluga')) == (120, 80, 30)
    assert r["razem"]["wz"]["szt"] == 4


def test_reczne_wz_liczy_tylko_wyrob_gotowy_a_anulowane_wcale(db):
    _wz('r', 'fg', 2, 50); _wz('m', 'raw', 1, 300); _wz('x', 'fg', 9, 50, status='anulowany')
    _wm('9', [_l(1, 20, 1)], status='anulowany')
    r = svc.ruch(OD, DO)
    assert (_kg(r, 'wz'), _kg(r, 'faktury')) == (100, 0)


def test_wysylka_bez_podzialu_jest_pokazana_osobno_a_nie_zgadywana(db):
    _wm('1', [_l(10, 20, None)])
    _wm('2', [_l(5, 20, 5)], snapshot=False)
    r = svc.ruch(OD, DO)
    assert _kg(r, 'bezPodzialu') == 300 and _kg(r, 'faktury') == 0 and _kg(r, 'wz') == 0


def test_wyjechalo_bez_dokumentow(db):
    execute("INSERT INTO loadings (id, finished_at) VALUES ('k','2027-01-07 23:30+00')")
    execute("INSERT INTO loading_orders (loading_id, order_id, wz_status, pozycje) VALUES ('k','o','do_wystawienia',%s::jsonb)",
            (json.dumps([{"stock_id": "a", "szt": 4, "kg_per_unit": 25}]),))
    r = svc.ruch(OD, DO)
    assert _kg(r, 'bezDokumentow') == 100
    assert r["dni"][0]["data"] == '2027-01-08'  # północ liczona po polsku


def test_spis_z_natury_nie_udaje_produkcji(db):
    _wyrob('a', 12, 20)   # wpisano 10, spis znalazł 2 więcej
    execute("INSERT INTO stock_movements (id, product_type, batch_id, qty, movement_type, source_type, source_id) "
            "VALUES ('m','finished_goods','a',2,'IN','inwentaryzacja','s')")
    _wyrob('b', 7, 10)    # wpisano 10, spis znalazł 3 mniej
    execute("INSERT INTO stock_movements (id, product_type, batch_id, qty, movement_type, source_type, source_id) "
            "VALUES ('n','finished_goods','b',-3,'OUT','inwentaryzacja','s')")
    assert svc.ruch(OD, DO)["razem"]["produkcja"] == {"kg": 300, "szt": 20}


def test_stan_teraz_to_wolny_towar_niezaleznie_od_okresu(db):
    _wyrob('stare', 10, 20, dzien='2026-12-20', wolne=4)
    assert svc.ruch(OD, DO)["stan"] == {"kg": 80, "szt": 4}


def test_faktura_niewystawiona(db):
    _wm('1', [_l(10, 20, 10)]); _wm('2', [_l(5, 20, 5)]); _wm('3', [_l(5, 20, 0)])
    execute("INSERT INTO faktury_subiekt (id, loading_id, order_id, client_id, currency, wdt, cel_kg, kg, lines, net_value, status) "
            "VALUES ('f','k-1','o-1','c','PLN',false,200,200,'[]',1,'wystawiona')")
    r = svc.ruch(OD, DO)
    assert r["bezFaktury"] == {"kg": 100, "wysylki": 1}


def test_faktury_sprzed_nowego_roku_nie_strasza_brakiem(db):
    _wm('1', [_l(10, 20, 10)], dzien='2026-12-10')
    r = svc.ruch(date(2026, 12, 1), date(2026, 12, 31))
    assert _kg(r, 'faktury') == 200 and r["bezFaktury"] == {"kg": 0, "wysylki": 0}


def test_zly_okres(db):
    with pytest.raises(HTTPException) as e:
        svc.ruch(DO, OD)
    assert e.value.status_code == 400
