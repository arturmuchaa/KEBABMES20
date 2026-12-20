"""Zamknięcie dnia — reszta przyprawionego per partia (spec 2026-12-20-zamkniecie-dnia).

Wieczorem przy partii: „Skończona” (stan 0, partia zamknięta, różnica = ubytek) albo
„Zostało X kg” (stan = X). Ubytek liczony od stanu w programie w chwili wpisu.
"""
from datetime import timedelta

from app.db import execute, query_all, query_one
from app.services import zamkniecie_dnia_service as svc
from app.services.finished_units_service import generate_units_from_plan_line, scan_produced

DZIEN = svc.dzis()
ALOK = '{"778": {"batch_id": "sm1", "kg": 140, "pieces": 4}}'


def _plan(pid='p1', lid='l1', no='PP/1', dzien=None, qty=4, allocation=ALOK):
    execute("INSERT INTO production_plans (id, plan_no, plan_date, status) VALUES (%s,%s,%s,'active')",
            (pid, no, (dzien or DZIEN).isoformat()))
    execute(
        "INSERT INTO production_plan_lines (id, plan_id, qty, kg_per_unit, total_kg, product_type_id, product_type_name, "
        " recipe_id, recipe_name, seasoned_batch_nos, client_name, batch_allocation) "
        "VALUES (%s,%s,%s,35,%s,'pt1','KEBAB','r1','TEST',ARRAY['778'],'Klient Test',%s::jsonb)",
        (lid, pid, qty, qty * 35, allocation))


def _partia(id_='sm1', nr='778', avail=500, reserved=140):
    execute("INSERT INTO seasoned_meat (id, batch_no, recipe_id, recipe_name, kg_produced, kg_available, kg_reserved, "
            "kg_used, status, production_day) VALUES (%s,%s,'r1','TEST',%s,%s,%s,0,'available',%s)",
            (id_, nr, avail, avail, reserved, DZIEN))


def _kody(lid='l1'):
    return [u['qr_code'] for u in query_all(
        "SELECT qr_code FROM finished_units WHERE plan_line_id=%s ORDER BY qr_seq", (lid,))]


def _sm(id_='sm1'):
    r = query_one("SELECT kg_available, kg_reserved FROM seasoned_meat WHERE id=%s", (id_,))
    return (float(r['kg_available']), float(r['kg_reserved'] or 0))


def _status(id_='sm1'):
    return query_one("SELECT status FROM seasoned_meat WHERE id=%s", (id_,))['status']


def _produced(id_='sm1'):
    return float(query_one("SELECT kg_produced FROM seasoned_meat WHERE id=%s", (id_,))['kg_produced'])


def _ruchy(id_, zrodlo):
    return [(r['movement_type'], float(r['qty'])) for r in query_all(
        "SELECT movement_type, qty FROM stock_movements WHERE batch_id=%s AND source_type=%s ORDER BY created_at, id",
        (id_, zrodlo))]


def _ruchy_netto(id_, zrodlo):
    r = query_one("SELECT COALESCE(SUM(qty),0) AS s FROM stock_movements WHERE batch_id=%s AND source_type=%s",
                  (id_, zrodlo))
    return round(float(r['s']), 3)


def _wpisy_aktywne(id_='sm1'):
    return query_all("SELECT * FROM zamkniecie_dnia_wpisy WHERE seasoned_id=%s AND anulowany_at IS NULL", (id_,))


def _dzien_z_dwoma_skanami():
    _partia()
    _plan()
    generate_units_from_plan_line("l1")
    for kod in _kody()[:2]:
        scan_produced(kod)


def test_sekcja_pokazuje_partie_zeskanowane_dzis(db):
    _dzien_z_dwoma_skanami()
    w = svc.przyprawione_dnia(DZIEN)
    assert [(r['partia'], r['zeszloKg'], r['zeszloSzt'], r['stanKg']) for r in w] == [('778', 70.0, 2, 430.0)]
    assert w[0]['wpis'] is None


def test_pusty_dzien_bez_partii(db):
    _partia()
    assert svc.przyprawione_dnia(DZIEN) == []


def test_skonczona_zeruje_zamyka_i_zapisuje_ubytek(db):
    _dzien_z_dwoma_skanami()
    r = svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    assert _sm()[0] == 0.0 and _status() == 'closed'
    assert r['wpis']['ubytekKg'] == 430.0
    assert r['wpis']['ubytekProc'] == round(430 / (70 + 430) * 100, 1)
    assert r['wpis']['skonczona'] is True and r['wpis']['kto'] == 'biuro'
    assert _ruchy('sm1', 'zamkniecie_dnia') == [('OUT', -430.0)]


def test_zostalo_x_kg_ustawia_stan(db):
    _dzien_z_dwoma_skanami()
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 400, 'biuro')
    assert _sm()[0] == 400.0 and r['wpis']['ubytekKg'] == 30.0 and _status() != 'closed'


def test_nadwyzka_ubytek_ujemny_kg_produced_bez_zmian(db):
    _dzien_z_dwoma_skanami()
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 450, 'biuro')
    assert r['wpis']['ubytekKg'] == -20.0 and _sm()[0] == 450.0 and _produced() == 500.0
    assert _ruchy('sm1', 'zamkniecie_dnia') == [('IN', 20.0)]


def test_poprawka_cofa_poprzedni_i_liczy_od_aktualnego_stanu(db):
    _dzien_z_dwoma_skanami()
    svc.zapisz_reszte(DZIEN, 'sm1', False, 400, 'biuro')
    scan_produced(_kody()[2])                     # 35 kg po wpisie
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 360, 'biuro')
    # cofnięty ubytek 30 → stan 430 − 35 = 395; nowy ubytek 395 − 360 = 35
    assert _sm()[0] == 360.0 and r['wpis']['ubytekKg'] == 35.0
    assert len(_wpisy_aktywne()) == 1
    assert _ruchy_netto('sm1', 'zamkniecie_dnia') == -35.0


def test_ponowny_identyczny_zapis_nie_dubluje(db):
    _dzien_z_dwoma_skanami()
    svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    assert _ruchy('sm1', 'zamkniecie_dnia') == [('OUT', -430.0)]
    assert len(_wpisy_aktywne()) == 1


def test_skonczona_zwalnia_rezerwacje_dnia_ostrzega_o_przyszlym_planie(db):
    _dzien_z_dwoma_skanami()                      # rezerwacja dnia: 140 − 70 zjedzone = 70
    jutro = DZIEN + timedelta(days=1)
    _plan('p2', 'l2', 'PP/2', jutro, qty=2, allocation='{"778": {"batch_id": "sm1", "kg": 70, "pieces": 2}}')
    generate_units_from_plan_line("l2")
    execute("UPDATE seasoned_meat SET kg_reserved = kg_reserved + 70 WHERE id='sm1'")
    r = svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    assert _sm()[1] == 70.0                       # zwolniona tylko rezerwacja dnia
    assert any('PP/2' in o and '778' in o and '2 szt' in o for o in r['ostrzezenia'])


def test_zostalo_mniej_niz_zarezerwowane_ostrzega(db):
    _dzien_z_dwoma_skanami()
    execute("UPDATE seasoned_meat SET kg_reserved = 300 WHERE id='sm1'")
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 120, 'biuro')
    assert any('zarezerwowane 300' in o and '120' in o for o in r['ostrzezenia'])


def test_wpis_rozlicza_brak_przyprawionego(db):
    _partia(avail=10, reserved=0)
    _plan()
    generate_units_from_plan_line("l1")
    kod = _kody()[0]
    scan_produced(kod)                            # brak 25 kg
    w = svc.przyprawione_dnia(DZIEN)
    assert w[0]['brakKg'] == 25.0
    svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    u = query_one("SELECT seasoned_brak_rozliczony_at FROM finished_units WHERE qr_code=%s", (kod,))
    assert u['seasoned_brak_rozliczony_at'] is not None


def test_rozliczony_brak_znika_z_planowania(db):
    from app.services import planowanie_service
    _partia(avail=10, reserved=0)
    _plan()
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    z = [x for x in planowanie_service.wskazniki()['zagrozenia'] if x['typ'] == 'brak_przyprawionego']
    assert z == []


def test_partia_zamknieta_po_spisie_zostalo_otwiera(db):
    _dzien_z_dwoma_skanami()
    execute("UPDATE seasoned_meat SET status='closed', kg_available=0, kg_reserved=0 WHERE id='sm1'")
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 12, 'biuro')
    assert _status() != 'closed' and _sm()[0] == 12.0 and r['wpis']['ubytekKg'] == -12.0


def test_partia_zamknieta_skonczona_tylko_wpis(db):
    _dzien_z_dwoma_skanami()
    execute("UPDATE seasoned_meat SET status='closed', kg_available=0, kg_reserved=0 WHERE id='sm1'")
    r = svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    assert r['wpis']['ubytekKg'] == 0.0 and _ruchy('sm1', 'zamkniecie_dnia') == []


def test_ujemna_waga_odrzucona(db):
    import pytest
    from fastapi import HTTPException
    _dzien_z_dwoma_skanami()
    with pytest.raises(HTTPException):
        svc.zapisz_reszte(DZIEN, 'sm1', False, -1, 'biuro')
    with pytest.raises(HTTPException):
        svc.zapisz_reszte(DZIEN, 'sm1', False, None, 'biuro')


def test_ostatni_dzien_ze_skanem(db):
    _dzien_z_dwoma_skanami()
    assert svc.ostatni_dzien_ze_skanem(DZIEN + timedelta(days=2)) == DZIEN
    assert svc.ostatni_dzien_ze_skanem(DZIEN + timedelta(days=20)) == DZIEN + timedelta(days=20)
