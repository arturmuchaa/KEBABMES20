"""Karta identyfikowalności dostawy — pełny przepływ od przyjęcia do odbiorcy.

Dokument dla inspekcji: jedna dostawa (przyjęcie), jej podział na partie surowca
i dla każdej partii: rozbiór → palety mięsa → masowanie (wsady, przyprawy, palety M)
→ produkcja → odbiorcy, z bilansem masy.

Każdy etap czyta najpierw ZAPIS DOCELOWY (hala w systemie: wsady w mieszalni,
odważone przyprawy, palety mięsa przyprawionego), a gdy go nie ma — zapis zastępczy
(stary tablet masowania) albo mówi wprost „brak zapisu”. Dzięki temu dokument
pokazuje więcej sam, w miarę jak hala zaczyna prowadzić kolejne etapy w systemie.
Tylko odczyt.
"""
from __future__ import annotations

from collections import OrderedDict
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import query_all, query_one
from app.services.karta_pk.obliczenia import podzial_po_rowno, udzial_miesa, wsady_z_partii
from app.services.sledzenie.do_przodu import do_przodu
from app.services.archiwum_partii import historia, klucze_przyjec, numer_bazowy, partia_z_dnia, przyjecia, wsady_wyrobow
from app.services.sledzenie.wspolne import SQL_WSADY, iso, js, wsady as wsady_partii
from app.services.sledzenie.wstecz import partie_ze_startu, wsady_ze_startu
from app.utils.unit_codes import best_before


def _f(x: Any, nd: int = 1) -> float:
    return round(float(x or 0), nd)


# ── Start śledzenia → dostawy ──────────────────────────────────────────

def dostawy_dla(typ: str, klucz: str) -> List[str]:
    """Numery dostaw (przyjęć), z których pochodzi to, od czego zaczęto śledzenie."""
    if typ == "przyjecie":
        return [p["klucz"] for p in przyjecia(klucz)]
    ws = wsady_ze_startu(typ, klucz) if typ in ("wsad", "partia_dostawcy") else []
    if not ws:
        ws = wsady_partii(partie_ze_startu(typ, klucz))
    if not ws:
        return []
    return klucze_przyjec(r["reception_id"] for r in query_all(
        "SELECT DISTINCT reception_id FROM raw_batches WHERE internal_batch_no = ANY(%s) AND reception_id IS NOT NULL", (ws,)))


# ── Dostawa ────────────────────────────────────────────────────────────

def _dostawa(nr: str) -> Dict[str, Any]:
    r = query_one(
        """
        SELECT r.id, r.reception_no, r.received_date, r.document_no, r.hdi_no, r.doc_kg,
               COALESCE(s.name, r.supplier_name) AS dostawca, s.vet_number, s.address, s.postal_code, s.city
          FROM receptions r LEFT JOIN suppliers s ON s.id = r.supplier_id
         WHERE r.id = %s
        """, (next((p["id"] for p in przyjecia(nr)), None),))
    if not r:
        raise HTTPException(404, f"Nie ma przyjęcia {nr}")
    k = query_one("SELECT * FROM reception_checks WHERE reception_id=%s", (r["id"],))
    kontrola = None
    if k:
        kontrola = {
            "temp_komory": None if k.get("temp_chamber") is None else float(k["temp_chamber"]),
            "temp_miesa": None if k.get("temp_meat") is None else float(k["temp_meat"]),
            "wyglad_zgodny": (k.get("visual") or "") == "bz",
            "masa_zgodna": (k.get("kg_match") or "") == "bz",
            "przyjeto": (k.get("verdict") or "") == "K",
        }
    adres = ", ".join(x for x in [r.get("address"), " ".join(y for y in [r.get("postal_code"), r.get("city")] if y)] if x) or None
    return {"id": r["id"], "nr": r["reception_no"], "data": iso(r["received_date"]), "dokument": r["document_no"], "hdi": r["hdi_no"],
            "kg_dok": None if r["doc_kg"] is None else _f(r["doc_kg"]), "dostawca": r["dostawca"], "wni": r["vet_number"],
            "adres": adres, "kontrola": kontrola}


# ── Etapy partii ───────────────────────────────────────────────────────

def _rozbior(rb_id: str, kg_partii: float) -> Dict[str, Any]:
    dni = [{"data": iso(d["d"]), "cwiartka": _f(d["q"]), "mieso": _f(d["m"])} for d in query_all(
        "SELECT created_at::date AS d, SUM(kg_quarter) AS q, SUM(kg_meat) AS m FROM deboning_entries "
        "WHERE raw_batch_id=%s GROUP BY 1 ORDER BY 1", (rb_id,))]
    sumy = query_one("SELECT COALESCE(SUM(kg_quarter),0) AS q, COALESCE(SUM(kg_meat),0) AS m, COALESCE(SUM(kg_backs),0) AS b, "
                     "COALESCE(SUM(kg_bones),0) AS k FROM deboning_entries WHERE raw_batch_id=%s", (rb_id,)) or {}
    bb = query_one("SELECT backs_kg, bones_kg FROM batch_byproducts WHERE raw_batch_id=%s", (rb_id,))
    grzbiety = _f(bb["backs_kg"]) if bb and bb.get("backs_kg") is not None else _f(sumy.get("b"))
    kosci = _f(bb["bones_kg"]) if bb and bb.get("bones_kg") is not None else _f(sumy.get("k"))
    zwazono, mieso = _f(sumy.get("q")), _f(sumy.get("m"))
    return {"dni": dni, "zwazono": zwazono, "mieso": mieso, "grzbiety": grzbiety, "kosci": kosci,
            "ubytek": _f(zwazono - mieso - grzbiety - kosci), "roznica_przyjecie": _f(kg_partii - zwazono) if zwazono else 0.0}


def _palety_miesa(nr: str) -> List[Dict[str, Any]]:
    return [{"nr": r["pallet_no"], "kg": _f(r["kg"]), "data": iso(r["production_date"]), "wsad": r["wsad"]} for r in query_all(
        """
        SELECT p.pallet_no, l.kg, p.production_date,
               COALESCE(c.batch_no, (SELECT c2.batch_no FROM mixing_charge_pallets cp JOIN mixing_charges c2 ON c2.id = cp.charge_id
                                      WHERE cp.pallet_id = p.id ORDER BY c2.started_at LIMIT 1)) AS wsad
          FROM meat_pallet_lots l JOIN meat_pallets p ON p.id = l.pallet_id
          LEFT JOIN mixing_charges c ON c.id = p.consumed_charge_id
         WHERE l.lot_no = %s AND p.deleted_at IS NULL
         ORDER BY p.production_date, p.pallet_no
        """, (nr,))]


def _uboczne(nr: str) -> List[Dict[str, Any]]:
    out = []
    bazowy = numer_bazowy(nr)
    hist = historia([bazowy])
    for r in query_all(
        """
        SELECT w.number, w.issued_date, w.buyer_name, ln->>'name' AS nazwa, SUM((ln->>'qty')::numeric) AS kg
          FROM wz_documents w CROSS JOIN LATERAL jsonb_array_elements(w.lines::jsonb) ln
         WHERE w.status <> 'anulowany' AND ln->>'stock_type' = 'byproduct' AND ln->>'batch_no' IN (%s, %s)
         GROUP BY w.number, w.issued_date, w.buyer_name, ln->>'name'
         ORDER BY w.issued_date, w.number
        """, (nr, bazowy)):
        if partia_z_dnia(hist, bazowy, r["issued_date"]) != nr:
            continue
        n = (r["nazwa"] or "").lower()
        rodzaj = "Grzbiety" if "grzbiet" in n else "Kości" if "ko" in n and "ci" in n else (r["nazwa"] or "Produkt uboczny")
        out.append({"rodzaj": rodzaj, "kg": _f(r["kg"]), "dokument": r["number"], "data": iso(r["issued_date"]), "odbiorca": r["buyer_name"]})
    return out


def _skladniki_receptury(recipe_id: Optional[str], recipe_name: Optional[str]) -> List[Dict[str, Any]]:
    return query_all(
        """
        SELECT ri.ingredient_name AS nazwa, ri.qty_per_100kg AS q, COALESCE(ri.unit, 'kg') AS unit
          FROM recipe_ingredients ri JOIN recipes r ON r.id = ri.recipe_id
         WHERE (r.id = %s OR (%s::text IS NULL AND r.name = %s))
         ORDER BY ri.seq NULLS LAST, ri.id
        """, (recipe_id, recipe_id, recipe_name))


def _dostawy_df(recipe_id: Optional[str], recipe_name: Optional[str], dni: List[Any]) -> Dict[str, str]:
    """Numery dostaw DF przypraw z zatwierdzonych kart PK dni produkcji tej receptury."""
    if not dni:
        return {}
    out: Dict[str, List[str]] = {}
    for r in query_all(
        """
        SELECT it.name, a.df_no FROM production_cards pc
          JOIN recipes rc ON rc.id = pc.recipe_id
          JOIN production_card_items it ON it.card_id = pc.id
          JOIN production_card_allocations a ON a.item_id = it.id AND a.status = 'zatwierdzona'
         WHERE pc.status = 'zatwierdzona' AND pc.plan_date = ANY(%s::date[])
           AND (rc.id = %s OR rc.name = %s)
         ORDER BY it.name, a.df_no
        """, (dni, recipe_id, recipe_name)):
        lst = out.setdefault(r["name"], [])
        if r["df_no"] not in lst:
            lst.append(r["df_no"])
    return {k: ", ".join(v) for k, v in out.items()}


def _masowanie(nr: str, dni_produkcji_rec: Dict[str, List[str]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    # 1) zapis docelowy: wsady w mieszalni (przez palety mięsa albo bezpośredni rozpis partii)
    wsady = query_all(
        """
        SELECT c.id, c.batch_no, c.kg_meat, c.water_l, c.kg_output, c.started_at, c.finished_at,
               o.order_no, o.recipe_id, o.recipe_name, o.plan_date,
               (SELECT COALESCE(SUM(cp.kg), 0) FROM mixing_charge_pallets cp WHERE cp.charge_id = c.id AND cp.lot_no = %s) AS kg_partii
          FROM mixing_charges c JOIN mixing_orders o ON o.id = c.order_id
         WHERE c.id IN (SELECT charge_id FROM mixing_charge_pallets WHERE lot_no = %s
                        UNION SELECT p.consumed_charge_id FROM meat_pallets p JOIN meat_pallet_lots l ON l.pallet_id = p.id
                              WHERE l.lot_no = %s AND p.consumed_charge_id IS NOT NULL)
         ORDER BY c.started_at NULLS LAST, c.id
        """, (nr, nr, nr))
    for c in wsady:
        palety_m = [{"nr": s["pallet_no"], "kg": _f(s["kg_weighed"])} for s in query_all(
            "SELECT pallet_no, kg_weighed FROM seasoned_pallets WHERE charge_id=%s AND parent_id IS NULL ORDER BY pallet_no", (c["id"],))]
        odwazone: Dict[str, Dict[str, Any]] = {}
        for cart in query_all("SELECT ingredients FROM mixing_spice_carts WHERE charge_id=%s AND status <> 'cancelled'", (c["id"],)):
            for i in js(cart["ingredients"]):
                n = i.get("name") or ""
                v = float(i.get("weighed") if i.get("weighed") is not None else i.get("qty") or 0)
                e = odwazone.setdefault(n, {"ilosc": 0.0, "unit": i.get("unit") or "kg"})
                e["ilosc"] += v
        df = _dostawy_df(c["recipe_id"], c["recipe_name"], dni_produkcji_rec.get(c["recipe_name"] or "", []))
        przyprawy = []
        for s in _skladniki_receptury(c["recipe_id"], c["recipe_name"]):
            n = s["nazwa"]
            if n in odwazone:
                przyprawy.append({"nazwa": n, "ilosc": round(odwazone[n]["ilosc"], 2), "jednostka": odwazone[n]["unit"], "odwazono": True, "dostawa_df": df.get(n)})
            else:
                przyprawy.append({"nazwa": n, "ilosc": round(float(s["q"] or 0) * float(c["kg_meat"] or 0) / 100, 2), "jednostka": s["unit"],
                                  "odwazono": False, "dostawa_df": df.get(n)})
        kg_partii = _f(c["kg_partii"]) or _f(c["kg_meat"])
        out.append({"zrodlo": "wsad", "zlecenie": c["order_no"], "receptura": c["recipe_name"], "recipe_id": c["recipe_id"],
                    "data": iso(c["started_at"]) or iso(c["plan_date"]), "start": c["started_at"].isoformat() if c["started_at"] else None,
                    "koniec": c["finished_at"].isoformat() if c["finished_at"] else None, "kg_z_partii": kg_partii,
                    "kg_miesa": _f(c["kg_meat"]), "woda_l": _f(c["water_l"]), "partia_m": c["batch_no"],
                    "kg_m": _f(c["kg_output"]) if c["kg_output"] else round(sum(p["kg"] for p in palety_m), 1),
                    "palety_m": palety_m, "przyprawy": przyprawy})
    if out:
        return out
    # 2) zapis zastępczy: stary tablet masowania
    for s in query_all(
        """
        SELECT mo.order_no, mo.recipe_id, mo.recipe_name, mo.plan_date, mo.completed_at, ses.batch_no, SUM(msl.kg) AS kg,
               (SELECT sm.kg_produced FROM seasoned_meat sm WHERE sm.mixing_order_no = mo.order_no ORDER BY sm.created_at LIMIT 1) AS kg_m
          FROM mixing_session_lots msl JOIN mixing_sessions ses ON ses.id = msl.session_id JOIN mixing_orders mo ON mo.id = ses.order_id
         WHERE msl.raw_batch_no = %s AND mo.status <> 'cancelled'
         GROUP BY mo.order_no, mo.recipe_id, mo.recipe_name, mo.plan_date, mo.completed_at, ses.batch_no
         ORDER BY mo.plan_date, mo.order_no
        """, (nr,)):
        kg = _f(s["kg"])
        df = _dostawy_df(s["recipe_id"], s["recipe_name"], dni_produkcji_rec.get(s["recipe_name"] or "", []))
        przyprawy = [{"nazwa": i["nazwa"], "ilosc": round(float(i["q"] or 0) * kg / 100, 2), "jednostka": i["unit"], "odwazono": False,
                      "dostawa_df": df.get(i["nazwa"])} for i in _skladniki_receptury(s["recipe_id"], s["recipe_name"])]
        out.append({"zrodlo": "sesja", "zlecenie": s["order_no"], "receptura": s["recipe_name"], "recipe_id": s["recipe_id"],
                    "data": iso(s["plan_date"]) or iso(s["completed_at"]), "start": None,
                    "koniec": s["completed_at"].isoformat() if s["completed_at"] else None, "kg_z_partii": kg, "kg_miesa": kg,
                    "woda_l": None, "partia_m": s["batch_no"], "kg_m": _f(s["kg_m"]), "palety_m": [], "przyprawy": przyprawy})
    return out


def _wyroby(nr: str) -> List[Dict[str, Any]]:
    wiersze = query_all(
        f"""
        SELECT fg.produced_date, fg.recipe_id, COALESCE(r.name, fg.recipe_name) AS recipe_name, fg.product_type_name,
               fg.batch_no, SUM(fg.qty) AS szt, SUM(fg.total_kg) AS kg, MAX(r.shelf_life_days) AS shelf,
               COALESCE(SUM((SELECT SUM(ri.qty_per_100kg) FROM recipe_ingredients ri WHERE ri.recipe_id = fg.recipe_id)), 0) AS _x
          FROM finished_goods fg LEFT JOIN recipes r ON r.id = fg.recipe_id
         WHERE {SQL_WSADY} @> ARRAY[%s]::text[] AND COALESCE(fg.qty, 0) > 0
         GROUP BY fg.produced_date, fg.recipe_id, COALESCE(r.name, fg.recipe_name), fg.product_type_name, fg.batch_no
         ORDER BY fg.produced_date, recipe_name, fg.batch_no
        """, (numer_bazowy(nr),))
    mapa = wsady_wyrobow({w["batch_no"] for w in wiersze})
    return [w for w in wiersze if nr in mapa[w["batch_no"]].values()]


def _udzial(recipe_id: Optional[str]) -> float:
    if not recipe_id:
        return udzial_miesa([])
    return udzial_miesa([float(r["q"] or 0) for r in query_all(
        "SELECT qty_per_100kg AS q FROM recipe_ingredients WHERE recipe_id=%s", (recipe_id,))])


def _partia(rb: Dict[str, Any]) -> Dict[str, Any]:
    nr = rb["internal_batch_no"]
    na_etykiecie = numer_bazowy(nr)              # wyrób i masowanie noszą numer bez roku
    kg = _f(rb["kg_received"])
    dostawcy = [{"nr": s["supplier_batch_no"], "uboj": iso(s["slaughter_date"]), "tps": iso(s["expiry_date"]), "kg": _f(s["kg"])} for s in query_all(
        "SELECT supplier_batch_no, slaughter_date, expiry_date, kg FROM reception_supplier_batches WHERE raw_batch_id=%s ORDER BY seq NULLS LAST, id",
        (rb["id"],))]
    rozbior = _rozbior(rb["id"], kg)
    wyroby_db = _wyroby(nr)
    dni_rec: Dict[str, List[str]] = {}
    for w in wyroby_db:
        dni_rec.setdefault(w["recipe_name"] or "", []).append(iso(w["produced_date"]))
    masowanie = _masowanie(nr, dni_rec)
    zlecenie_dla = {(m["partia_m"], m["receptura"]): m["zlecenie"] for m in masowanie}

    produkcja = []
    bez_mas = wspolne = 0.0
    kg_z_m: Dict[str, float] = {}
    for w in wyroby_db:
        wsady = wsady_z_partii(w["batch_no"])
        inne = [x for x in wsady if x != na_etykiecie]
        z_mas = zlecenie_dla.get((na_etykiecie, w["recipe_name"])) if na_etykiecie in wsady else None
        if z_mas and inne:
            z_mas = None                       # wyrób z kilku partii — masowanie innej partii nieznane
        udz = _udzial(w["recipe_id"])
        mieso_w = float(w["kg"] or 0) * udz
        if z_mas:
            kg_z_m[na_etykiecie] = kg_z_m.get(na_etykiecie, 0.0) + float(w["kg"] or 0)
        elif inne:
            wspolne += podzial_po_rowno(round(mieso_w, 1), wsady).get(na_etykiecie, 0.0)
        else:
            bez_mas += mieso_w
        produkcja.append({
            "data": iso(w["produced_date"]), "receptura": w["recipe_name"], "wyrob": w["product_type_name"], "partia": w["batch_no"],
            "szt": int(w["szt"] or 0), "kg": _f(w["kg"]), "z_masowania": z_mas, "wspolnie_z": inne,
            "tps": best_before(iso(w["produced_date"]) or "", int(w["shelf"] or 0)) or None,
        })
    do_mas = sum(m["kg_z_partii"] for m in masowanie)
    bilans = {"mieso": rozbior["mieso"], "do_masowania": _f(do_mas), "bez_masowania": _f(bez_mas), "wspolne": _f(wspolne),
              "nierozliczone": _f(rozbior["mieso"] - do_mas - round(bez_mas, 1) - round(wspolne, 1))}
    bilans_m = []
    for m in masowanie:
        w_wyr = _f(kg_z_m.get(m["partia_m"], 0.0))
        bilans_m.append({"partia_m": m["partia_m"], "kg_m": m["kg_m"], "w_wyrobach": w_wyr, "pozostalo": _f(m["kg_m"] - w_wyr)})
        kg_z_m[m["partia_m"]] = 0.0            # ta sama partia M w kolejnym wsadzie nie liczy wyrobów drugi raz

    partie_wyrobu = sorted({p["partia"] for p in produkcja})
    dp = do_przodu(partie_wyrobu)
    odbiorcy = []
    for p in dp["partie"]:
        for h in p["hdi"]:
            if not h["wariant"]:
                odbiorcy.append({"odbiorca": h["client"], "partia": p["batch_no"], "dokument": f"HDI {h['number']}", "data": h["date_iso"],
                                 "szt": h["szt"], "kg": h["kg"], "bez_hdi": False})
        for b in p.get("bez_hdi", []):
            odbiorcy.append({"odbiorca": b["client"], "partia": p["batch_no"], "dokument": b["number"], "data": b["date"],
                             "szt": b["szt"], "kg": b["kg"], "bez_hdi": True})
    odbiorcy.sort(key=lambda o: (o["data"] or "", o["dokument"]))
    return {
        "nr": nr, "material": rb["material_name"], "kg": kg, "dostawcy": dostawcy, "rozbior": rozbior,
        "palety_miesa": _palety_miesa(nr), "uboczne": _uboczne(nr), "masowanie": masowanie, "produkcja": produkcja,
        "odbiorcy": odbiorcy, "w_mrozni_szt": sum(p["w_mrozni_szt"] for p in dp["partie"]),
        "wyprodukowano_szt": sum(p["szt"] for p in produkcja), "bilans": bilans, "bilans_m": bilans_m,
    }


def karta_dostawy(nr: str) -> Dict[str, Any]:
    dostawa = _dostawa(nr)
    partie = [_partia(rb) for rb in query_all(
        "SELECT id, internal_batch_no, material_name, kg_received FROM raw_batches "
        "WHERE reception_id=%s AND COALESCE(kg_received, 0) > 0 ORDER BY internal_batch_no", (dostawa["id"],))]
    dostawa["surowiec"] = ", ".join(OrderedDict.fromkeys(p["material"] for p in partie if p["material"])) or None
    dostawa.pop("id")
    sumy = {
        "przyjeto": _f(sum(p["kg"] for p in partie)), "mieso": _f(sum(p["rozbior"]["mieso"] for p in partie)),
        "wyprodukowano_szt": sum(p["wyprodukowano_szt"] for p in partie), "w_mrozni_szt": sum(p["w_mrozni_szt"] for p in partie),
    }
    sumy["wyslano_szt"] = sumy["wyprodukowano_szt"] - sumy["w_mrozni_szt"]
    return {"dostawa": dostawa, "partie": partie, "sumy": sumy}
