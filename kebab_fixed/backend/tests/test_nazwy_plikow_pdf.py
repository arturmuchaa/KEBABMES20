"""Nazwa pliku PDF: skrócona nazwa klienta, jaki dokument, numer (właściciel 28.12.2026). Dane fikcyjne."""
import pytest

from app.utils import doc_pdf


@pytest.mark.parametrize("dok,klient,numer,plik", [
    ("WZ", "BAR TESTOWY", "WZ/49/12/26", "BAR TESTOWY WZ 49-12-26.pdf"),
    ("WM", "BAR", "WM/3/12/26", "BAR WM 3-12-26.pdf"),
    ("HDI do faktury", "BAR", "120/12/26", "BAR HDI do faktury 120-12-26.pdf"),
    ("FAKTURA", "A/B \"X\"", "FS 79/12/2026", "A B X FAKTURA FS 79-12-2026.pdf"),
    ("SALDO", "", "2026-12-28", "SALDO 2026-12-28.pdf"),
])
def test_nazwa(dok, klient, numer, plik):
    assert doc_pdf.doc_pdf_filename(dok, klient, numer) == plik


def test_skrocona_nazwa_klienta(monkeypatch):
    kartoteka = {"o1": {"name": "BAR SPÓŁKA Z O.O.", "display_name": "BAR", "client_name": "x"},
                 "o2": {"name": "RONDO", "display_name": "", "client_name": "x"}}
    monkeypatch.setattr(doc_pdf, "query_one", lambda sql, args: kartoteka.get(args[0]))
    assert [doc_pdf.krotka_nazwa_klienta(o, "ZAPAS") for o in ("o1", "o2", "o3")] == ["BAR", "RONDO", "ZAPAS"]
