"""Prognoza następnych zamówień klienta (właściciel 31.12.2026: „zamówienie do przodu”)."""
from datetime import date, timedelta

from app.services.planowanie.prognoza import prognoza, trafnosc

T = date(2026, 12, 31)
d = lambda ile: T - timedelta(days=ile)  # noqa: E731


def test_najmniej_z_trzech_okresow_po_dwa_tygodnie():
    p = prognoza({d(1): 30, d(8): 30, d(16): 50, d(30): 40}, T)
    assert p.szt == 40 and p.okresy == [60, 50, 40]


def test_dzis_liczy_sie_do_ostatniego_okresu():
    assert prognoza({T: 10, d(14): 20, d(28): 30}, T).okresy == [10, 20, 30]


def test_rytm_gdy_klient_bierze_co_dwa_tygodnie_z_przerwami():
    # 25 kg indyk: zwykle co ok. 15 dni, raz dłuższa przerwa
    z = {date(2026, 9, 8): 30, date(2026, 9, 24): 20, date(2026, 10, 7): 30, date(2026, 10, 22): 29,
         date(2026, 11, 2): 30, date(2026, 11, 30): 25, date(2026, 12, 14): 31}
    p = prognoza(z, T)
    assert p.okresy[1] == 31 and p.szt == 25 and p.co_ile_dni == 14 and p.ostatnio == date(2026, 12, 14)


def test_klient_ktory_przestal_brac_nie_ma_propozycji():
    assert prognoza({d(60): 30, d(74): 30, d(88): 30, d(102): 30}, T).szt == 0


def test_za_krotka_historia_nic_nie_proponuje():
    assert prognoza({d(1): 100, d(15): 100}, T).szt == 0
    assert prognoza({}, T).szt == 0


def test_trafnosc_liczy_ile_z_prognoz_klient_naprawde_zamowil():
    stale = {d(7 * i): 10.0 for i in range(0, 20)}
    assert trafnosc([(stale, 25.0)], T) == 100
    # przestał brać 28 dni temu: wcześniejsze prognozy się nie sprawdziły
    assert trafnosc([({k: v for k, v in stale.items() if k < d(28)}, 25.0)], T) < 100
    assert trafnosc([({d(1): 5}, 25.0)], T) is None
