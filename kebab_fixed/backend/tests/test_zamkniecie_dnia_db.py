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


def test_nadwyzka_ubytek_ujemny_podnosi_kg_produced(db):
    _dzien_z_dwoma_skanami()
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 450, 'biuro')
    assert r['wpis']['ubytekKg'] == -20.0 and _sm()[0] == 450.0 and _produced() == 520.0 and _bilans_ok()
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
    execute("UPDATE seasoned_meat SET status='closed', kg_available=0, kg_used=kg_produced, kg_reserved=0 WHERE id='sm1'")
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 12, 'biuro')
    assert _status() != 'closed' and _sm()[0] == 12.0 and r['wpis']['ubytekKg'] == -12.0


def test_partia_zamknieta_skonczona_tylko_wpis(db):
    _dzien_z_dwoma_skanami()
    execute("UPDATE seasoned_meat SET status='closed', kg_available=0, kg_used=kg_produced, kg_reserved=0 WHERE id='sm1'")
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


# ── Task 2: przegląd dnia, akcje, „Dzień zamknięty” ──────────────────────

PUSTY = DZIEN + timedelta(days=30)


def test_przeglad_pustego_dnia(db):
    p = svc.przeglad_dnia(PUSTY)
    assert p['doZrobienia'] == 0 and p['zamkniety'] is None
    assert all(p[k] == [] for k in ('przyprawione', 'plany', 'masowanie', 'rozbior', 'zaladunki'))


def test_plan_z_niezrobionymi(db):
    _dzien_z_dwoma_skanami()
    execute("UPDATE production_plan_lines SET qty_done=2 WHERE id='l1'")
    p = svc.przeglad_dnia(DZIEN)
    assert [(x['planNo'], x['zrobione'], x['razem'], x['moznaUsunac']) for x in p['plany']] == [('PP/1', 2, 4, False)]
    assert p['doZrobienia'] >= 2                  # plan + partia bez wpisu


def test_plan_bez_zrobionych_mozna_usunac(db):
    _partia()
    _plan()
    assert svc.przeglad_dnia(DZIEN)['plany'][0]['moznaUsunac'] is True


def test_masowanie_otwarte_do_dnia(db):
    execute("INSERT INTO mixing_orders (id, order_no, plan_date, status, recipe_name, machine_id) "
            "VALUES ('mo1','MO/1',%s,'in_progress','TEST',3), ('mo2','MO/2',%s,'done','TEST',NULL), "
            "('mo3','MO/3',%s,'planned','TEST',NULL)",
            (DZIEN, DZIEN, DZIEN + timedelta(days=1)))
    m = svc.przeglad_dnia(DZIEN)['masowanie']
    assert [(x['orderNo'], x['status']) for x in m] == [('MO/1', 'in_progress')]


def test_rozbior_otwarty(db):
    execute("INSERT INTO deboning_entries (id, raw_batch_no, status, worker_name, created_at) "
            "VALUES ('de1','R/1','pending','Jan',now()), ('de2','R/2','complete','Jan',now())")
    assert [x['id'] for x in svc.przeglad_dnia(DZIEN)['rozbior']] == ['de1']


def test_zaladunek_otwarty(db):
    execute("INSERT INTO vehicles (id, name, plate) VALUES ('zd-v1','Auto 1','XX 12345') ON CONFLICT (id) DO NOTHING")
    execute("INSERT INTO client_orders (id, order_no, status) VALUES ('o1','Z/1','active'), ('o2','Z/2','done')")
    execute("INSERT INTO vehicle_loading_orders (id, vehicle_id, order_id, position, color_index) "
            "VALUES ('vl1','zd-v1','o1',0,0), ('vl2','zd-v1','o2',1,1)")
    z = svc.przeglad_dnia(DZIEN)['zaladunki']
    assert len(z) == 1 and z[0]['vehicleId'] == 'zd-v1' and 'Z/1' in z[0]['opis'] and 'Z/2' not in z[0]['opis']


def test_przenies_wszystkie_plany(db):
    _dzien_z_dwoma_skanami()
    execute("UPDATE production_plan_lines SET qty_done=2 WHERE id='l1'")
    wynik = svc.przenies_wszystkie_plany(DZIEN)
    assert wynik['przeniesiono'] == 1
    assert svc.przeglad_dnia(DZIEN)['plany'] == []


def test_zamknij_dzien_zapisuje_i_nie_blokuje(db):
    _dzien_z_dwoma_skanami()
    z = svc.zamknij_dzien(DZIEN, 'biuro')
    assert z['otwarte'] == svc.przeglad_dnia(DZIEN)['doZrobienia'] and z['kto'] == 'biuro'
    scan_produced(_kody()[3])                     # skan po zamknięciu działa
    assert svc.przeglad_dnia(DZIEN)['zamkniety']['kto'] == 'biuro'
    z2 = svc.zamknij_dzien(DZIEN, 'kierownik')    # ponowne zamknięcie nadpisuje
    assert z2['kto'] == 'kierownik'


def test_ostrzezenia_dnia_z_planowania(db):
    _partia(avail=10, reserved=0)
    _plan()
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    o = svc.przeglad_dnia(DZIEN)['ostrzezenia']
    assert any(x['typ'] == 'brak_przyprawionego' for x in o)


def test_route_funkcje(db):
    from app.routes import zamkniecie_dnia as route
    p = route.przeglad(dzien=PUSTY.isoformat())
    assert p['dzien'] == PUSTY.isoformat()
    z = route.zamknij(route.Dzien(dzien=PUSTY.isoformat()), _Req())
    assert z['otwarte'] == 0
    import pytest
    from fastapi import HTTPException
    with pytest.raises(HTTPException):
        route.przeglad(dzien='zła-data')


class _Req:
    class state:
        subject = {"name": "biuro"}


# ── Poprawki po przeglądzie ──────────────────────────────────────────────

def test_potwierdzenie_dnia_po_wpisie_nie_zdejmuje_drugi_raz(db):
    from app.models.production import FinishDayDto, FinishDayEntry
    from app.services.finished_goods_service import finish_day
    _dzien_z_dwoma_skanami()                      # 2 z 4 sztuk zeskanowane, stan 430
    svc.zapisz_reszte(DZIEN, 'sm1', False, 400, 'biuro')
    wpis = FinishDayEntry(plan_line_id="l1", qty=4, kg_per_unit=35, packaging_id="", product_type_id="pt1",
                          product_type_name="KEBAB", recipe_id="r1", recipe_name="TEST", client_name="Klient Test",
                          seasoned_batch_nos=["778"], worker_names=["DAWID"])
    finish_day(FinishDayDto(plan_id="p1", entries=[wpis]))
    assert _sm()[0] == 400.0                      # waga z wieczora jest prawdą
    assert _ruchy('sm1', 'plan') == []


def test_zapis_blokuje_najpierw_linie_potem_partie(db, monkeypatch):
    """Ta sama kolejność blokad co skan sztuki (linia → partia) — bez zakleszczenia z halą."""
    _dzien_z_dwoma_skanami()
    zapytania = []
    import app.services.zamkniecie_dnia_service as m
    for nazwa in ('cx_query_one', 'cx_query_all'):
        oryg = getattr(m, nazwa)
        def owin(conn, sql, params=None, _o=oryg):
            if 'FOR UPDATE' in sql:
                zapytania.append(sql)
            return _o(conn, sql, params)
        monkeypatch.setattr(m, nazwa, owin)
    svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    assert zapytania and 'production_plan_lines' in zapytania[0]


def _bilans_ok(id_='sm1'):
    r = query_one("SELECT kg_produced, kg_used, kg_available FROM seasoned_meat WHERE id=%s", (id_,))
    return abs(float(r['kg_produced'] or 0) - float(r['kg_used'] or 0) - float(r['kg_available'] or 0)) < 0.01


def test_bilans_partii_zgadza_sie_po_kazdym_wpisie(db):
    """Na produkcji jest CHECK seasoned_balance_ck: wyprodukowane − zużyte − dostępne = 0."""
    _dzien_z_dwoma_skanami()
    execute("UPDATE seasoned_meat SET kg_used=70 WHERE id='sm1'")   # stan po 2 skanach: 500 − 70 = 430
    assert _bilans_ok()
    svc.zapisz_reszte(DZIEN, 'sm1', False, 400, 'biuro')            # ubytek
    assert _bilans_ok()
    svc.zapisz_reszte(DZIEN, 'sm1', False, 450, 'biuro')            # poprawka na nadwyżkę
    assert _bilans_ok() and _sm()[0] == 450.0
    svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')            # poprawka na skończoną
    assert _bilans_ok() and _sm()[0] == 0.0
