"""Szkic, zatwierdzenie i poprawka karty PK.

Zasada właściciela (29.11.2026): ostrzega, nie blokuje. Rozbieżności (nieznany
wsad, podział mięsa, rozpis ≠ ilość, dostawa rozpisana ponad to, co zostało)
da się zatwierdzić z jednym zdaniem wyjaśnienia. Twardo blokuje tylko wiersz
bez numeru dostawy — pusta rubryka na karcie HACCP to brak identyfikowalności.

Każde zatwierdzenie zapisuje pełną migawkę karty w `production_card_revisions`;
poprawka wymaga powodu i też zostaje w historii.
"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import date
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_one, query_one, transaction
from app.models.karta_pk import PoprawkaDto, SzkicDto
from app.services.karta_pk import budowa
from app.services.karta_pk.dostawy import pule
from app.utils.ids import cuid

_POLA = ("freeze_temp_c", "freeze_hours", "organoleptic", "organoleptic_note", "loss_kg", "notes", "done_by")


def _kg(x: float) -> str:
    return f"{x:,.1f}".replace(",", " ").replace(".", ",")


def _ile(x: float) -> str:
    return f"{x:g}".replace(".", ",")


def _karta_po_id(card_id: str) -> Dict[str, Any]:
    k = query_one("SELECT * FROM production_cards WHERE id=%s", (card_id,))
    if not k:
        raise HTTPException(404, "Nie ma takiej karty")
    return k


def _zbuduj(k: Dict[str, Any]) -> Dict[str, Any]:
    d = k["plan_date"] if isinstance(k["plan_date"], date) else date.fromisoformat(str(k["plan_date"]))
    return budowa.zbuduj_karte(d, k["recipe_id"])


def _wiersze(karta: Dict[str, Any]) -> List[Dict[str, Any]]:
    return karta["skladniki"] + karta["opakowania"]


def blokady_karty(karta: Dict[str, Any]) -> List[str]:
    out = []
    for w in _wiersze(karta):
        if w.get("bez_dostawy"):
            continue
        if not w.get("rozpis") or any(not (r.get("df_no") or "").strip() for r in w["rozpis"]):
            out.append(f"{w['name']}: brak numeru dostawy")
    return out


def ostrzezenia_karty(karta: Dict[str, Any]) -> List[str]:
    out = list(karta.get("ostrzezenia") or [])
    grupy: Dict[str, Dict[str, Any]] = {}
    for m in karta["mieso"]:
        g = grupy.setdefault(m["grupa"], {"kg": 0.0, "kg_grupy": m["kg_grupy"], "wsady": []})
        g["kg"] += float(m["kg"])
        g["wsady"].append(m["wsad"])
    for g in grupy.values():
        if abs(g["kg"] - g["kg_grupy"]) > 0.1:
            out.append(f"podział partii {'/'.join(g['wsady'])} nie sumuje się do {_kg(g['kg_grupy'])} kg")
    dzien = date.fromisoformat(karta["date"])
    na_dostawe: Dict[tuple, float] = defaultdict(float)
    info: Dict[tuple, Dict[str, Any]] = {}
    for w in _wiersze(karta):
        if w.get("bez_dostawy") or not w.get("rozpis"):
            continue
        suma = round(sum(float(r["qty"]) for r in w["rozpis"]), 3)
        if abs(suma - float(w["qty"])) > 0.001:
            out.append(f"{w['name']}: rozpisano {_ile(suma)} z {_ile(float(w['qty']))} {w['unit']}")
        for r in w["rozpis"]:
            if r["lot_kind"] != "reczna" and r.get("lot_ref"):
                klucz = (w["kind"], w["item_ref"], r["lot_ref"])
                na_dostawe[klucz] += float(r["qty"])
                info[klucz] = {"df_no": r["df_no"], "unit": w["unit"]}
    for (kind, item_ref, lot_ref), ile in na_dostawe.items():
        zostalo = next((p.zostalo for p in pule(kind, item_ref, dzien, bez_karty=karta.get("card_id"))
                        if p.ref == lot_ref), 0.0)
        if ile > zostalo + 0.001:
            i = info[(kind, item_ref, lot_ref)]
            out.append(f"dostawa {i['df_no']} ma już tylko {_ile(max(zostalo, 0))} {i['unit']}")
    return out


def _zapisz_wiersze(conn, card_id: str, wiersze: List[Dict[str, Any]], status: str, kto: str) -> None:
    cx_execute(conn, "DELETE FROM production_card_items WHERE card_id=%s", (card_id,))
    for seq, w in enumerate(wiersze):
        item_id = cuid()
        cx_execute(conn,
                   "INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source, seq) "
                   "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                   (item_id, card_id, w["kind"], w["item_ref"], w["name"], w["unit"], w["qty"], w["source"], seq))
        for r in w.get("rozpis") or []:
            if float(r["qty"]) <= 0:
                continue
            # Front oznacza wybór człowieka jako 'reczny'; zapisujemy, KTO wybrał.
            kto_wybral = r.get("chosen_by") or "fifo"
            if kto_wybral == "reczny":
                kto_wybral = kto
            cx_execute(conn,
                       "INSERT INTO production_card_allocations (id, item_id, lot_kind, lot_ref, df_no, supplier_batch_no, "
                       "expiry_date, qty, status, chosen_by) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                       (cuid(), item_id, r["lot_kind"], r.get("lot_ref"), (r.get("df_no") or "").strip(),
                        r.get("supplier_batch_no"), r.get("expiry_date") or None, r["qty"], status, kto_wybral))


def zapisz_szkic(card_id: str, dto: SzkicDto, kto: str) -> Dict[str, Any]:
    with transaction() as conn:
        k = cx_query_one(conn, "SELECT * FROM production_cards WHERE id=%s FOR UPDATE", (card_id,))
        if not k:
            raise HTTPException(404, "Nie ma takiej karty")
        if k["status"] == "zatwierdzona":
            raise HTTPException(409, "Karta jest zatwierdzona — najpierw „Popraw kartę”")
        pola = {p: dto.pola.get(p, k.get(p)) for p in _POLA}
        cx_execute(conn,
                   "UPDATE production_cards SET freeze_temp_c=%s, freeze_hours=%s, organoleptic=%s, organoleptic_note=%s, "
                   "loss_kg=%s, notes=%s, done_by=%s, meat_split=%s WHERE id=%s",
                   (pola["freeze_temp_c"], pola["freeze_hours"], pola["organoleptic"], pola["organoleptic_note"],
                    pola["loss_kg"], pola["notes"] or "", pola["done_by"] or kto,
                    json.dumps(dto.meat_split), card_id))
        _zapisz_wiersze(conn, card_id, [w.model_dump() for w in dto.wiersze], "podpowiedz", kto)
    return _zbuduj(_karta_po_id(card_id))


def zatwierdz(card_id: str, kto: str, uwagi: Optional[str] = None) -> Dict[str, Any]:
    with transaction() as conn:
        k = cx_query_one(conn, "SELECT * FROM production_cards WHERE id=%s FOR UPDATE", (card_id,))
        if not k:
            raise HTTPException(404, "Nie ma takiej karty")
        if k["status"] == "zatwierdzona":
            raise HTTPException(409, "Karta jest już zatwierdzona")
        karta = _zbuduj(k)
        dostawy = sorted({f"{r['lot_kind']}:{r['lot_ref']}" for w in _wiersze(karta)
                          for r in (w.get("rozpis") or []) if r.get("lot_ref")})
        for klucz in dostawy:
            cx_execute(conn, "SELECT pg_advisory_xact_lock(hashtext(%s))", (klucz,))
        blokady = blokady_karty(karta)
        if blokady:
            raise HTTPException(409, {"blokady": blokady, "ostrzezenia": ostrzezenia_karty(karta)})
        ostrz = ostrzezenia_karty(karta)
        uwagi = (uwagi or "").strip()
        if ostrz and len(uwagi) < 3:
            raise HTTPException(409, {"ostrzezenia": ostrz, "wymaga_uwag": True, "blokady": []})
        _zapisz_wiersze(conn, card_id, _wiersze(karta), "zatwierdzona", kto)
        rewizja = int(k.get("revision") or 0) + 1
        migawka = {**karta, "status": "zatwierdzona", "revision": rewizja, "confirmed_by": kto,
                   "confirm_note": uwagi or None, "ostrzezenia": ostrz}
        cx_execute(conn,
                   "UPDATE production_cards SET status='zatwierdzona', revision=%s, confirmed_at=now(), confirmed_by=%s, "
                   "confirm_note=%s, snapshot=%s WHERE id=%s",
                   (rewizja, kto, uwagi or None, json.dumps(migawka, default=str), card_id))
        cx_execute(conn,
                   "INSERT INTO production_card_revisions (card_id, revision, action, reason, by_subject, snapshot) "
                   "VALUES (%s,%s,'zatwierdzenie',%s,%s,%s)",
                   (card_id, rewizja, uwagi or None, kto, json.dumps(migawka, default=str)))
    return _zbuduj(_karta_po_id(card_id))


def popraw(card_id: str, dto: PoprawkaDto, kto: str) -> Dict[str, Any]:
    with transaction() as conn:
        k = cx_query_one(conn, "SELECT * FROM production_cards WHERE id=%s FOR UPDATE", (card_id,))
        if not k:
            raise HTTPException(404, "Nie ma takiej karty")
        if k["status"] != "zatwierdzona":
            raise HTTPException(409, "Poprawić można tylko zatwierdzoną kartę")
        cx_execute(conn,
                   "UPDATE production_card_allocations SET status='podpowiedz' WHERE item_id IN "
                   "(SELECT id FROM production_card_items WHERE card_id=%s)", (card_id,))
        cx_execute(conn, "UPDATE production_cards SET status='szkic' WHERE id=%s", (card_id,))
        cx_execute(conn,
                   "INSERT INTO production_card_revisions (card_id, revision, action, reason, by_subject, snapshot) "
                   "VALUES (%s,%s,'poprawka',%s,%s,%s)",
                   (card_id, int(k.get("revision") or 0), dto.reason.strip(), kto,
                    json.dumps(k.get("snapshot") or {}, default=str)))
    return _zbuduj(_karta_po_id(card_id))
