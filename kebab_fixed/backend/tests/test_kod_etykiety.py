"""Kod DataMatrix na etykietach z serwera (18.12.2026) — te same reguły co
`src/features/labels/dataMatrix.ts` (ten sam napis ZPL w obu testach)."""
import pytest

from app.utils.kod_etykiety import datamatrix_zpl, kod_na_etykiete, qr_na_datamatrix, rozmiar_datamatrix
from app.utils.unit_codes import parse_unit_qr
from app.services import dispatches_service, seasoned_pallets_service

ID = "6ecfaf91b52e45cb8816"


def test_zgodnosc_z_frontendem():
    assert datamatrix_zpl(100, 200, f"U{ID}", 232) == f"^FO106,206^BXN,11,200,20,20^FDU{ID}^FS"
    assert datamatrix_zpl(0, 0, "U^ab~c\rd", 232) == "^FO2,2^BXN,19,200,12,12^FDUabcd^FS"
    assert datamatrix_zpl(0, 0, f"U{ID}", 10) == f"^FO0,0^BXN,1,200,20,20^FDU{ID}^FS"


def test_kod_na_etykiete():
    assert kod_na_etykiete(f"U|{ID}") == f"U{ID}"
    assert kod_na_etykiete(f"SP|{ID}") == f"SP{ID}"
    assert kod_na_etykiete(f"SCARTON|{ID}") == f"SCARTON{ID}"
    assert kod_na_etykiete(f"PAL|{ID}|3") == f"PAL|{ID}|3"
    assert kod_na_etykiete("TEST|a1b2c3d4e5f6a7b8c") == "TEST|a1b2c3d4e5f6a7b8c"
    assert kod_na_etykiete("U|unit-0042") == "U|unit-0042"


def test_rozmiar():
    assert rozmiar_datamatrix(f"U{ID}") == 20
    assert rozmiar_datamatrix(f"SCARTON{ID}") == 22
    assert rozmiar_datamatrix(f"PAL|{ID}|12\r") == 22
    with pytest.raises(ValueError):
        rozmiar_datamatrix("A" * 145)


def test_parsery_przyjmuja_nowa_tresc():
    assert parse_unit_qr(kod_na_etykiete(f"U|{ID}")) == ID
    assert seasoned_pallets_service.parse_code(kod_na_etykiete(f"SP|{ID}")) == ID
    assert dispatches_service._parse_stock_carton(kod_na_etykiete(f"SCARTON|{ID}")) == ID


def test_qr_na_datamatrix_po_scaleniu():
    zpl = f"^XA\n^FO50,60^BQN,2,4^FDQA,U|{ID}^FS\n^FO10,10^A0N,30,30^FDPARTIA^FS\n^XZ"
    assert qr_na_datamatrix(zpl) == f"^XA\n^FO58,68^BXN,5,200,20,20^FDU{ID}^FS\n^FO10,10^A0N,30,30^FDPARTIA^FS\n^XZ"


def test_qr_na_datamatrix_szablon_ze_starego_edytora():
    # Zapisany szablon ma ^FDLA (stary edytor) — też zamieniamy; QR L dla kodu
    # sztuki miał 25 modułów, więc DataMatrix wypełnia 25 × 4 = 100 punktów.
    assert qr_na_datamatrix(f"^FO10,10^BQN,2,4^FDLA,U|{ID}^FS") == f"^FO10,10^BXN,5,200,20,20^FDU{ID}^FS"


def test_qr_z_ft_zostaje():
    zpl = f"^FT50,60^BQN,2,4^FDQA,U|{ID}^FS"
    assert qr_na_datamatrix(zpl) == zpl


def test_walidator_druku_przepuszcza_datamatrix():
    # Serwerowa lista dozwolonych poleceń ZPL musi znać ^BX — inaczej druk z szablonu pada 422.
    from app.services.label_unit_selection import one_copy
    zpl = "^XA\n" + datamatrix_zpl(10, 10, f"U{ID}", 116) + "\n^XZ"
    assert "^BXN,5,200,20,20" in one_copy(zpl)


# ── Przegląd końcowy 18.12: tylko kod sztuki, ślad wg poziomu korekcji dawnego QR ──

def test_statyczny_qr_szablonu_zostaje_qr():
    # Np. adres strony klienta na szablonie — to nie kod sztuki, zostaje QR.
    zpl = "^FO10,10^BQN,2,2^FDQA,https://example.com/produkty/kebab-drobiowy-premium-40kg-informacja^FS"
    assert qr_na_datamatrix(zpl) == zpl


def test_za_dlugie_dane_nie_wywracaja_druku():
    zpl = "^FO10,10^BQN,2,3^FDQA,U|" + "x" * 200 + "^FS"
    assert qr_na_datamatrix(zpl) == zpl


def test_slad_dawnego_qr_wg_poziomu_korekcji():
    # U|+20 hex przy L/M to QR 25×25, przy Q/H 29×29 — DataMatrix nie wychodzi poza dawny kwadrat.
    assert qr_na_datamatrix(f"^FO10,10^BQN,2,4^FDLA,U|{ID}^FS") == f"^FO10,10^BXN,5,200,20,20^FDU{ID}^FS"
    assert qr_na_datamatrix(f"^FO10,10^BQN,2,4^FDMA,U|{ID}^FS") == f"^FO10,10^BXN,5,200,20,20^FDU{ID}^FS"
    assert qr_na_datamatrix(f"^FO10,10^BQN,2,4^FDHA,U|{ID}^FS") == f"^FO18,18^BXN,5,200,20,20^FDU{ID}^FS"


def test_moduly_dawnego_qr():
    from app.utils.kod_etykiety import moduly_dawnego_qr
    assert moduly_dawnego_qr(f"U|{ID}", "L") == 25
    assert moduly_dawnego_qr(f"U|{ID}", "Q") == 29
    assert moduly_dawnego_qr("x" * 300, "H") is None
