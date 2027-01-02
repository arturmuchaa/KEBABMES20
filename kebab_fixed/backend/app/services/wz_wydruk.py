"""Wydruk WZ: zbiorczo wg mięsa albo wszystkie pozycje, z nazwami wpisanymi przez biuro.

Właściciel 24.12.2026: domyślnie „Kebab mrożony kurczak” zbiorczo, ale z wyborem
wszystkich pozycji (kebab mix, 15 kg, 20 szt, 300 kg) i własną nazwą w obu wersjach.
To ustawienie WYDRUKU (`wz_documents.wydruk`) — pozycje, ceny i stany dokumentu
zostają nietknięte. Nazwy są listą par, bo klucze słownika przepisuje po drodze klient API.
"""
from __future__ import annotations

import json
from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import cx_execute, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.services.nazwy_faktury import dla_pozycji

logger = get_logger(__name__)

TRYBY = ("zbiorczo", "wszystkie")
MAX_NAZWA = 120


def uzupelnij_do_wydruku(doc: Dict[str, Any]) -> None:
    """Dopisuje do ODCZYTU (nie do bazy) to, bez czego nie da się wybrać wydruku:
    nazwę zbiorczą wyrobu z magazynu i rozbicie na wagi w WZ sprzed tej zmiany."""
    lines = doc.get("lines")
    if not isinstance(lines, list):
        return
    fg = {l["stock_id"] for l in lines if l.get("stock_type") == "fg" and l.get("stock_id") and not l.get("invoice_name")}
    if fg:
        rodzaj = {r["id"]: (r["product_type_id"] or "", r["recipe_id"] or "") for r in query_all(
            "SELECT id, product_type_id, recipe_id FROM finished_goods WHERE id = ANY(%s)", (list(fg),))}
        wg_rodzaju = dla_pozycji(rodzaj.values())
        nazwy = {i: wg_rodzaju.get(t) for i, t in rodzaj.items()}
        for l in lines:
            n = nazwy.get(l.get("stock_id")) if l.get("stock_type") == "fg" else None
            if n and not l.get("invoice_name"):
                l["nazwa_zbiorcza"] = n["nazwa"]
    if doc.get("split_scope") == "wz_klienta" and any(not l.get("szczegoly") and not l.get("line_id") for l in lines):
        _odtworz_rozbicie(doc, lines)


def _odtworz_rozbicie(doc: Dict[str, Any], lines: List[Dict[str, Any]]) -> None:
    from app.services.split_documents_service import _pozycje_niefakturowane, _scal_pozycje_cennikowe
    order = query_one("SELECT * FROM client_orders WHERE id=%s", (doc.get("source_id"),))
    linie = query_all("SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY position", (doc.get("source_id"),))
    if not order or not linie or any(l.get("qty_invoice") is None for l in linie):
        return
    z_zamowienia = {p["name"]: p for p in _scal_pozycje_cennikowe(_pozycje_niefakturowane(order, linie))}
    for l in lines:
        p = z_zamowienia.get(l.get("name"))
        # Tylko gdy ilość i kilogramy zgadzają się z dokumentem — nie zgadujemy.
        if (not l.get("szczegoly") and p and int(p["qty"]) == int(float(l.get("qty") or 0))
                and abs(float(p["total_kg"]) - float(l.get("total_kg") or 0)) < 0.01):
            l["szczegoly"] = p["szczegoly"]
            if not l.get("invoice_name") and p.get("invoice_name"):
                l["nazwa_zbiorcza"] = p["invoice_name"]


def ustaw_wydruk(wz_id: str, tryb: Any, nazwy: Any) -> Dict[str, Any]:
    if tryb not in TRYBY:
        raise HTTPException(400, "Wydruk: „zbiorczo” albo „wszystkie”")
    if not isinstance(nazwy, list) or len(nazwy) > 200:
        raise HTTPException(400, "Nieprawidłowa lista nazw")
    czyste = []
    for n in nazwy:
        klucz = str((n or {}).get("klucz") or "").strip() if isinstance(n, dict) else ""
        nazwa = " ".join(str(n.get("nazwa") or "").split()) if klucz else ""
        if len(nazwa) > MAX_NAZWA:
            raise HTTPException(400, f"Nazwa może mieć najwyżej {MAX_NAZWA} znaków")
        if klucz and nazwa and nazwa != klucz:
            czyste.append({"tryb": tryb, "klucz": klucz, "nazwa": nazwa})
    with transaction() as conn:
        row = cx_query_one(conn, "SELECT status, wydruk FROM wz_documents WHERE id=%s FOR UPDATE", (wz_id,))
        if not row:
            raise HTTPException(404, "Dokument WZ nie istnieje")
        if row.get("status") == "anulowany":
            raise HTTPException(409, "Dokument jest anulowany — nie można go zmieniać")
        dotad = row.get("wydruk") or {}
        dotad = json.loads(dotad) if isinstance(dotad, str) else dotad
        # Nazwy drugiego wyboru zostają — przełączenie tam i z powrotem niczego nie kasuje.
        inne = [n for n in dotad.get("nazwy") or [] if n.get("tryb") != tryb]
        cx_execute(conn, "UPDATE wz_documents SET wydruk=%s::jsonb WHERE id=%s",
                   (json.dumps({"tryb": tryb, "nazwy": inne + czyste}), wz_id))
    logger.info("wz.wydruk", extra={"wz_id": wz_id, "tryb": tryb, "nazw": len(czyste)})
    from app.services.wz_service import get_wz
    return get_wz(wz_id)
