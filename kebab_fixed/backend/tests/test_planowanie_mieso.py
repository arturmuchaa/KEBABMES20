from datetime import date

from app.services.planowanie.mieso import bilans_miesa

PON, WT = date(2026, 12, 14), date(2026, 12, 15)


def test_narastajaco_i_twarde_tylko_pierwszy_dzien():
    b = bilans_miesa([PON, WT], {PON: {'filet': 2500}, WT: {'filet': 1500}}, {'filet': 3000}, {}, 70)
    assert b[PON]['rodzaje']['filet'] == {'potrzeba': 2500, 'dostepne': 3000, 'brak': 0}
    assert b[WT]['rodzaje']['filet'] == {'potrzeba': 1500, 'dostepne': 500, 'brak': 1000}
    assert b[PON]['twarde'] is True and b[WT]['twarde'] is False


def test_brak_pierwszego_dnia():
    b = bilans_miesa([PON], {PON: {'filet': 4000}}, {'filet': 3000}, {}, 70)
    assert b[PON]['rodzaje']['filet']['brak'] == 1000 and b[PON]['twarde'] is True


def test_cwiartka_z_uzyskiem():
    b = bilans_miesa([PON], {PON: {'mieso_zs': 1000}}, {'mieso_zs': 0}, {'mieso_zs': 1000}, 70)
    assert b[PON]['rodzaje']['mieso_zs'] == {'potrzeba': 1000, 'dostepne': 700, 'brak': 300}


def test_dzien_bez_potrzeb():
    b = bilans_miesa([PON, WT], {WT: {'filet': 100}}, {'filet': 50}, {}, 70)
    # pierwszy dzień BEZ potrzeb nie zabiera „twardości” — twardy jest najbliższy dzień z potrzebą
    assert b[PON]['rodzaje'] == {} and b[PON]['twarde'] is False and b[WT]['twarde'] is True
