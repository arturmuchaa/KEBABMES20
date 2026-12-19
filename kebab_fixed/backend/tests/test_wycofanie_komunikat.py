"""Komunikat o wycofaniu — treść z instrukcji oPRP 2.7 wypełniona danymi sprawy."""
from app.services.wycofanie.komunikat import komunikat

S = {"kind": "wycofanie", "number": "W/1/26", "product_name": "KEBAB UDO KIRMIZI", "packaging": "METAL 65CM", "tps": "2027-11-26",
     "phone_24h": "+48 600 111 222", "snapshot": {"do_przodu": {"partie": [{"batch_no": "271126 743"}, {"batch_no": "281126 744"}]}}}
O = {"name": "Klient Testowy", "documents": ["52/11/26"], "shipped_szt": 20}


def test_komunikat_ma_dane_sprawy():
    t = komunikat(S, O)
    for x in ("PILNE WYCOFANIE PRODUKTU SPOŻYWCZEGO", "KEBAB UDO KIRMIZI", "271126 743, 281126 744", "26.11.2027",
              "METAL 65CM", "+48 600 111 222", "Klient Testowy", "52/11/26", "zaprzestać sprzedaży", "Prosimy o potwierdzenie"):
        assert x in t, x
    assert "TEST" not in t


def test_komunikat_testu_oznaczony():
    t = komunikat({**S, "kind": "test", "number": "T/1/26"}, O)
    assert t.startswith("TEST WYCOFANIA")
