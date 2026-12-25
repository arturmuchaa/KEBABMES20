"""Komplet dokumentów partii do okazania weterynarii: od przyjęcia po wydanie.

Lista idzie w kolejności drogi towaru. Czego brakuje, wymieniamy osobno — komplet
nigdy nie udaje pełnego. Dokumenty wydania idą bez cen i rozliczeń klienta.
"""
from __future__ import annotations

from typing import Any, Dict, List
from urllib.parse import urlencode

from app.db import query_all
from app.services.archiwum_partii import dostawy_df, przyjecia
from app.services.hdi_scan_store import find_attached
from app.services.sledzenie.karta_dostawy import dostawy_dla
from app.services.sledzenie.wspolne import iso
from app.services.sledzenie.wstecz import partie_ze_startu, wsady_ze_startu
from app.services.sledzenie.wynik import policz

#: Tytuły stron wydruku (ASCII): serwer poznaje po nich, że strona jest kompletna.
TYTUL_RAPORTU, TYTUL_DOSTAWY, TYTUL_KARTY = "Raport identyfikowalnosci", "Karta dostawy", "Karta produkcji"
REJESTR_MIESA = "Rejestr przyjęcia artykułów pochodzenia zwierzęcego"
REJESTR_DODATKOW = "Rejestr przyjęcia opakowań, przypraw i dodatków technologicznych"
RAPORT, MIESO, DODATKI, PRODUKCJA, WYDANIE = (
    "Podsumowanie", "Przyjęcie mięsa", "Przyprawy i opakowania", "Rozbiór i produkcja", "Wydanie do klientów")


def _pl(d: Any) -> str:
    s = iso(d) or ""
    return f"{s[8:10]}.{s[5:7]}.{s[:4]}" if len(s) >= 10 else ""


def _dok(grupa: str, klucz: str, nazwa: str, opis: str, url: str, tytul: str | None = None, domyslnie: bool = True) -> Dict[str, Any]:
    return {"grupa": grupa, "klucz": klucz, "nazwa": nazwa, "opis": opis, "url": url, "tytul": tytul, "domyslnie": domyslnie}


def _wydania(partie: List[str], pominiete: set) -> tuple[List[Dict[str, Any]], List[Dict[str, str]]]:
    """HDI i WZ/WM, na których jechał ten towar (klientami, w klientach datami), oraz same numery CMR:
    podpisane egzemplarze leżą w biurze, więc ich nie drukujemy (właściciel 25.12.2026)."""
    if not partie:
        return [], []
    hdi = [h for h in query_all(
        """
        SELECT h.id, h.number, COALESCE(c.name, h.client_name) AS klient, h.issue_date AS d, h.order_id, h.loading_id,
               COALESCE(h.scope,'calosc') AS scope
          FROM hdi_documents h LEFT JOIN client_orders o ON o.id = h.order_id LEFT JOIN clients c ON c.id = o.client_id
         WHERE h.status <> 'anulowany' AND EXISTS (
               SELECT 1 FROM jsonb_array_elements(h.items::jsonb) it
                 CROSS JOIN LATERAL jsonb_array_elements(COALESCE(it->'batches','[]'::jsonb)) b WHERE b->>'partia' = ANY(%s))
        """, (partie,)) if h["number"] not in pominiete]
    wz = query_all(
        """
        SELECT w.id, w.number, COALESCE(c.name, w.buyer_name) AS klient, w.issued_date AS d, o.id AS order_id, w.loading_id, 'calosc' AS scope
          FROM wz_documents w LEFT JOIN client_orders o ON w.source_type = 'order' AND o.id = w.source_id
          LEFT JOIN clients c ON c.id = o.client_id
         WHERE w.status <> 'anulowany' AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.lines::jsonb) l WHERE l->>'batch_no' = ANY(%s))
        """, (partie,))
    zamowienia = {r["order_id"]: r["klient"] for r in [*wz, *hdi] if r["order_id"]}
    # Auto bierzemy to, którym jechała ta partia; CMR innego wyjazdu tego zamówienia nie wchodzi.
    auta = {r["loading_id"] for r in [*hdi, *wz] if r["loading_id"]}
    cmr = [{**c, "klient": zamowienia[c["order_id"]]} for c in query_all(
        "SELECT id, number, issue_date AS d, order_id, loading_id, COALESCE(scope,'calosc') AS scope FROM cmr_documents "
        "WHERE COALESCE(status,'') <> 'anulowany' AND order_id = ANY(%s)", (list(zamowienia),))
        if not c["loading_id"] or not auta or c["loading_id"] in auta]
    out, numery_cmr = [], []
    for kolej, (rodzaj, wiersze) in enumerate((("hdi", hdi), ("wz", wz), ("cmr", cmr))):
        calosc = {r["order_id"] for r in wiersze if r["scope"] != "fv"}
        for r in wiersze:
            url = f"/sledzenie/teczka/wz/{r['id']}/pdf" if rodzaj == "wz" else f"/{rodzaj}/{r['id']}/pdf"
            nazwa = r["number"] if rodzaj == "wz" else f"{rodzaj.upper()} {r['number']}"
            # Dokument „do faktury” powtarza sztuki z dokumentu na całość: jest na liście, ale domyślnie niezaznaczony.
            glowny = r["scope"] != "fv" or r["order_id"] not in calosc
            opis = ", ".join(x for x in [r["klient"], _pl(r["d"]), "" if glowny else "część do faktury"] if x)
            if rodzaj == "cmr":
                if glowny:
                    numery_cmr.append(((r["klient"] or "").upper(), iso(r["d"]) or "", r["number"], {"numer": r["number"], "opis": opis}))
                continue
            out.append(((r["klient"] or "").upper(), iso(r["d"]) or "", kolej, r["number"],
                        _dok(WYDANIE, f"{rodzaj}-{r['id']}", nazwa, opis, url, r["number"], glowny)))
    return [x[-1] for x in sorted(out, key=lambda x: x[:4])], [x[-1] for x in sorted(numery_cmr, key=lambda x: x[:3])]


def teczka(typ: str, klucz: str) -> Dict[str, Any]:
    w = policz(typ, klucz)
    typ, klucz = w["start"]["typ"], w["start"]["klucz"]
    partie_w = w["do_przodu"]["partie"]
    ws = set(wsady_ze_startu(typ, klucz))
    docs: List[Dict[str, Any]] = [_dok(RAPORT, "raport", "Raport identyfikowalności", "pochodzenie, bilans ilości, odbiorcy z adresami",
                                       "/sledzenie/teczka/raport/pdf?" + urlencode({"typ": typ, "klucz": klucz}), TYTUL_RAPORTU)]
    braki: List[Dict[str, Any]] = []

    def brak(nazwa: str, opis: str, **pola: Any) -> None:
        braki.append({"nazwa": nazwa, "opis": opis, **pola})

    # ── Przyjęcie mięsa ──
    dostawy = dostawy_dla(typ, klucz)
    wiersze = [p for d in dostawy for p in przyjecia(d)]
    rec = {r["id"]: r for r in query_all(
        "SELECT id, reception_no, received_date, supplier_name, document_no, hdi_scan FROM receptions WHERE id = ANY(%s)",
        ([p["id"] for p in wiersze],))}
    miesiace: List[str] = []
    for nr, p in zip([d for d in dostawy for _ in przyjecia(d)], wiersze):
        r = rec[p["id"]]
        opis = ", ".join(x for x in [r["supplier_name"], _pl(r["received_date"])] if x)
        if r["hdi_scan"] and find_attached(r["hdi_scan"]):
            docs.append(_dok(MIESO, f"skan-{r['id']}", f"HDI dostawcy, przyjęcie {nr}", opis, f"/receptions/{r['id']}/hdi-skan"))
        else:
            brak(f"Skan HDI dostawcy, przyjęcie {nr}", opis, reception_id=r["id"], reception_no=nr)
        m = (iso(r["received_date"]) or "")[:7]
        if m and m not in miesiace:
            miesiace.append(m)
    for m in miesiace:
        docs.append(_dok(MIESO, f"karta111-{m}", "Karta 1.1.1, rejestr przyjęć surowca", f"{m[5:]}.{m[:4]}",
                         f"/karty-haccp/rejestr-przyjecia/pdf?od={m}-01&dane=1", REJESTR_MIESA))
    if not dostawy:
        brak("Przyjęcie mięsa", "Nie ma przyjęcia, z którego pochodzi ta partia.")
    for s in w["wstecz"]["surowiec"]:
        if s["wsad"] in ws and s["znaleziona"] and not s["supplier_batches"]:
            brak(f"Numer partii dostawcy, partia {s['wsad']}", "Dopisz go w Przyjęciach surowca.")
        if s["wsad"] in ws and not s["znaleziona"]:
            brak(f"Partia mięsa {s['wsad']}", "Numer z wyrobu nie pasuje do żadnego przyjęcia.")

    # ── Przyprawy i opakowania: numery dostaw są tylko na zatwierdzonych kartach ──
    mies_df = sorted({(iso(d["received_date"]) or "")[:7] for k in w["wstecz"]["karty"] for a in k["dostawy"]
                      for d in dostawy_df(a["df_no"])[:1]} - {""})
    for m in mies_df:
        docs.append(_dok(DODATKI, f"karta131-{m}", "Karta 1.3.1, rejestr przyjęć przypraw i opakowań", f"{m[5:]}.{m[:4]}",
                         f"/karty-haccp/rejestr-ddfip/pdf?od={m}-01&dane=1", REJESTR_DODATKOW))

    # ── Rozbiór i produkcja ──
    for nr in dostawy:
        docs.append(_dok(PRODUKCJA, f"dostawa-{nr}", f"Karta identyfikowalności dostawy {nr}", "rozbiór, masowanie, produkcja, odbiorcy",
                         "/sledzenie/teczka/karta-dostawy/pdf?" + urlencode({"przyjecie": nr}), TYTUL_DOSTAWY))
    for k in w["wstecz"]["karty"]:
        opis = f"{k['recipe'] or ''}, {_pl(k['date'])}"
        if not k["card_id"]:
            brak("Karta realizacji produkcji", f"{opis}. Karty nie założono.")
            continue
        gotowa = k["status"] == "zatwierdzona"
        docs.append(_dok(PRODUKCJA, f"pk-{k['card_id']}", f"Karta realizacji produkcji {k['card_no']}", opis if gotowa else f"{opis}, niezatwierdzona",
                         "/sledzenie/teczka/karta-pk/pdf?" + urlencode({"data": k["date"], "receptura": k["recipe_id"]}), TYTUL_KARTY, gotowa))
        if not gotowa:
            brak(f"Zatwierdzona karta {k['card_no']}", f"{opis}. Zatwierdź ją w Kartach produkcji.")

    # ── Wydanie ──
    pominiete = {h["number"] for p in partie_w for h in p["hdi"] if (h["powod"] or "").startswith("zastąpione")}
    wydania, cmr = _wydania([p["batch_no"] for p in partie_w], pominiete)
    docs += wydania
    for k in w["do_przodu"]["klienci"]:
        if k["bez_hdi"]:
            brak(f"HDI dla: {k['name']}", f"Towar wydano na {', '.join(k['dokumenty'])}, bez HDI.")
    if not partie_w and not partie_ze_startu(typ, klucz):
        brak("Wyrób gotowy", "Nie widać, w jaki wyrób poszła ta partia ani komu ją wydano.")
    return {"start": w["start"], "dokumenty": docs, "cmr": cmr, "braki": braki}


def pdf_strony(sciezka: str, tytul: str) -> bytes:
    """PDF strony wydruku. Niekompletna (błąd, „Ładowanie…”) nie ma tytułu — taka nie może trafić do kontroli."""
    from app.config import settings
    from app.services.pdf_render import render_url_to_pdf
    for _ in range(2):
        pdf = render_url_to_pdf(f"{settings.self_base_url}{sciezka}")
        if f"/Title ({tytul})".encode() in pdf:
            return pdf
    raise RuntimeError("Nie udało się przygotować dokumentu — spróbuj ponownie")
