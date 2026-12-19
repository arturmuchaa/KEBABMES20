"""Ważalnia zapisuje dostawę każdej przyprawy (19.12.2026, cel 1.01.2027).

Paczka przypraw zdejmuje ze stanu dokładnie to, co zważono, z dostawy, którą
wskazał pracownik. Program podpowiada najstarszą; inna wymaga powodu.
Dane fikcyjne.
"""
import threading
from datetime import date, timedelta

import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.models.masownia import SpiceCartCreate
from app.services import masownia_service as svc
from app.utils.ids import cuid, now_iso

pytestmark = pytest.mark.usefixtures("db")

DZIS = date.today()


def _skladnik(iid="ing-sol", name="Sól testowa"):
    execute("INSERT INTO ingredients (id, code, name, unit, is_unlimited, category, active, created_at) "
            "VALUES (%s,%s,%s,'kg',false,'other',true,%s) ON CONFLICT (id) DO NOTHING",
            (iid, iid.upper(), name, now_iso()))
    return iid


def _dostawa(iid, qty, received, expiry=None, df="DF/1/12"):
    rid = cuid()
    execute("INSERT INTO ingredient_receptions (id, reception_no, reception_seq, reception_period, received_date) "
            "VALUES (%s,%s,%s,%s,%s)", (rid, df, int(df.split('/')[1]), f"{received:%Y-%m}-{rid[:4]}", received))
    sid = cuid()
    execute("INSERT INTO ingredient_stock (id, ingredient_id, ingredient_name, qty_available, qty_initial, "
            "expiry_date, batch_no, received_date, reception_id) VALUES (%s,%s,'Sól testowa',%s,%s,%s,'LOT-T',%s,%s)",
            (sid, iid, qty, qty, expiry or (DZIS + timedelta(days=200)), received, rid))
    return sid


def _zlecenie(meat_kg=2000.0):
    oid = cuid()
    execute("INSERT INTO mixing_orders (id, order_no, recipe_id, meat_kg, kg_done, status) "
            "VALUES (%s,%s,'r1',%s,0,'confirmed')", (oid, f"MAS/{oid[:8]}", meat_kg))
    return oid


def _stan(sid):
    return float(query_one("SELECT qty_available FROM ingredient_stock WHERE id=%s", (sid,))["qty_available"])


def _paczka(oid, iid, lots, weighed=None, suggested=None, reason=None, qty=None):
    w = weighed if weighed is not None else round(sum(l["kg"] for l in lots), 3)
    return SpiceCartCreate(orderId=oid, kgTarget=200, bags=1, weighedBy="Operator Testowy", ingredients=[{
        "seq": 1, "name": "Sól testowa", "unit": "kg", "qty": qty if qty is not None else w, "weighed": w,
        "ingredientId": iid, "lots": [{"lotId": l["lot"], "kg": l["kg"]} for l in lots],
        "suggestedLotId": suggested if suggested is not None else (lots[0]["lot"] if lots else None),
        "overrideReason": reason,
    }])


def test_lista_dostaw_najstarsza_podpowiedziana_bez_przeterminowanych():
    iid = _skladnik()
    _dostawa(iid, 5, DZIS - timedelta(days=40), expiry=DZIS - timedelta(days=1), df="DF/1/11")
    pusta = _dostawa(iid, 0, DZIS - timedelta(days=30), df="DF/2/11")
    stara = _dostawa(iid, 4, DZIS - timedelta(days=20), df="DF/3/11")
    nowa = _dostawa(iid, 9, DZIS - timedelta(days=2), df="DF/1/12")
    out = svc.list_spice_lots([iid])[iid]
    assert [d["lotId"] for d in out] == [stara, nowa]
    assert out[0]["podpowiedz"] is True and out[1]["podpowiedz"] is False
    assert out[0]["dfNo"] == "DF/3/11" and out[0]["qtyAvailable"] == 4.0
    assert pusta not in [d["lotId"] for d in out]


def test_paczka_z_dostawami_zdejmuje_stan_i_zapisuje_ruch():
    iid = _skladnik()
    a = _dostawa(iid, 10, DZIS - timedelta(days=5))
    p = svc.create_cart(_paczka(_zlecenie(), iid, [{"lot": a, "kg": 1.2}]))
    assert _stan(a) == pytest.approx(8.8)
    ruchy = query_all("SELECT * FROM stock_movements WHERE source_type='spice_pack' AND source_id=%s", (p["id"],))
    assert len(ruchy) == 1
    r = ruchy[0]
    assert (r["product_type"], r["movement_type"], r["batch_id"]) == ("ingredient", "OUT", a)
    assert abs(float(r["qty"])) == pytest.approx(1.2)
    assert p["lots_recorded"] is True
    assert p["ingredients"][0]["lots"] == [{"lotId": a, "kg": 1.2}]
    assert query_one("SELECT weighed_by FROM mixing_spice_carts WHERE id=%s", (p["id"],))["weighed_by"] == "Operator Testowy"


def test_inna_dostawa_bez_powodu_odrzucona():
    iid = _skladnik()
    stara = _dostawa(iid, 10, DZIS - timedelta(days=9))
    nowa = _dostawa(iid, 10, DZIS - timedelta(days=1))
    with pytest.raises(HTTPException) as e:
        svc.create_cart(_paczka(_zlecenie(), iid, [{"lot": nowa, "kg": 1.0}], suggested=stara))
    assert e.value.status_code == 400 and "Podaj powód" in e.value.detail
    assert _stan(nowa) == 10
    p = svc.create_cart(_paczka(_zlecenie(), iid, [{"lot": nowa, "kg": 1.0}], suggested=stara,
                                reason="Najstarsza zastawiona / niedostępna"))
    assert p["ingredients"][0]["overrideReason"] == "Najstarsza zastawiona / niedostępna"
    assert _stan(nowa) == 9


def test_dostawa_przeterminowana_lub_za_mala_odrzucona():
    iid = _skladnik()
    stara = _dostawa(iid, 10, DZIS - timedelta(days=90), expiry=DZIS - timedelta(days=1))
    mala = _dostawa(iid, 0.5, DZIS - timedelta(days=3))
    for lot in (stara, mala):
        with pytest.raises(HTTPException) as e:
            svc.create_cart(_paczka(_zlecenie(), iid, [{"lot": lot, "kg": 1.0}]))
        assert e.value.status_code in (400, 409)
    assert _stan(stara) == 10 and _stan(mala) == 0.5
    assert query_one("SELECT count(*) AS n FROM mixing_spice_carts")["n"] == 0


def test_suma_dostaw_rowna_odwazonej():
    iid = _skladnik()
    a = _dostawa(iid, 10, DZIS - timedelta(days=5))
    with pytest.raises(HTTPException) as e:
        svc.create_cart(_paczka(_zlecenie(), iid, [{"lot": a, "kg": 1.0}], weighed=1.2))
    assert e.value.status_code == 400


def test_kazda_przyprawa_musi_miec_dostawe_gdy_choc_jedna_ma():
    iid = _skladnik()
    a = _dostawa(iid, 10, DZIS - timedelta(days=5))
    dto = _paczka(_zlecenie(), iid, [{"lot": a, "kg": 1.0}])
    dto.ingredients.append(type(dto.ingredients[0])(seq=2, name="Pieprz", unit="kg", qty=0.4, weighed=0.4))
    with pytest.raises(HTTPException) as e:
        svc.create_cart(dto)
    assert "Każda przyprawa musi mieć dostawę" in e.value.detail
    assert _stan(a) == 10


def test_przyprawa_z_dwoch_dostaw():
    iid = _skladnik()
    a = _dostawa(iid, 0.8, DZIS - timedelta(days=9))
    b = _dostawa(iid, 5, DZIS - timedelta(days=1))
    svc.create_cart(_paczka(_zlecenie(), iid, [{"lot": a, "kg": 0.8}, {"lot": b, "kg": 0.4}]))
    assert _stan(a) == 0 and _stan(b) == pytest.approx(4.6)


def test_anulowanie_paczki_oddaje_stan_na_te_same_dostawy():
    iid = _skladnik()
    a = _dostawa(iid, 0.8, DZIS - timedelta(days=9))
    b = _dostawa(iid, 5, DZIS - timedelta(days=1))
    p = svc.create_cart(_paczka(_zlecenie(), iid, [{"lot": a, "kg": 0.8}, {"lot": b, "kg": 0.4}]))
    svc.cancel_cart(p["id"])
    assert _stan(a) == pytest.approx(0.8) and _stan(b) == pytest.approx(5)
    assert query_one("SELECT count(*) AS n FROM stock_movements WHERE source_id=%s", (p["id"],))["n"] == 0


def test_ostatnie_kg_dostawy_dwie_paczki():
    iid = _skladnik()
    a = _dostawa(iid, 1.0, DZIS - timedelta(days=9))
    oid = _zlecenie()
    wyniki = []

    def jedna():
        try:
            svc.create_cart(_paczka(oid, iid, [{"lot": a, "kg": 1.0}]))
            wyniki.append("ok")
        except HTTPException as e:
            wyniki.append(e.status_code)

    t = [threading.Thread(target=jedna) for _ in range(2)]
    [x.start() for x in t]
    [x.join() for x in t]
    assert sorted(map(str, wyniki)) == ["409", "ok"]
    assert _stan(a) == 0


def test_paczka_bez_dostaw_jak_dotad():
    iid = _skladnik()
    a = _dostawa(iid, 10, DZIS - timedelta(days=5))
    p = svc.create_cart(SpiceCartCreate(orderId=_zlecenie(), kgTarget=200, bags=1, ingredients=[
        {"seq": 1, "name": "Sól testowa", "unit": "kg", "qty": 1.0, "weighed": 1.0}]))
    assert p["lots_recorded"] is False
    assert _stan(a) == 10


# ── Zadanie 3: odbiór nie zdejmuje przypraw z paczki drugi raz ─────────────
from app.models.masownia import ChargeCreate, ChargeFinish, ChargeMeatDto  # noqa: E402
from app.services import mixing_service  # noqa: E402


def _receptura_z_sola(iid, rid="r1"):
    execute("INSERT INTO recipes (id, name) VALUES (%s,'Receptura testowa') ON CONFLICT (id) DO NOTHING", (rid,))
    execute("INSERT INTO recipe_ingredients (id, recipe_id, ingredient_id, ingredient_name, unit, qty_per_100kg) "
            "VALUES (%s,%s,%s,'Sól testowa','kg',1.0)", (cuid(), rid, iid))


def _partia(lot_no="511", kg=1000.0):
    ms = cuid()
    execute("INSERT INTO meat_stock (id, lot_no, material_name, kg_initial, kg_available, kg_reserved, "
            "production_date, expiry_date) VALUES (%s,%s,'Mięso z/s',%s,%s,0,%s,%s)",
            (ms, lot_no, kg, kg, DZIS, DZIS + timedelta(days=10)))
    return ms


def _wsad_z_paczka(iid, lot):
    oid = _zlecenie()
    p = svc.create_cart(_paczka(oid, iid, [{"lot": lot, "kg": 2.0}]))
    ch = svc.load_charge(ChargeCreate(orderId=oid, machineId=1, cartId=p["id"], meat=[
        ChargeMeatDto(lotNo="511", meatStockId=_partia(), kg=200)]))
    return oid, p, ch


def test_odbior_wsadu_z_paczka_nie_zdejmuje_przypraw_drugi_raz():
    iid = _skladnik()
    _receptura_z_sola(iid)
    a = _dostawa(iid, 10, DZIS - timedelta(days=5))
    oid, p, ch = _wsad_z_paczka(iid, a)
    svc.start_charge(ch["id"])
    svc.finish_charge(ch["id"], ChargeFinish(kgOutput=230))
    assert _stan(a) == pytest.approx(8.0)
    assert query_one("SELECT count(*) AS n FROM stock_movements WHERE source_type='mixing' "
                     "AND product_type='ingredient' AND source_id=%s", (oid,))["n"] == 0


def test_odbior_bez_paczki_zdejmuje_jak_dotad():
    iid = _skladnik()
    _receptura_z_sola(iid)
    a = _dostawa(iid, 10, DZIS - timedelta(days=5))
    oid = _zlecenie()
    ch = svc.load_charge(ChargeCreate(orderId=oid, machineId=1, meat=[
        ChargeMeatDto(lotNo="511", meatStockId=_partia(), kg=200)]))
    svc.start_charge(ch["id"])
    svc.finish_charge(ch["id"], ChargeFinish(kgOutput=230))
    assert _stan(a) == pytest.approx(8.0)  # 1 kg / 100 kg × 200 kg z receptury, FIFO
    assert query_one("SELECT count(*) AS n FROM stock_movements WHERE source_type='mixing' "
                     "AND product_type='ingredient' AND source_id=%s", (oid,))["n"] == 1


def test_anulowanie_wsadu_zwraca_paczke_na_polke():
    iid = _skladnik()
    a = _dostawa(iid, 10, DZIS - timedelta(days=5))
    oid, p, ch = _wsad_z_paczka(iid, a)
    svc.cancel_charge(ch["id"])
    assert query_one("SELECT status, charge_id FROM mixing_spice_carts WHERE id=%s", (p["id"],)) == \
        {"status": "prepared", "charge_id": None}
    assert _stan(a) == pytest.approx(8.0)


def test_cofniecie_potwierdzenia_nie_rusza_ruchow_paczki():
    iid = _skladnik()
    _receptura_z_sola(iid)
    a = _dostawa(iid, 10, DZIS - timedelta(days=5))
    oid, p, ch = _wsad_z_paczka(iid, a)
    svc.start_charge(ch["id"])
    svc.finish_charge(ch["id"], ChargeFinish(kgOutput=230))
    mixing_service.undo_mixing_confirmation(oid)
    assert _stan(a) == pytest.approx(8.0)
    assert query_one("SELECT count(*) AS n FROM stock_movements WHERE source_type='spice_pack' "
                     "AND source_id=%s", (p["id"],))["n"] == 1
