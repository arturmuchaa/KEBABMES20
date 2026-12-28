"""Nazwy plików PDF dokumentów: `<skrócona nazwa klienta> <dokument> <numer>.pdf`.

Właściciel 28.12.2026: po samej nazwie pliku ma być wiadomo, dla kogo jest, co
to za dokument i jaki ma numer. Przeglądarka i telefon składają tak samo
(`nazwaPliku` w `modules/wysylki/kurs.ts`).
"""
import re
from typing import Optional

from app.db import query_one

HDI = {"fv": "HDI do faktury", "usluga": "HDI usługa"}
CMR = {"fv": "CMR do faktury"}


def krotka_nazwa_klienta(order_id: Optional[str], fallback: str = "") -> str:
    """Nazwa skrócona z kartoteki (bez niej pełna) — z zamówienia albo po nazwie z dokumentu."""
    if order_id:
        k = query_one("SELECT c.name, c.display_name, o.client_name FROM client_orders o "
                      "LEFT JOIN clients c ON c.id=o.client_id WHERE o.id=%s", (order_id,))
        if k:
            return k.get("display_name") or k.get("name") or k.get("client_name") or fallback
    if fallback:
        k = query_one("SELECT name, display_name FROM clients WHERE name=%s OR display_name=%s LIMIT 1", (fallback, fallback))
        if k:
            return k.get("display_name") or k.get("name") or fallback
    return fallback


def doc_pdf_filename(dokument: str, client_name: str, number: str) -> str:
    # Seria jest już w nazwie dokumentu: „WZ 49-12-26”, nie „WZ WZ-49-12-26”.
    nr = re.sub(rf"^{re.escape(dokument)}/", "", number or "").replace("/", "-")
    czysta = re.sub(r'[\\/:*?"<>|\s]+', " ", f"{client_name or ''} {dokument} {nr}").strip()
    return f"{czysta}.pdf"
