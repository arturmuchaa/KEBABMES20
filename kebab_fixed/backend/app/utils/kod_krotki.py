"""Krótki kod sztuki (26.12.2026): `S` + 7 cyfr numeru + cyfra kontrolna.

Etykieta sztuki ma mało miejsca, a każdą sztukę skanuje się dwa razy, często
pod folią — liczy się wielkość kwadracika. Pełne id (20 hex) daje DataMatrix
20×20, a `S00012340` mieści się w 12×12.

Bez tabeli zamian: nowa sztuka dostaje id, z którego numer wynika wprost
(prefiks 12 znaków + 8 cyfr). Dalej to zwykłe 20 znaków hex, więc baza,
`U|<id>` i skan bez sieci działają jak dotąd, a stare etykiety czytają się
po staremu. Kartony i palety mają duże kody — bez zmian.

- Bez `|`: układ klawiatury skanera i CapsLock niczego nie psują.
- Cyfra kontrolna (Damm) łapie każdą pomyloną cyfrę i zamianę sąsiednich.

Ta sama reguła: `src/features/scan/kodKrotki.ts` (wspólne przykłady w testach).
"""
from __future__ import annotations

import re
from typing import Optional

_PREFIKS = "0000000000a1"
SEKWENCJA = "kod_sztuki_seq"
MAX_NUMER = 9_999_999

_DAMM = (
    "0317598642", "7092154863", "4206871359", "1750983426", "6123045978",
    "3674209581", "5869720134", "8945362017", "9438617205", "2581436790",
)
_KOD = re.compile(r"^[Ss]([0-9]{8})$")
_ID = re.compile(_PREFIKS + r"([0-9]{8})")


def _damm(cyfry: str) -> int:
    stan = 0
    for c in cyfry:
        stan = int(_DAMM[stan][int(c)])
    return stan


def id_z_numeru(numer: int) -> str:
    """Id sztuki (20 hex) dla kolejnego numeru; ValueError poza zakresem."""
    if not 0 < numer <= MAX_NUMER:
        raise ValueError(f"Numer kodu poza zakresem: {numer}")
    cyfry = f"{numer:07d}"
    return f"{_PREFIKS}{cyfry}{_damm(cyfry)}"


def kod_z_id(unit_id: Optional[str]) -> Optional[str]:
    """`S00012340` dla id nadanego z numeru; None dla starego, losowego id."""
    m = _ID.fullmatch((unit_id or "").lower())
    return f"S{m.group(1)}" if m and _damm(m.group(1)) == 0 else None


def id_z_kodu(kod: Optional[str]) -> Optional[str]:
    """Id sztuki z zeskanowanego krótkiego kodu; None, gdy to inny kod albo
    cyfra kontrolna się nie zgadza."""
    s = re.sub(r"[\x00-\x1f\x7f]", "", kod or "").strip()
    s = re.sub(r"^\][A-Za-z][0-9A-Za-z]", "", s).strip()
    m = _KOD.match(s)
    return f"{_PREFIKS}{m.group(1)}" if m and _damm(m.group(1)) == 0 else None


def nowe_id_sztuki(conn) -> str:
    """Id nowej sztuki z kolejnym krótkim numerem.

    Sekwencja Postgresa, nie tabela `sequences`: nie blokuje równoległych
    zapisów. Po wyczerpaniu numerów wraca zwykłe losowe id (długi kod)."""
    from app.db import cx_query_one
    from app.utils.ids import cuid
    numer = int(cx_query_one(conn, "SELECT nextval(%s::regclass) AS n", (SEKWENCJA,))["n"])
    return id_z_numeru(numer) if numer <= MAX_NUMER else cuid()
