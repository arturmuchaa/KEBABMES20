"""Śledzenie do przodu: od surowca / dostawy DF / karty do wyrobów, dokumentów HDI i klientów.

Bilans odpowiada na pytanie z instrukcji 2.7: czy zakład rozlicza się z ilości —
wyprodukowano = na HDI + w mroźni (+ różnica, którą trzeba wyjaśnić).
"""
from __future__ import annotations

from collections import OrderedDict
from typing import Any, Dict, List

from app.db import query_all
from app.services.sledzenie.wspolne import SQL_WSADY, iso
from app.services.sledzenie.wstecz import partie_ze_startu, wsady_ze_startu


def partie_w_przod(typ: str, klucz: str) -> List[str]:
    if typ in ("wsad", "przyjecie", "partia_dostawcy"):
        ws = wsady_ze_startu(typ, klucz)
        if not ws:
            return []
        return [r["batch_no"] for r in query_all(
            f"SELECT DISTINCT fg.batch_no FROM finished_goods fg WHERE {SQL_WSADY} && %s::text[] "
            "AND COALESCE(fg.qty,0) > 0 ORDER BY fg.batch_no", (ws,))]
    if typ == "dostawa_df":
        return [r["batch_no"] for r in query_all(
            """
            SELECT DISTINCT fg.batch_no
              FROM production_card_allocations a
              JOIN production_card_items it ON it.id = a.item_id
              JOIN production_cards pc ON pc.id = it.card_id
              JOIN finished_goods fg ON fg.produced_date = pc.plan_date AND fg.recipe_id = pc.recipe_id
             WHERE a.status = 'zatwierdzona' AND a.df_no = %s AND COALESCE(fg.qty,0) > 0
             ORDER BY fg.batch_no
            """, (klucz,))]
    return partie_ze_startu(typ, klucz)


def do_przodu(partie: List[str]) -> Dict[str, Any]:
    pusto = {"wyprodukowano_szt": 0, "wyprodukowano_kg": 0.0, "na_hdi_szt": 0, "na_hdi_kg": 0.0, "w_mrozni_szt": 0, "roznica_szt": 0}
    if not partie:
        return {"partie": [], "klienci": [], "bilans": pusto}
    wyroby = query_all(
        """
        SELECT fg.batch_no, MAX(fg.recipe_name) AS recipe, MIN(fg.produced_date) AS d,
               SUM(fg.qty) AS szt, SUM(fg.total_kg) AS kg, SUM(COALESCE(fg.qty_available, 0)) AS mroznia
          FROM finished_goods fg WHERE fg.batch_no = ANY(%s) AND COALESCE(fg.qty,0) > 0
         GROUP BY fg.batch_no ORDER BY MIN(fg.produced_date), fg.batch_no
        """, (partie,))
    hdi_rows = query_all(
        """
        SELECT h.number, h.client_name, h.issue_date, o.client_id,
               b->>'partia' AS partia, (b->>'qty')::numeric AS szt,
               NULLIF((it->>'qty')::numeric, 0) AS it_szt, (it->>'kg')::numeric AS it_kg,
               c.name AS c_name, c.address, c.postal_code, c.city, c.phone, c.email, c.contact_name
          FROM hdi_documents h
          CROSS JOIN LATERAL jsonb_array_elements(h.items::jsonb) it
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(it->'batches', '[]'::jsonb)) b
          LEFT JOIN client_orders o ON o.id = h.order_id
          LEFT JOIN clients c ON c.id = o.client_id
         WHERE h.status <> 'anulowany' AND b->>'partia' = ANY(%s)
        """, (partie,))
    wm_rows = query_all(
        """
        SELECT w.number, w.issued_date, ln->>'batch_no' AS partia, SUM((ln->>'qty')::numeric) AS szt
          FROM wz_documents w CROSS JOIN LATERAL jsonb_array_elements(w.lines::jsonb) ln
         WHERE w.status <> 'anulowany' AND ln->>'batch_no' = ANY(%s)
         GROUP BY w.number, w.issued_date, ln->>'batch_no'
        """, (partie,))

    hdi_po_partii: Dict[str, "OrderedDict[str, Dict[str, Any]]"] = {}
    klienci: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
    for r in sorted(hdi_rows, key=lambda x: (iso(x["issue_date"]) or "", x["number"])):
        szt = int(r["szt"] or 0)
        kg = round(szt * float(r["it_kg"] or 0) / float(r["it_szt"]), 1) if r["it_szt"] else 0.0
        doc = hdi_po_partii.setdefault(r["partia"], OrderedDict()).setdefault(r["number"], {
            "number": r["number"], "client": r["c_name"] or r["client_name"], "client_id": r["client_id"],
            "date_iso": iso(r["issue_date"]), "szt": 0, "kg": 0.0})
        doc["szt"] += szt
        doc["kg"] = round(doc["kg"] + kg, 1)
        klucz = r["client_id"] or f"nazwa:{r['client_name']}"
        k = klienci.setdefault(klucz, {
            "client_id": r["client_id"], "name": r["c_name"] or r["client_name"],
            "address": ", ".join(x for x in [r["address"], " ".join(y for y in [r["postal_code"], r["city"]] if y)] if x) or None,
            "phone": r["phone"], "email": r["email"], "contact": r["contact_name"], "szt": 0, "kg": 0.0, "dokumenty": []})
        k["szt"] += szt
        k["kg"] = round(k["kg"] + kg, 1)
        if r["number"] not in k["dokumenty"]:
            k["dokumenty"].append(r["number"])
    wm_po_partii: Dict[str, List[Dict[str, Any]]] = {}
    for r in sorted(wm_rows, key=lambda x: (iso(x["issued_date"]) or "", x["number"])):
        wm_po_partii.setdefault(r["partia"], []).append({"number": r["number"], "date": iso(r["issued_date"]), "szt": int(r["szt"] or 0)})

    out_partie = []
    b = dict(pusto)
    for w in wyroby:
        hdi = list(hdi_po_partii.get(w["batch_no"], {}).values())
        szt, kg, mroz = int(w["szt"] or 0), round(float(w["kg"] or 0), 1), int(w["mroznia"] or 0)
        out_partie.append({"batch_no": w["batch_no"], "recipe": w["recipe"], "produced_date": iso(w["d"]), "szt": szt, "kg": kg,
                           "w_mrozni_szt": mroz, "hdi": hdi, "wydania": wm_po_partii.get(w["batch_no"], [])})
        b["wyprodukowano_szt"] += szt
        b["wyprodukowano_kg"] = round(b["wyprodukowano_kg"] + kg, 1)
        b["na_hdi_szt"] += sum(h["szt"] for h in hdi)
        b["na_hdi_kg"] = round(b["na_hdi_kg"] + sum(h["kg"] for h in hdi), 1)
        b["w_mrozni_szt"] += mroz
    b["roznica_szt"] = b["wyprodukowano_szt"] - b["na_hdi_szt"] - b["w_mrozni_szt"]
    return {"partie": out_partie, "klienci": list(klienci.values()), "bilans": b}
