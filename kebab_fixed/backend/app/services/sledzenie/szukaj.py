"""Rozpoznanie wpisu: cokolwiek z dokumentów → rodzaj i klucz startu śledzenia.

Kilka trafień (np. `743` jako wsad i jako partia dostawcy) zwracamy wszystkie —
użytkownik wybiera; zgadywanie przy śledzeniu partii byłoby niebezpieczne.
"""
from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Dict, List

from app.db import query_all
from app.services.archiwum_partii import dostawy_df, przyjecia

_PREFIKSY = re.compile(r"^(df|pk|wz|wm)(?=/)", re.I)


def _norm(q: str) -> str:
    s = re.sub(r"\s+", " ", (q or "").strip())
    return _PREFIKSY.sub(lambda m: m.group(1).upper(), s)


def _dpl(v: Any) -> str:
    if isinstance(v, (date, datetime)):
        return v.strftime("%d.%m.%Y")
    return str(v or "")


def szukaj(q: str) -> List[Dict[str, Any]]:
    s = _norm(q)
    if not s:
        return []
    out: List[Dict[str, Any]] = []
    m = re.match(r"^(\d+U?)/(\d{2})$", s, re.I)
    nr, rok = (m.group(1).upper(), m.group(2)) if m else (s, "")

    for r in query_all(
        "SELECT batch_no, MAX(recipe_name) AS recipe, MIN(produced_date) AS d, SUM(qty) AS szt "
        "FROM finished_goods WHERE batch_no = %s GROUP BY batch_no", (s,)):
        out.append({"typ": "partia_wyrobu", "klucz": r["batch_no"],
                    "opis": f"Partia wyrobu · {r['recipe'] or ''} · {_dpl(r['d'])} · {int(r['szt'] or 0)} szt"})
    for r in query_all(
        # „750” to partie 750 ze wszystkich lat; „750/26” — tylko z 2026, także zanim dostanie rok w numerze.
        "SELECT rb.internal_batch_no AS k, rb.material_name, r.reception_no, COALESCE(r.supplier_name, rb.supplier_name) AS dost, "
        "COALESCE(rb.received_date, r.received_date) AS d "
        "FROM raw_batches rb LEFT JOIN receptions r ON r.id = rb.reception_id "
        "WHERE split_part(rb.internal_batch_no,'/',1) = %s AND (%s = '' OR to_char(COALESCE(rb.received_date, r.received_date),'YY') = %s) "
        "ORDER BY COALESCE(rb.received_date, r.received_date) DESC NULLS LAST", (nr, rok, rok)):
        out.append({"typ": "wsad", "klucz": r["k"],
                    "opis": f"Partia surowca {r['k']} · {r['material_name'] or ''} · {_dpl(r['d']) or 'bez daty'} · przyjęcie {r['reception_no'] or '—'} · {r['dost'] or ''}"})
    for r in przyjecia(s):
        out.append({"typ": "przyjecie", "klucz": r["klucz"],
                    "opis": f"Przyjęcie surowca {r['klucz']} · {_dpl(r['received_date'])} · {r['supplier_name'] or ''}"})
    for r in query_all(
        "SELECT DISTINCT rsb.supplier_batch_no AS k, r.reception_no, r.supplier_name FROM reception_supplier_batches rsb "
        "LEFT JOIN receptions r ON r.id = rsb.reception_id WHERE rsb.supplier_batch_no = %s", (s,)):
        out.append({"typ": "partia_dostawcy", "klucz": r["k"],
                    "opis": f"Partia dostawcy {r['k']} · przyjęcie {r['reception_no'] or '—'} · {r['supplier_name'] or ''}"})
    for r in dostawy_df(s):
        out.append({"typ": "dostawa_df", "klucz": r["klucz"],
                    "opis": f"Dostawa {r['klucz']} · {r['assortment'] or ''} · {_dpl(r['received_date'])} · {r['supplier_name'] or ''}"})
    for r in query_all("SELECT card_no AS k, plan_date FROM production_cards WHERE card_no = %s", (s,)):
        out.append({"typ": "karta_pk", "klucz": r["k"], "opis": f"Karta realizacji produkcji {r['k']} · {_dpl(r['plan_date'])}"})
    for r in query_all(
        "SELECT number AS k, client_name, issue_date FROM hdi_documents WHERE number = %s AND status <> 'anulowany'", (s,)):
        out.append({"typ": "hdi", "klucz": r["k"], "opis": f"HDI {r['k']} · {r['client_name'] or ''} · {r['issue_date'] or ''}"})
    for r in query_all(
        "SELECT number AS k, buyer_name, issued_date FROM wz_documents WHERE number = %s AND status <> 'anulowany'", (s,)):
        out.append({"typ": "wydanie", "klucz": r["k"], "opis": f"Dokument {r['k']} · {r['buyer_name'] or ''} · {_dpl(r['issued_date'])}"})
    return out
