"""Karta PK bierze dostawy przypraw z ważalni (19.12.2026). Dane fikcyjne."""
import json
from datetime import date

import pytest

from app.db import execute
from app.services.karta_pk import budowa
from app.utils.ids import cuid

D = date(2026, 11, 27)
pytest_plugins = []

from tests.test_karta_pk_budowa_db import dane, _wyrob  # noqa: E402,F401


def _dostawa(df, qty=50.0, d="2026-11-20"):
    rid, sid = cuid(), cuid()
    execute("INSERT INTO ingredient_receptions (id, reception_no, reception_seq, reception_period, received_date) "
            "VALUES (%s,%s,%s,%s,%s)", (rid, df, int(df.split('/')[1]), f"2026-11-{rid[:5]}", d))
    execute("INSERT INTO ingredient_stock (id, ingredient_id, ingredient_name, qty_available, qty_initial, "
            "batch_no, received_date, reception_id, expiry_date) VALUES (%s,'ing-sol','Sól',%s,%s,'S-1',%s,%s,'2027-11-20')",
            (sid, qty, qty, d, rid))
    return sid


def _paczka_wsadu(wsad, lots, status="done"):
    oid, cart, ch = cuid(), cuid(), cuid()
    execute("INSERT INTO mixing_orders (id, order_no, recipe_id, meat_kg, kg_done, status) "
            "VALUES (%s,%s,'r1',1000,200,'done')", (oid, f"MAS/{oid[:8]}"))
    ing = [{"seq": 1, "name": "Sól", "unit": "kg", "qty": sum(k for _, k in lots), "weighed": sum(k for _, k in lots),
            "ingredientId": "ing-sol", "lots": [{"lotId": l, "kg": k} for l, k in lots]}]
    execute("INSERT INTO mixing_spice_carts (id, cart_no, order_id, recipe_id, kg_target, bags, status, ingredients, "
            "lots_recorded, charge_id) VALUES (%s,%s,%s,'r1',200,1,'dumped',%s,true,%s)",
            (cart, abs(hash(cart)) % 100000, oid, json.dumps(ing), ch))
    execute("INSERT INTO mixing_charges (id, order_id, machine_id, cart_id, kg_meat, batch_no, status) "
            "VALUES (%s,%s,1,%s,200,%s,%s)", (ch, oid, cart, wsad, status))
    execute("INSERT INTO mixing_charge_pallets (id, charge_id, lot_no, kg) VALUES (%s,%s,%s,200)", (cuid(), ch, wsad))


def _sol(k):
    return next(w for w in k["skladniki"] if w["item_ref"] == "ing-sol")


def test_karta_z_wazenia_bez_podpowiedzi(dane):
    _wyrob("f1", "271126 743", 30, 20)
    lot = _dostawa("DF/3/11")
    _paczka_wsadu("743", [(lot, 11.3)])
    s = _sol(budowa.zbuduj_karte(D, "r1"))
    assert s["tryb"] == "wazalnia"
    assert s["rozpis"][0]["df_no"] == "DF/3/11"
    assert s["rozpis"][0]["chosen_by"] == "wazalnia"
    assert round(sum(r["qty"] for r in s["rozpis"]), 3) == s["qty"]


def test_wsad_bez_paczki_zostaje_jak_dotad(dane):
    execute("INSERT INTO raw_batches (id, internal_batch_no, supplier_name, material_name) "
            "VALUES ('rb744','744','X','Mięso z/s')")
    _wyrob("f1", "271126 743/744", 30, 20)
    _paczka_wsadu("743", [(_dostawa("DF/3/11"), 5.0)])
    assert _sol(budowa.zbuduj_karte(D, "r1"))["tryb"] != "wazalnia"


def test_anulowany_wsad_sie_nie_liczy(dane):
    _wyrob("f1", "271126 743", 30, 20)
    _paczka_wsadu("743", [(_dostawa("DF/3/11"), 5.0)], status="cancelled")
    assert _sol(budowa.zbuduj_karte(D, "r1"))["tryb"] != "wazalnia"


def test_skalowanie_do_ilosci_karty(dane):
    _wyrob("f1", "271126 743", 30, 20)
    a, b = _dostawa("DF/1/11", d="2026-11-10"), _dostawa("DF/2/11", d="2026-11-20")
    _paczka_wsadu("743", [(a, 2.0), (b, 1.0)])
    s = _sol(budowa.zbuduj_karte(D, "r1"))
    q = s["qty"]
    assert [r["df_no"] for r in s["rozpis"]] == ["DF/1/11", "DF/2/11"]
    assert s["rozpis"][1]["qty"] == round(q / 3, 3)
    assert round(s["rozpis"][0]["qty"] + s["rozpis"][1]["qty"], 3) == q
