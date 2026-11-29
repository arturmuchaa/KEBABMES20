"""Pule dostaw przypraw i opakowań oraz podpowiedzi FIFO dla karty PK.

Pula dostawy = przyjęta ilość (albo stan otwarcia ewidencji) minus to, co już
rozpisano na ZATWIERDZONE karty. To zapis HACCP „która dostawa poszła do
której produkcji" — stanów magazynu (`ingredient_stock.qty_available`,
`packaging.kg_available`) nie zmieniamy.

FIFO liczy się w kolejności kart: wcześniejsze niezatwierdzone karty (od daty
startu ewidencji) „zajmują" najstarsze dostawy przed bieżącą kartą, więc
podpowiedź dla 28.11 nie zabiera worka, który należy się karcie z 27.11.
"""
from __future__ import annotations

import json
from datetime import date, datetime
from typing import Any, Dict, List, Optional

from app.db import query_all, query_one
from app.services.karta_pk.obliczenia import Pula, fifo

LOT_KIND = {"przyprawa": "ingredient_stock", "opakowanie": "reception_packaging"}


def _data(v: Any) -> Optional[date]:
    if v is None or v == "":
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def data_startu() -> Optional[date]:
    row = query_one("SELECT value FROM app_settings WHERE key='karty_pk_start'")
    if not row:
        return None
    v = row["value"]
    return _data(json.loads(v) if isinstance(v, str) and v.startswith('"') else v)


def _surowe_pule(kind: str, item_ref: str, dzien: date) -> List[Dict[str, Any]]:
    if kind == "przyprawa":
        return query_all(
            """
            SELECT s.id, COALESCE(s.qty_initial, s.qty_available) AS przyjeto,
                   COALESCE(s.received_date, s.created_at::date) AS d,
                   s.batch_no, s.expiry_date, s.invoice_no,
                   ir.reception_no, ir.reception_period, ir.reception_seq,
                   COALESCE(ir.supplier_name, sp.name) AS supplier_name
              FROM ingredient_stock s
              LEFT JOIN ingredient_receptions ir ON ir.id = s.reception_id
              LEFT JOIN suppliers sp ON sp.id = s.supplier_id
             WHERE s.ingredient_id = %s AND COALESCE(s.received_date, s.created_at::date) <= %s
            """,
            (item_ref, dzien),
        )
    return query_all(
        """
        SELECT p.id, p.qty AS przyjeto, ir.received_date AS d, p.batch_no, p.expiry_date,
               NULL AS invoice_no, ir.reception_no, ir.reception_period, ir.reception_seq,
               ir.supplier_name
          FROM ingredient_reception_packaging p
          JOIN ingredient_receptions ir ON ir.id = p.reception_id
         WHERE p.packaging_id = %s AND ir.received_date <= %s
        """,
        (item_ref, dzien),
    )


def _etykieta(r: Dict[str, Any]) -> str:
    if r.get("reception_no"):
        return r["reception_no"]
    d = _data(r.get("d"))
    txt = f"stan z {d:%d.%m.%Y}" if d else "stan bez daty"
    return txt + (f" · faktura {r['invoice_no']}" if r.get("invoice_no") else "")


def pule(kind: str, item_ref: str, dzien: date, bez_karty: Optional[str] = None) -> List[Pula]:
    """Dostawy składnika/opakowania przyjęte do dnia `dzien` z tym, co zostało."""
    lot_kind = LOT_KIND[kind]
    rows = _surowe_pule(kind, item_ref, dzien)
    if not rows:
        return []
    ids = [r["id"] for r in rows]
    zuzyte = {r["lot_ref"]: float(r["q"]) for r in query_all(
        """
        SELECT a.lot_ref, SUM(a.qty) AS q
          FROM production_card_allocations a JOIN production_card_items i ON i.id = a.item_id
         WHERE a.status = 'zatwierdzona' AND a.lot_kind = %s AND a.lot_ref = ANY(%s)
           AND i.card_id <> COALESCE(%s, '')
         GROUP BY a.lot_ref
        """,
        (lot_kind, ids, bez_karty),
    )}
    otwarcie = {r["lot_ref"]: float(r["remaining"]) for r in query_all(
        "SELECT lot_ref, remaining FROM production_card_opening WHERE lot_kind=%s AND lot_ref = ANY(%s)",
        (lot_kind, ids),
    )}
    out = []
    for r in rows:
        baza = otwarcie.get(r["id"], float(r["przyjeto"] or 0))
        d = _data(r["d"]) or date.min
        out.append(Pula(
            kind=lot_kind, ref=r["id"], df_no=_etykieta(r), received_date=d,
            seq=(r.get("reception_period") or "", int(r.get("reception_seq") or 0)),
            expiry=_data(r.get("expiry_date")), supplier_batch_no=r.get("batch_no"),
            zostalo=round(baza - zuzyte.get(r["id"], 0.0), 3),
        ))
    return out


def lista_dostaw(kind: str, item_ref: str, dzien: date, card_id: Optional[str]) -> List[Dict[str, Any]]:
    """Dostawy do listy rozwijanej przy wierszu karty, od najstarszej."""
    nazwy = {r["id"]: r.get("supplier_name") for r in _surowe_pule(kind, item_ref, dzien)}
    pp = sorted(pule(kind, item_ref, dzien, bez_karty=card_id),
                key=lambda p: (p.received_date, p.seq))
    return [{
        "lot_kind": p.kind, "lot_ref": p.ref, "df_no": p.df_no, "supplier_batch_no": p.supplier_batch_no,
        "expiry_date": p.expiry.isoformat() if p.expiry else None, "zostalo": p.zostalo,
        "received_date": p.received_date.isoformat() if p.received_date != date.min else None,
        "supplier_name": nazwy.get(p.ref),
    } for p in pp]


# ── Kolejność kart i potrzeby wcześniejszych, niezatwierdzonych ────────

def _numer(card_no: Optional[str]) -> int:
    try:
        return int((card_no or "").split("/")[1])
    except (IndexError, ValueError):
        return 10 ** 9


def _wczesniejsze(dzien: date, recipe_id: str, card_no: Optional[str], start: date) -> List[Dict[str, Any]]:
    rows = query_all(
        """
        SELECT fg.produced_date AS d, fg.recipe_id, MAX(COALESCE(r.name, fg.recipe_name)) AS recipe_name,
               pc.id AS card_id, pc.card_no, pc.status
          FROM finished_goods fg
          LEFT JOIN recipes r ON r.id = fg.recipe_id
          LEFT JOIN production_cards pc ON pc.plan_date = fg.produced_date AND pc.recipe_id = fg.recipe_id
         WHERE fg.produced_date BETWEEN %s AND %s AND fg.recipe_id IS NOT NULL AND COALESCE(fg.qty,0) > 0
         GROUP BY fg.produced_date, fg.recipe_id, pc.id, pc.card_no, pc.status
        """,
        (start, dzien),
    )
    moj = (dzien, _numer(card_no), recipe_id)
    out = []
    for r in rows:
        if r["status"] == "zatwierdzona" or (r["d"] == dzien and r["recipe_id"] == recipe_id):
            continue
        if (r["d"], _numer(r["card_no"]), r["recipe_id"]) < moj:
            out.append(r)
    out.sort(key=lambda r: (r["d"], _numer(r["card_no"]), r["recipe_id"]))
    return out


def _potrzeba(karta_row: Dict[str, Any], kind: str, item_ref: str, cache: Dict) -> float:
    if karta_row.get("card_id"):
        zap = query_one(
            "SELECT SUM(qty_needed) AS q, COUNT(*) AS n FROM production_card_items "
            "WHERE card_id=%s AND kind=%s AND item_ref=%s", (karta_row["card_id"], kind, item_ref))
        ile = query_one("SELECT COUNT(*) AS n FROM production_card_items WHERE card_id=%s", (karta_row["card_id"],))
        if ile and ile["n"]:
            return float((zap or {}).get("q") or 0)
    klucz = (karta_row["d"], karta_row["recipe_id"])
    if klucz not in cache:
        from app.services.karta_pk import budowa
        rec = budowa._receptura(karta_row["recipe_id"])
        cache[klucz] = budowa._policz(karta_row["d"], rec, {})
    wiersze = cache[klucz]["skladniki"] + cache[klucz]["opakowania"]
    return sum(float(w["qty"]) for w in wiersze if w["kind"] == kind and w["item_ref"] == item_ref)


def podpowiedz_rozpis(karta: Dict[str, Any]) -> Dict[str, Any]:
    """Uzupełnij wiersze karty (szkic) podpowiedzią FIFO dostaw."""
    start = data_startu()
    dzien = date.fromisoformat(karta["date"])
    reczny = start is None or dzien < start
    wczesniejsze = [] if reczny else _wczesniejsze(dzien, karta["recipe"]["id"], karta.get("card_no"), start)
    cache: Dict = {}
    blokuja: List[str] = []
    for w in karta["skladniki"] + karta["opakowania"]:
        w.setdefault("brak", 0.0)
        if w.get("bez_dostawy"):
            w["tryb"] = "nie-dotyczy"
            continue
        if w.get("rozpis"):
            w.setdefault("tryb", "zapisany")
            continue
        if reczny:
            w["tryb"], w["rozpis"] = "reczny", []
            continue
        pp = pule(w["kind"], w["item_ref"], dzien, bez_karty=karta.get("card_id"))
        for e in wczesniejsze:
            ile = _potrzeba(e, w["kind"], w["item_ref"], cache)
            if ile <= 0:
                continue
            rozpis_e, _ = fifo(ile, pp)
            for p, q in rozpis_e:
                p.zostalo = round(p.zostalo - q, 3)
            if rozpis_e:
                etyk = e["card_no"] or f"{e['d']:%d.%m} {e['recipe_name']}"
                if etyk not in blokuja:
                    blokuja.append(etyk)
        rozpis, brak = fifo(float(w["qty"]), pp)
        w["rozpis"] = [{
            "lot_kind": p.kind, "lot_ref": p.ref, "df_no": p.df_no,
            "supplier_batch_no": p.supplier_batch_no,
            "expiry_date": p.expiry.isoformat() if p.expiry else None,
            "qty": q, "chosen_by": "fifo",
        } for p, q in rozpis]
        w["brak"], w["tryb"] = brak, "fifo"
    karta["blokuja"] = blokuja
    return karta

