"""Śledzenie wstecz: od wyrobu (albo dokumentu, karty) do surowca, dostawcy i dostaw DF."""
from __future__ import annotations

from collections import OrderedDict
from typing import Any, Dict, List

from app.db import query_all, query_one
from app.services.archiwum_partii import przyjecia
from app.services.sledzenie.wspolne import iso, js, wsady


def partie_ze_startu(typ: str, klucz: str) -> List[str]:
    """Partie wyrobu, od których liczymy (wstecz i do przodu) dla startu z wyrobu/dokumentu/karty."""
    if typ == "partia_wyrobu":
        return [klucz]
    if typ == "hdi":
        h = query_one("SELECT items FROM hdi_documents WHERE number=%s AND status <> 'anulowany'", (klucz,))
        out: List[str] = []
        for it in js((h or {}).get("items")):
            for b in it.get("batches") or []:
                p = (b.get("partia") or "").strip()
                if p and p not in out:
                    out.append(p)
        return out
    if typ == "wydanie":
        w = query_one("SELECT lines FROM wz_documents WHERE number=%s AND status <> 'anulowany'", (klucz,))
        out = []
        for ln in js((w or {}).get("lines")):
            p = (ln.get("batch_no") or "").strip()
            if p and p not in out:
                out.append(p)
        return out
    if typ == "karta_pk":
        return [r["batch_no"] for r in query_all(
            "SELECT DISTINCT fg.batch_no FROM production_cards pc JOIN finished_goods fg "
            "ON fg.produced_date = pc.plan_date AND fg.recipe_id = pc.recipe_id "
            "WHERE pc.card_no = %s AND COALESCE(fg.qty,0) > 0 ORDER BY fg.batch_no", (klucz,))]
    return []


def wsady_ze_startu(typ: str, klucz: str) -> List[str]:
    """Partie surowca (wsady) dla startu."""
    if typ == "wsad":
        return [klucz]
    if typ == "przyjecie":
        return [r["internal_batch_no"] for r in query_all(
            "SELECT internal_batch_no FROM raw_batches WHERE reception_id = ANY(%s) ORDER BY internal_batch_no",
            ([p["id"] for p in przyjecia(klucz)],))]
    if typ == "partia_dostawcy":
        return [r["internal_batch_no"] for r in query_all(
            "SELECT DISTINCT rb.internal_batch_no FROM reception_supplier_batches s JOIN raw_batches rb ON rb.id = s.raw_batch_id "
            "WHERE s.supplier_batch_no = %s ORDER BY rb.internal_batch_no", (klucz,))]
    return wsady(partie_ze_startu(typ, klucz))


def _surowiec(ws: List[str]) -> List[Dict[str, Any]]:
    if not ws:
        return []
    rb = {r["internal_batch_no"]: r for r in query_all(
        """
        SELECT rb.id, rb.internal_batch_no, rb.material_name, r.reception_no,
               COALESCE(r.received_date, rb.received_date) AS received_date,
               COALESCE(r.supplier_name, rb.supplier_name) AS supplier, r.document_no
          FROM raw_batches rb LEFT JOIN receptions r ON r.id = rb.reception_id
         WHERE rb.internal_batch_no = ANY(%s)
        """, (ws,))}
    ids = [r["id"] for r in rb.values()]
    partie: Dict[str, List[Dict[str, Any]]] = {}
    for p in query_all("SELECT raw_batch_id, supplier_batch_no, slaughter_date, kg FROM reception_supplier_batches "
                       "WHERE raw_batch_id = ANY(%s) ORDER BY seq NULLS LAST, id", (ids,)):
        if p["supplier_batch_no"]:
            partie.setdefault(p["raw_batch_id"], []).append(
                {"no": p["supplier_batch_no"], "slaughter_date": iso(p["slaughter_date"]), "kg": round(float(p["kg"] or 0), 1)})
    rozbior: Dict[str, List[Dict[str, Any]]] = {}
    for d in query_all("SELECT raw_batch_id, created_at::date AS d, SUM(kg_meat) AS kg FROM deboning_entries "
                       "WHERE raw_batch_id = ANY(%s) GROUP BY raw_batch_id, created_at::date ORDER BY 2", (ids,)):
        rozbior.setdefault(d["raw_batch_id"], []).append({"date": iso(d["d"]), "kg": round(float(d["kg"] or 0), 1)})
    out = []
    for w in ws:
        r = rb.get(w)
        if not r:
            out.append({"wsad": w, "znaleziona": False, "material": None, "reception_no": None, "received_date": None,
                        "supplier": None, "document_no": None, "supplier_batches": [], "rozbior": {"dni": [], "kg_miesa": 0.0}})
            continue
        dni = rozbior.get(r["id"], [])
        out.append({
            "wsad": w, "znaleziona": True, "material": r["material_name"], "reception_no": r["reception_no"],
            "received_date": iso(r["received_date"]), "supplier": r["supplier"], "document_no": r["document_no"],
            "supplier_batches": partie.get(r["id"], []),
            "rozbior": {"dni": dni, "kg_miesa": round(sum(x["kg"] for x in dni), 1)},
        })
    return out


def _karty(partie: List[str]) -> List[Dict[str, Any]]:
    if not partie:
        return []
    dni = query_all(
        """
        SELECT DISTINCT fg.produced_date AS d, fg.recipe_id, COALESCE(r.name, fg.recipe_name) AS recipe,
               pc.id AS card_id, pc.card_no, pc.status
          FROM finished_goods fg
          LEFT JOIN recipes r ON r.id = fg.recipe_id
          LEFT JOIN production_cards pc ON pc.plan_date = fg.produced_date AND pc.recipe_id = fg.recipe_id
         WHERE fg.batch_no = ANY(%s) AND fg.produced_date IS NOT NULL
         ORDER BY 1, 3
        """, (partie,))
    zatw = [d["card_id"] for d in dni if d["card_id"] and d["status"] == "zatwierdzona"]
    dostawy: Dict[str, List[Dict[str, Any]]] = OrderedDict()
    if zatw:
        for a in query_all(
            "SELECT it.card_id, it.name, it.unit, a.df_no, SUM(a.qty) AS qty FROM production_card_allocations a "
            "JOIN production_card_items it ON it.id = a.item_id WHERE it.card_id = ANY(%s) AND a.status = 'zatwierdzona' "
            "GROUP BY it.card_id, it.kind, it.seq, it.name, it.unit, a.df_no ORDER BY it.card_id, it.kind DESC, it.seq, a.df_no", (zatw,)):
            dostawy.setdefault(a["card_id"], []).append(
                {"name": a["name"], "unit": a["unit"], "df_no": a["df_no"], "qty": round(float(a["qty"]), 3)})
    return [{
        "card_id": d["card_id"], "card_no": d["card_no"], "date": iso(d["d"]), "recipe": d["recipe"], "recipe_id": d["recipe_id"],
        "status": d["status"] or "brak", "dostawy": dostawy.get(d["card_id"], []) if d["status"] == "zatwierdzona" else [],
    } for d in dni]


def wstecz(partie: List[str], ws: List[str]) -> Dict[str, Any]:
    wszystkie_ws = list(ws)
    for w in wsady(partie):
        if w not in wszystkie_ws:
            wszystkie_ws.append(w)
    return {"surowiec": _surowiec(wszystkie_ws), "karty": _karty(partie)}
