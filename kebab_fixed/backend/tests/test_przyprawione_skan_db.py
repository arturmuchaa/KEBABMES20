"""Mięso przyprawione schodzi przy skanie sztuki — z partii z etykiety (20.12.2026).

Partia przyprawionego jest przypisana sztuce w planowaniu i wydrukowana na etykiecie;
kierownik pilnuje, jakie mięso idzie do pozycji. Skan zdejmuje wagę sztuki z tej partii
(i tylko z niej). Brak kg nie blokuje hali — zapisuje brak i ostrzega w Planowaniu.
"""
from datetime import date

from app.db import execute, query_all, query_one
from app.models.production import FinishDayDto, FinishDayEntry
from app.services.finished_goods_service import finish_day
from app.services.finished_units_service import generate_units_from_plan_line, scan_produced

DZIS = date.today().isoformat()


def _plan(qty=4, allocation="{}", nos="ARRAY['344']"):
    execute("INSERT INTO production_plans (id, plan_no, plan_date, status) VALUES ('p1','PP/1',%s,'active')", (DZIS,))
    execute(
        "INSERT INTO production_plan_lines (id, plan_id, qty, kg_per_unit, total_kg, product_type_id, product_type_name, "
        " recipe_id, recipe_name, seasoned_batch_nos, client_name, batch_allocation) "
        f"VALUES ('l1','p1',%s,35,%s,'pt1','KEBAB','r1','TEST',{nos},'Klient Test',%s::jsonb)",
        (qty, qty * 35, allocation))


def _partia(id_, nr, avail, reserved=0):
    execute("INSERT INTO seasoned_meat (id, batch_no, recipe_id, kg_produced, kg_available, kg_reserved, kg_used, status, production_day) "
            "VALUES (%s,%s,'r1',%s,%s,%s,0,'available',%s)", (id_, nr, avail, avail, reserved, DZIS))


def _sm(id_):
    r = query_one("SELECT kg_available, kg_reserved, kg_used FROM seasoned_meat WHERE id=%s", (id_,))
    return (float(r['kg_available']), float(r['kg_reserved']), float(r['kg_used']))


def _kody(batch=None):
    q = "SELECT qr_code FROM finished_units WHERE plan_line_id='l1'" + (" AND batch_no=%s" if batch else "") + " ORDER BY qr_seq"
    return [u['qr_code'] for u in query_all(q, (batch,) if batch else None)]


def _wpis(qty):
    return FinishDayEntry(plan_line_id="l1", qty=qty, kg_per_unit=35, packaging_id="", product_type_id="pt1",
                          product_type_name="KEBAB", recipe_id="r1", recipe_name="TEST", client_name="Klient Test",
                          seasoned_batch_nos=["344"], worker_names=["DAWID"])


def test_skan_zdejmuje_z_partii_z_etykiety_i_zjada_rezerwacje(db):
    _partia('sm1', '344', 500, reserved=140)
    _plan(allocation='{"344": {"batch_id": "sm1", "kg": 140, "pieces": 4}}')
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    assert _sm('sm1') == (465.0, 105.0, 35.0)
    ruch = query_all("SELECT movement_type, qty, source_type FROM stock_movements WHERE product_type='seasoned'")
    assert [(r['movement_type'], float(r['qty']), r['source_type']) for r in ruch] == [('OUT', -35.0, 'produkcja')]
    u = query_one("SELECT seasoned_alloc, seasoned_brak_kg FROM finished_units WHERE qr_code=%s", (_kody()[0],))
    assert u['seasoned_alloc'] == {'sm1': 35.0} and float(u['seasoned_brak_kg'] or 0) == 0


def test_bez_alokacji_partia_po_numerze_z_etykiety(db):
    _partia('sm0', '344', 100)
    execute("UPDATE seasoned_meat SET production_day='2026-01-01', status='closed' WHERE id='sm0'")
    _partia('sm1', '344', 500)
    _partia('sm2', '355', 500)
    _plan()
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    assert _sm('sm1') == (465.0, 0.0, 35.0)
    assert _sm('sm2') == (500.0, 0.0, 0.0) and _sm('sm0')[0] == 100.0


def test_dwie_partie_kazda_sztuka_ze_swojej(db):
    _partia('sm1', '344', 500, reserved=70)
    _partia('sm2', '355', 500, reserved=70)
    _plan(allocation='{"344": {"batch_id": "sm1", "kg": 70, "pieces": 2}, "355": {"batch_id": "sm2", "kg": 70, "pieces": 2}}')
    generate_units_from_plan_line("l1")
    scan_produced(_kody('355')[0])
    assert _sm('sm1') == (500.0, 70.0, 0.0)
    assert _sm('sm2') == (465.0, 35.0, 35.0)


def test_sztuka_mieszana_dzieli_wage_wg_rozpisu(db):
    _partia('sm1', '344', 500, reserved=40)
    _partia('sm2', '355', 500, reserved=30)
    _plan(qty=2, allocation='{"PM7": {"pieces": 2, "parts": {"344": {"batch_id": "sm1", "kg": 40}, "355": {"batch_id": "sm2", "kg": 30}}}}')
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    assert _sm('sm1') == (480.0, 20.0, 20.0)
    assert _sm('sm2') == (485.0, 15.0, 15.0)


def test_brak_kg_nie_blokuje_skanu_zapisuje_brak(db):
    _partia('sm1', '344', 10)
    _plan()
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    assert _sm('sm1') == (0.0, 0.0, 10.0)
    u = query_one("SELECT status, seasoned_brak_kg FROM finished_units WHERE qr_code=%s", (_kody()[0],))
    assert u['status'] != 'planned' and float(u['seasoned_brak_kg']) == 25.0


def test_brak_partii_w_programie_caly_brak(db):
    _plan()
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    u = query_one("SELECT seasoned_brak_kg FROM finished_units WHERE qr_code=%s", (_kody()[0],))
    assert float(u['seasoned_brak_kg']) == 35.0


def test_finish_day_zdejmuje_tylko_reszte(db):
    _partia('sm1', '344', 500, reserved=140)
    _plan(allocation='{"344": {"batch_id": "sm1", "kg": 140, "pieces": 4}}')
    generate_units_from_plan_line("l1")
    for kod in _kody()[:2]:
        scan_produced(kod)
    finish_day(FinishDayDto(plan_id="p1", entries=[_wpis(4)]))
    avail, reserved, used = _sm('sm1')
    assert (avail, used) == (360.0, 140.0) and reserved == 0.0


def test_zamkniecie_planu_nie_zwalnia_cudzej_rezerwacji(db):
    from app.services.production_plans_service import update_plan_status
    _partia('sm1', '344', 500, reserved=190)   # 140 ten plan + 50 inny plan
    _plan(allocation='{"344": {"batch_id": "sm1", "kg": 140, "pieces": 4}}')
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    update_plan_status("p1", "cancelled")
    assert _sm('sm1') == (465.0, 50.0, 35.0)


def test_ostrzezenie_w_planowaniu_przy_braku(db):
    from app.services import planowanie_service
    _partia('sm1', '344', 10)
    _plan()
    generate_units_from_plan_line("l1")
    scan_produced(_kody()[0])
    z = [x for x in planowanie_service.wskazniki()['zagrozenia'] if x['typ'] == 'brak_przyprawionego']
    assert len(z) == 1 and '344' in z[0]['tekst'] and '25' in z[0]['tekst']
