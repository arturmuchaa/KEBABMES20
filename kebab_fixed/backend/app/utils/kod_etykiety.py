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

# Kwadratowe symbole ECC200: bok → liczba słów kodowych danych.
_POJEMNOSC = ((10, 3), (12, 5), (14, 8), (16, 12), (18, 18), (20, 22), (22, 30),
              (24, 36), (26, 44), (32, 62), (36, 86), (40, 114), (44, 144))

_SKROCONY = re.compile(r"^(U|SP|SCARTON)\|([0-9a-fA-F]{20})$")
_NIEDOZWOLONE = re.compile(r"[\^~\x00-\x1f\x7f]")
# Pole QR z szablonu Zebry PO scaleniu wartości: ^FO x,y ^BQ…,2,mag … ^FD?A,dane ^FS.
_POLE_QR = re.compile(r"\^FO(\d+),(\d+)\^BQ[NRIB],2,(\d+)[^^]*\^FD[HQML]A,([^^]*)\^FS")
# Dawny QR kodu sztuki (`U|` + 20 hex, poziom Q/M) miał 29 modułów — ten sam ślad.
_MODULY_DAWNEGO_QR = 29


def kod_na_etykiete(kod: str) -> str:
    """Treść kodu na wydruku: `U|<id>` → `U<id>` (też `SP`, `SCARTON`)."""
    m = _SKROCONY.match(kod or "")
    return f"{m.group(1)}{m.group(2)}" if m else (kod or "")


def rozmiar_datamatrix(dane: str) -> int:
    """Najmniejszy kwadrat ECC200 mieszczący dane; ValueError, gdy za dużo."""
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


def qr_na_datamatrix(zpl: str) -> str:
    """Zamienia pola QR (`^FO…^BQ…^FD?A,…^FS`) scalonego szablonu na DataMatrix
    w tym samym kwadracie. Pola z `^FT` i wszystko inne zostają bez zmian."""
    def _zamien(m: re.Match) -> str:
        x, y, mag = int(m.group(1)), int(m.group(2)), int(m.group(3))
        return datamatrix_zpl(x, y, kod_na_etykiete(m.group(4)), _MODULY_DAWNEGO_QR * mag)
    return _POLE_QR.sub(_zamien, zpl or "")
