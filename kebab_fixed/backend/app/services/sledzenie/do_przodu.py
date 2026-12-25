"""Śledzenie do przodu: od surowca / dostawy DF / karty do wyrobów, dokumentów HDI i klientów.

Bilans odpowiada na pytanie z instrukcji 2.7: czy zakład rozlicza się z ilości —
wyprodukowano = wysłano + w mroźni (na produkcji zawsze się zgadza: qty = qty_shipped
+ qty_available). Dokumenty HDI porównujemy osobno: HDI wystawia się przed
załadunkiem, więc „więcej na HDI niż wysłano” = towar czeka w mroźni na wyjazd,
a „mniej na HDI niż wysłano” = wyrób wyjechał bez HDI (do wyjaśnienia).
"""
from __future__ import annotations

from collections import OrderedDict
from typing import Any, Dict, List

from app.db import query_all
from app.services.archiwum_partii import dostawy_df, numer_bazowy, numer_df, wsady_wyrobow
from app.services.sledzenie.wspolne import SQL_WSADY, iso
from app.services.sledzenie.wstecz import partie_ze_startu, wsady_ze_startu


def partie_z_wsadow(ws: List[str]) -> List[str]:
    """Partie wyrobu z tych partii surowca; ten sam numer z innego roku się nie liczy."""
    kandydaci = [r["batch_no"] for r in query_all(
        f"SELECT DISTINCT fg.batch_no FROM finished_goods fg WHERE {SQL_WSADY} && %s::text[] "
        "AND COALESCE(fg.qty,0) > 0 ORDER BY fg.batch_no", ([numer_bazowy(w) for w in ws],))]
    mapa = wsady_wyrobow(kandydaci)
    return [p for p in kandydaci if set(mapa[p].values()) & set(ws)]


def partie_w_przod(typ: str, klucz: str) -> List[str]:
    if typ in ("wsad", "przyjecie", "partia_dostawcy"):
        ws = wsady_ze_startu(typ, klucz)
        if not ws:
            return []
        return partie_z_wsadow(ws)
    if typ == "dostawa_df":
        d = next(iter(dostawy_df(klucz)), {})
        return [r["batch_no"] for r in query_all(
            """
            SELECT DISTINCT fg.batch_no
              FROM production_card_allocations a
              JOIN production_card_items it ON it.id = a.item_id
              JOIN production_cards pc ON pc.id = it.card_id
              JOIN finished_goods fg ON fg.produced_date = pc.plan_date AND fg.recipe_id = pc.recipe_id
             WHERE a.status = 'zatwierdzona' AND a.df_no = %s AND COALESCE(fg.qty,0) > 0
               AND (NOT %s OR pc.plan_date >= %s::date) AND (%s::date IS NULL OR pc.plan_date < %s::date)
             ORDER BY fg.batch_no
            """, (numer_df(klucz), d.get("klucz", klucz) != numer_df(klucz), d.get("received_date"), d.get("do"), d.get("do")))]
    return partie_ze_startu(typ, klucz)


def _klient(klienci: "OrderedDict[str, Dict[str, Any]]", r: Dict[str, Any], nazwa: str, adres_awaryjny: Any = None) -> Dict[str, Any]:
    klucz = r["client_id"] or f"nazwa:{(nazwa or '').strip().lower()}"
    adres = ", ".join(x for x in [r.get("address"), " ".join(y for y in [r.get("postal_code"), r.get("city")] if y)] if x) or adres_awaryjny or None
    return klienci.setdefault(klucz, {
        "client_id": r["client_id"], "name": nazwa, "address": adres, "phone": r.get("phone"), "email": r.get("email"),
        "contact": r.get("contact_name"), "szt": 0, "kg": 0.0, "dokumenty": [], "papiery": [], "bez_hdi": False})


def _papier(k: Dict[str, Any], rodzaj: str, r: Dict[str, Any], d: Any) -> None:
    """Dokument do podglądu: w odróżnieniu od samych numerów mówi, czym jest, i da się go otworzyć."""
    if not any(p["rodzaj"] == rodzaj and p["id"] == r["id"] for p in k["papiery"]):
        k["papiery"].append({"rodzaj": rodzaj, "id": r["id"], "numer": r["number"], "data": iso(d)})


def do_przodu(partie: List[str]) -> Dict[str, Any]:
    pusto = {"wyprodukowano_szt": 0, "wyprodukowano_kg": 0.0, "wyslano_szt": 0, "w_mrozni_szt": 0,
             "na_hdi_szt": 0, "na_hdi_kg": 0.0, "roznica_szt": 0, "hdi_minus_wyslane_szt": 0, "wydano_bez_hdi_szt": 0}
    if not partie:
        return {"partie": [], "klienci": [], "bilans": pusto}
    wyroby = query_all(
        """
        SELECT fg.batch_no, MAX(fg.recipe_name) AS recipe, MIN(fg.produced_date) AS d,
               SUM(fg.qty) AS szt, SUM(fg.total_kg) AS kg, SUM(COALESCE(fg.qty_available, 0)) AS mroznia,
               SUM(COALESCE(fg.qty_shipped, 0)) AS wyslano
          FROM finished_goods fg WHERE fg.batch_no = ANY(%s) AND COALESCE(fg.qty,0) > 0
         GROUP BY fg.batch_no ORDER BY MIN(fg.produced_date), fg.batch_no
        """, (partie,))
    hdi_rows = query_all(
        """
        SELECT h.id, h.number, h.client_name, h.issue_date, o.client_id, h.order_id, COALESCE(h.scope, 'calosc') AS scope, h.created_at AS utworzono, h.loading_id,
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
        SELECT w.id, w.number, w.issued_date, w.source_type, w.source_id, w.buyer_name, w.buyer_address,
               ln->>'batch_no' AS partia, SUM((ln->>'qty')::numeric) AS szt,
               SUM(COALESCE((ln->>'total_kg')::numeric, 0)) AS kg,
               o.client_id, c.name AS c_name, c.address, c.postal_code, c.city, c.phone, c.email, c.contact_name
          FROM wz_documents w CROSS JOIN LATERAL jsonb_array_elements(w.lines::jsonb) ln
          LEFT JOIN client_orders o ON w.source_type = 'order' AND o.id = w.source_id
          LEFT JOIN clients c ON c.id = o.client_id
         WHERE w.status <> 'anulowany' AND ln->>'batch_no' = ANY(%s)
         GROUP BY w.id, w.number, w.issued_date, w.source_type, w.source_id, w.buyer_name, w.buyer_address, ln->>'batch_no',
                  o.client_id, c.name, c.address, c.postal_code, c.city, c.phone, c.email, c.contact_name
        """, (partie,))

    # HDI „fv” to wariant dokumentu tego samego zamówienia (część do faktury) — te
    # same sztuki co HDI na całość. Liczymy go tylko, gdy zamówienie nie ma HDI całości.
    # Ponownie wystawione HDI tego samego zamówienia i zakresu (bez anulowania starego)
    # opisuje te same sztuki. Każdy załadunek (auto) liczy się osobno — najnowsze HDI
    # danego załadunku; HDI bez załadunku liczy się tylko, gdy zamówienie nie ma żadnego
    # HDI z załadunkiem (wtedy najnowsze z nich).
    zamowienia_z_caloscia = {r["order_id"] for r in hdi_rows if r["order_id"] and r["scope"] != "fv"}
    najnowsze: Dict[tuple, Any] = {}
    z_zaladunkiem = set()
    for r in hdi_rows:
        if r["order_id"]:
            k = (r["order_id"], r["scope"], r["loading_id"])
            if k not in najnowsze or (r["utworzono"], r["number"]) > najnowsze[k]:
                najnowsze[k] = (r["utworzono"], r["number"])
            if r["loading_id"]:
                z_zaladunkiem.add((r["order_id"], r["scope"]))

    def _pomin(r) -> Any:
        if not r["order_id"]:
            return None
        if r["scope"] == "fv" and r["order_id"] in zamowienia_z_caloscia:
            return "wariant do faktury"
        if not r["loading_id"] and (r["order_id"], r["scope"]) in z_zaladunkiem:
            nastepca = max((v for k, v in najnowsze.items() if k[0] == r["order_id"] and k[1] == r["scope"] and k[2]), default=None)
            return f"zastąpione przez {nastepca[1]}" if nastepca else "zastąpione"
        nowe = najnowsze[(r["order_id"], r["scope"], r["loading_id"])]
        if nowe[1] != r["number"]:
            return f"zastąpione przez {nowe[1]}"
        return None

    hdi_po_partii: Dict[str, "OrderedDict[str, Dict[str, Any]]"] = {}
    klienci: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
    for r in sorted(hdi_rows, key=lambda x: (iso(x["issue_date"]) or "", x["number"])):
        szt = int(r["szt"] or 0)
        kg = round(szt * float(r["it_kg"] or 0) / float(r["it_szt"]), 1) if r["it_szt"] else 0.0
        powod = _pomin(r)
        wariant = powod is not None
        doc = hdi_po_partii.setdefault(r["partia"], OrderedDict()).setdefault(r["number"], {
            "number": r["number"], "client": r["c_name"] or r["client_name"], "client_id": r["client_id"],
            "date_iso": iso(r["issue_date"]), "szt": 0, "kg": 0.0, "wariant": wariant, "powod": powod})
        doc["szt"] += szt
        doc["kg"] = round(doc["kg"] + kg, 1)
        k = _klient(klienci, r, r["c_name"] or r["client_name"])
        _papier(k, "hdi", r, r["issue_date"])
        if not wariant:
            k["szt"] += szt
            k["kg"] = round(k["kg"] + kg, 1)
        if r["number"] not in k["dokumenty"]:
            k["dokumenty"].append(r["number"])
    # Wydania (WM/WZ), których nie pokrywa żadne liczone HDI tej partii w tym zamówieniu,
    # to też odbiorcy — przy wycofaniu muszą być na liście (oznaczeni „bez HDI”).
    pokryte = {(r["order_id"], r["partia"]) for r in hdi_rows if r["order_id"] and not _pomin(r)}
    wm_po_partii: Dict[str, List[Dict[str, Any]]] = {}
    bez_po_partii: Dict[str, List[Dict[str, Any]]] = {}
    bez_hdi = 0
    for r in sorted(wm_rows, key=lambda x: (iso(x["issued_date"]) or "", x["number"])):
        szt = int(r["szt"] or 0)
        wm_po_partii.setdefault(r["partia"], []).append({"number": r["number"], "date": iso(r["issued_date"]), "szt": szt})
        zam = r["source_id"] if r["source_type"] == "order" else None
        if zam and (zam, r["partia"]) in pokryte:
            # Sztuki policzyło już HDI; samo wydanie dopinamy do tego samego odbiorcy tylko do podglądu.
            if r["client_id"] in klienci:
                _papier(klienci[r["client_id"]], "wz", r, r["issued_date"])
            continue
        k = _klient(klienci, r, r["c_name"] or r["buyer_name"], adres_awaryjny=r["buyer_address"])
        k["bez_hdi"] = True
        _papier(k, "wz", r, r["issued_date"])
        bez_po_partii.setdefault(r["partia"], []).append({"number": r["number"], "client": k["name"], "date": iso(r["issued_date"]),
                                                        "szt": szt, "kg": round(float(r["kg"] or 0), 1)})
        k["szt"] += szt
        k["kg"] = round(k["kg"] + float(r["kg"] or 0), 1)
        if r["number"] not in k["dokumenty"]:
            k["dokumenty"].append(r["number"])
        bez_hdi += szt

    out_partie = []
    b = dict(pusto)
    for w in wyroby:
        hdi = list(hdi_po_partii.get(w["batch_no"], {}).values())
        szt, kg, mroz, wysl = int(w["szt"] or 0), round(float(w["kg"] or 0), 1), int(w["mroznia"] or 0), int(w["wyslano"] or 0)
        out_partie.append({"batch_no": w["batch_no"], "recipe": w["recipe"], "produced_date": iso(w["d"]), "szt": szt, "kg": kg,
                           "w_mrozni_szt": mroz, "wyslano_szt": wysl, "hdi": hdi, "wydania": wm_po_partii.get(w["batch_no"], []),
                           "bez_hdi": bez_po_partii.get(w["batch_no"], [])})
        b["wyprodukowano_szt"] += szt
        b["wyprodukowano_kg"] = round(b["wyprodukowano_kg"] + kg, 1)
        b["na_hdi_szt"] += sum(h["szt"] for h in hdi if not h["wariant"])
        b["na_hdi_kg"] = round(b["na_hdi_kg"] + sum(h["kg"] for h in hdi if not h["wariant"]), 1)
        b["w_mrozni_szt"] += mroz
        b["wyslano_szt"] += wysl
    b["roznica_szt"] = b["wyprodukowano_szt"] - b["wyslano_szt"] - b["w_mrozni_szt"]
    b["hdi_minus_wyslane_szt"] = b["na_hdi_szt"] - b["wyslano_szt"]
    b["wydano_bez_hdi_szt"] = bez_hdi
    return {"partie": out_partie, "klienci": list(klienci.values()), "bilans": b}
