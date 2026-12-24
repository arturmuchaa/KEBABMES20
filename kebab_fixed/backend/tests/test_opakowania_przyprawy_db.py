"""Opakowania i przyprawy w PROTRIMA (24.12.2026): stan z tempem zużycia, poprawka i cofnięcie dostawy DF."""
from datetime import date, timedelta

import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.models.ingredients import IngredientReceptionCreate, PoprawkaPrzyjecia, PozycjaMagazynu
from app.services import ingredients_service as df, opakowania_service as svc
from app.utils.ids import cuid, now_iso

DZIS = date.today()


def _seed():
    execute("INSERT INTO suppliers (id, code, name, nip, active, created_at) VALUES ('sup-t','T1','TULEX','',true,%s) "
            "ON CONFLICT (id) DO NOTHING", (now_iso(),))
    tul = svc.dodaj_pozycje(PozycjaMagazynu(rodzaj="tuleja", nazwa="METAL 60CM", jednostka="szt"))
    mix = svc.dodaj_pozycje(PozycjaMagazynu(rodzaj="przyprawa", nazwa="MIX TEST", jednostka="kg"))
    return tul["id"], mix["id"]


def _dostawa(tul, mix, **kw):
    d = dict(receivedDate=DZIS.isoformat(), supplierId="sup-t", lines=[
        dict(kind="packaging", packagingId=tul, qty=1000),
        dict(ingredientId=mix, qty=50, batchNo="L1", expiryDate="2028-01-01", pricePerUnit=12)])
    d.update(kw)
    return df.create_ingredient_reception(IngredientReceptionCreate.model_validate(d))["reception"]


def _ruch(ptype, batch, qty, typ="OUT", zrodlo="finished_goods", dni=1):
    execute("INSERT INTO stock_movements (id, product_type, batch_id, qty, movement_type, source_type, source_id, created_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,'x', now() - make_interval(days => %s))", (cuid(), ptype, batch, qty, typ, zrodlo, dni))


def _stan(tul):
    return float(query_one("SELECT kg_available AS s FROM packaging WHERE id=%s", (tul,))["s"])


def _poprawka(rec, **kw):
    return svc.popraw_przyjecie(rec["id"], PoprawkaPrzyjecia.model_validate(kw))


def test_tempo_i_na_ile_dni(db):
    tul, mix = _seed()
    _dostawa(tul, mix)
    # 280 zużyte, 20 cofnięte, spis i dostawa nie są zużyciem → 260 na 28 dni
    _ruch("packaging", tul, -280, dni=27)
    _ruch("packaging", tul, 20, "IN", "plan_line_return")
    _ruch("packaging", tul, -500, "OUT", "inwentaryzacja")
    p = next(x for x in svc.stan()["opakowania"] if x["id"] == tul)
    assert (p["grupa"], p["stan"], p["zuzycie28"]) == ("tuleje", 1000, 260)
    assert p["naDni"] == 107 and p["poziom"] == ""
    execute("UPDATE packaging SET kg_available=90 WHERE id=%s", (tul,))
    p = next(x for x in svc.stan()["opakowania"] if x["id"] == tul)
    assert p["naDni"] == 9 and p["poziom"] == "malo"
    assert p["ostatnia"]["ilosc"] == 1000 and p["ostatnia"]["dostawca"] == "TULEX"


def test_swieza_pozycja_nie_ma_zanizonego_tempa(db):
    tul, mix = _seed()
    _dostawa(tul, mix)
    _ruch("packaging", tul, -100, dni=2)
    p = next(x for x in svc.stan()["opakowania"] if x["id"] == tul)
    assert p["naDni"] == 70   # 100 szt w tydzień, nie w 28 dni


def test_przyprawa_ma_partie_i_najblizszy_termin(db):
    tul, mix = _seed()
    _dostawa(tul, mix)
    _dostawa(tul, mix, lines=[dict(ingredientId=mix, qty=20, batchNo="L2", expiryDate="2027-03-01")])
    p = next(x for x in svc.stan()["przyprawy"] if x["id"] == mix)
    assert p["stan"] == 70 and p["termin"] == "2027-03-01"
    assert [x["partia"] for x in p["partie"]] == ["L2", "L1"]
    d = next(x for x in svc.stan()["dostawcy"] if x["id"] == "sup-t")
    assert d["dostaw"] == 2 and set(d["pozycje"]) == {tul, mix}


def test_nowa_pozycja_bez_dubla_nazwy(db):
    tul, _ = _seed()
    with pytest.raises(HTTPException) as e:
        svc.dodaj_pozycje(PozycjaMagazynu(rodzaj="opakowanie", nazwa=" metal  60cm ", jednostka="szt"))
    assert e.value.status_code == 409
    assert _stan(tul) == 0


def test_lista_dostaw_pokazuje_tez_opakowania(db):
    tul, mix = _seed()
    _dostawa(tul, mix)
    r = df.list_ingredient_receptions()[0]
    assert [(x["kind"], float(x["qty"])) for x in r["lines"]] == [("packaging", 1000), ("ingredient", 50)]


def test_poprawka_ilosci_przestawia_stan_i_zostawia_ruch(db):
    tul, mix = _seed()
    rec = _dostawa(tul, mix)
    linie = df.get_ingredient_reception(rec["id"])["lines"]
    t, m = (next(x for x in linie if x["kind"] == k) for k in ("packaging", "ingredient"))
    out = _poprawka(rec, documentNo="FV 5", doneBy="Anna", lines=[
        dict(id=t["id"], qty=100, batchNo="", expiryDate="", pricePerUnit=0),
        dict(id=m["id"], qty=60, batchNo="L9", expiryDate="2028-02-02", pricePerUnit=13)])
    assert out["document_no"] == "FV 5" and _stan(tul) == 100
    lot = query_one("SELECT * FROM ingredient_stock WHERE id=%s", (m["id"],))
    assert (float(lot["qty_available"]), float(lot["qty_initial"]), lot["batch_no"], lot["invoice_no"]) == (60, 60, "L9", "FV 5")
    suma = query_one("SELECT SUM(qty) AS s FROM stock_movements WHERE batch_id=%s", (tul,))["s"]
    assert float(suma) == 100


def test_poprawka_nie_zejdzie_ponizej_zuzytego(db):
    tul, mix = _seed()
    rec = _dostawa(tul, mix)
    t = next(x for x in df.get_ingredient_reception(rec["id"])["lines"] if x["kind"] == "packaging")
    execute("UPDATE packaging SET kg_available=300 WHERE id=%s", (tul,))
    with pytest.raises(HTTPException) as e:
        _poprawka(rec, lines=[dict(id=t["id"], qty=600)])
    assert e.value.status_code == 409 and _stan(tul) == 300


def test_data_tylko_w_tym_samym_miesiacu(db):
    tul, mix = _seed()
    rec = _dostawa(tul, mix)
    with pytest.raises(HTTPException) as e:
        _poprawka(rec, receivedDate=(DZIS.replace(day=1) - timedelta(days=1)).isoformat())
    assert e.value.status_code == 400
    _poprawka(rec, receivedDate=DZIS.replace(day=1).isoformat())
    assert query_one("SELECT received_date AS d FROM ingredient_stock WHERE reception_id=%s", (rec["id"],))["d"] == DZIS.replace(day=1)


def test_cofniecie_zdejmuje_stan_a_numer_zostaje(db):
    tul, mix = _seed()
    rec = _dostawa(tul, mix)
    svc.cofnij_przyjecie(rec["id"], "pomyłka")
    assert _stan(tul) == 0
    assert not query_all("SELECT 1 FROM ingredient_stock WHERE reception_id=%s", (rec["id"],))
    assert not query_all("SELECT 1 FROM stock_movements WHERE source_id=%s", (rec["id"],))
    assert df.list_ingredient_receptions() == []
    w = df.list_ingredient_receptions(z_cofnietymi=True)[0]
    assert w["reception_no"] == rec["reception_no"] and w["cancel_reason"] == "pomyłka"
    assert [x["ingredient_name"] for x in w["lines"]] == ["METAL 60CM", "MIX TEST"]
    with pytest.raises(HTTPException):
        svc.cofnij_przyjecie(rec["id"], "drugi raz")


def test_nie_cofnie_dostawy_z_ktorej_juz_brano(db):
    tul, mix = _seed()
    rec = _dostawa(tul, mix)
    execute("UPDATE ingredient_stock SET qty_available=49 WHERE reception_id=%s", (rec["id"],))
    with pytest.raises(HTTPException) as e:
        svc.cofnij_przyjecie(rec["id"], "pomyłka")
    assert e.value.status_code == 409 and _stan(tul) == 1000


def test_nie_cofnie_dostawy_z_zatwierdzonej_karty(db):
    tul, mix = _seed()
    rec = _dostawa(tul, mix)
    t = next(x for x in df.get_ingredient_reception(rec["id"])["lines"] if x["kind"] == "packaging")
    execute("INSERT INTO production_card_opening (lot_kind, lot_ref, remaining) VALUES ('reception_packaging', %s, 5)", (t["id"],))
    with pytest.raises(HTTPException) as e:
        svc.cofnij_przyjecie(rec["id"], "pomyłka")
    assert e.value.status_code == 409 and "Kar" in e.value.detail


# ── HACCP: instrukcja 1.3 oPRP ─────────────────────────────────────────

def _haccp(tul, mix, **kw):
    d = dict(haccp=True, documentNo="FV 1/2026")
    d.update(kw)
    return _dostawa(tul, mix, **d)


@pytest.mark.parametrize("zmiana,slowo", [
    (dict(documentNo=""), "dokument"),
    (dict(visualCheck=""), "Ocena"),
    (dict(visualCheck="N"), "uwag"),
    (dict(decision="N"), "uwag"),
])
def test_haccp_wymaga_kompletu(db, zmiana, slowo):
    tul, mix = _seed()
    with pytest.raises(HTTPException) as e:
        _haccp(tul, mix, **zmiana)
    assert e.value.status_code == 400 and slowo in e.value.detail
    assert _stan(tul) == 0


@pytest.mark.parametrize("linia,slowo", [
    (dict(batchNo="", expiryDate="2028-01-01"), "partii"),
    (dict(batchNo="L1", expiryDate=""), "termin"),
    (dict(batchNo="L1", expiryDate="2020-01-01"), "terminie"),
])
def test_haccp_przyprawa_z_partia_i_terminem(db, linia, slowo):
    tul, mix = _seed()
    with pytest.raises(HTTPException) as e:
        _haccp(tul, mix, lines=[dict(ingredientId=mix, qty=5, **linia)])
    assert e.value.status_code == 400 and slowo in e.value.detail


def test_haccp_tuleja_bez_partii_sol_bez_terminu_i_brak_dokumentu_z_uwaga(db):
    tul, mix = _seed()
    _haccp(tul, mix, documentNo="", notes="Dostawca dośle fakturę", lines=[
        dict(kind="packaging", packagingId=tul, qty=10),
        dict(ingredientId=mix, qty=5, batchNo="S1", noExpiry=True)])
    assert _stan(tul) == 10


def test_haccp_odmowa_z_powodem_nie_rusza_stanu(db):
    tul, mix = _seed()
    rec = _haccp(tul, mix, decision="N", visualCheck="N", notes="Mokre kartony", lines=[
        dict(kind="packaging", packagingId=tul, qty=10)])
    assert rec["decision"] == "N" and _stan(tul) == 0
    # co i ile odrzucono zostaje na dokumencie (ocena dostawcy)
    linie = df.list_ingredient_receptions()[0]["lines"]
    assert [(x["ingredient_name"], x["qty"]) for x in linie] == [("METAL 60CM", 10)]
    _poprawka(rec, documentNo="WZ 9")
    svc.cofnij_przyjecie(rec["id"], "pomyłka")
    assert len(df.list_ingredient_receptions(z_cofnietymi=True)[0]["lines"]) == 1


def _pracownik(kto, rola):
    from app.utils.passwords import hash_secret
    execute(f"INSERT INTO workers (id, name, role, active, pin_hash, {rola}) VALUES (%s,%s,'WORKER_GENERAL',true,%s,true)",
            (kto, kto.upper(), hash_secret("1234")))
    execute("INSERT INTO signature_samples (worker_id, png, created_at) VALUES (%s,'data:image/png;base64,AA',now())", (kto,))


def test_podpis_pin_i_uniewaznienie_po_zmianie(db):
    from app.services import signatures_service as pod
    tul, mix = _seed()
    rec = _haccp(tul, mix)
    _pracownik("w-mag", "can_sign_performed")
    with pytest.raises(HTTPException) as e:
        pod.sign("ingredient_reception", rec["id"], "wykonal", "w-mag", "9999")
    assert e.value.status_code == 403
    pod.sign("ingredient_reception", rec["id"], "wykonal", "w-mag", "1234")
    r = df.list_ingredient_receptions()[0]
    assert r["signatures"]["wykonal"]["signerName"] == "W-MAG"
    # zapis bez zmian nie rusza podpisu; zmiana ilości go unieważnia
    _poprawka(rec, documentNo="FV 1/2026")
    assert "wykonal" in df.list_ingredient_receptions()[0]["signatures"]
    t = next(x for x in df.get_ingredient_reception(rec["id"])["lines"] if x["kind"] == "packaging")
    _poprawka(rec, lines=[dict(id=t["id"], qty=900)])
    assert df.list_ingredient_receptions()[0]["signatures"] == {}
    dowod = pod.weryfikacja("ingredient_reception", rec["id"])
    assert "METAL 60CM" in dowod["tresc"] and dowod["signatures"][0]["active"] is False


def test_podpis_cofnietej_dostawy_odrzucony(db):
    from app.services import signatures_service as pod
    tul, mix = _seed()
    rec = _haccp(tul, mix)
    _pracownik("w-mag", "can_sign_performed")
    svc.cofnij_przyjecie(rec["id"], "pomyłka")
    with pytest.raises(HTTPException) as e:
        pod.sign("ingredient_reception", rec["id"], "wykonal", "w-mag", "1234")
    assert e.value.status_code == 409


def test_zmiana_idzie_na_zywo():
    from app.live_schema import TEMATY
    assert {"packaging", "ingredient_stock", "ingredient_receptions", "document_signatures"} <= set(TEMATY["opakowania"])
