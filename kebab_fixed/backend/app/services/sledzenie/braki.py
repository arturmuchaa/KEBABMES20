"""Partie bez pełnego śladu — luki, przez które wycofanie byłoby niepełne.

Trzy rodzaje: wyrób, którego numer nie prowadzi do mięsa; zużyte mięso, z którego
nie widać wyrobu ani sprzedaży; partia bez numeru dostawcy (zgłoszenie od dostawcy
przychodzi po jego numerze). Tylko odczyt — poprawia się je tam, gdzie powstały.
"""
from __future__ import annotations

from typing import Any, Dict, List

from app.db import query_all
from app.services.archiwum_partii import historia, numer_bazowy, partia_z_dnia, wsady_wyrobow
from app.services.sledzenie.wspolne import iso

#: Tyle dni partia może czekać na wyrób, zanim uznamy to za lukę.
_DNI_NA_PRODUKCJE = 3


def braki(od: str, do: str) -> List[Dict[str, Any]]:
    wyroby = query_all(
        "SELECT batch_no, MAX(recipe_name) AS recipe, MIN(produced_date) AS d, SUM(qty) AS szt, SUM(total_kg) AS kg "
        "FROM finished_goods WHERE produced_date >= %s::date AND COALESCE(qty,0) > 0 AND COALESCE(batch_no,'') <> '' "
        "GROUP BY batch_no ORDER BY MIN(produced_date), batch_no", (od,))
    mapa = wsady_wyrobow(w["batch_no"] for w in wyroby)
    partie = query_all(
        """
        SELECT rb.id, rb.internal_batch_no AS nr, rb.material_name, rb.received_date, rb.kg_received,
               COALESCE(r.supplier_name, rb.supplier_name) AS dostawca,
               COALESCE(rb.supplier_batch_no,'') <> '' OR EXISTS (SELECT 1 FROM reception_supplier_batches s
                    WHERE s.raw_batch_id = rb.id AND COALESCE(s.supplier_batch_no,'') <> '') AS ma_nr,
               COALESCE(rb.kg_available,0) + COALESCE((SELECT SUM(ms.kg_available) FROM meat_stock ms WHERE ms.raw_batch_id = rb.id),0) AS zostalo,
               rb.received_date > CURRENT_DATE - %s AS swieza
          FROM raw_batches rb LEFT JOIN receptions r ON r.id = rb.reception_id
         WHERE rb.received_date BETWEEN %s::date AND %s::date AND COALESCE(rb.status,'') <> 'cancelled' AND COALESCE(rb.kg_received,0) > 0
         ORDER BY rb.received_date, rb.internal_batch_seq
        """, (_DNI_NA_PRODUKCJE, od, do))
    sprzedane = query_all(
        "SELECT DISTINCT ln->>'batch_no' AS nr, COALESCE(NULLIF(w.issued_date::text,''), w.created_at::date::text) AS d "
        "FROM wz_documents w CROSS JOIN LATERAL jsonb_array_elements(w.lines::jsonb) ln "
        "WHERE w.status <> 'anulowany' AND ln->>'stock_type' IN ('raw','meat') AND COALESCE(ln->>'batch_no','') <> ''")
    bazowe = {numer_bazowy(s["nr"].removesuffix("-BS")) for s in sprzedane}
    hist = historia(bazowe)
    ze_sladem = {nr for ws in mapa.values() for nr in ws.values()}
    ze_sladem |= {partia_z_dnia(hist, numer_bazowy(s["nr"].removesuffix("-BS")), s["d"]) for s in sprzedane}

    czesci = {w for ws in mapa.values() for w in ws}
    znane = {nr for lista in historia(czesci).values() for _, nr in lista}
    out = [{
        "rodzaj": "wyrob_bez_miesa", "typ": "partia_wyrobu", "numer": w["batch_no"], "data": iso(w["d"]), "nazwa": w["recipe"],
        "dostawca": None, "kg": round(float(w["kg"] or 0), 1), "szt": int(w["szt"] or 0),
    } for w in wyroby if iso(w["d"]) <= do and (not mapa[w["batch_no"]] or any(x not in znane for x in mapa[w["batch_no"]].values()))]

    def partia(rodzaj: str, p: Dict[str, Any]) -> Dict[str, Any]:
        return {"rodzaj": rodzaj, "typ": "wsad", "numer": p["nr"], "data": iso(p["received_date"]), "nazwa": p["material_name"],
                "dostawca": p["dostawca"], "kg": round(float(p["kg_received"]), 1), "szt": None}

    out += [partia("mieso_bez_wyrobu", p) for p in partie
            if float(p["zostalo"]) <= 0 and not p["swieza"] and p["nr"] not in ze_sladem]
    out += [partia("bez_nr_dostawcy", p) for p in partie if not p["ma_nr"]]
    return out
