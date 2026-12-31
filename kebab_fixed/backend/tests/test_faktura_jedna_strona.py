"""Składanie faktury z dwóch stron na jedną. Plik jest zmyślony, w układzie wzorca Subiekta."""
import io

import pytest
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, NameObject, NumberObject

from app.services.faktura_jedna_strona import na_jednej

VAT, QR = (32.0, "według stawki VAT"), (619.8, "Sprawdź, czy Twoja faktura znajduje się w KSeF")
PODPIS = [(101.0, "Razem do zapłaty: 100,00 EUR"), (275.3, "Podpis osoby upoważnionej do odbioru")]
STOPKA = [(777.7, "Faktura VAT 1/01/2027"), (788.4, "InsERT S.A.")]
ZNAKI = {"ł": (200, "/lslash"), "ź": (201, "/zacute"), "ę": (202, "/eogonek"), "ż": (203, "/zdotaccent"), "ą": (204, "/aogonek")}


def _pdf(*strony, szer=595):
    w = PdfWriter()
    for teksty in strony:
        s = w.add_blank_page(szer, 841)
        kod = DictionaryObject({NameObject("/Type"): NameObject("/Encoding"), NameObject("/BaseEncoding"): NameObject("/WinAnsiEncoding"),
                                NameObject("/Differences"): ArrayObject([NumberObject(200), *(NameObject(n) for _, n in ZNAKI.values())])})
        font = DictionaryObject({NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
                                 NameObject("/BaseFont"): NameObject("/Helvetica"), NameObject("/Encoding"): kod})
        s[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})})
        tresc = DecodedStreamObject()
        tresc.set_data(b"\n".join(b"BT /F1 9 Tf 1 0 0 1 40 %.1f Tm (" % (841 - y) + b"".join(
            bytes([ZNAKI[z][0]]) if z in ZNAKI else z.encode("latin-1") for z in t.replace("(", "").replace(")", "")) + b") Tj ET" for y, t in teksty))
        s[NameObject("/Contents")] = w._add_object(tresc)
    b = io.BytesIO()
    w.write(b)
    return b.getvalue()


def _pierwsza(n):
    return [(30.0, "SPRZEDAWCA"), *((300.0 + 15 * i, f"TOWAR{i}") for i in range(n)), (777.7, "Ciąg dalszy na następnej stronie"), *STOPKA]


def _miejsca(plik):
    """Napis → wszystkie wysokości. Każdy pas to przycięta kopia strony, więc plik ma też napisy niewidoczne, poza przycięciem."""
    r = PdfReader(io.BytesIO(plik))
    assert len(r.pages) == 1
    out = {}
    r.pages[0].extract_text(visitor_text=lambda t, cm, tm, f, s: out.setdefault(t.strip(), []).append(841 - (tm[5] * cm[3] + cm[5])) if t.strip() else None)
    return out


def _jest(m, napis, y):
    assert any(abs(x - y) < 1 for x in m[napis]), f"{napis}: {m[napis]}, a ma być {y}"


@pytest.mark.parametrize("n", [3, 6, 9])
def test_pozycje_kwota_podpisy_i_qr_na_jednej_stronie(n):
    m = _miejsca(na_jednej(_pdf(_pierwsza(n), [VAT, *PODPIS, QR, (754.1, "OFFLINE"), *STOPKA])))
    ostatnia = 300 + 15 * (n - 1)
    pod = ostatnia + 8.5 + 4 - 20                     # o tyle zjeżdża podsumowanie z drugiej strony
    _jest(m, "TOWAR0", 300); _jest(m, f"TOWAR{n - 1}", ostatnia)
    for y, t in [VAT, *PODPIS]:
        _jest(m, t, y + pod)
    qr = 275.3 + 3 + pod + 4                          # góra ramki KSeF
    sk = min(1, (821 - qr) / 170)
    _jest(m, QR[1], qr + 22 * sk); _jest(m, "OFFLINE", qr + (754.1 - 597.8) * sk)
    assert qr + 170 * sk <= 821.1 and sk >= .6


def test_uwagi_miedzy_podpisem_a_kodem_nie_gina():
    m = _miejsca(na_jednej(_pdf(_pierwsza(3), [VAT, *PODPIS, (300.0, "Dotyczy: WM/3/01/27"), QR, *STOPKA])))
    _jest(m, "Dotyczy: WM/3/01/27", 330 + 8.5 + 4 - 20 + 300); _jest(m, QR[1], 330 + 8.5 + 4 - 20 + 303 + 4 + 22 * min(1, (821 - 629.5) / 170))


@pytest.mark.parametrize("strony", [
    [[(30.0, "SPRZEDAWCA"), VAT, *PODPIS, QR]],                                                     # już jedna strona
    [_pierwsza(25), [VAT, *PODPIS, QR, *STOPKA]],                                                   # nie zmieści się
    [_pierwsza(3), [(32.0, "Lp Nazwa"), (60.0, "TOWAR99"), (90.0, "według stawki VAT"), *PODPIS, QR, *STOPKA]],  # pozycje na drugiej stronie
    [_pierwsza(3), [VAT, *PODPIS, *STOPKA]],                                                        # bez ramki KSeF
    [_pierwsza(3), [VAT, *PODPIS, QR, (772.0, "Nieznany dopisek"), *STOPKA]],                       # coś poza pasami
    [_pierwsza(3), [VAT, *PODPIS, QR, *STOPKA], [(30.0, "trzecia")]],
])
def test_w_kazdym_innym_ukladzie_zostaje_oryginal(strony):
    plik = _pdf(*strony)
    assert na_jednej(plik) == plik


def test_zepsuty_plik_i_inny_format_wracaja_bez_zmian():
    maly = _pdf(_pierwsza(3), [VAT, *PODPIS, QR, *STOPKA], szer=283)
    assert na_jednej(b"%PDF-1.4 smieci") == b"%PDF-1.4 smieci" and na_jednej(maly) == maly
