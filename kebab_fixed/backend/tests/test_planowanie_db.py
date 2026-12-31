"""Planowanie: widok dni z prawdziwych zamówień, pokrycia i kalendarza."""
from datetime import date

import pytest

from app.db import execute, query_one
from app.services import planowanie_service as svc
from app.services.planowanie.kalendarz import Kalendarz

DZIS = date(2026, 12, 14)   # poniedziałek


@pytest.fixture
def dzis(monkeypatch, db):
    execute("DELETE FROM app_settings WHERE key='planowanie'")
    execute("DELETE FROM kalendarz_dzialow")
    monkeypatch.setattr(svc, '_dzis', lambda: DZIS)
    return DZIS


def seed(wyjazd='2026-12-18', qty=100):
    execute("INSERT INTO clients(id, code, name) VALUES ('c1','TK','TEST KLIENT A') ON CONFLICT DO NOTHING")
    execute("INSERT INTO recipes(id, name) VALUES ('rb','BEYAZ TEST') ON CONFLICT DO NOTHING")
    execute("INSERT INTO ingredients(id, name, unit, is_unlimited) VALUES ('woda','Woda','l',true) ON CONFLICT DO NOTHING")
    execute("INSERT INTO recipe_ingredients(id, recipe_id, ingredient_id, qty_per_100kg, unit) "
            "VALUES ('ri1','rb','woda',50,'l') ON CONFLICT DO NOTHING")
    execute("INSERT INTO client_orders(id, order_no, client_id, client_name, status, order_date, delivery_date) "
            "VALUES ('o1','Z/1','c1','TEST KLIENT A','confirmed','2026-12-10',%s)", (wyjazd,))
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES ('l1','o1',%s,15,'rb')", (qty,))


def _dzien(w, iso):
    return next(d for d in w['dni'] if d['data'] == iso)


def test_przydzial_na_wlasciwy_dzien(db, dzis):
    seed()
    w = svc.widok(DZIS, 5)
    # masownia nie stoi: od dziś (pon), produkcja wt; wyjazd pt
    assert _dzien(w, '2026-12-14')['masowanieDoZaplanowaniaKg'] == 1000.0
    assert _dzien(w, '2026-12-15')['produkcjaDoZaplanowaniaKg'] == 1500.0
    assert _dzien(w, '2026-12-16')['masowanieDoZaplanowaniaKg'] == 0.0
    assert _dzien(w, '2026-12-18')['wyjazdy'][0]['orderNo'] == 'Z/1'
    assert w['ustawienia'] == {'celKg': 8000.0, 'maxKg': 9000.0}


def test_wolny_polprodukt_zmniejsza_potrzebe(db, dzis):
    seed()
    execute("INSERT INTO seasoned_meat(id, batch_no, recipe_id, kg_produced, kg_available) "
            "VALUES ('sm1','PP/1','rb',600,600)")
    w = svc.widok(DZIS, 5)
    assert _dzien(w, '2026-12-14')['masowanieDoZaplanowaniaKg'] == 600.0


def test_stare_mieso_przyprawione_nie_pokrywa(db, dzis):
    """Przyprawione starsze niż 3 dni to nieaktualny zapis, nie zapas."""
    seed()
    execute("INSERT INTO seasoned_meat(id, batch_no, recipe_id, kg_produced, kg_available, production_day) "
            "VALUES ('sm-stare','PP/S','rb',600,600,'2026-12-10')")
    assert _dzien(svc.widok(DZIS, 5), '2026-12-14')['masowanieDoZaplanowaniaKg'] == 1000.0
    execute("UPDATE seasoned_meat SET production_day='2026-12-11' WHERE id='sm-stare'")
    assert _dzien(svc.widok(DZIS, 5), '2026-12-14')['masowanieDoZaplanowaniaKg'] == 600.0


def test_wyjazd_wczoraj_nie_zdazy(db, dzis):
    seed(wyjazd='2026-12-13')
    w = svc.widok(DZIS, 5)
    assert [o['typ'] for o in w['ostrzezenia']] == ['nie_zdazy']


def test_pracujaca_sobota_i_ustawienia(db, dzis):
    seed(wyjazd='2026-12-21', qty=1000)        # 15 000 kg wyrobu = 10 000 kg mięsa
    svc.zapisz_ustawienia(4000, 4500)
    w = svc.widok(DZIS, 7)
    assert [_dzien(w, d)['masowanieDoZaplanowaniaKg'] for d in ('2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17')] == [4000.0, 4000.0, 2000.0, 0.0]
    assert _dzien(w, '2026-12-19')['masowanieDoZaplanowaniaKg'] == 0.0
    svc.zapisz_dzien(date(2026, 12, 19), 'masownia', True)
    w = svc.widok(DZIS, 7)
    # wyjazd pon: produkcja sob → masowanie sob nie jest „przed” produkcją sob,
    # więc sobota przydaje się tylko jako dzień wcześniejszy dla produkcji… niedz. nie ma
    assert _dzien(w, '2026-12-19')['pracuje']['masownia'] is True
    kal = svc.kalendarz_miesiaca('2026-12')
    sob = next(d for d in kal['dni'] if d['data'] == '2026-12-19')
    assert sob['pracuje']['masownia'] is True and sob['zmienione']['masownia'] is True
    svc.zapisz_dzien(date(2026, 12, 19), 'masownia', None)
    assert next(d for d in svc.kalendarz_miesiaca('2026-12')['dni'] if d['data'] == '2026-12-19')['zmienione']['masownia'] is False


def test_zle_ustawienia(db):
    with pytest.raises(Exception):
        svc.zapisz_ustawienia(9000, 8000)


def test_bilans_miesa_brak_pierwszego_dnia(db, dzis):
    seed()       # 1000 kg mięsa z/s na dziś (pon 14.12), w chłodni nic
    execute("INSERT INTO recipes(id, name) VALUES ('rpusta','BEZ SKLADU')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id) VALUES ('l2','o1',10,10,'rpusta')")
    w = svc.widok(DZIS, 5)
    sr = _dzien(w, '2026-12-14')['mieso']
    assert sr['rodzaje'][0]['potrzeba'] == 1000 and sr['rodzaje'][0]['brak'] == 1000
    typy = [o['typ'] for o in w['ostrzezenia']]
    assert 'brak_receptury' in typy
    # najbliższy dzień z potrzebą (dziś) jest „twardy”
    assert sr['twarde'] is True and 'brak_miesa' in typy


def test_potrzeby_z_paletami_z_rozpisu(db, dzis):
    from app.services.planowanie.kalendarz import Kalendarz
    seed(qty=100)                       # 100 × 15 kg
    execute("INSERT INTO order_pallets(id, order_id, pallet_no) VALUES ('p1','o1',1), ('p2','o1',2)")
    execute("INSERT INTO order_pallet_items(id, pallet_id, order_line_id, qty) VALUES "
            "('i1','p1','l1',40), ('i2','p2','l1',40)")
    pot, _o, _z = svc.potrzeby(DZIS, Kalendarz())
    assert [(b.etykieta, b.kg_wyrobu, b.kg_miesa) for b in pot[0].bloki] == [
        ('P1', 600, 400), ('P2', 600, 400), ('bez palety', 300, 200)]
    assert pot[0].kg_wyrobu == 1500 and pot[0].kg_miesa == 1000


def test_mieso_wg_rodzaju_kebaba_nie_receptury(db, dzis):
    """Ta sama receptura jako mix 95/5 i jako samo udko: filet tylko do sztuk mix,
    także gdy mix jest pierwszą pozycją, a udko w drugim zamówieniu (29.12.2026)."""
    execute("INSERT INTO product_types(id, name, components) VALUES "
            "('ptm','MIX 95/5','[{\"materialTypeId\":\"mat-mieso-zs\",\"name\":\"Mieso z/s\",\"pct\":95},"
            "{\"materialTypeId\":\"mat-filet-kurczak\",\"name\":\"Filet\",\"pct\":5}]'),"
            "('ptu','UDO','[{\"materialTypeId\":\"mat-mieso-zs\",\"name\":\"Mieso z/s\",\"pct\":100}]')")
    seed(qty=40)                        # mix: 600 kg wyrobu = 400 kg mięsa
    execute("UPDATE client_order_lines SET product_type_id='ptm' WHERE id='l1'")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id, product_type_id, position) "
            "VALUES ('l2','o1',60,15,'rb','ptu',1)")
    execute("INSERT INTO client_orders(id, order_no, client_name, delivery_date, status) "
            "VALUES ('o2','Z/2','KLIENT B','2026-12-18','confirmed')")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id, product_type_id) "
            "VALUES ('l3','o2',100,15,'rb','ptu')")
    r = {x['rodzaj']: x['potrzeba'] for x in _dzien(svc.widok(DZIS, 5), '2026-12-14')['mieso']['rodzaje']}
    assert r == {'mat-filet-kurczak': 20, 'mat-mieso-zs': 1980}


def test_przyprawione_najpierw_na_samo_udko_mix_zostaje(db, dzis):
    """Przyprawione z samego udka nie zdejmuje potrzeby na filet, choć mix jest pierwszy na zamówieniu."""
    execute("INSERT INTO product_types(id, name, components) VALUES "
            "('ptm','MIX 95/5','[{\"materialTypeId\":\"mat-mieso-zs\",\"name\":\"Mieso z/s\",\"pct\":95},"
            "{\"materialTypeId\":\"mat-filet-kurczak\",\"name\":\"Filet\",\"pct\":5}]'),"
            "('ptu','UDO','[{\"materialTypeId\":\"mat-mieso-zs\",\"name\":\"Mieso z/s\",\"pct\":100}]')")
    seed(qty=40)                        # mix 600 kg, udko 900 kg
    execute("UPDATE client_order_lines SET product_type_id='ptm' WHERE id='l1'")
    execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id, product_type_id, position) "
            "VALUES ('l2','o1',60,15,'rb','ptu',1)")
    execute("INSERT INTO seasoned_meat(id, batch_no, recipe_id, kg_produced, kg_available, production_day) "
            "VALUES ('sm1','PP/1','rb',900,900,'2026-12-13')")
    r = {x['rodzaj']: x['potrzeba'] for x in _dzien(svc.widok(DZIS, 5), '2026-12-14')['mieso']['rodzaje']}
    assert r == {'mat-filet-kurczak': 20, 'mat-mieso-zs': 380}


def test_zamowienie_bez_terminu_wchodzi_do_planu(db, dzis):
    """Właściciel 31.12.2026: jest wolne mięso i moc, a nic pilniejszego nie czeka."""
    seed()
    execute("UPDATE client_orders SET delivery_date=NULL WHERE id='o1'")
    pot, _o, _z = svc.potrzeby(DZIS, Kalendarz())
    assert [(p.order_id, p.wyjazd) for p in pot] == [('o1', None)]
    w = svc.widok(DZIS, 5)
    assert w['przydzialy'] and all(p['wyjazd'] is None for p in w['przydzialy'])
    svc.wskazniki()
    d = date.fromisoformat(w['przydzialy'][0]['dzienMasowania'])
    plan = svc.utworz_szkic(d)['productionPlanId']
    assert plan and not query_one("SELECT 1 AS x FROM production_plan_lines WHERE plan_id=%s AND priorytet", (plan,))
