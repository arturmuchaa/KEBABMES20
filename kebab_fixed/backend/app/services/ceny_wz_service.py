"""Ceny na WZ klienta wpisane przy wystawianiu papierów (właściciel 28.12.2026).

Ceny trafiają WYŁĄCZNIE na WZ dla klienta — WM ma same ilości i zdejmuje stan —
i zostają w cenniku klienta na następny raz, bez ruszania waluty jego faktur.
WZ z choć jedną pozycją bez ceny zostaje niewyceniony: niepełna suma nie może
wyjść do klienta jako kwota do zapłaty.
"""
import json
from typing import Any, Dict, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.services import cennik_service, fx_service

logger = get_logger(__name__)


def rodzaj(linia: Dict[str, Any]) -> str:
    return f"{linia.get('product_type_id') or ''}|{linia.get('recipe_id') or ''}"


def waluta_wz(client_id: Optional[str]) -> str:
    """Rozliczenie w euro → euro; inaczej jak na ostatnim wycenionym WZ, a bez niego jak na fakturach."""
    k = query_one("SELECT settlement_currency, invoice_currency, country FROM clients WHERE id=%s", (client_id,))
    if not k:
        return "PLN"
    if k.get("settlement_currency") == "EUR":
        return "EUR"
    ostatni = query_one(
        "SELECT w.currency FROM wz_documents w JOIN client_orders o ON w.source_type='order' AND o.id=w.source_id "
        "WHERE o.client_id=%s AND w.valued AND COALESCE(w.doc_series,'WZ')='WZ' AND COALESCE(w.status,'')<>'anulowany' "
        "ORDER BY w.created_at DESC LIMIT 1", (client_id,))
    return (ostatni or {}).get("currency") or cennik_service.waluta_faktury(k)


def do_papierow(client_id: Optional[str]) -> Dict[str, Any]:
    """Podpowiedź dla okna: waluta WZ i zapamiętane ceny w obu walutach (rodzaj|receptura → cena)."""
    ceny: Dict[str, Dict[str, float]] = {w: {} for w in cennik_service.WALUTY}
    for r in query_all("SELECT * FROM client_prices WHERE client_id=%s", (client_id,)):
        ceny.setdefault(r["currency"], {})[rodzaj(r)] = float(r["price"])
    return {"waluta": waluta_wz(client_id), "ceny": ceny}


def sprawdz(ceny_wz: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Przed transakcją: poprawność cen i kurs NBP. Brak kursu nie zatrzymuje papierów."""
    if ceny_wz is None:
        return None
    waluta = str(ceny_wz.get("waluta") or "").upper()
    if waluta not in cennik_service.WALUTY:
        raise HTTPException(400, f"Nieznana waluta: {ceny_wz.get('waluta')}")
    ceny = {}
    for klucz, x in (ceny_wz.get("ceny") or {}).items():
        c = cennik_service._cena(x)
        if c is None:
            continue
        if c != round(c, 2):
            raise HTTPException(400, "Cena na WZ może mieć najwyżej 2 miejsca po przecinku")
        ceny[str(klucz)] = c
    kurs = fx_service.nbp_eur_rate() if waluta == "EUR" else None
    return {"waluta": waluta, "ceny": ceny, "kurs": (kurs or {}).get("rate")}


def nadaj(wz_id: str, client_id: Optional[str], dane: Optional[Dict[str, Any]], operator: str = "") -> None:
    if dane is None:
        return
    with transaction() as conn:
        wz = cx_query_one(conn, "SELECT status, lines FROM wz_documents WHERE id=%s FOR UPDATE", (wz_id,))
        if not wz or wz["status"] != "wstepny":
            return
        linie = wz["lines"] if isinstance(wz["lines"], list) else json.loads(wz["lines"] or "[]")
        if dane["waluta"] != waluta_wz(client_id) and any(l.get("z_zamowienia") for l in linie):
            raise HTTPException(409, "Na tym WZ są inne towary z ceną w walucie klienta. Zostaw walutę klienta.")
        uzyte = {}
        for l in linie:
            c = dane["ceny"].get(l.get("rodzaj") or "")
            if c is None:
                continue
            uzyte[l["rodzaj"]] = c
            l["price"] = float(c)
            l["value"] = round(float(l.get("total_kg") or l.get("qty") or 0) * float(c) + 1e-9, 2)
        cx_execute(conn, "UPDATE wz_documents SET lines=%s::jsonb, total_value=%s, valued=%s, currency=%s, eur_rate=%s WHERE id=%s",
                   (json.dumps(linie), round(sum(float(l.get("value") or 0) for l in linie), 2),
                    bool(linie) and all(l.get("price") is not None for l in linie), dane["waluta"], dane["kurs"], wz_id))
    zapamietaj(client_id, dane["waluta"], uzyte, operator)
    logger.info("wz.ceny_przy_wystawianiu", extra={"wz_id": wz_id, "pozycji": len(uzyte)})


def zapamietaj(client_id: Optional[str], waluta: str, ceny: Dict[str, Any], operator: str) -> None:
    pozycje = [{"product_type_id": k.split("|")[0], "recipe_id": k.split("|")[1], "price": c}
               for k, c in ceny.items() if "|" in k and all(k.split("|")[:2])]
    if client_id and pozycje:
        cennik_service.zapisz_cennik(client_id, waluta, pozycje, operator, waluta_faktur=False)
