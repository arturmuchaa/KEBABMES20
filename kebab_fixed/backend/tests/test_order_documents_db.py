"""Wszystkie dokumenty zamówienia w jednym miejscu (właściciel 13.11.2026):
„jak wejdę w zamówienie zrealizowane, w sekcji dokumenty wszystkie dokumenty
wystawione do tego zamówienia — tam jest tylko WM/WZ, a chciałbym wszystkie".

Wymaga TEST_DATABASE_URL (patrz conftest), inaczej skip.
"""
import pytest
from fastapi import HTTPException

from app.db import execute
from app.services import orders_service
from tests.test_finalize_loading_db import _klient, _receptura, _zamowienie


def _dokumenty():
    execute("INSERT INTO wz_documents (id, number, seq, year_month, source_type, source_id, status, doc_series, issued_date, created_at) VALUES "
            "('w1','WM/1/11/26',1,'2611','order','o1','wstepny','WM','2026-11-12','2026-11-12 10:00+00'),"
            "('w2','WZ/7/11/26',2,'2611','order','o1','wstepny','WZ','2026-11-12','2026-11-12 10:01+00'),"
            "('w3','WZ/8/11/26',3,'2611','order','o1','anulowany','WZ','2026-11-12','2026-11-12 10:02+00'),"
            "('w9','WZ/9/11/26',4,'2611','order','inne','wstepny','WZ','2026-11-12','2026-11-12 10:03+00')")
    execute("INSERT INTO hdi_documents (id, number, seq, year_month, order_id, status, scope, issue_date, created_at) VALUES "
            "('h1','HDI/1/11/26',1,'2611','o1','wstepny','calosc','2026-11-12','2026-11-12 10:04+00'),"
            "('h2','HDI/2/11/26',2,'2611','o1','wstepny','fv','2026-11-12','2026-11-12 10:05+00')")
    execute("INSERT INTO cmr_documents (id, number, seq, order_id, status, scope, issue_date, created_at) VALUES "
            "('c1','CMR/1/11/26',1,'o1','wystawiony','fv','2026-11-12','2026-11-12 10:06+00')")


def test_dokumenty_zamowienia_wm_wz_hdi_cmr_bez_anulowanych_i_obcych(db):
    _klient(); _receptura(); _zamowienie()
    _dokumenty()
    d = orders_service.order_documents('o1')
    assert (d['order_id'], d['order_no'], d['client_id']) == ('o1', 'YALCIN/Z/4/09/26', 'c1')
    assert [(w['number'], w['doc_series']) for w in d['wz']] == [('WM/1/11/26', 'WM'), ('WZ/7/11/26', 'WZ')]
    assert [(h['number'], h['scope']) for h in d['hdi']] == [('HDI/1/11/26', 'calosc'), ('HDI/2/11/26', 'fv')]
    assert [(c['number'], c['scope'], c['date']) for c in d['cmr']] == [('CMR/1/11/26', 'fv', '2026-11-12')]
    assert d['wz'][0]['date'] == '2026-11-12'
    assert d['rozliczenia_otwarte'] is False


def test_dokumenty_nieistniejacego_zamowienia_404(db):
    with pytest.raises(HTTPException) as e:
        orders_service.order_documents('brak')
    assert e.value.status_code == 404


def _faktura_subiekt(fid, numer, order='o1', client='c1', status='wystawiona', pdf=b'%PDF'):
    execute("INSERT INTO faktury_subiekt (id, loading_id, order_id, client_id, currency, wdt, cel_kg, kg, lines, net_value, status, invoice_no, pdf, issued_at) "
            "VALUES (%s,%s,%s,%s,'EUR',true,1,1,'[]',1,%s,%s,%s,'2026-11-12 12:00+00')", (fid, f"k-{fid}", order, client, status, numer, pdf))


def test_faktury_z_subiekta_tylko_wystawione_z_pdf(db):
    _klient(); _receptura(); _zamowienie()
    _faktura_subiekt('f1', 'FS 1/11/2026'); _faktura_subiekt('f2', 'FS 2/11/2026')
    _faktura_subiekt('f3', 'FS 3/11/2026', pdf=None); _faktura_subiekt('f4', '', status='anulowana'); _faktura_subiekt('f5', 'FS 5/11/2026', order='inne')
    assert [(f['id'], f['number'], f['date']) for f in orders_service.order_documents('o1')['faktury']] == [
        ('f1', 'FS 1/11/2026', '2026-11-12'), ('f2', 'FS 2/11/2026', '2026-11-12')]


def test_kurs_zamowienia_takze_po_wydrukowaniu_najnowszy(db):
    """Biuro zdjęło wyjazd z pulpitu, a klient zmienił zdanie — do papierów kursu nadal da się wejść."""
    _klient(); _receptura(); _zamowienie()
    assert orders_service.order_documents('o1')['kurs'] is None
    execute("INSERT INTO loadings (id, plate, finished_at, printed_at) VALUES "
            "('k1','KR1','2026-11-10 10:00+00','2026-11-10 11:00+00'),('k2','KR2','2026-11-12 10:00+00','2026-11-12 11:00+00')")
    execute("INSERT INTO loading_orders (loading_id, order_id) VALUES ('k1','o1'),('k2','o1')")
    assert orders_service.order_documents('o1')['kurs'] == {"id": "k2", "plate": "KR2"}
