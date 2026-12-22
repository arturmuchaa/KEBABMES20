"""Zapas gotowych PDF-ów: ten sam papier rysujemy raz, a zmieniony albo niepełny — nigdy z zapasu."""
import json
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.db import execute
from app.services import pdf_zapas


@pytest.fixture
def zapas(db, monkeypatch, tmp_path):
    (tmp_path / "dist").mkdir()
    (tmp_path / "dist" / "index.html").write_text("v1")
    monkeypatch.setenv("PDF_ZAPAS_DIR", str(tmp_path / "zapas"))
    monkeypatch.setattr(pdf_zapas, "_wersja_ekranow", lambda: (tmp_path / "dist" / "index.html").read_text())
    rysowane = []

    def rysuj(url):
        rysowane.append(url)
        return zapas_obj["tresc"](len(rysowane))
    zapas_obj = {"tresc": lambda n: b"%PDF /Title (7/12/26) nr " + str(n).encode(), "rysowane": rysowane, "dist": tmp_path / "dist" / "index.html"}
    monkeypatch.setattr(pdf_zapas.pdf_render, "render_url_to_pdf", rysuj)
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, client_name, language, status, header, items, totals, issue_date) "
            "VALUES ('h1','7/12/26',7,'2612','ANADOLU','pl','wystawiony','{}',%s,'{}','22.12.2026')", (json.dumps([{"name": "A"}]),))
    return zapas_obj


def test_drugi_wydruk_z_zapasu(zapas):
    assert pdf_zapas.pdf_dokumentu("hdi", "h1") == pdf_zapas.pdf_dokumentu("hdi", "h1")
    assert len(zapas["rysowane"]) == 1


def test_zmiana_dokumentu_lub_ekranow_rysuje_od_nowa(zapas):
    pdf_zapas.pdf_dokumentu("hdi", "h1")
    execute("UPDATE hdi_documents SET items=%s WHERE id='h1'", (json.dumps([{"name": "B"}]),))
    assert b"nr 2" in pdf_zapas.pdf_dokumentu("hdi", "h1")
    execute("UPDATE hdi_documents SET status='anulowany' WHERE id='h1'")
    assert b"nr 3" in pdf_zapas.pdf_dokumentu("hdi", "h1")
    zapas["dist"].write_text("v2")
    assert b"nr 4" in pdf_zapas.pdf_dokumentu("hdi", "h1")


def test_niepelna_strona_nie_trafia_do_zapasu(zapas):
    zapas["tresc"] = lambda n: b"%PDF /Title (Kebab MES)"
    pdf_zapas.pdf_dokumentu("hdi", "h1")
    pdf_zapas.pdf_dokumentu("hdi", "h1")
    assert len(zapas["rysowane"]) == 2


def test_zmiana_w_trakcie_rysowania_nie_trafia_do_zapasu(zapas):
    def w_trakcie(n):
        if n == 1:
            execute("UPDATE hdi_documents SET client_name='EGE' WHERE id='h1'")
        return b"%PDF /Title (7/12/26)"
    zapas["tresc"] = w_trakcie
    for _ in range(3):
        pdf_zapas.pdf_dokumentu("hdi", "h1")
    assert len(zapas["rysowane"]) == 2


def test_tlo_przygotowuje_swieze_a_popsute_probuje_dwa_razy(zapas):
    widziane = {}
    assert pdf_zapas.przygotuj(list(pdf_zapas._swieze()), widziane) == 1
    assert pdf_zapas.przygotuj(list(pdf_zapas._swieze()), widziane) == 0
    pdf_zapas.pdf_dokumentu("hdi", "h1")
    assert len(zapas["rysowane"]) == 1
    zapas["tresc"] = lambda n: b"%PDF pusty"
    execute("UPDATE hdi_documents SET client_name='EGE' WHERE id='h1'")
    assert [pdf_zapas.przygotuj(list(pdf_zapas._swieze()), widziane) for _ in range(3)] == [1, 1, 0]


@pytest.mark.parametrize("rodzaj", list(pdf_zapas.RODZAJE))
def test_nieznany_dokument_404(zapas, rodzaj):
    with pytest.raises(Exception) as e:
        pdf_zapas.pdf_dokumentu(rodzaj, "nie-ma")
    assert getattr(e.value, "status_code", None) == 404


def test_poprawiony_dokument_widac_od_razu(zapas):
    przed = pdf_zapas._swieze()
    assert pdf_zapas._swieze() == przed and ("hdi", "h1") in przed
    execute("UPDATE hdi_documents SET client_name='EGE' WHERE id='h1'")
    assert pdf_zapas._swieze()[("hdi", "h1")] != przed[("hdi", "h1")]


def test_petla_rysuje_nowe_poprawione_i_po_podmianie_ekranow(zapas, monkeypatch):
    kroki = [lambda: None,
             lambda: execute("UPDATE hdi_documents SET client_name='EGE' WHERE id='h1'"),
             lambda: None,
             lambda: zapas["dist"].write_text("v2")]
    stany = []

    class Stop:
        def wait(self, s):
            stany.append(len(zapas["rysowane"]))
            if not kroki:
                return True
            kroki.pop(0)()
            return False
    pdf_zapas._petla(Stop())
    assert stany == [0, 1, 2, 2, 3]


def test_wydruk_czeka_na_pdf_robiony_w_tle(zapas):
    def wolno(n):
        time.sleep(0.5)
        return b"%PDF /Title (7/12/26)"
    zapas["tresc"] = wolno
    with ThreadPoolExecutor(3) as p:
        assert len({f.result() for f in [p.submit(pdf_zapas.pdf_dokumentu, "hdi", "h1") for _ in range(3)]}) == 1
    assert len(zapas["rysowane"]) == 1
