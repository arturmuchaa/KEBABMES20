"""Wybór pozycji na fakturę i WZ w oknie dokumentów (22.12.2026). Dane fikcyjne."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.services import dokumenty_przed_zaladunkiem_service as okno
from app.services import faktury_subiekt_service as fv
from app.services import split_documents_service as dokumenty
from app.services.loading_service import wystaw_z_kursu, zaladunek
from tests.partial_loading_helpers import finalize_loading
from tests.test_dokumenty_przed_zaladunkiem_db import FORMA, KLUCZ, PDF, zam  # noqa: F401
from tests.test_hdi_preliminary_db import scan


@pytest.fixture
def dwie(zam):  # noqa: F811
    """160 szt × 20 kg: 100 szt rodzaju „tx” i 60 szt rodzaju „th”; na aucie tak samo."""
    execute("INSERT INTO product_types (id, name, components) VALUES ('th','TAVUK HINDI','[{\"name\":\"Filet z kurczaka\",\"pct\":100}]') "
            "ON CONFLICT (id) DO UPDATE SET components=EXCLUDED.components, name=EXCLUDED.name")
    l1 = query_one("SELECT id FROM client_order_lines WHERE order_id='o1'")["id"]
    _kopia("client_order_lines", l1, "l-hindi", product_type_id="th", product_type_name="TAVUK HINDI", qty=60, total_kg=1200, position=9)
    execute("UPDATE client_order_lines SET qty=100, total_kg=2000 WHERE id=%s", (l1,))
    return l1


def _kopia(tabela, zrodlo, nowe_id, **zmiany):
    r = query_one(f"SELECT * FROM {tabela} WHERE id=%s", (zrodlo,))
    r = {**r, **zmiany, "id": nowe_id}
    from psycopg2.extras import Json
    execute(f"INSERT INTO {tabela} ({','.join(r)}) VALUES ({','.join(['%s'] * len(r))})",
            tuple(Json(v) if isinstance(v, (dict, list)) else v for v in r.values()))


def _faktura(szt, cel):
    linie = [{"product_type_id": l["product_type_id"], "recipe_id": l["recipe_id"], "price": 3}
             for l in fv.propozycja(KLUCZ, "o1", cel, szt)["lines"]]
    f = fv.zlec(KLUCZ, "o1", cel, "EUR", linie, "biuro", szt_fv=szt)
    fv.pobierz()
    fv.wynik(f["id"], {"numer": "FS 1/12/2026", "netto": cel * 3, "brutto": cel * 3, "pdf": PDF})
    return f


def test_okno_dostaje_pozycje_a_rozklad_nic_nie_zapisuje(dwie):
    [p] = okno.widok("o1")["pozycje"]
    assert [(l["id"], l["nazwa"][:11], l["qty"], l["qty_invoice"]) for l in p["linie"]][1] == ("l-hindi", "TAVUK HINDI", 60, None)
    r = fv.rozklad(KLUCZ, "o1", 1600, {"l-hindi": 0})
    assert r == {"szt": {dwie: 80, "l-hindi": 0}, "kg_fv": 1600.0, "kg_wz": 1600.0, "trafiono": True}
    assert query_all("SELECT 1 FROM client_order_lines WHERE qty_invoice IS NOT NULL") == []


def test_faktura_i_papiery_maja_dokladnie_wybrane_sztuki(dwie):
    szt = {dwie: 80, "l-hindi": 0}
    p = fv.propozycja(KLUCZ, "o1", 1600, szt)
    assert [(l["product_type_id"], l["kg"]) for l in p["lines"]] == [("tx", 1600.0)]
    f = _faktura(szt, 1600)
    assert fv.faktury_kursu(KLUCZ)[0]["szt"] == szt and f["szt"] == szt
    with pytest.raises(HTTPException) as e:                 # te same kg, inne pozycje niż na fakturze
        okno.wystaw("o1", 1600, "FS 1/12/2026", True, FORMA, {dwie: 50, "l-hindi": 30})
    assert e.value.status_code == 409
    okno.wystaw("o1", 1600, "FS 1/12/2026", True, FORMA)     # starsza PROTRIMA bez sztuk: bierzemy z faktury
    zapis = lambda: {r["id"]: r["qty_invoice"] for r in query_all("SELECT id, qty_invoice FROM client_order_lines")}
    assert zapis() == szt
    okno.wystaw("o1", 1600, "FS 1/12/2026", True, FORMA, szt)
    [wz] = query_all("SELECT lines FROM wz_documents WHERE split_scope IS NOT NULL")
    assert sum(int(l["qty"]) for l in wz["lines"] if "HINDI" in str(l).upper()) == 60
    dokumenty.wystaw_komplet_z_podzialu("o1", FORMA | {"invoice_no": "FS 1/12/2026"}, True)
    execute("UPDATE client_order_lines SET qty_invoice=30 WHERE id='l-hindi'")
    execute("UPDATE client_order_lines SET qty_invoice=50 WHERE id=%s", (dwie,))
    with pytest.raises(HTTPException):
        dokumenty.wystaw_komplet_z_podzialu("o1", FORMA | {"invoice_no": "FS 1/12/2026"}, True)


@pytest.mark.parametrize("szt", [{}, {"l-hindi": 0}, {"l-hindi": 61, "?": 0}, {"l-hindi": -1, "?": 0}, {"l-hindi": 0, "?": 0, "obca": 1}])
def test_sztuki_musza_pasowac_do_zamowienia(dwie, szt):
    szt = {dwie if k == "?" else k: v for k, v in szt.items()}
    for proba in (lambda: fv.propozycja(KLUCZ, "o1", 100, szt), lambda: okno.wystaw("o1", 100, "", True, FORMA, szt)):
        with pytest.raises(HTTPException) as e:
            proba()
        assert e.value.status_code == 409


def test_kurs_po_zaladunku_podpowiada_i_zachowuje_wybor(zam):  # noqa: F811
    l1 = query_one("SELECT id FROM client_order_lines WHERE order_id='o1'")["id"]
    okno.wystaw("o1", 1000, "", True, FORMA, {l1: 50})
    scan()
    kurs = finalize_loading("v1", ["o1"], plate="TEST 123")["loading_id"]
    [p] = zaladunek(kurs)["pozycje"]
    assert [(l["id"], l["qty"], l["qty_invoice"]) for l in p["linie"]] == [(l1, 160, 50)]
    d = wystaw_z_kursu(kurs, [{"order_id": "o1", "cel_kg": 1240, "invoice_no": "", "hdi_fv": True, "szt_fv": {l1: 62}}], FORMA)["orders"][0]
    assert d["wz"]["kg"] == 3200 - 1240
    assert zaladunek(kurs)["pozycje"][0]["linie"] == []      # po wystawieniu nie ma czego dzielić
