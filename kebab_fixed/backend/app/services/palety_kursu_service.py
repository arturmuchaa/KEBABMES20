"""Palety zwrotne wydane z kursem (spec 2026-12-19-saldo-palet-zwrotnych).

Każdy wydany karton stoi na palecie. Gdy przy ważeniu paleta była zwrotna,
klient jest nam ją winny. Po zakończeniu załadunku powstaje JEDEN druk
„WZ na PALETY” na klienta na kurs (container_docs, kind='palety_kursu'),
a wydanie księguje się w księdze nośników ze znakiem minus pod źródłem
`kurs_palety` / `{loading_id}:{partner_id}`. Ponowne zakończenie tego samego
kursu poprawia ten sam dokument i księguje tylko różnicę (book_assets jest
różnicowe). Zwrot pustych wpisuje się przez settle_doc (+N).
"""
from __future__ import annotations

import json
from datetime import date
from typing import Any, Dict, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_one, transaction
from app.logging_config import get_logger
from app.services.container_ledger_service import book_assets, partner_balance_cx
from app.utils.containers import ASSET_TYPES, format_container_doc_number
from app.utils.ids import cuid, now_iso

logger = get_logger(__name__)

KIND = "palety_kursu"
SOURCE = "kurs_palety"


def _czyste_liczby(liczby: Dict[str, Any]) -> Dict[str, int]:
    out: Dict[str, int] = {}
    for asset, n in (liczby or {}).items():
        if asset not in ASSET_TYPES:
            raise HTTPException(400, f"Nieznany rodzaj palety: {asset}")
        try:
            v = int(n or 0)
        except (TypeError, ValueError):
            raise HTTPException(400, "Liczba palet musi być liczbą całkowitą")
        if v < 0:
            raise HTTPException(400, "Liczba palet nie może być ujemna")
        if v:
            out[asset] = v
    return out


def _uwagi(bez_wazenia: int) -> str:
    if bez_wazenia > 0:
        return f"{bez_wazenia} kart. bez ważenia — nie policzone"
    return ""


def _ksieguj_i_zamroz(conn, doc_id: str, partner_id: str, source_key: str,
                      liczby: Dict[str, int], dzien: str, kto: str) -> None:
    book_assets(conn, partner_id=partner_id, source_type=SOURCE, source_id=source_key,
                targets={a: -n for a, n in liczby.items()}, movement_date=dzien,
                doc_id=doc_id, note="Wydanie palet z kursu", confirmed=True,
                created_by=kto or None)
    bal = partner_balance_cx(conn, partner_id)
    cx_execute(conn, "UPDATE container_docs SET balance_after=%s WHERE id=%s",
               (json.dumps(bal), doc_id))


def _linie(liczby: Dict[str, int], stare: Any = None) -> list:
    """Linie dokumentu: wydano = in_qty (kolumna „Wydanie”), zwrot = out_qty.
    Zwrot już wpisany zostaje."""
    if not isinstance(stare, list):
        stare = json.loads(stare or "[]")
    zwrot = {l["asset_type"]: int(l.get("out_qty") or 0) for l in stare}
    assets = [a for a in ASSET_TYPES if liczby.get(a) or zwrot.get(a)]
    return [{"asset_type": a, "in_qty": int(liczby.get(a) or 0), "out_qty": zwrot.get(a, 0)}
            for a in assets]


def wystaw_palety_kursu(conn, *, loading_id: str, partner_id: str, liczby: Dict[str, int],
                        bez_wazenia: int = 0, vehicle: str = "", data: str = "",
                        kto: str = "") -> Optional[Dict[str, Any]]:
    """Utwórz albo popraw druk palet klienta dla kursu (w transakcji wołającego)."""
    czyste = _czyste_liczby(liczby)
    source_key = f"{loading_id}:{partner_id}"
    dzien = (data or date.today().isoformat())[:10]
    row = cx_query_one(conn, "SELECT id, lines, doc_date FROM container_docs "
                             "WHERE kind=%s AND source_key=%s AND status<>'anulowany' FOR UPDATE",
                       (KIND, source_key))
    if not row and not czyste:
        return None
    if row:
        did = row["id"]
        cx_execute(conn, "UPDATE container_docs SET lines=%s, notes=%s, vehicle=COALESCE(NULLIF(%s,''), vehicle) "
                         "WHERE id=%s",
                   (json.dumps(_linie(czyste, row["lines"])), _uwagi(bez_wazenia), vehicle or "", did))
        dzien = str(row["doc_date"])[:10]
    else:
        partner = cx_query_one(conn, "SELECT * FROM container_partners WHERE id=%s", (partner_id,))
        if not partner:
            raise HTTPException(404, "Kontrahent pojemnikowy nie istnieje")
        from app.services.container_docs_service import _seller_block
        ym = f"{dzien[2:4]}{dzien[5:7]}"
        seq = int(cx_query_one(conn, "SELECT COALESCE(MAX(seq),0)+1 AS n FROM container_docs "
                                     "WHERE year_month=%s", (ym,))["n"])
        did = cuid()
        snapshot = {"id": partner_id, "name": partner["name"], "nip": partner["nip"] or "",
                    "address": partner["address"] or ""}
        cx_execute(
            conn,
            "INSERT INTO container_docs (id, number, seq, year_month, partner_id, partner_snapshot, "
            " seller, doc_date, driver, vehicle, lines, balance_after, status, notes, kind, source_key, "
            " linked_sources, created_by, created_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'',%s,%s,'{}','oczekuje',%s,%s,%s,'[]',%s,%s)",
            (did, format_container_doc_number(seq, ym), seq, ym, partner_id, json.dumps(snapshot),
             json.dumps(_seller_block()), dzien, vehicle or "", json.dumps(_linie(czyste)),
             _uwagi(bez_wazenia), KIND, source_key, kto or None, now_iso()))
    _ksieguj_i_zamroz(conn, did, partner_id, source_key, czyste, dzien, kto)
    logger.info("containers.palety_kursu", extra={"doc_id": did, "loading_id": loading_id,
                                                  "partner_id": partner_id, "liczby": czyste})
    return {"id": did}


def popraw_wydane(doc_id: str, liczby: Dict[str, int], kto: str = "") -> Dict[str, Any]:
    """Biuro poprawia liczbę wydanych palet, dopóki zwrot nie jest wpisany."""
    from app.services.container_docs_service import get_doc
    czyste = _czyste_liczby(liczby)
    with transaction() as conn:
        row = cx_query_one(conn, "SELECT id, partner_id, status, kind, source_key, lines, doc_date "
                                 "FROM container_docs WHERE id=%s FOR UPDATE", (doc_id,))
        if not row:
            raise HTTPException(404, "Dokument nie istnieje")
        if row["kind"] != KIND:
            raise HTTPException(409, "To nie jest druk palet z kursu")
        if row["status"] != "oczekuje":
            raise HTTPException(409, "Dokument rozliczony — popraw saldo wpisem ręcznym")
        cx_execute(conn, "UPDATE container_docs SET lines=%s WHERE id=%s",
                   (json.dumps(_linie(czyste, row["lines"])), doc_id))
        _ksieguj_i_zamroz(conn, doc_id, row["partner_id"], row["source_key"], czyste,
                          str(row["doc_date"])[:10], kto)
    return get_doc(doc_id)
