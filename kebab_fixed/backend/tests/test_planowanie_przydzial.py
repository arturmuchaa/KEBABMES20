from datetime import date

from app.services.planowanie.kalendarz import Kalendarz
from app.services.planowanie.przydzial import Potrzeba, przydziel
from app.services.planowanie.terminy import termin

K = Kalendarz()
DZIS = date(2026, 12, 14)          # pon
SR, WT, CZW = date(2026, 12, 16), date(2026, 12, 15), date(2026, 12, 17)


def potrzeba(no, wyjazd, kg, dzis=DZIS):
    return Potrzeba(order_id=no, order_no=no, klient='TEST KLIENT', recipe_id='r1', recipe_name='BEYAZ',
                    grupa=1, wyjazd=wyjazd, kg_wyrobu=kg * 1.5, kg_miesa=kg, termin=termin(wyjazd, K, dzis))


def suma(przydzialy):
    out = {}
    for p in przydzialy:
        out[p.dzien_masowania] = out.get(p.dzien_masowania, 0) + p.kg_miesa
    return out


def test_od_dzis_do_celu_najpierw_najblizszy_wyjazd():
    # Masownia nie stoi: od dziś do celu, zamówienia wg daty wyjazdu.
    a, b = potrzeba('A', date(2026, 12, 18), 5000), potrzeba('B', date(2026, 12, 18), 5000)
    prz, ostrz = przydziel([b, a], K, DZIS, 8000, 9000, {})
    assert suma(prz) == {DZIS: 8000, WT: 2000}
    assert [p.kg_miesa for p in prz if p.potrzeba.order_no == 'A'] == [5000]
    assert all(p.dzien_produkcji == WT for p in prz if p.dzien_masowania == DZIS)
    assert all(p.dzien_produkcji == SR for p in prz if p.dzien_masowania == WT)
    assert sum(p.kg_wyrobu for p in prz) == 15000
    assert ostrz == []


def test_pozniejszy_wyjazd_nie_zabiera_dnia_wczesniejszemu():
    pozny, bliski = potrzeba('P', date(2026, 12, 23), 8000), potrzeba('B', date(2026, 12, 16), 6000)
    prz, ostrz = przydziel([pozny, bliski], K, DZIS, 8000, 9000, {})
    assert [(p.potrzeba.order_no, p.dzien_masowania, p.kg_miesa) for p in prz if p.potrzeba.order_no == 'B'] == [('B', DZIS, 6000)]
    assert suma(prz) == {DZIS: 8000, WT: 6000}
    assert ostrz == []


def test_juz_zajete():
    prz, _ = przydziel([potrzeba('A', date(2026, 12, 18), 2000)], K, DZIS, 8000, 9000, {DZIS: 7000})
    assert suma(prz) == {DZIS: 1000, WT: 1000}


def test_ponad_cel_gdy_inaczej_nie_zdazy():
    # dzis = wt, wyjazd czw → produkcja śr, masowanie wt (jedyny dzień)
    p = potrzeba('A', CZW, 8500, dzis=WT)
    prz, ostrz = przydziel([p], K, WT, 8000, 9000, {})
    assert suma(prz) == {WT: 8500}
    assert any(x.ponad_cel for x in prz)
    assert ostrz == []


def test_nie_zdazy_ponad_maks():
    p = potrzeba('A', CZW, 9500, dzis=WT)
    prz, ostrz = przydziel([p], K, WT, 8000, 9000, {})
    assert suma(prz) == {WT: 9000}
    assert [(o['typ'], o['kg']) for o in ostrz] == [('nie_zdazy', 500)]


def test_skrot_tylko_ostrzezenie():
    p = potrzeba('A', WT, 1000)       # wyjazd jutro → tylko skrótem
    prz, ostrz = przydziel([p], K, DZIS, 8000, 9000, {})
    assert prz == [] and ostrz[0]['typ'] == 'skrot' and ostrz[0]['kg'] == 1000


# ── Priorytet zamówienia (21.12.2026) ─────────────────────────────────────

def pp(no, wyjazd, kg, priorytet=0, grupa=1, recipe='r1'):
    p = potrzeba(no, wyjazd, kg)
    p.priorytet, p.grupa, p.recipe_id = priorytet, grupa, recipe
    return p


def kg_wg(prz, no):
    out = {}
    for p in prz:
        if p.potrzeba.order_no == no:
            out[p.dzien_masowania] = out.get(p.dzien_masowania, 0) + p.kg_miesa
    return out


def test_priorytet_najpierw_gdy_inni_zdazaja():
    a = pp('A', date(2026, 12, 23), 8000, priorytet=2)
    b = pp('B', date(2026, 12, 18), 2000)
    prz, ostrz = przydziel([b, a], K, DZIS, 8000, 9000, {})
    assert kg_wg(prz, 'A') == {DZIS: 8000}
    assert kg_wg(prz, 'B') == {WT: 2000}
    assert ostrz == []


def test_priorytet_nie_zabiera_terminu_wczesniejszemu():
    # B musi być zamasowane najpóźniej we wtorek (wyjazd czw), 9000 kg.
    a = pp('A', date(2026, 12, 23), 16000, priorytet=2)
    b = pp('B', date(2026, 12, 17), 9000)
    prz, ostrz = przydziel([b, a], K, DZIS, 8000, 9000, {})
    assert sum(kg_wg(prz, 'B').values()) == 9000
    assert set(kg_wg(prz, 'B')) <= {DZIS, WT}
    assert sum(kg_wg(prz, 'A').values()) == 16000
    assert kg_wg(prz, 'A')[DZIS] == 8000
    assert [o for o in ostrz if o['order_no'] == 'B'] == []


def test_remis_zolte_przed_bialym():
    biale = pp('A', date(2026, 12, 16), 6000, grupa=1, recipe='rb')
    zolte = pp('B', date(2026, 12, 16), 6000, grupa=2, recipe='rk')
    prz, _ = przydziel([biale, zolte], K, DZIS, 8000, 9000, {})
    assert kg_wg(prz, 'B') == {DZIS: 6000}
    assert kg_wg(prz, 'A') == {DZIS: 3000}
