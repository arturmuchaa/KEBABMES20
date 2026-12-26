"""Kod DataMatrix na etykietach drukowanych z serwera (18.12.2026).

Skaner DS2278 źle czytał małe QR; ta sama treść w DataMatrix ECC200 daje
większe kwadraciki w tym samym miejscu. Reguły są te same co we froncie
(`src/features/labels/dataMatrix.ts`) — testy obu stron sprawdzają ten sam
napis ZPL.

- Treść: `U|<20 hex>` → `U<20 hex>` (też `SP`, `SCARTON`); parsery skanów
  przyjmują oba zapisy. `PAL|zam|nr` i wszystko inne bez zmian.
- Rozmiar symbolu: najmniejszy kwadrat ECC200 mieszczący 1 słowo kodowe na
  bajt UTF-8 (2 dla bajtu > 127) — górna granica dla każdego kodera, więc
  drukarka zawsze zmieści dane w wymuszonym `^BX…,n,n`.
"""
from __future__ import annotations

import re
from typing import Optional

from app.utils.kod_krotki import kod_z_id
from app.utils.unit_codes import parse_unit_qr

# Kwadratowe symbole ECC200: bok → liczba słów kodowych danych.
_POJEMNOSC = ((10, 3), (12, 5), (14, 8), (16, 12), (18, 18), (20, 22), (22, 30),
              (24, 36), (26, 44), (32, 62), (36, 86), (40, 114), (44, 144))

_SKROCONY = re.compile(r"^(U|SP|SCARTON)\|([0-9a-fA-F]{20})$")
_KROTKI = re.compile(r"^S[0-9]{8}$")
_NIEDOZWOLONE = re.compile(r"[\^~\x00-\x1f\x7f]")
# Pole QR z szablonu Zebry PO scaleniu wartości: ^FO x,y ^BQ…,2,mag … ^FD<poziom>A,dane ^FS.
_POLE_QR = re.compile(r"\^FO(\d+),(\d+)\^BQ[NRIB],2,(\d+)[^^]*\^FD([HQML])A,([^^]*)\^FS")
# Pojemność QR w trybie bajtowym (wersje 1–10) dla poziomów korekcji — z niej
# liczymy, ile modułów miał dawny QR, żeby DataMatrix nie wyszedł poza jego kwadrat.
_QR_BAJTY = {
    "L": (17, 32, 53, 78, 106, 134, 154, 192, 230, 271),
    "M": (14, 26, 42, 62, 84, 106, 122, 152, 180, 213),
    "Q": (11, 20, 32, 46, 60, 74, 86, 108, 130, 151),
    "H": (7, 14, 24, 34, 44, 58, 64, 84, 98, 119),
}


def kod_na_etykiete(kod: str) -> str:
    """Treść kodu na wydruku: sztuka → krótki kod (`S00012340`, 26.12.2026),
    a starsza `U|<id>` → `U<id>` (też `SP`, `SCARTON`)."""
    m = _SKROCONY.match(kod or "")
    if not m:
        return kod or ""
    krotki = kod_z_id(m.group(2)) if m.group(1) == "U" else None
    return krotki or f"{m.group(1)}{m.group(2)}"


def rozmiar_datamatrix(dane: str) -> int:
    """Najmniejszy kwadrat ECC200 mieszczący dane; ValueError, gdy za dużo."""
    # Krótki kod: litera + 4 pary cyfr = 5 słów (ASCII pakuje pary cyfr).
    if _KROTKI.match(dane or ""):
        return 12
    slowa = sum(2 if b > 127 else 1 for b in (dane or "").encode("utf-8"))
    for bok, pojemnosc in _POJEMNOSC:
        if pojemnosc >= slowa:
            return bok
    raise ValueError(f"Za dużo danych na kod DataMatrix: {slowa} słów kodowych")


def datamatrix_zpl(x: int, y: int, dane: str, pole_dots: int) -> str:
    """Pole `^BX`: symbol wypełnia kwadrat `pole_dots`, wyśrodkowany, rozmiar wymuszony."""
    czyste = _NIEDOZWOLONE.sub("", dane or "")
    n = rozmiar_datamatrix(czyste)
    m = max(1, pole_dots // n)
    inset = max(0, (pole_dots - n * m) // 2)
    return f"^FO{x + inset},{y + inset}^BXN,{m},200,{n},{n}^FD{czyste}^FS"


def moduly_dawnego_qr(dane: str, poziom: str) -> Optional[int]:
    """Bok (w modułach) QR z tymi danymi w trybie bajtowym; None powyżej wersji 10."""
    n = len((dane or "").encode("utf-8"))
    for wersja, pojemnosc in enumerate(_QR_BAJTY.get(poziom, _QR_BAJTY["Q"]), 1):
        if pojemnosc >= n:
            return 17 + 4 * wersja
    return None


def datamatrix_w_miejscu_qr(x: int, y: int, dane: str, poziom: str, mag: int) -> Optional[str]:
    """DataMatrix zamiast QR KODU SZTUKI, w kwadracie, który zajmował dawny QR
    (moduły wg poziomu korekcji × mag). None, gdy to nie kod sztuki (np. adres
    strony na szablonie klienta) albo dane się nie mieszczą — wtedy zostaje QR."""
    if parse_unit_qr(dane) is None:
        return None
    moduly = moduly_dawnego_qr(dane, poziom)
    if moduly is None:
        return None
    try:
        return datamatrix_zpl(x, y, kod_na_etykiete(dane), moduly * mag)
    except ValueError:
        return None


def qr_na_datamatrix(zpl: str) -> str:
    """Zamienia pole QR kodu sztuki (`^FO…^BQ…^FD?A,U|…^FS`) scalonego szablonu
    na DataMatrix w tym samym kwadracie. Inne QR (statyczne), pola z `^FT`
    i wszystko inne zostają bez zmian."""
    def _zamien(m: re.Match) -> str:
        x, y, mag = int(m.group(1)), int(m.group(2)), int(m.group(3))
        return datamatrix_w_miejscu_qr(x, y, m.group(5), m.group(4), mag) or m.group(0)
    return _POLE_QR.sub(_zamien, zpl or "")
