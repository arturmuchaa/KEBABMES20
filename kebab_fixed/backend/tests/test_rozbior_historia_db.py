"""Historia rozbioru: cena 1 kg mięsa i wydajność dzień po dniu, okresy, dostawcy, stanowiska.

Zasada: te same kilogramy co `deboning_stats` (dzień = dzień pobrania w Polsce).
Cena 1 kg mięsa = ćwiartka + robocizna; pieniędzy za grzbiety i kości NIE odejmujemy,
żeby dni i miesiące dało się porównać. Dane fikcyjne; bez TEST_DATABASE_URL skip.
"""
import json

import pytest

from app.db import execute
from app.services.deboning_service import deboning_stats
from app.services.rozbior_historia_service import historia, koszt_miesa_partii
from app.utils.ids import cuid, now_iso


def _pracownik(wid, stawka=0.5, obsada=1):
    execute("INSERT INTO workers (id, name, role, rate_per_kg, crew_size) VALUES (%s,%s,'deboning',%s,%s)"
            " ON CONFLICT (id) DO UPDATE SET rate_per_kg=EXCLUDED.rate_per_kg", (wid, wid.upper(), stawka, obsada))


def _partia(no, cena=4.0, dostawca="Dostawca A"):
    execute(
        "INSERT INTO raw_batches (id, internal_batch_no, internal_batch_seq, supplier_name, kg_received,"
        " kg_available, status, material_type_id, material_name, price_per_kg, created_at)"
        " VALUES (%s,%s,%s,%s,5000,1000,'active','mat-cwiartka','Ćwiartka z kurczaka',%s,%s)"
        " ON CONFLICT (id) DO NOTHING", (f"rb-{no}", no, int(no), dostawca, cena, now_iso()))


def _wpis(dzien, no="850", kg_q=1000, kg_m=660, w="w1", typ="zs", status="complete", godz="08:00"):
    execute(
        "INSERT INTO deboning_entries (id, raw_batch_id, raw_batch_no, worker_id, worker_name, kg_quarter, kg_meat,"
        " yield_pct, meat_type, status, created_at, completed_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (cuid(), f"rb-{no}", no, w, w.upper(), kg_q, kg_m, kg_m / kg_q * 100, typ, status,
         f"{dzien}T{godz}:00+01:00", f"{dzien}T{godz}:00+01:00"))


def _uboczne(no, dzien, grzbiety, kosci):
    p = lambda kg: json.dumps([{"net": kg, "weighedAt": f"{dzien}T12:00:00+01:00"}])
    execute(
        "INSERT INTO batch_byproducts (raw_batch_id, raw_batch_no, quarter_kg, backs_kg, bones_kg, backs_pallets, bones_pallets)"
        " VALUES (%s,%s,1000,%s,%s,%s::jsonb,%s::jsonb)", (f"rb-{no}", no, grzbiety, kosci, p(grzbiety), p(kosci)))


def _dwa_dni():
    _pracownik("w1"); _pracownik("w2", 0.6)
    _partia("850", 4.0); _partia("851", 5.0, "Dostawca B")
    _wpis("2026-11-19", "850", 1000, 660)
    _uboczne("850", "2026-11-19", 190, 160)
    _wpis("2026-11-20", "850", 500, 325, "w2")
    _wpis("2026-11-20", "851", 1000, 650)


def _dzien(h, d):
    return next(x for x in h["dni"] if x["data"] == d)


def test_dzien_ma_te_same_kilogramy_co_statystyki(db):
    _dwa_dni()
    h = historia("2026-11-20", "2026-11-20")
    for d in ("2026-11-19", "2026-11-20"):
        s, x = deboning_stats(d, d)["summary"], _dzien(h, d)
        for k in ("kgQuarter", "kgMeat", "kgBacks", "kgBones", "missingKg"):
            assert x[k] == s[k], (d, k)
        assert round(x["meatCostPerKg"], 2) == s["meatCostPerKg"]


def test_cena_cwiartki_wazona_kilogramami(db):
    _dwa_dni()
    x = _dzien(historia("2026-11-20", "2026-11-20"), "2026-11-20")
    assert x["pricePerKg"] == 4.6667  # (500×4 + 1000×5) / 1500
    # (2000 + 5000 + 500×0,6 + 1000×0,5) / 975
    assert x["meatCostPerKg"] == 8.0


def test_sprzedaz_kosci_nie_obniza_ceny_miesa(db):
    _dwa_dni()
    przed = _dzien(historia("2026-11-20", "2026-11-20"), "2026-11-19")["meatCostPerKg"]
    execute("INSERT INTO wz_documents (id, number, lines) VALUES ('wz-1','WZ/1',%s::jsonb)",
            (json.dumps([{"stock_type": "byproduct", "batch_no": "850", "value": 300}]),))
    assert _dzien(historia("2026-11-20", "2026-11-20"), "2026-11-19")["meatCostPerKg"] == przed


def test_partia_bez_ceny_nie_zaniza(db):
    _pracownik("w1"); _partia("850", 4.0); _partia("852", None)
    _wpis("2026-11-20", "850", 1000, 660); _wpis("2026-11-20", "852", 1000, 650)
    x = _dzien(historia("2026-11-20", "2026-11-20"), "2026-11-20")
    assert x["pricePerKg"] == 4.0
    assert x["meatCostPerKg"] == round((4000 + 500) / 660, 4)
    assert x["kgBezCeny"] == 1000


def test_okresy_poprzedni_dzien_pracy_tydzien_i_miesiace(db):
    _dwa_dni()
    _wpis("2026-10-15", "850", 1000, 640)
    # Poniedziałek 23.11: „wczoraj” to ostatni dzień pracy, nie pusta niedziela.
    _wpis("2026-11-23", "851", 1000, 670)
    h = historia("2026-11-23", "2026-11-23")
    o = {x["klucz"]: x for x in h["okresy"]}
    assert (o["poprzedni"]["od"], o["poprzedni"]["do"]) == ("2026-11-20", "2026-11-20")
    assert (o["tydzien"]["od"], o["tydzien"]["do"]) == ("2026-11-16", "2026-11-22")
    assert (o["miesiac0"]["od"], o["miesiac0"]["do"]) == ("2026-11-01", "2026-11-23")
    assert o["miesiac1"]["od"] == "2026-10-01" and o["miesiac1"]["avgYield"] == 64.0
    assert o["miesiac2"]["kgMeat"] == 0 and o["miesiac2"]["meatCostPerKg"] is None
    assert o["tydzien"]["kgMeat"] == deboning_stats("2026-11-16", "2026-11-22")["summary"]["kgMeat"]
    assert h["okres"]["avgYield"] == 67.0


def test_dni_najwyzej_25_dni_pracy_przed_okresem(db):
    _pracownik("w1"); _partia("850")
    from datetime import date, timedelta
    for i in range(30):
        _wpis((date(2026, 10, 1) + timedelta(days=i)).isoformat())
    h = historia("2026-10-30", "2026-10-30")
    assert len(h["dni"]) == 26
    assert h["dni"][0]["data"] == "2026-10-05" and h["dni"][-1]["data"] == "2026-10-30"


def test_pobranie_w_toku_nie_wchodzi(db):
    _pracownik("w1"); _partia("850")
    _wpis("2026-11-20"); _wpis("2026-11-20", status="pending", kg_m=0)
    assert _dzien(historia("2026-11-20", "2026-11-20"), "2026-11-20")["kgQuarter"] == 1000


def test_dostawcy_z_calej_historii_dni(db):
    _dwa_dni()
    _partia("853", 4.0, "Dostawca C"); _partia("854", 4.0, "Dostawca C")
    _wpis("2026-11-20", "853", 1000, 660); _wpis("2026-11-20", "854", 30, 25)  # resztka nie rozciąga rozrzutu
    d = {x["dostawca"]: x for x in historia("2026-11-20", "2026-11-20")["dostawcy"]}
    a = d["Dostawca A"]
    assert (a["kgQuarter"], a["kgMeat"], a["kgBacks"], a["kgBones"]) == (1500, 985, 190, 160)
    assert a["pricePerKg"] == 4.0
    assert a["meatCostPerKg"] == round((6000 + 500 + 300) / 985, 4)
    assert a["partieMin"] == a["partieMax"] == 65.7
    assert d["Dostawca C"]["partieMin"] == d["Dostawca C"]["partieMax"] == 66.0


def test_stanowiska_kg_wiecej_lub_mniej_niz_z_tych_samych_partii(db):
    _pracownik("w1"); _pracownik("w2"); _partia("850")
    _wpis("2026-11-20", kg_q=1000, kg_m=670); _wpis("2026-11-20", kg_q=1000, kg_m=650, w="w2")
    # Mięso b/s ma własną normę: nie psuje wyniku stanowiska.
    _wpis("2026-11-20", kg_q=100, kg_m=52, w="w2", typ="bs")
    _wpis("2026-11-10", kg_q=1000, kg_m=600); _wpis("2026-11-10", kg_q=1000, kg_m=660, w="w2", godz="09:00")
    h = historia("2026-11-20", "2026-11-20")
    p = {x["workerId"]: x for x in h["stanowiska"]}
    assert p["w1"]["okresKg"] == 10.0 and p["w2"]["okresKg"] == -10.0
    # Dwa tygodnie: średnia partii 64,5% → w1 2000 kg dało 1270 zamiast 1290.
    assert p["w1"]["dwaTygodnieKg"] == -20.0 and p["w2"]["dwaTygodnieKg"] == 20.0
    assert h["stanowiskaOd"] == "2026-11-07"


def test_partie_okresu_z_cena(db):
    _dwa_dni()
    p = {x["partia"]: x for x in historia("2026-11-20", "2026-11-20")["partie"]}
    assert set(p) == {"850", "851"}
    assert p["851"]["dostawca"] == "Dostawca B" and p["851"]["pricePerKg"] == 5.0
    assert p["851"]["meatCostPerKg"] == round(5500 / 650, 4)


def test_koszt_miesa_partii_z_calego_rozbioru(db):
    _dwa_dni()
    k = koszt_miesa_partii(["850", "851", "999"])
    assert k == {"850": round((6000 + 500 + 300) / 985, 4), "851": round(5500 / 650, 4)}


def test_pusta_historia(db):
    h = historia("2026-11-20", "2026-11-20")
    assert h["dni"] == [] and h["dostawcy"] == [] and h["okres"]["kgQuarter"] == 0
    assert h["okres"]["avgYield"] is None


def test_zla_kolejnosc_dat_odrzucona(db):
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as e:
        historia("2026-11-21", "2026-11-20")
    assert e.value.status_code == 400
