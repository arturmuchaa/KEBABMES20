"""Budowa karty realizacji produkcji PK z wyrobów dnia.

Źródło prawdy (sprawdzone na kopii produkcji 29.11.2026): `finished_goods`.
Masowanie z tabletu i palety M są dziś prawie puste, więc mięso odtwarzamy
z numeru partii wyrobu 'ddmmrr wsad' — wsad to `raw_batches.internal_batch_no`,
a stąd przyjęcie, dostawca i partie dostawcy. Kg mięsa liczymy z receptury
(kg wyrobu × udział mięsa). Partia i TPS wyrobu są dokładnie te z etykiety
i HDI: `batch_no` bez zmian, TPS przez tę samą funkcję co HDI.

Karta zatwierdzona pokazuje migawkę z chwili zatwierdzenia (dokument HACCP
nie zmienia się po cichu), a świeże dane hali służą tylko do ostrzeżenia
„zmieniły się dane hali od zatwierdzenia".
"""
from __future__ import annotations

import json
from collections import OrderedDict
from datetime import date
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import query_all, query_one
from app.services.karta_pk.obliczenia import podzial_po_rowno, udzial_miesa, wsady_z_partii
from app.services.production_report_service import card_no_for
from app.utils.unit_codes import best_before


def _f(x: Any, nd: int = 3) -> float:
    return round(float(x or 0), nd)


def _iso(d: Any) -> Optional[str]:
    return d.isoformat() if hasattr(d, "isoformat") else (str(d) if d else None)


def _json(v: Any) -> Any:
    return json.loads(v) if isinstance(v, str) else v


def _receptura(recipe_id: str) -> Dict[str, Any]:
    r = query_one("SELECT id, name, shelf_life_days FROM recipes WHERE id=%s", (recipe_id,))
    if not r:
        raise HTTPException(404, "Nie ma takiej receptury")
    skl = query_all(
        """
        SELECT ri.ingredient_id, COALESCE(i.name, ri.ingredient_name) AS name,
               COALESCE(ri.unit, i.unit, 'kg') AS unit, ri.qty_per_100kg,
               COALESCE(i.is_unlimited, false) AS is_unlimited
          FROM recipe_ingredients ri
          LEFT JOIN ingredients i ON i.id = ri.ingredient_id
         WHERE ri.recipe_id = %s
         ORDER BY ri.seq NULLS LAST, ri.id
        """,
        (recipe_id,),
    )
    return {"id": r["id"], "name": r["name"], "shelf": int(r.get("shelf_life_days") or 0), "skladniki": skl}


_DZIEN_FU = "(fu.produced_at AT TIME ZONE 'Europe/Warsaw')::date"


def _sztuki(dzien: date, recipe_id: str) -> List[Dict[str, Any]]:
    """Zeskanowane sztuki dnia tej receptury (nowa droga: skan kebaba)."""
    return query_all(
        f"""
        SELECT fu.id, fu.batch_no, fu.weight_kg, fu.seasoned_alloc, fu.client_name AS fu_client,
               pl.product_type_name, pl.kg_per_unit, pl.client_name, pl.packaging_id, pl.packaging_name
          FROM finished_units fu
          LEFT JOIN production_plan_lines pl ON pl.id = fu.plan_line_id
         WHERE fu.produced_at IS NOT NULL AND {_DZIEN_FU} = %s
           AND COALESCE(fu.recipe_id, pl.recipe_id) = %s
        """,
        (dzien, recipe_id),
    )


def _ma_alokacje(u: Dict[str, Any]) -> bool:
    a = _json(u.get("seasoned_alloc")) or {}
    return any(k != "_" and float(v or 0) > 0 for k, v in a.items())


def _wyroby_ze_sztuk(sztuki: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    grupy: "OrderedDict[tuple, Dict[str, Any]]" = OrderedDict()
    for u in sorted(sztuki, key=lambda u: (u["batch_no"] or "", u["product_type_name"] or "")):
        klucz = (u["batch_no"] or "", u["product_type_name"], u["kg_per_unit"], u["client_name"] or u["fu_client"],
                 u["packaging_id"], u["packaging_name"])
        g = grupy.setdefault(klucz, dict(zip(
            ("batch_no", "product_type_name", "kg_per_unit", "client_name", "packaging_id", "packaging_name"), klucz),
            szt=0, kg=0.0))
        g["szt"] += 1
        g["kg"] += float(u["weight_kg"] or 0)
    return list(grupy.values())


def _wyroby(dzien: date, recipe_id: str) -> List[Dict[str, Any]]:
    sztuki = _sztuki(dzien, recipe_id)
    if sztuki:
        return _wyroby_ze_sztuk(sztuki)
    return query_all(
        """
        SELECT batch_no, product_type_name, kg_per_unit, client_name, packaging_id, packaging_name,
               SUM(qty) AS szt, SUM(total_kg) AS kg
          FROM finished_goods
         WHERE produced_date = %s AND recipe_id = %s AND COALESCE(qty, 0) > 0
         GROUP BY batch_no, product_type_name, kg_per_unit, client_name, packaging_id, packaging_name
         ORDER BY batch_no, product_type_name, kg_per_unit DESC, client_name
        """,
        (dzien, recipe_id),
    )


def _partia_surowca(wsad: str) -> Optional[Dict[str, Any]]:
    rb = query_one(
        """
        SELECT rb.id, rb.internal_batch_no, rb.material_name, rb.supplier_name AS rb_supplier,
               r.reception_no, COALESCE(r.received_date, rb.received_date) AS received_date,
               r.supplier_name, r.document_no
          FROM raw_batches rb LEFT JOIN receptions r ON r.id = rb.reception_id
         WHERE rb.internal_batch_no = %s
        """,
        (wsad,),
    )
    if not rb:
        return None
    partie = query_all(
        "SELECT supplier_batch_no, slaughter_date, kg FROM reception_supplier_batches "
        "WHERE raw_batch_id=%s ORDER BY seq NULLS LAST, id",
        (rb["id"],),
    )
    rb["supplier_batches"] = [
        {"no": p["supplier_batch_no"], "slaughter_date": _iso(p["slaughter_date"]), "kg": _f(p["kg"], 1)}
        for p in partie if p.get("supplier_batch_no")
    ]
    return rb


def _mieso(wyroby: List[Dict[str, Any]], udzial: float, meat_split: Dict[str, Dict[str, float]]):
    grupy: "OrderedDict[str, float]" = OrderedDict()
    for w in wyroby:
        grupy[w["batch_no"]] = grupy.get(w["batch_no"], 0.0) + float(w["kg"] or 0)
    wiersze, ostrz = [], []
    for batch_no, kg_wyrobu in grupy.items():
        wsady = wsady_z_partii(batch_no)
        kg_grupy = round(kg_wyrobu * udzial, 1)
        zapisany = meat_split.get(batch_no) or {}
        podzial = podzial_po_rowno(kg_grupy, wsady)
        for wsad in wsady:
            rb = _partia_surowca(wsad)
            if not rb:
                ostrz.append(f"partia {wsad} nie istnieje w przyjęciach")
            wiersze.append({
                "grupa": batch_no, "wsad": wsad, "kg_grupy": kg_grupy,
                "kg": _f(zapisany.get(wsad, podzial.get(wsad, 0)), 1),
                "znaleziona": bool(rb),
                "material_name": (rb or {}).get("material_name"),
                "reception_no": (rb or {}).get("reception_no"),
                "received_date": _iso((rb or {}).get("received_date")),
                "supplier_name": (rb or {}).get("supplier_name") or (rb or {}).get("rb_supplier"),
                "document_no": (rb or {}).get("document_no"),
                "supplier_batches": (rb or {}).get("supplier_batches", []),
            })
    return wiersze, ostrz


def _mieso_z_faktow(sztuki: List[Dict[str, Any]], udzial: float):
    """Sztuka → partia przyprawionego → wpisy rozbioru (source_deboning_ids) → wsad."""
    kg_sm: "OrderedDict[str, float]" = OrderedDict()
    for u in sztuki:
        for sid, kg in (_json(u.get("seasoned_alloc")) or {}).items():
            if sid != "_":
                kg_sm[sid] = kg_sm.get(sid, 0.0) + float(kg or 0)
    wiersze, ostrz = [], []
    for sid, kg in kg_sm.items():
        sm = query_one("SELECT batch_no, source_deboning_ids FROM seasoned_meat WHERE id=%s", (sid,)) or {}
        ids = list(sm.get("source_deboning_ids") or [])
        wsady = sorted({r["raw_batch_no"] for r in query_all(
            "SELECT raw_batch_no FROM deboning_entries WHERE id = ANY(%s) AND COALESCE(raw_batch_no,'') <> ''",
            (ids,))}) if ids else []
        kg_grupy = round(kg * udzial, 1)
        if not wsady:
            ostrz.append(f"partia przyprawionego {sm.get('batch_no') or sid} bez powiązania z rozbiorem")
            continue
        podzial = podzial_po_rowno(kg_grupy, wsady)
        for wsad in wsady:
            rb = _partia_surowca(wsad)
            if not rb:
                ostrz.append(f"partia {wsad} nie istnieje w przyjęciach")
            wiersze.append({
                "grupa": sm.get("batch_no") or sid, "wsad": wsad, "kg_grupy": kg_grupy,
                "kg": _f(podzial.get(wsad, 0), 1), "znaleziona": bool(rb),
                "material_name": (rb or {}).get("material_name"),
                "reception_no": (rb or {}).get("reception_no"),
                "received_date": _iso((rb or {}).get("received_date")),
                "supplier_name": (rb or {}).get("supplier_name") or (rb or {}).get("rb_supplier"),
                "document_no": (rb or {}).get("document_no"),
                "supplier_batches": (rb or {}).get("supplier_batches", []),
            })
    return round(sum(kg_sm.values()) * udzial, 1), wiersze, ostrz


def _ubytek_produkcji(dzien: date, recipe_id: str) -> float:
    r = query_one(
        """SELECT COALESCE(SUM(w.ubytek_kg), 0) AS ub FROM zamkniecie_dnia_wpisy w
             JOIN seasoned_meat sm ON sm.id = w.seasoned_id
            WHERE w.dzien = %s AND w.anulowany_at IS NULL AND sm.recipe_id = %s""", (dzien, recipe_id))
    return _f(r["ub"], 3)


def _policz(dzien: date, rec: Dict[str, Any], karta: Dict[str, Any]) -> Dict[str, Any]:
    wyroby_db = _wyroby(dzien, rec["id"])
    udzial = udzial_miesa([float(s.get("qty_per_100kg") or 0) for s in rec["skladniki"]])
    kg_wyrobu = round(sum(float(w["kg"] or 0) for w in wyroby_db), 3)
    kg_miesa = round(kg_wyrobu * udzial, 1)
    sztuki = _sztuki(dzien, rec["id"])
    fakty = bool(sztuki) and all(_ma_alokacje(u) for u in sztuki)
    czesc_bez_skanu = bool(sztuki) and not fakty and any(_ma_alokacje(u) for u in sztuki)
    if fakty:
        # Z faktów: kg mięsa i partie z alokacji skanów; ręczny podział mięsa nie obowiązuje.
        kg_miesa, mieso, ostrz = _mieso_z_faktow(sztuki, udzial)
    else:
        meat_split = _json(karta.get("meat_split")) or {}
        mieso, ostrz = _mieso(wyroby_db, udzial, meat_split)
    tps = best_before(dzien.isoformat(), rec["shelf"])
    wyroby = [{
        "batch_no": w["batch_no"], "product_type_name": w["product_type_name"],
        "kg_per_unit": _f(w["kg_per_unit"]), "client_name": w["client_name"],
        "szt": int(w["szt"] or 0), "kg": _f(w["kg"], 1), "tps": tps,
        "wsady": wsady_z_partii(w["batch_no"]),
    } for w in wyroby_db]
    skladniki = [{
        "item_id": None, "kind": "przyprawa", "item_ref": s["ingredient_id"] or s["name"],
        "name": s["name"], "unit": s["unit"],
        "qty": round(kg_miesa * float(s.get("qty_per_100kg") or 0) / 100.0, 3),
        "source": "receptura", "bez_dostawy": bool(s["is_unlimited"]), "rozpis": [],
    } for s in rec["skladniki"] if float(s.get("qty_per_100kg") or 0) > 0]
    opak: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
    for w in wyroby_db:
        if not w.get("packaging_id"):
            continue
        o = opak.setdefault(w["packaging_id"], {
            "item_id": None, "kind": "opakowanie", "item_ref": w["packaging_id"],
            "name": w["packaging_name"] or "", "unit": "szt", "qty": 0,
            "source": "sztuki", "bez_dostawy": False, "rozpis": [],
        })
        o["qty"] += int(w["szt"] or 0)
    return {
        "kg_wyrobu": kg_wyrobu, "kg_miesa": kg_miesa, "udzial_miesa": round(udzial, 4),
        "wyroby": wyroby, "mieso": mieso, "skladniki": skladniki,
        "opakowania": list(opak.values()), "ostrzezenia": ostrz,
        "zrodlo": "fakty" if fakty else "receptura", "czesc_bez_skanu": czesc_bez_skanu,
        "ubytek_produkcji_kg": _ubytek_produkcji(dzien, rec["id"]),
    }


def _karta_db(dzien: date, recipe_id: str) -> Optional[Dict[str, Any]]:
    return query_one("SELECT * FROM production_cards WHERE plan_date=%s AND recipe_id=%s", (dzien, recipe_id))


def _pola(k: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "freeze_temp_c": None if k.get("freeze_temp_c") is None else float(k["freeze_temp_c"]),
        "freeze_hours": None if k.get("freeze_hours") is None else float(k["freeze_hours"]),
        "organoleptic": k.get("organoleptic"), "organoleptic_note": k.get("organoleptic_note"),
        "loss_kg": None if k.get("loss_kg") is None else float(k["loss_kg"]),
        "notes": k.get("notes") or "", "done_by": k.get("done_by"),
    }


def _sygnatura(k: Dict[str, Any]) -> List[tuple]:
    wyr = [("w", w["batch_no"], w["product_type_name"] or "", w["client_name"] or "", w["szt"], w["kg"])
           for w in k.get("wyroby", [])]
    mie = [("m", m["grupa"] or "", m["wsad"] or "", "", 0, m["kg"]) for m in k.get("mieso", [])]
    return sorted(wyr + mie)


def zbuduj_karte(dzien: date, recipe_id: str) -> Dict[str, Any]:
    """Pełna karta dnia × receptury. Numer PK nadawany przy pierwszym odczycie."""
    rec = _receptura(recipe_id)
    karta = _karta_db(dzien, recipe_id)
    if not karta and not _wyroby(dzien, recipe_id):
        raise HTTPException(404, "Tego dnia nie było produkcji tej receptury")
    card_no = card_no_for(dzien.isoformat(), recipe_id)
    karta = _karta_db(dzien, recipe_id) or {}
    swieza = _policz(dzien, rec, karta)
    naglowek = {
        "card_id": karta.get("id"), "card_no": card_no, "date": dzien.isoformat(),
        "recipe": {"id": rec["id"], "name": rec["name"]},
        "status": karta.get("status") or "szkic", "revision": int(karta.get("revision") or 0),
        "confirmed_at": _iso(karta.get("confirmed_at")), "confirmed_by": karta.get("confirmed_by"),
        "confirm_note": karta.get("confirm_note"), "pola": _pola(karta),
    }
    snap = _json(karta.get("snapshot"))
    if naglowek["status"] == "zatwierdzona" and snap:
        out = {**snap, **naglowek}
        out["zmiany_od_zatwierdzenia"] = _sygnatura(swieza) != _sygnatura(snap)
        return out
    out = {**swieza, **naglowek, "zmiany_od_zatwierdzenia": False, "blokuja": []}
    if karta.get("id"):
        _wiersze_zapisane(out, karta["id"])
    from app.services.karta_pk.dostawy import podpowiedz_rozpis
    return podpowiedz_rozpis(out)


def _wiersze_zapisane(out: Dict[str, Any], card_id: str) -> None:
    """Szkic zapisany przez biuro zastępuje wiersze wyliczone (ilości i wybory).

    Gdy ilość z receptury/sztuk zmieniła się od zapisu (hala dopisała wyroby),
    zostaje zapisana, ale karta dostaje ostrzeżenie — biuro decyduje.
    """
    items = query_all(
        """
        SELECT it.*, COALESCE(i.is_unlimited, false) AS is_unlimited
          FROM production_card_items it
          LEFT JOIN ingredients i ON it.kind = 'przyprawa' AND i.id = it.item_ref
         WHERE it.card_id = %s ORDER BY it.kind DESC, it.seq, it.id
        """,
        (card_id,),
    )
    if not items:
        return
    rozpisy: Dict[str, List[Dict[str, Any]]] = {}
    for a in query_all(
        "SELECT a.* FROM production_card_allocations a JOIN production_card_items it ON it.id = a.item_id "
        "WHERE it.card_id = %s ORDER BY a.created_at, a.id", (card_id,)):
        rozpisy.setdefault(a["item_id"], []).append({
            "lot_kind": a["lot_kind"], "lot_ref": a["lot_ref"], "df_no": a["df_no"],
            "supplier_batch_no": a["supplier_batch_no"], "expiry_date": _iso(a["expiry_date"]),
            "qty": _f(a["qty"]), "chosen_by": a["chosen_by"],
        })
    wyliczone = {(w["kind"], w["item_ref"]): w["qty"] for w in out["skladniki"] + out["opakowania"]}
    sk, op = [], []
    for it in items:
        w = {
            "item_id": it["id"], "kind": it["kind"], "item_ref": it["item_ref"], "name": it["name"],
            "unit": it["unit"], "qty": _f(it["qty_needed"]), "source": it["source"],
            "bez_dostawy": bool(it["is_unlimited"]), "rozpis": rozpisy.get(it["id"], []),
        }
        teraz = wyliczone.get((it["kind"], it["item_ref"]))
        if it["source"] != "reczne" and teraz is not None and abs(float(teraz) - w["qty"]) > 0.001:
            out["ostrzezenia"].append(f"{it['name']}: z danych hali wychodzi teraz {teraz:g} {it['unit']}, zapisano {w['qty']:g}")
        (sk if it["kind"] == "przyprawa" else op).append(w)
    out["skladniki"], out["opakowania"] = sk, op


def dni_z_produkcja(od: date, do: date) -> List[Dict[str, Any]]:
    """Dni z produkcją i karty (receptury) każdego dnia, najnowsze najpierw."""
    rows = query_all(
        """
        SELECT fg.produced_date AS d, fg.recipe_id, MAX(COALESCE(r.name, fg.recipe_name)) AS recipe_name,
               SUM(fg.qty) AS szt, SUM(fg.total_kg) AS kg,
               pc.id AS card_id, pc.card_no, pc.status, pc.confirmed_at, pc.confirmed_by
          FROM finished_goods fg
          LEFT JOIN recipes r ON r.id = fg.recipe_id
          LEFT JOIN production_cards pc ON pc.plan_date = fg.produced_date AND pc.recipe_id = fg.recipe_id
         WHERE fg.produced_date BETWEEN %s AND %s AND fg.recipe_id IS NOT NULL AND COALESCE(fg.qty,0) > 0
         GROUP BY fg.produced_date, fg.recipe_id, pc.id, pc.card_no, pc.status, pc.confirmed_at, pc.confirmed_by
         ORDER BY fg.produced_date DESC, recipe_name
        """,
        (od, do),
    )
    dni: "OrderedDict[date, Dict[str, Any]]" = OrderedDict()
    for r in rows:
        dzien = dni.setdefault(r["d"], {"date": r["d"], "cards": []})
        dzien["cards"].append({
            "card_id": r["card_id"], "card_no": r["card_no"], "recipe_id": r["recipe_id"],
            "recipe_name": r["recipe_name"], "szt": int(r["szt"] or 0), "kg": _f(r["kg"], 1),
            "status": r["status"] or ("szkic" if r["card_id"] else "nowa"),
            "confirmed_at": _iso(r["confirmed_at"]), "confirmed_by": r["confirmed_by"],
        })
    return list(dni.values())
