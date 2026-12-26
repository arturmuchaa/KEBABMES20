"""Krótki kod sztuki (26.12.2026) — wspólne przykłady z `kodKrotki.test.ts`."""
import pytest

from app.utils.kod_etykiety import datamatrix_zpl, kod_na_etykiete, rozmiar_datamatrix
from app.utils.kod_krotki import id_z_kodu, id_z_numeru, kod_z_id
from app.utils.unit_codes import parse_unit_qr, unit_qr

STARE = "6ecfaf91b52e45cb8816"


@pytest.mark.parametrize("numer,kod,uid", [
    (1, "S00000013", "0000000000a100000013"),
    (1234, "S00012340", "0000000000a100012340"),
    (9_999_999, "S99999992", "0000000000a199999992"),
])
def test_kod_i_id(numer, kod, uid):
    assert id_z_numeru(numer) == uid
    assert kod_z_id(uid) == kod
    assert id_z_kodu(kod) == uid
    for skan in (kod, kod.lower(), f"]d2{kod}\r", f" {kod} ", unit_qr(uid)):
        assert parse_unit_qr(skan) == uid
    assert kod_na_etykiete(unit_qr(uid)) == kod


def test_kazda_pomylona_cyfra_odrzucona():
    kod = "S00012340"
    for i in range(1, 9):
        for c in "0123456789":
            if c != kod[i]:
                assert parse_unit_qr(kod[:i] + c + kod[i + 1:]) is None


def test_poza_zakresem():
    for n in (0, 10_000_000):
        with pytest.raises(ValueError):
            id_z_numeru(n)


def test_stare_kody_kartony_i_palety_bez_zmian():
    assert kod_z_id(STARE) is None
    assert kod_na_etykiete(f"U|{STARE}") == f"U{STARE}"
    assert parse_unit_qr(f"U{STARE}") == STARE
    assert kod_na_etykiete(f"SCARTON|{STARE}") == f"SCARTON{STARE}"
    assert kod_na_etykiete(f"PAL|{STARE}|3") == f"PAL|{STARE}|3"


def test_symbol_12x12():
    assert rozmiar_datamatrix("S00012340") == 12
    assert datamatrix_zpl(0, 0, "S00012340", 232) == "^FO2,2^BXN,19,200,12,12^FDS00012340^FS"
