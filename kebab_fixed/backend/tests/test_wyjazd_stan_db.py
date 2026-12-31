"""Kalendarz planera: co zostało do zrobienia przed wyjazdem (właściciel 31.12.2026)."""
from datetime import date

from app.db import execute
from app.services import planowanie_service as svc
from app.services.wyjazd_stan import stan_wyjazdow

from tests.test_planowanie_db import DZIS, dzis, seed  # noqa: F401

PUSTY = {'brakKg': 0.0, 'doSpakowaniaKg': 0.0, 'doSpakowaniaKartonow': 0, 'bezRozpisuKg': 0.0,
         'doMrozniKartonow': 0, 'doPoprawyKartonow': 0, 'naAucie': False}


def karton(nr, szt, status, linia='l1', wspolny=None):
    execute("INSERT INTO order_pallets(id, order_id, pallet_no, status, wspolny_id) VALUES (%s,'o1',%s,%s,%s)",
            (f'k{nr}', nr, status, wspolny))
    execute("INSERT INTO order_pallet_items(id, pallet_id, order_line_id, qty) VALUES (%s,%s,%s,%s)",
            (f'i{nr}', f'k{nr}', linia, szt))


def stan(gotowe=100, szt=100, status='confirmed'):
    linia = {'id': 'l1', 'qty': szt, 'kg_per_unit': 15, 'fulfillment': {'remaining_kg': (szt - gotowe) * 15}}
    return stan_wyjazdow([{'id': 'o1', 'status': status, 'lines': [linia]}])['o1']


def test_wszystko_w_mrozni_to_gotowe(db):
    seed(); karton(1, 60, 'cold_storage'); karton(2, 40, 'loaded')
    assert stan() == PUSTY


def test_towar_jest_ale_kartony_niezrobione(db):
    seed(); karton(1, 40, 'cold_storage'); karton(2, 30, 'created'); karton(3, 30, 'packing')
    assert stan() == {**PUSTY, 'doSpakowaniaKg': 900.0, 'doSpakowaniaKartonow': 2}


def test_brak_towaru_nie_liczy_sie_do_spakowania(db):
    seed(); karton(1, 40, 'cold_storage'); karton(2, 60, 'created')
    assert stan(gotowe=80) == {**PUSTY, 'brakKg': 300.0, 'doSpakowaniaKg': 600.0, 'doSpakowaniaKartonow': 1}


def test_nic_nie_zrobione_to_sam_brak(db):
    seed(); karton(1, 100, 'created')
    assert stan(gotowe=0) == {**PUSTY, 'brakKg': 1500.0}


def test_bez_rozpisu_na_kartony(db):
    seed(); karton(1, 40, 'cold_storage')
    assert stan(gotowe=90) == {**PUSTY, 'brakKg': 150.0, 'bezRozpisuKg': 750.0}


def test_sztuki_juz_zeskanowane_do_kartonu_nie_czekaja(db):
    seed(); karton(1, 100, 'packing')
    for i in range(20):
        execute("INSERT INTO finished_units(id, qr_code, weight_kg, status, pallet_id) VALUES (%s,%s,15,'packed','k1')",
                (f'u{i}', f'q{i}'))
    assert stan()['doSpakowaniaKg'] == 1200.0


def test_pelny_karton_czeka_na_mroznie(db):
    seed(); karton(1, 100, 'packed')
    assert stan() == {**PUSTY, 'doMrozniKartonow': 1}


def test_ujecie_z_kartonu_do_poprawy(db):
    seed(); karton(1, 100, 'cold_storage')
    execute("INSERT INTO carton_ujecia(id, pallet_id, order_line_id, qty, tryb, kg_per_unit) VALUES ('x','k1','l1',2,'dorob',15)")
    assert stan() == {**PUSTY, 'doPoprawyKartonow': 1}


def test_na_aucie(db):
    seed(); karton(1, 100, 'loaded')
    assert stan() == {**PUSTY, 'naAucie': True}


def test_wspolny_karton_to_jedno_pudlo(db):
    seed(); karton(1, 50, 'created', wspolny='w'); karton(2, 50, 'created', wspolny='w')
    assert stan()['doSpakowaniaKartonow'] == 1


def test_karton_magazynowy_dopiety_do_zamowienia(db):
    seed()
    execute("INSERT INTO stock_cartons(id, carton_no, status, linked_order_id, cold_storage_at) VALUES ('s1',9001,'packed','o1',now())")
    execute("INSERT INTO stock_carton_lines(id, carton_id, kg_per_unit, target_qty, packed_qty) VALUES ('sl','s1',15,100,100)")
    assert stan() == PUSTY


def test_widok_podaje_stan_tylko_dla_niewyslanych(db, dzis):
    seed()
    w = next(d for d in svc.widok(DZIS, 5)['dni'] if d['data'] == '2026-12-18')['wyjazdy'][0]
    assert w['stan']['brakKg'] == 1500.0
    execute("UPDATE client_orders SET status='done' WHERE id='o1'")
    w = next(d for d in svc.widok(DZIS, 5)['dni'] if d['data'] == '2026-12-18')['wyjazdy'][0]
    assert w['stan'] is None
