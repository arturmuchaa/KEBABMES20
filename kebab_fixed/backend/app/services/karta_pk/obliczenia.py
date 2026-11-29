"""Czyste obliczenia karty PK — bez bazy, żeby dało się je testować wprost."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Dict, List, Optional, Tuple

from app.utils.batch_numbers import kebab_batch_wsad


def udzial_miesa(skladniki: List[float]) -> float:
    """Ułamek mięsa w wyrobie: 100 / (100 + Σ dodatków na 100 kg mięsa).

    Litry wody liczymy jak kilogramy. Receptura bez składników = samo mięso.
    """
    dodatki = sum(float(x or 0) for x in skladniki if float(x or 0) > 0)
    return 100.0 / (100.0 + dodatki)


def wsady_z_partii(batch_no: str) -> List[str]:
    """'201126 723/728' → ['723', '728'] — wsad to numer partii surowca."""
    goly = kebab_batch_wsad(batch_no or "")
    return [w.strip() for w in goly.split("/") if w.strip()]


def podzial_po_rowno(kg: float, wsady: List[str]) -> Dict[str, float]:
    """Podział kg po równo między wsady, do 0,1 kg; reszta na ostatni wsad."""
    if not wsady:
        return {}
    czesc = round(kg / len(wsady), 1)
    out = {w: czesc for w in wsady[:-1]}
    out[wsady[-1]] = round(kg - czesc * (len(wsady) - 1), 3)
    return out


@dataclass
class Pula:
    """Dostawa przyprawy/opakowania i ile z niej zostało do rozpisania."""
    kind: str
    ref: str
    df_no: str
    received_date: date
    seq: tuple
    expiry: Optional[date]
    supplier_batch_no: Optional[str]
    zostalo: float


def _klucz(p: Pula):
    return (p.received_date, p.seq, p.expiry is None, p.expiry or date.max)


def fifo(potrzeba: float, pule: List[Pula]) -> Tuple[List[Tuple[Pula, float]], float]:
    """Rozpis potrzeby na dostawy od najstarszej. Zwraca (rozpis, niedobór)."""
    zostalo = round(float(potrzeba or 0), 3)
    rozpis: List[Tuple[Pula, float]] = []
    for p in sorted(pule, key=_klucz):
        if zostalo <= 0:
            break
        if p.zostalo <= 0:
            continue
        ile = round(min(p.zostalo, zostalo), 3)
        rozpis.append((p, ile))
        zostalo = round(zostalo - ile, 3)
    return rozpis, max(zostalo, 0.0)
