"""Faktura z Subiekta na jednej stronie (właściciel 31.12.2026).

Od KSeF wzorzec Subiekta trzyma ramkę z kodem QR na stałe na dole kartki, a kwota i podpisy muszą zmieścić się nad nią
w całości. Przy kilku pozycjach przeskakują na drugą stronę, choć pół pierwszej jest puste. Tu trzy pasy z obu stron
(pozycje, podsumowanie, kod QR) trafiają pod siebie. Treść się nie zmienia, a przy każdej wątpliwości wraca oryginał.
"""
import io
import logging
from typing import List, Optional, Tuple

logger = logging.getLogger(__name__)

# Miary w punktach, licząc od góry kartki (wzorce „FS standard” Subiekta GT).
_POD_WIERSZEM = 8.5        # od linii pisma ostatniego wiersza do dolnej kreski tabeli
_POD_PODPISEM = 3
_NAD_QR, _WYS_QR = 22, 170  # ramka KSeF względem napisu „Sprawdź, czy…”
_ODSTEP, _DOL = 4, 20
_MIN_QR = 0.6              # mniejszy kod gorzej się skanuje

Tekst = Tuple[float, str]


def _teksty(strona, wys: float) -> List[Tekst]:
    out: List[Tekst] = []

    def zbierz(t, cm, tm, _font, _rozmiar):
        if t.strip():
            out.append((wys - (tm[4] * cm[1] + tm[5] * cm[3] + cm[5]), t.strip()))
    strona.extract_text(visitor_text=zbierz)
    return out


def _uklad(s1: List[Tekst], s2: List[Tekst]) -> Optional[Tuple[float, float, float]]:
    """(koniec pozycji, koniec podsumowania, góra ramki QR) albo None, gdy to nie ten układ."""
    dalej = [y for y, t in s1 if "dalszy na nast" in t]
    qr = [y for y, t in s2 if t.startswith("Sprawd") and "KSeF" in t]
    if len(dalej) != 1 or len(qr) != 1 or not s2:
        return None
    gora_qr = qr[0] - _NAD_QR
    pozycje = [y for y, _ in s1 if y < dalej[0] - 1]
    podsumowanie = [y for y, _ in s2 if y < gora_qr]
    if not pozycje or not podsumowanie:
        return None
    # Druga strona ma się zaczynać od tabeli VAT; dalszy ciąg pozycji = za długa faktura.
    if not any("stawki VAT" in t for y, t in s2 if y < min(podsumowanie) + 6) or not any(t.startswith("Podpis osoby") for _, t in s2):
        return None
    # Wszystko poza trzema pasami musi być stopką, inaczej coś zniknęłoby z wydruku.
    if any(gora_qr + _WYS_QR < y < dalej[0] - 1 for y, _ in s2) or any(y > dalej[0] + 1 and "InsERT" not in t for y, t in s1 + s2):
        return None
    return max(pozycje) + _POD_WIERSZEM, max(podsumowanie) + _POD_PODPISEM, gora_qr


def _zloz(plik: bytes) -> Optional[bytes]:
    from pypdf import PageObject, PdfReader, PdfWriter, Transformation
    from pypdf.generic import RectangleObject

    r = PdfReader(io.BytesIO(plik))
    if len(r.pages) != 2:
        return None
    szer, wys = float(r.pages[0].mediabox.width), float(r.pages[0].mediabox.height)
    if abs(szer - 595) > 3 or abs(wys - 842) > 3:
        return None
    u = _uklad(_teksty(r.pages[0], wys), _teksty(r.pages[1], wys))
    if not u:
        return None
    koniec, podsumowanie, gora_qr = u
    y_podsumowania = koniec + _ODSTEP
    gora_pod = 20
    y_qr = y_podsumowania + podsumowanie - gora_pod + _ODSTEP
    skala = min(1.0, (wys - _DOL - y_qr) / _WYS_QR)
    if skala < _MIN_QR:
        return None
    kartka = PageObject.create_blank_page(width=szer, height=wys)

    def wklej(nr: int, gora: float, dol: float, y: float, sk: float = 1.0) -> None:
        strona = PdfReader(io.BytesIO(plik)).pages[nr]
        for pole in ("mediabox", "cropbox", "trimbox", "artbox", "bleedbox"):
            setattr(strona, pole, RectangleObject([0, wys - dol, szer, wys - gora]))
        kartka.merge_transformed_page(strona, Transformation().scale(sk).translate(38 * (1 - sk), wys - y - sk * (wys - gora)), expand=False)

    wklej(0, 0, koniec, 0)
    wklej(1, gora_pod, podsumowanie, y_podsumowania)
    wklej(1, gora_qr, gora_qr + _WYS_QR, y_qr, skala)
    w = PdfWriter()
    w.add_page(kartka)
    w.compress_identical_objects()
    out = io.BytesIO()
    w.write(out)
    return out.getvalue()


def na_jednej(plik: bytes) -> bytes:
    try:
        return _zloz(plik) or plik
    except Exception:  # noqa: BLE001 — biuro ma dostać fakturę zawsze, choćby na dwóch stronach
        logger.exception("faktura.jedna_strona.nieudana")
        return plik
