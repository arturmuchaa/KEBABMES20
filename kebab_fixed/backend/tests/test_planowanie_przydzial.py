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


# ── Całe palety w jednym dniu (21.12.2026) ────────────────────────────────

from app.services.planowanie.przydzial import Blok  # noqa: E402


def z_paleta(no, wyjazd, *palety):
    """Potrzeba z blokami palet: palety = [(pallet_no, kg_miesa)]."""
    kg = sum(k for _n, k in palety)
    p = potrzeba(no, wyjazd, kg)
    p.bloki = [Blok(etykieta=f'P{n}', pallet_no=n, kg_wyrobu=k * 1.5, kg_miesa=k,
                    linie=[{'line_id': 'l1', 'qty': int(k * 1.5 / 20), 'kg_per_unit': 20.0}]) for n, k in palety]
    return p


def test_paleta_nie_dzieli_sie_przez_cel():
    # Do celu we wtorek zostało 500 kg — paleta 800 kg idzie w całości na środę.
    p = z_paleta('A', date(2026, 12, 18), (1, 800))
    prz, ostrz = przydziel([p], K, DZIS, 8000, 9000, {DZIS: 7500})
    assert [(x.dzien_masowania, x.kg_miesa, x.ponad_cel) for x in prz] == [(WT, 800, False)]
    assert [b.etykieta for b in prz[0].bloki] == ['P1']
    assert ostrz == []


def test_paleta_ponad_cel_gdy_nastepny_dzien_za_pozno():
    p = z_paleta('A', date(2026, 12, 16), (1, 800))     # masowanie tylko dziś
    prz, ostrz = przydziel([p], K, DZIS, 8000, 9000, {DZIS: 7500})
    assert [(x.dzien_masowania, x.kg_miesa, x.ponad_cel) for x in prz] == [(DZIS, 800, True)]
    assert ostrz == []


def test_paleta_dzielona_tylko_gdy_inaczej_nie_zdazy():
    p = z_paleta('A', date(2026, 12, 17), (3, 800))     # pon i wt, po 500 kg wolnego do maks
    prz, ostrz = przydziel([p], K, DZIS, 8000, 9000, {DZIS: 8500, WT: 8500})
    assert suma(prz) == {DZIS: 500, WT: 300}
    assert sum(l['qty'] for x in prz for b in x.bloki for l in b.linie) == 60
    assert [o['typ'] for o in ostrz] == ['podzial_palety']
    assert 'P3' in ostrz[0]['tekst']


def test_kolejne_palety_wypelniaja_dzien_po_kolei():
    p = z_paleta('A', date(2026, 12, 18), (1, 3000), (2, 3000), (3, 3000))
    prz, _ = przydziel([p], K, DZIS, 8000, 9000, {})
    dni = {x.dzien_masowania: [b.etykieta for b in x.bloki] for x in prz}
    assert dni == {DZIS: ['P1', 'P2'], WT: ['P3']}


from app.services.planowanie.przydzial import bloki_z_rozpisu, zdejmij_pokryte  # noqa: E402


def L(lid, qty, kpu, done=0):
    return {'line_id': lid, 'qty': qty, 'qty_done': done, 'kg_per_unit': kpu}


def test_bloki_zrobione_sztuki_zapelniaja_palety_od_najnizszej():
    b = bloki_z_rozpisu([L('l1', 40, 20, done=20)], [(1, 'l1', 20), (2, 'l1', 20)])
    assert [(x.etykieta, x.pallet_no, x.kg_wyrobu, [l['qty'] for l in x.linie]) for x in b] == [('P2', 2, 400, [20])]


def test_bloki_reszta_poza_rozpisem_i_bez_rozpisu():
    b = bloki_z_rozpisu([L('l1', 30, 10), L('l2', 5, 40)], [(1, 'l1', 10)])
    assert [(x.etykieta, x.pallet_no, [(l['line_id'], l['qty']) for l in x.linie]) for x in b] == [
        ('P1', 1, [('l1', 10)]), ('bez palety', None, [('l1', 20)]), ('bez palety', None, [('l2', 5)])]


def test_paleta_z_dwiema_pozycjami_to_jeden_blok():
    b = bloki_z_rozpisu([L('l1', 10, 20), L('l2', 10, 30)], [(1, 'l1', 10), (1, 'l2', 10)])
    assert [(x.etykieta, x.kg_wyrobu) for x in b] == [('P1', 500)]


def test_pokrycie_zdejmuje_od_pierwszej_palety():
    b = bloki_z_rozpisu([L('l1', 40, 20)], [(1, 'l1', 20), (2, 'l1', 20)])
    zostaje = zdejmij_pokryte(b, 500)
    assert [(x.etykieta, x.kg_wyrobu, x.linie[0]['qty']) for x in zostaje] == [('P2', 300, 15)]


# ── Pełne wsady po 200 kg mięsa (21.12.2026) ──────────────────────────────

from app.services.planowanie.przydzial import ZS, Przydzial, zaokraglij_wsady  # noqa: E402

PT = date(2026, 12, 18)


def prz_na(dzien, kg, wyjazd, recipe='rk'):
    p = potrzeba('Z', wyjazd, kg)
    p.recipe_id = recipe
    return Przydzial(dzien, dzien, p, kg, kg * 1.5)


def test_611_w_gore_do_800_gdy_nadwyzka_ma_zamowienie():
    kg, braki = zaokraglij_wsady([prz_na(DZIS, 611, date(2026, 12, 23)), prz_na(WT, 300, date(2026, 12, 23))])
    assert kg == {(DZIS, 'rk', ZS): 800, (WT, 'rk', ZS): 200}
    assert braki == {}          # wtorek ma 189 kg z poniedziałku — palety wtorku mają mięso


def test_w_dol_gdy_nadwyzka_bez_zamowienia_a_nastepne_masowanie_zdazy():
    # Nadwyżka z pon nie dożyje piątku (3 dni); piątek jest przed terminem zamówienia (pon 21).
    kg, braki = zaokraglij_wsady([prz_na(DZIS, 611, date(2026, 12, 23)), prz_na(PT, 300, date(2026, 12, 23))])
    assert kg == {(DZIS, 'rk', ZS): 600, (PT, 'rk', ZS): 400}
    assert braki == {(DZIS, 'rk', ZS): 11}


def test_w_gore_gdy_w_dol_zabraloby_mieso():
    kg, _ = zaokraglij_wsady([prz_na(DZIS, 611, date(2026, 12, 16))])
    assert kg == {(DZIS, 'rk', ZS): 800}


def test_rowne_wsady_bez_zmian_i_receptury_osobno():
    kg, _ = zaokraglij_wsady([prz_na(DZIS, 6000, date(2026, 12, 16)), prz_na(DZIS, 2000, date(2026, 12, 16), 'rb')])
    assert kg == {(DZIS, 'rk', ZS): 6000, (DZIS, 'rb', ZS): 2000}


# ── Poprawki po przeglądzie (21.12.2026) ──────────────────────────────────

from app.services.planowanie.przydzial import przytnij_do_wsadu  # noqa: E402


def test_zaokraglenie_palet_nie_daje_falszywego_nie_zdazy():
    p = z_paleta('A', date(2026, 12, 23), *[(n, 22.2) for n in range(1, 31)])
    p.kg_miesa = 666.6                     # suma palet po zaokrągleniu 666.0
    prz, ostrz = przydziel([p], K, DZIS, 8000, 9000, {})
    assert ostrz == []


def test_brak_z_zaokraglenia_w_dol_niesie_swoj_termin():
    # A: dzień 21.12, termin 26.12 → w dół tylko, jeśli kolejne masowanie zdąży przed 26.12.
    pa = prz_na(date(2026, 12, 21), 100, date(2026, 12, 29))     # ostatnie masowanie A: 25.12? sprawdzamy niżej
    pb = prz_na(date(2026, 12, 25), 50, date(2027, 1, 12))
    pc = prz_na(date(2026, 12, 29), 30, date(2027, 1, 12))
    kg, _ = zaokraglij_wsady([pa, pb, pc])
    # mięso A musi być zamasowane najpóźniej w dniu swojego terminu
    ost_a = pa.potrzeba.termin.masowanie
    zamasowane_do_terminu = sum(v for (d, _r, _m), v in kg.items() if d <= ost_a)
    assert zamasowane_do_terminu >= 100


def test_przytnij_do_wsadu_zdejmuje_ostatnie_palety():
    # 611 kg mięsa w paletach, zamasowane 600 → ostatnia paleta wypada z planu dnia
    assert przytnij_do_wsadu([300, 300, 11], 600) == [True, True, False]
    assert przytnij_do_wsadu([300, 300], 800) == [True, True]
    assert przytnij_do_wsadu([700], 600) == [False]


# ── Każde mięso osobno (29.12.2026) ───────────────────────────────────────

def test_paleta_mix_z_gotowym_udkiem_czeka_na_filet():
    sklad = {'mix': {ZS: 0.95, 'filet': 0.05}, 'udo': {ZS: 1.0}}
    b = bloki_z_rozpisu([L('mix', 20, 20), L('udo', 20, 20)], [(1, 'mix', 20), (2, 'udo', 20)])
    zostaje = zdejmij_pokryte(b, {ZS: 780}, lambda l: sklad[l['line_id']])
    assert [(x.etykieta, x.linie[0]['qty'], x.wyrob_wg_miesa) for x in zostaje] == [('P1', 20, {'filet': 20.0})]


# ── Zamówienie bez terminu (31.12.2026): masownia nie stoi, gdy jest wolne mięso i moc ──

def bez_terminu(no, kg, priorytet=0):
    p = potrzeba(no, date(2027, 1, 4), kg)
    p.wyjazd, p.priorytet = None, priorytet
    return p


def test_bez_terminu_dopelnia_wolny_dzien_po_zamowieniach_z_data():
    prz, ostrz = przydziel([bez_terminu('N', 3000), potrzeba('A', date(2026, 12, 18), 6000)], K, DZIS, 8000, 9000, {})
    assert [(p.potrzeba.order_no, p.dzien_masowania, p.kg_miesa) for p in prz] == [('A', DZIS, 6000), ('N', DZIS, 2000), ('N', WT, 1000)]
    assert ostrz == []


def test_bez_terminu_nigdy_ponad_cel_i_nie_straszy():
    prz, ostrz = przydziel([bez_terminu('N', 400000)], K, DZIS, 8000, 9000, {DZIS: 7900})
    assert suma(prz)[DZIS] == 100 and max(suma(prz).values()) <= 8000
    assert ostrz == [] and not any(p.ponad_cel for p in prz)


def test_bez_terminu_ustepuje_nawet_bardzo_dalekiemu_wyjazdowi():
    prz, _ = przydziel([bez_terminu('N', 8000), potrzeba('D', date(2027, 1, 15), 8000)], K, DZIS, 8000, 9000, {})
    assert prz[0].potrzeba.order_no == 'D' and prz[0].dzien_masowania == DZIS


def test_priorytet_bez_terminu_idzie_pierwszy_ale_nie_zabiera_terminu():
    pilne = potrzeba('A', CZW, 8000)          # zdąży tylko pn/wt
    prz, ostrz = przydziel([bez_terminu('N', 8000, 2), pilne], K, DZIS, 8000, 8000, {})
    assert sum(p.kg_miesa for p in prz if p.potrzeba.order_no == 'A') == 8000 and ostrz == []
    assert min(p.dzien_masowania for p in prz if p.potrzeba.order_no == 'N') == DZIS
