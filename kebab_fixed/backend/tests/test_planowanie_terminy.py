from datetime import date

from app.services.planowanie.kalendarz import Kalendarz
from app.services.planowanie.terminy import termin

DZIS = date(2026, 12, 14)   # poniedziałek
K = Kalendarz()


def test_zwykly_lancuch():
    t = termin(date(2026, 12, 16), K, DZIS)
    assert (t.produkcja, t.masowanie, t.skrot, t.powod) == (date(2026, 12, 15), date(2026, 12, 14), False, None)


def test_niedziela_pakowana_w_sobote():
    t = termin(date(2026, 12, 20), K, DZIS)
    assert (t.produkcja, t.masowanie) == (date(2026, 12, 18), date(2026, 12, 17))


def test_poniedzialek_z_soboty_masowanie_piatek():
    t = termin(date(2026, 12, 21), K, DZIS)
    assert (t.produkcja, t.masowanie) == (date(2026, 12, 19), date(2026, 12, 18))


def test_swieta():
    t = termin(date(2026, 12, 28), K, DZIS)
    assert (t.produkcja, t.masowanie) == (date(2026, 12, 23), date(2026, 12, 22))


def test_tylko_skrotem():
    t = termin(date(2026, 12, 15), K, DZIS)
    assert t.produkcja == date(2026, 12, 14) and t.masowanie is None
    assert t.skrot is True and t.powod == 'tylko skrótem'


def test_nie_zdazy():
    for wyjazd in (date(2026, 12, 14), date(2026, 12, 10)):
        t = termin(wyjazd, K, DZIS)
        assert t.produkcja is None and t.masowanie is None and t.powod == 'nie zdąży'


def test_bez_masowni_nie_zapetla():
    wyl = {(date(2026, 12, d), 'masownia'): False for d in range(1, 32)}
    t = termin(date(2026, 12, 23), Kalendarz(wyl), DZIS)
    assert t.produkcja == date(2026, 12, 22) and t.masowanie is None and t.skrot is False
    assert t.powod == 'nie zdąży'
