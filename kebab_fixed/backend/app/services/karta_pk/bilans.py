"""Bilans dostaw DF (przyjęto / rozpisano na karty / zostało) i stan otwarcia.

Bilans zbiera rozbieżności w jednym miejscu zamiast blokować pracę: dostawa
rozpisana ponad przyjętą ilość jest czerwona i ma listę kart, które ją wzięły.
Stan otwarcia mówi, ile zostało w dostawach w dniu uruchomienia ewidencji —
dla przypraw podpowiadamy bieżący stan, dla opakowań bieżący stan rozdzielony
na dostawy od najnowszej (najstarsze zwykle już zużyte).
"""
from __future__ import annotations

import json
from datetime import date
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import query_all, transaction, cx_execute, cx_query_one
from app.services.karta_pk.dostawy import _data, _etykieta, data_startu


def _dostawy(kind: Optional[str]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if kind in (None, "przyprawa"):
        for r in query_all(
            """
            SELECT s.id, s.ingredient_id AS item_ref, COALESCE(i.name, s.ingredient_name) AS name,
                   COALESCE(i.unit, 'kg') AS unit, COALESCE(s.qty_initial, s.qty_available) AS przyjeto,
                   s.qty_available AS stan, COALESCE(s.received_date, s.created_at::date) AS d, s.invoice_no,
                   ir.reception_no
              FROM ingredient_stock s
              LEFT JOIN ingredients i ON i.id = s.ingredient_id
              LEFT JOIN ingredient_receptions ir ON ir.id = s.reception_id
            """):
            out.append({**r, "lot_kind": "ingredient_stock", "kind": "przyprawa"})
    if kind in (None, "opakowanie"):
        for r in query_all(
            """
            SELECT p.id, p.packaging_id AS item_ref, COALESCE(pk.name, p.packaging_name) AS name,
                   COALESCE(p.unit, pk.unit, 'szt') AS unit, p.qty AS przyjeto, pk.kg_available AS stan,
                   ir.received_date AS d, NULL AS invoice_no, ir.reception_no, ir.reception_seq
              FROM ingredient_reception_packaging p
              JOIN ingredient_receptions ir ON ir.id = p.reception_id
              LEFT JOIN packaging pk ON pk.id = p.packaging_id
            """):
            out.append({**r, "lot_kind": "reception_packaging", "kind": "opakowanie"})
    return out


def bilans_dostaw(kind: Optional[str] = None) -> List[Dict[str, Any]]:
    dostawy = _dostawy(kind)
    if not dostawy:
        return []
    karty: Dict[tuple, List[Dict[str, Any]]] = {}
    for r in query_all(
        """
        SELECT a.lot_kind, a.lot_ref, pc.id AS card_id, pc.card_no, pc.plan_date, SUM(a.qty) AS qty
          FROM production_card_allocations a
          JOIN production_card_items it ON it.id = a.item_id
          JOIN production_cards pc ON pc.id = it.card_id
         WHERE a.status = 'zatwierdzona' AND a.lot_ref IS NOT NULL
         GROUP BY a.lot_kind, a.lot_ref, pc.id, pc.card_no, pc.plan_date
         ORDER BY pc.plan_date, pc.card_no
        """):
        karty.setdefault((r["lot_kind"], r["lot_ref"]), []).append({
            "card_id": r["card_id"], "card_no": r["card_no"], "date": r["plan_date"].isoformat(),
            "qty": round(float(r["qty"]), 3),
        })
    otwarcie = {(r["lot_kind"], r["lot_ref"]): float(r["remaining"])
                for r in query_all("SELECT lot_kind, lot_ref, remaining FROM production_card_opening")}
    out = []
    for d in dostawy:
        klucz = (d["lot_kind"], d["id"])
        k = karty.get(klucz, [])
        przyjeto = round(float(d["przyjeto"] or 0), 3)
        baza = otwarcie.get(klucz, przyjeto)
        rozpisano = round(sum(x["qty"] for x in k), 3)
        zostalo = round(baza - rozpisano, 3)
        out.append({
            "lot_kind": d["lot_kind"], "lot_ref": d["id"], "kind": d["kind"], "item_ref": d["item_ref"],
            "df_no": _etykieta(d), "name": d["name"], "unit": d["unit"],
            "received_date": _data(d["d"]).isoformat() if _data(d["d"]) else None,
            "przyjeto": przyjeto, "otwarcie": otwarcie.get(klucz), "rozpisano": rozpisano,
            "zostalo": zostalo, "przekroczenie": zostalo < -0.001, "karty": k,
        })
    przekr = [b for b in out if b["przekroczenie"]]
    reszta = sorted([b for b in out if not b["przekroczenie"]], key=lambda b: b["received_date"] or "", reverse=True)
    return przekr + reszta


def stan_otwarcia() -> Dict[str, Any]:
    dostawy = _dostawy(None)
    otwarcie = {(r["lot_kind"], r["lot_ref"]): float(r["remaining"])
                for r in query_all("SELECT lot_kind, lot_ref, remaining FROM production_card_opening")}
    # opakowania: bieżący stan magazynu rozdzielony na dostawy od najnowszej
    podp: Dict[str, float] = {}
    po_opakowaniu: Dict[str, List[Dict[str, Any]]] = {}
    for d in dostawy:
        if d["lot_kind"] == "reception_packaging":
            po_opakowaniu.setdefault(d["item_ref"], []).append(d)
    for lista in po_opakowaniu.values():
        stan = float(lista[0]["stan"] or 0)
        for d in sorted(lista, key=lambda x: (_data(x["d"]) or date.min, int(x.get("reception_seq") or 0)), reverse=True):
            ile = round(min(stan, float(d["przyjeto"] or 0)), 3)
            podp[d["id"]] = max(ile, 0.0)
            stan = round(stan - ile, 3)
    wiersze = []
    for d in sorted(dostawy, key=lambda x: (x["kind"], x["name"] or "", str(_data(x["d"]) or ""))):
        klucz = (d["lot_kind"], d["id"])
        podpowiedz = podp.get(d["id"]) if d["lot_kind"] == "reception_packaging" else round(float(d["stan"] or 0), 3)
        wiersze.append({
            "lot_kind": d["lot_kind"], "lot_ref": d["id"], "kind": d["kind"], "df_no": _etykieta(d),
            "name": d["name"], "unit": d["unit"], "przyjeto": round(float(d["przyjeto"] or 0), 3),
            "podpowiedz": podpowiedz, "remaining": otwarcie.get(klucz),
        })
    return {"start": data_startu(), "dostawy": wiersze}


def zapisz_stan_otwarcia(start: date, dostawy: List[Dict[str, Any]], kto: str) -> Dict[str, Any]:
    with transaction() as conn:
        cx_execute(conn, "SELECT pg_advisory_xact_lock(hashtext('karty_pk_start'))")
        obecny = data_startu()
        if obecny != start:
            jest = cx_query_one(
                conn,
                "SELECT 1 AS x FROM production_card_allocations WHERE status='zatwierdzona' AND lot_kind <> 'reczna' LIMIT 1")
            if jest:
                raise HTTPException(409, "Są już zatwierdzone karty rozpisane z ewidencji — daty startu nie można zmienić")
        cx_execute(conn,
                   "INSERT INTO app_settings (key, value, updated_at) VALUES ('karty_pk_start', %s::jsonb, now()) "
                   "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
                   (json.dumps(start.isoformat()),))
        for d in dostawy:
            cx_execute(conn,
                       "INSERT INTO production_card_opening (lot_kind, lot_ref, remaining, set_by) VALUES (%s,%s,%s,%s) "
                       "ON CONFLICT (lot_kind, lot_ref) DO UPDATE SET remaining = EXCLUDED.remaining, "
                       "set_by = EXCLUDED.set_by, set_at = now()",
                       (d["lot_kind"], d["lot_ref"], float(d["remaining"]), kto))
    return stan_otwarcia()
