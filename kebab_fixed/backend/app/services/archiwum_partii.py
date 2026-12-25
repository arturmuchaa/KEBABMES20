"""Archiwum partii i numerów przyjęć — ten sam numer w kolejnych latach.

Numery partii ruszają co rok od 1 (od 2027), więc po jakimś czasie wracają te
z poprzedniego roku. Stara partia nie znika: gdy nic z niej nie zostało, oddaje
goły numer nowej i dostaje rok („750/26”) wszędzie, gdzie wiąże ją numer.
Wydrukowanych etykiet i dokumentów nie ruszamy — numer wyrobu („041226 750”)
ma datę, a z daty wynika, o którą partię 750 chodzi.

Reguła: partia o danym numerze z dnia D to ta, którą przyjęto najpóźniej, ale
nie po D. Na tym stoi śledzenie wstecz i do przodu, Karta PK i wycofanie.
"""
from __future__ import annotations

import re
from datetime import date, timedelta
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from app.db import cx_execute, cx_query_one, query_all, query_one
from app.logging_config import get_logger
from app.utils.batch_numbers import kebab_batch_wsad

logger = get_logger(__name__)

_Z_ROKIEM = re.compile(r"^(\d+U?)/(\d{2})$")
_PRZYJECIE = re.compile(r"^((?:DF/)?\d+/\d{2}U?)/(\d{4}|\d{2})$")
_DATA_WYROBU = re.compile(r"^(\d{2})(\d{2})(\d{2})\s")

#: O tyle przyjęcie może mieć datę późniejszą niż wyrób z tego mięsa.
_SPOZNIONY_WPIS = timedelta(days=14)

#: Historia numeru: (dzień przyjęcia, numer w bazie), od najstarszej.
Historia = Dict[str, List[Tuple[str, str]]]

#: Kolumny, w których partię surowca wiąże sam numer (lot b/s ma przyrostek „-BS”).
_KOLUMNY = (
    ("raw_batches", "internal_batch_no"), ("deboning_entries", "raw_batch_no"), ("batch_byproducts", "raw_batch_no"),
    ("byproduct_lots", "raw_batch_no"), ("meat_stock", "raw_batch_no"), ("meat_stock", "lot_no"),
    ("meat_pallet_lots", "lot_no"), ("mixing_charge_pallets", "lot_no"), ("mixing_session_lots", "raw_batch_no"),
)

#: Jeden wiersz = coś z tej partii jeszcze żyje, więc numeru nie wolno oddać.
_SQL_ZYJE = """
    SELECT 1 FROM raw_batches WHERE internal_batch_no = %(n)s AND COALESCE(kg_available,0) > 0
    UNION ALL SELECT 1 FROM meat_stock WHERE lot_no IN (%(n)s, %(n)s || '-BS')
        AND (COALESCE(kg_available,0) > 0 OR COALESCE(kg_reserved,0) > 0 OR raw_batch_id IS NULL)
    UNION ALL SELECT 1 FROM byproduct_lots WHERE raw_batch_no = %(n)s AND status = 'open' AND COALESCE(kg,0) > 0
    UNION ALL SELECT 1 FROM seasoned_meat WHERE string_to_array(batch_no,'/') @> ARRAY[%(n)s] AND COALESCE(kg_available,0) > 0
    UNION ALL SELECT 1 FROM meat_pallet_lots l JOIN meat_pallets p ON p.id = l.pallet_id
        WHERE l.lot_no IN (%(n)s, %(n)s || '-BS') AND p.deleted_at IS NULL AND p.consumed_at IS NULL
    UNION ALL SELECT 1 FROM mixing_charge_pallets cp JOIN mixing_charges c ON c.id = cp.charge_id
        WHERE cp.lot_no IN (%(n)s, %(n)s || '-BS') AND c.status IN ('loaded','mixing')
    LIMIT 1
"""


def numer_bazowy(numer: str) -> str:
    """„750/26” → „750”; numer bez roku zostaje bez zmian."""
    m = _Z_ROKIEM.match(numer or "")
    return m.group(1) if m else (numer or "")


def _rok_do_archiwum(pytaj: Callable[[str, Any], Optional[Dict]], numer: str, dzien: Optional[str]) -> Optional[str]:
    """Rok starej partii, która może oddać numer dostawie z dnia `dzien`; None = nie może."""
    stara = pytaj("SELECT COALESCE(received_date, created_at::date) AS d FROM raw_batches WHERE internal_batch_no=%s", (numer,))
    if not stara or not stara.get("d"):
        return None
    rok = str(stara["d"])[:4]
    if rok >= str(dzien or date.today().isoformat())[:4] or pytaj(_SQL_ZYJE, {"n": numer}):
        return None
    if pytaj("SELECT 1 FROM raw_batches WHERE internal_batch_no=%s", (f"{numer}/{rok[2:]}",)):
        return None
    return rok


def mozna_odlozyc(numer: str, dzien: Optional[str]) -> bool:
    """Podgląd dla podpowiedzi numeru — nic nie zmienia."""
    return _rok_do_archiwum(query_one, numer, dzien) is not None


def odloz_cx(conn, numer: str, dzien: Optional[str]) -> bool:
    """Zużyta partia z poprzedniego roku oddaje numer i dostaje rok. True = numer wolny."""
    cx_query_one(conn, "SELECT id FROM raw_batches WHERE internal_batch_no=%s FOR UPDATE", (numer,))
    rok = _rok_do_archiwum(lambda q, p: cx_query_one(conn, q, p), numer, dzien)
    if rok is None:
        return False
    nowy = f"{numer}/{rok[2:]}"
    # Numer był dotąd jedyny w bazie, więc każdy zapis z nim należy do starej partii.
    for tabela, kolumna in _KOLUMNY:
        cx_execute(conn, f"UPDATE {tabela} SET {kolumna} = %s || substr({kolumna}, %s) WHERE {kolumna} IN (%s, %s)",
                   (nowy, len(numer) + 1, numer, f"{numer}-BS"))
    logger.info("raw_batch.archived", extra={"numer": numer, "nowy_numer": nowy})
    return True


# ── Która partia o tym numerze ─────────────────────────────────────────

def historia(bazowe: Iterable[str]) -> Historia:
    bazowe = sorted({b for b in bazowe if b})
    out: Historia = {}
    if bazowe:
        for r in query_all(
            "SELECT rb.internal_batch_no AS nr, COALESCE(rb.received_date, r.received_date) AS d FROM raw_batches rb "
            "LEFT JOIN receptions r ON r.id = rb.reception_id WHERE split_part(rb.internal_batch_no,'/',1) = ANY(%s) "
            "ORDER BY COALESCE(rb.received_date, r.received_date) NULLS FIRST, rb.created_at", (bazowe,)):
            out.setdefault(numer_bazowy(r["nr"]), []).append((str(r["d"] or "")[:10], r["nr"]))
    return out


def partia_z_dnia(hist: Historia, bazowy: str, dzien: Any) -> str:
    """Numer w bazie partii `bazowy`, z której mógł powstać zapis z dnia `dzien`."""
    lista = hist.get(bazowy) or []
    if not lista:
        return bazowy
    d = str(dzien or "")[:10]
    if not d:
        return lista[-1][1]
    pasuje = next((nr for od, nr in reversed(lista) if od <= d), None)
    if pasuje:
        return pasuje
    # Dostawę bywa, że wpisano parę dni po produkcji. Późniejsza to już inna partia
    # o tym samym numerze: zapis zostaje bez mięsa, zamiast wskazać cudze.
    if date.fromisoformat(lista[0][0]) - date.fromisoformat(d) <= _SPOZNIONY_WPIS:
        return lista[0][1]
    return f"{bazowy}/{d[2:4]}"


def dzien_wyrobu(batch_no: str) -> Optional[str]:
    """„041226 750” → „2026-12-04”."""
    m = _DATA_WYROBU.match(batch_no or "")
    return f"20{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else None


def wsady_wyrobow(partie: Iterable[str]) -> Dict[str, Dict[str, str]]:
    """Partia wyrobu → {numer z etykiety: numer partii surowca w bazie}."""
    czesci = {p: [w.strip() for w in kebab_batch_wsad(p or "").split("/") if w.strip()] for p in partie}
    hist = historia(w for ws in czesci.values() for w in ws)
    return {p: {w: partia_z_dnia(hist, w, dzien_wyrobu(p)) for w in ws} for p, ws in czesci.items()}


# ── Numery przyjęć (mięso „42/11”, dostawy „DF/3/11”) — też wracają co rok ──

def _przyjecia(tabela: str, klucz: str, kolumny: str) -> List[Dict[str, Any]]:
    m = _PRZYJECIE.match((klucz or "").strip())
    nr, rok = (m.group(1), m.group(2)[-2:]) if m else (klucz, None)
    wiersze = query_all(f"SELECT {kolumny}, reception_no, left(reception_period,4) AS rok FROM {tabela} "
                        "WHERE reception_no=%s ORDER BY received_date DESC NULLS LAST", (nr,))
    kilka = len({w["rok"] for w in wiersze}) > 1
    for w in wiersze:
        w["klucz"] = f"{nr}/{w['rok']}" if kilka else nr
    return [w for w in wiersze if rok is None or (w["rok"] or "")[-2:] == rok]


def przyjecia(klucz: str) -> List[Dict[str, Any]]:
    """Przyjęcia mięsa o tym numerze („1/07” albo z rokiem „1/07/2026”), najnowsze pierwsze."""
    return _przyjecia("receptions", klucz, "id, received_date, supplier_name")


def dostawy_df(klucz: str) -> List[Dict[str, Any]]:
    """Jak `przyjecia`, dla przypraw i opakowań. `do` = kiedy przyszła następna o tym numerze."""
    wszystkie = _przyjecia("ingredient_receptions", numer_df(klucz), "id, received_date, supplier_name, assortment")
    for nowsza, starsza in zip(wszystkie, wszystkie[1:]):
        starsza["do"] = nowsza["received_date"]
    m = _PRZYJECIE.match((klucz or "").strip())
    return [w for w in wszystkie if not m or (w["rok"] or "")[-2:] == m.group(2)[-2:]]


def numer_df(klucz: str) -> str:
    m = _PRZYJECIE.match((klucz or "").strip())
    return m.group(1) if m else (klucz or "")


def klucze_przyjec(ids: Iterable[str]) -> List[str]:
    """Klucze przyjęć po id: goły numer, a gdy numer jest w kilku latach — z rokiem."""
    return [r["klucz"] for r in query_all(
        """
        SELECT r.reception_no || CASE WHEN EXISTS (SELECT 1 FROM receptions x WHERE x.reception_no = r.reception_no
                 AND left(x.reception_period,4) <> left(r.reception_period,4)) THEN '/' || left(r.reception_period,4) ELSE '' END AS klucz
          FROM receptions r WHERE r.id = ANY(%s) ORDER BY r.received_date, r.reception_no
        """, (list(ids),))]
