"""Partie surowca na jednej liście (właściciel 25.12.2026): ile przyszło, ile wyszło
mięsa, grzbietów i kości, a przy filecie czy wołowinie ile zostało w magazynie.

Zasady kilogramów te same co w panelu i historii rozbioru: tylko domknięte wpisy,
uboczne ważone zbiorczo dla partii, a gdy ich nie ma — z wpisów pracowników.
Stan bieżący z tych samych pól co „Stan surowca”.
"""
from __future__ import annotations

from typing import Any, Dict, List

from app.db import query_all

LIMIT = 3000

_SQL = """
    SELECT b.id, b.internal_batch_no AS partia, COALESCE(NULLIF(b.material_name, ''), 'Ćwiartka z kurczaka') AS surowiec,
           b.kg_received, b.kg_available, b.received_date, b.reception_id, r.reception_no,
           COALESCE(b.is_service, false) AS usluga,
           COALESCE(NULLIF(s.display_name, ''), NULLIF(b.supplier_name, ''), r.supplier_name, '') AS dostawca,
           COALESCE(b.material_type_id = 'mat-cwiartka', false) OR d.wpisy > 0 AS do_rozbioru,
           d.wpisy, d.otwarte, d.q, d.m, COALESCE(bb.backs_kg, NULLIF(d.g, 0)) AS g, COALESCE(bb.bones_kg, NULLIF(d.k, 0)) AS k,
           m.ile AS lotow, m.stan
      FROM raw_batches b
      LEFT JOIN receptions r ON r.id = b.reception_id
      LEFT JOIN suppliers s ON s.id = b.supplier_id
      LEFT JOIN batch_byproducts bb ON bb.raw_batch_id = b.id
      LEFT JOIN (SELECT raw_batch_id, COUNT(*) AS wpisy,
                        COUNT(*) FILTER (WHERE COALESCE(status, 'complete') = 'pending') AS otwarte,
                        SUM(kg_quarter) FILTER (WHERE COALESCE(status, 'complete') = 'complete') AS q,
                        SUM(kg_meat) FILTER (WHERE COALESCE(status, 'complete') = 'complete') AS m,
                        SUM(kg_backs) FILTER (WHERE COALESCE(status, 'complete') = 'complete') AS g,
                        SUM(kg_bones) FILTER (WHERE COALESCE(status, 'complete') = 'complete') AS k
                   FROM deboning_entries GROUP BY raw_batch_id) d ON d.raw_batch_id = b.id
      LEFT JOIN (SELECT raw_batch_id, COUNT(*) AS ile, SUM(COALESCE(kg_available, 0)) AS stan
                   FROM meat_stock WHERE COALESCE(status, '') <> 'CANCELLED' GROUP BY raw_batch_id) m ON m.raw_batch_id = b.id
     WHERE COALESCE(b.status, 'active') <> 'cancelled'
     ORDER BY b.received_date DESC NULLS LAST, r.reception_period DESC NULLS LAST, r.reception_seq DESC NULLS LAST,
              b.reception_id, b.internal_batch_seq, b.internal_batch_no
     LIMIT %s
"""


def _kg(v: Any) -> float:
    return round(float(v or 0), 3)


def _wiersz(r: Dict[str, Any]) -> Dict[str, Any]:
    rozb, q = bool(r["do_rozbioru"]), _kg(r["q"])
    # Procent zawsze z tego, co już rozebrano, więc w połowie partii też mówi prawdę.
    frakcja = lambda v: None if not rozb or q <= 0 or v is None else _kg(v)
    proc = lambda v: None if frakcja(v) is None else round(float(v) / q * 100, 1)
    return {
        "id": r["id"], "partia": r["partia"], "przyjecieId": r["reception_id"] or r["id"], "przyjecie": r["reception_no"] or "",
        "data": str(r["received_date"])[:10] if r["received_date"] else None,
        "dostawca": r["dostawca"], "surowiec": r["surowiec"], "usluga": bool(r["usluga"]),
        "doRozbioru": rozb, "wTrakcie": rozb and (int(r["otwarte"] or 0) > 0 or (q > 0 and _kg(r["kg_available"]) > 0)),
        "przyszloKg": _kg(r["kg_received"]), "rozebranoKg": q if rozb else None,
        "miesoKg": frakcja(r["m"]), "grzbietyKg": frakcja(r["g"]), "kosciKg": frakcja(r["k"]),
        "miesoPct": proc(r["m"]), "grzbietyPct": proc(r["g"]), "kosciPct": proc(r["k"]),
        "zostaloDoRozbioruKg": _kg(r["kg_available"]) if rozb else None,
        # Towar przyjęty wprost na magazyn ma lot w meat_stock; starszy bez lotu — stan na partii.
        "magazynKg": _kg(r["stan"]) if rozb or r["lotow"] else _kg(r["kg_available"]),
    }


def partie_surowca() -> List[Dict[str, Any]]:
    """Od najnowszego przyjęcia; partie jednej dostawy obok siebie, rosnąco po numerze."""
    return [_wiersz(r) for r in query_all(_SQL, (LIMIT,))]
