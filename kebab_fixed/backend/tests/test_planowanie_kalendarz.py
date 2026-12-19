from datetime import date

from app.services.planowanie.kalendarz import (
    Kalendarz, domyslna_grupa, domyslnie_pracuje, swieta_pl,
)


def test_tydzien_domyslny():
    assert domyslnie_pracuje(date(2026, 12, 19), 'masownia') is False   # sobota
    assert domyslnie_pracuje(date(2026, 12, 20), 'masownia') is True    # niedziela
    assert domyslnie_pracuje(date(2026, 12, 20), 'produkcja') is False
    assert domyslnie_pracuje(date(2026, 12, 19), 'produkcja') is True
    assert domyslnie_pracuje(date(2026, 12, 19), 'magazyn') is True
    assert domyslnie_pracuje(date(2026, 12, 20), 'magazyn') is False
    assert domyslnie_pracuje(date(2026, 12, 20), 'wyjazdy') is True


def test_swieta():
    assert domyslnie_pracuje(date(2026, 12, 25), 'produkcja') is False
    assert domyslnie_pracuje(date(2026, 12, 25), 'wyjazdy') is True
    s = swieta_pl(2027)
    assert date(2027, 3, 29) in s       # Poniedziałek Wielkanocny
    assert date(2027, 5, 27) in s       # Boże Ciało
    assert date(2027, 1, 6) in s


def test_nadpisanie_i_limit():
    k = Kalendarz({(date(2026, 12, 19), 'masownia'): True}, {date(2026, 12, 21): 6000})
    assert k.pracuje(date(2026, 12, 19), 'masownia') is True
    assert k.pracuje(date(2026, 12, 18), 'masownia') is True
    assert k.limit_produkcji(date(2026, 12, 21)) == 6000
    assert k.limit_produkcji(date(2026, 12, 22)) is None


def test_grupa_receptury():
    assert domyslna_grupa('BEYAZ HALAL') == 1
    assert domyslna_grupa('KIRMIZI') == 2
    assert domyslna_grupa('RED SARAY') == 2
    assert domyslna_grupa('VATAN') == 3
    assert domyslna_grupa(None) == 3
