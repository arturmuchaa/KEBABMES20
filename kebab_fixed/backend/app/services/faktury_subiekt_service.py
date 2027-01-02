"""Faktury wystawiane w Subiekcie GT z papierów kursu (22.12.2026).

PROTRIMA zleca fakturę, mały program na komputerze z Subiektem (`tools/subiekt`)
odbiera zlecenie, wystawia ją przez Sferę i odsyła numer, kwotę i PDF.

Zasada nadrzędna: NIGDY dwie faktury za jedną wysyłkę. Zlecenie wydajemy
programowi dokładnie raz. Gdy nie wiadomo, czy Subiekt zdążył zapisać
(przerwane połączenie, zgaszony komputer), zlecenie staje na
`do_sprawdzenia` i rozstrzyga je człowiek — samo się nie ponawia.

System nigdy nie wysyła faktury do KSeF: robi to biuro w Subiekcie, gdy
u klienta wszystko się zgadza.
"""
import base64
import binascii
import hashlib
import hmac
import json
import os
import secrets
from collections import OrderedDict
import re
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_one, execute, query_all, query_one, transaction
from app.logging_config import get_logger
from app.services import cennik_service, towary_service
from app.services.faktura_jedna_strona import na_jednej
from app.services.adresy import KRAJE_UE
from app.services.nazwy_faktury import dla_pozycji
from app.services.order_split import podziel_ze_stalymi, sprawdz_sztuki
from app.utils.ids import cuid

logger = get_logger(__name__)

#: Po tylu minutach bez odpowiedzi nie wiadomo, czy faktura powstała.
MINUTY_NA_ODPOWIEDZ = 5
#: Program zgłasza się co kilka sekund; dłuższa cisza = niepołączony.
SEKUNDY_POLACZENIA = 60
_MAX_PDF = 10 * 1024 * 1024
_ZAJMUJE = ("czeka", "w_toku", "wystawiona", "do_sprawdzenia")
_POLA = ("id, loading_id, order_id, client_id, client_name, currency, wdt, cel_kg, kg, szt, lines, net_value, status, "
         "invoice_no, invoice_net, invoice_vat, invoice_gross, due_date, error, (pdf IS NOT NULL) AS has_pdf, przed_zaladunkiem, "
         "created_at, created_by, issued_at, brak_towarow, czesc, podzial, "
         "COALESCE(pdf_prosba_at > now() - interval '5 minutes', false) AS pdf_czeka")


# ── Faktura przed załadunkiem ───────────────────────────────────────────
# Kursu jeszcze nie ma, więc zlecenie wisi na zamówieniu pod kluczem zastępczym;
# pierwszy zakończony kurs przejmuje je w tej samej transakcji, w której powstaje.

_PRZED = "przed:"
#: Faktura z kilku dostaw; same dostawy są w `faktury_dostawy`.
ZBIORCZA = "zbiorcza:"


def klucz_przed(order_id: str) -> str:
    return _PRZED + order_id


def przejmij_do_kursu_cx(conn, loading_id: str, order_ids: List[str]) -> None:
    for oid in sorted(order_ids):
        # Ta sama blokada co w `zlec` — faktura nie może powstać „obok” zamykanego kursu.
        cx_query_one(conn, "SELECT id FROM client_orders WHERE id=%s FOR UPDATE", (oid,))
        cx_execute(conn, "UPDATE faktury_subiekt SET loading_id=%s WHERE loading_id=%s", (loading_id, klucz_przed(oid)))


def faktura_przed(order_id: str) -> Optional[str]:
    """Opis faktury wystawionej (albo właśnie wystawianej) przed załadunkiem tego zamówienia."""
    r = query_all("SELECT invoice_no FROM faktury_subiekt WHERE loading_id=%s AND status = ANY(%s) ORDER BY czesc",
                  (klucz_przed(order_id), list(_ZAJMUJE)))
    return f"faktura {', '.join(f['invoice_no'] or 'w trakcie wystawiania' for f in r)}" if r else None


def do_druku(loading_id: str, order_id: str) -> Dict[str, Any]:
    """`faktura` = pierwsza, `faktury` = pozostałe, gdy wysyłka jest na kilku."""
    f = query_all("SELECT id, invoice_no AS number FROM faktury_subiekt WHERE loading_id=%s AND order_id=%s "
                     "AND status='wystawiona' AND pdf IS NOT NULL ORDER BY czesc", (loading_id, order_id))
    return {"faktura": f[0] if f else None, "faktury": f[1:]}


# ── Połączenie z programem przy Subiekcie ──────────────────────────────

def _skrot(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def polacz(operator: str) -> Dict[str, str]:
    """Nowy kod połączenia; poprzedni od razu przestaje działać. Kod widać tylko raz."""
    token = secrets.token_urlsafe(32)
    execute("""INSERT INTO subiekt_polaczenie (id, token_hash, created_by) VALUES (1,%s,%s)
               ON CONFLICT (id) DO UPDATE SET token_hash=EXCLUDED.token_hash, created_by=EXCLUDED.created_by,
                   created_at=now(), last_seen_at=NULL, podmiot=''""", (_skrot(token), operator))
    return {"token": token}


def sprawdz_token(token: Optional[str]) -> None:
    r = query_one("SELECT token_hash FROM subiekt_polaczenie WHERE id=1")
    if not token or not r or not hmac.compare_digest(r["token_hash"], _skrot(token)):
        raise HTTPException(401, "Nieprawidłowy kod połączenia z PROTRIMĄ")


def stan() -> Dict[str, Any]:
    r = query_one("""SELECT podmiot, last_seen_at, COALESCE(last_seen_at > now() - make_interval(secs => %s), false) AS polaczony
                       FROM subiekt_polaczenie WHERE id=1""", (SEKUNDY_POLACZENIA,))
    # Do udanej próby na prawdziwym Subiekcie biuro nie widzi przycisków; włącza je serwer, bez nowej PROTRIMY.
    return {"wlaczone": os.environ.get("FAKTURY_SUBIEKT") == "1", "skonfigurowany": bool(r), "polaczony": bool(r and r["polaczony"]),
            "podmiot": (r or {}).get("podmiot") or "", "ostatnio": (r or {}).get("last_seen_at")}


# ── Propozycja: co i po ile na fakturze ────────────────────────────────

def _termin_klienta(k: Dict[str, Any]) -> int:
    dni = k.get("rozl_termin_fv")
    return 7 if dni is None else int(dni)


def _pozycja_kursu(loading_id: str, order_id: str) -> Dict[str, Any]:
    klient = """o.client_id, o.client_name, o.order_no, c.country, c.nip, c.vat_ue_status, c.invoice_currency, c.rozl_termin_fv
                       FROM client_orders o LEFT JOIN clients c ON c.id=o.client_id"""
    if loading_id == klucz_przed(order_id):
        r = query_one(f"SELECT {klient} WHERE o.id=%s", (order_id,))
        if r:
            r = {**r, "document_snapshot": {"lines": query_all(
                "SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY position, id", (order_id,))}}
    else:
        r = query_one(f"""SELECT lo.pozycje, lo.document_snapshot, lo.wz_status, {klient}
                            JOIN loading_orders lo ON lo.order_id=o.id
                           WHERE lo.loading_id=%s AND o.id=%s""", (loading_id, order_id))
    if not r:
        raise HTTPException(404, "Zamówienie nie należy do tego kursu")
    return r


def _json(v: Any) -> Any:
    return json.loads(v) if isinstance(v, str) else v


def _linie_wysylki(r: Dict[str, Any], order_id: str) -> List[Dict[str, Any]]:
    """Co wyjechało, rozłożone na pozycje zamówienia — jak w dokumentach, ale bez zapisu."""
    from app.services.shipment_documents import _allocate
    snapshot = _json(r["document_snapshot"])
    if snapshot and snapshot.get("lines") is not None:
        return snapshot["lines"]
    porcje = []
    for p in _json(r["pozycje"]) or []:
        szt = int(p.get("szt") or 0)
        fg = p.get("goods") or query_one("SELECT * FROM finished_goods WHERE id=%s", (p.get("stock_id"),))
        if not fg or szt <= 0:
            raise HTTPException(409, "Niepełny zapis załadunku — brak identyfikacji partii")
        porcje.append({"fg": {**fg, "batch_no": p.get("batch_no"), "kg_per_unit": p.get("kg_per_unit")}, "take": szt})
    return _allocate(query_all("SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY id", (order_id,)), porcje)


def linie_do_podzialu(r: Dict[str, Any], order_id: str) -> List[Dict[str, Any]]:
    """Pozycje, które biuro dzieli na fakturę i WZ: sprzedaż z tej wysyłki, w kolejności zamówienia."""
    return sorted((l for l in _linie_wysylki(r, order_id) if not l.get("usluga") and int(l["qty"] or 0) > 0),
                  key=lambda l: (l.get("position") or 0, str(l["id"])))


def widok_linii(r: Dict[str, Any], order_id: str) -> List[Dict[str, Any]]:
    """Te same pozycje dla okna; pusta lista = okno dzieli tylko kilogramy, jak dawniej."""
    try:
        linie = linie_do_podzialu(r, order_id)
    except HTTPException:
        return []
    return [{"id": l["id"], "nazwa": f"{l.get('product_type_name') or ''} {l.get('recipe_name') or ''}".strip() or "Pozycja",
             "rodzaj": f"{l.get('product_type_id') or ''}|{l.get('recipe_id') or ''}", "kg_per_unit": float(l["kg_per_unit"] or 0),
             "qty": int(l["qty"]), "qty_invoice": None if l.get("qty_invoice") is None else int(l["qty_invoice"])} for l in linie]


def _podziel(linie: List[Dict[str, Any]], cel_kg: float, stale: Optional[Dict[str, int]] = None) -> Dict[str, Any]:
    return podziel_ze_stalymi([{"id": l["id"], "qty": int(l["qty"] or 0), "kg_per_unit": float(l["kg_per_unit"] or 0)} for l in linie],
                              cel_kg, stale or {})


def rozklad(loading_id: str, order_id: str, cel_kg: float, stale: Dict[str, int]) -> Dict[str, Any]:
    """Podgląd dla okna: biuro wskazało część pozycji, reszta dobiera się do kilogramów. Nic nie zapisuje."""
    w = _podziel(linie_do_podzialu(_pozycja_kursu(loading_id, order_id), order_id), cel_kg, stale)
    return {"szt": {l["id"]: l["qty_invoice"] for l in w["lines"]}, "kg_fv": w["kg_fv"],
            "kg_wz": round(w["kg_calosc"] - w["kg_fv"], 3), "trafiono": w["trafiono"]}


def _sztuki(linie: List[Dict[str, Any]], cel_kg: float, szt_fv: Optional[Dict[str, int]]) -> Dict[str, int]:
    """Sztuki na fakturę: dokładnie te z okna albo (starsza PROTRIMA) równy podział kilogramów."""
    if szt_fv is None:
        return {l["id"]: int(l["qty_invoice"]) for l in _podziel(linie, cel_kg)["lines"]}
    sprawdz_sztuki(linie, szt_fv)
    return {k: int(v) for k, v in szt_fv.items()}


def _kg_pozycji(linie: List[Dict[str, Any]], szt: Dict[str, int]) -> "OrderedDict[tuple, Decimal]":
    """Kilogramy na fakturę na rodzaj + recepturę — z tych samych sztuk co WZ, HDI i CMR."""
    out: "OrderedDict[tuple, Decimal]" = OrderedDict()
    for l in linie:
        kg = szt[l["id"]] * Decimal(str(l["kg_per_unit"] or 0))
        if kg > 0:
            k = (l.get("product_type_id") or "", l.get("recipe_id") or "")
            out[k] = out.get(k, Decimal(0)) + kg
    return out


def _vat(r: Dict[str, Any]) -> Dict[str, Any]:
    """WDT tylko dla UE z AKTYWNYM VAT UE; nieaktywny = faktura z VAT, spoza UE = ręcznie."""
    kraj = (r.get("country") or "PL").upper()
    if kraj == "PL":
        return {"wdt": False, "powod": ""}
    if kraj not in KRAJE_UE:
        raise HTTPException(409, "Klient spoza Unii — eksport wystaw ręcznie w Subiekcie")
    if r.get("vat_ue_status") == "aktywny":
        return {"wdt": True, "powod": ""}
    if r.get("vat_ue_status") == "nieaktywny":
        return {"wdt": False, "powod": "VAT UE nieaktywny — faktura z VAT, nie WDT"}
    raise HTTPException(409, "VAT UE klienta nie jest sprawdzony — sprawdź go, zanim wystawisz fakturę")


# ── Jedna wysyłka na kilku fakturach (2.01.2027) ───────────────────────
# Klient chce np. 3000 i 3500 kg na dwóch fakturach, a resztę na WZ. Papiery są jedne i niosą oba numery;
# każda faktura to osobne zlecenie z `czesc` 1..n i całym planem w `podzial`.

_MAX_CZESCI = 6


def _plan(linie: List[Dict[str, Any]], szt: Dict[str, int], czesci: Optional[List[float]]) -> List[Dict[str, Any]]:
    """Kilogramy faktur → sztuki każdej z nich. Ostatnia bierze dokładnie to, co zostało, więc nic nie ginie."""
    if not czesci:
        return []
    razem = round(sum(szt[l["id"]] * float(l["kg_per_unit"] or 0) for l in linie), 3)
    if not 2 <= len(czesci) <= _MAX_CZESCI or any(not k > 0 for k in czesci) or abs(sum(czesci) - razem) > 0.01:
        raise HTTPException(400, f"Kilogramy na fakturach muszą dać razem {razem:g} kg (od 2 do {_MAX_CZESCI} faktur)")
    zostalo, plan = dict(szt), []
    for i, cel in enumerate(czesci):
        biore = dict(zostalo) if i == len(czesci) - 1 else {
            l["id"]: int(l["qty_invoice"]) for l in _podziel([{**l, "qty": zostalo[l["id"]]} for l in linie], cel)["lines"]}
        kg = round(sum(biore[l["id"]] * float(l["kg_per_unit"] or 0) for l in linie), 3)
        if kg <= 0:
            raise HTTPException(400, "Z pełnych sztuk nie da się złożyć tylu faktur. Zmień kilogramy")
        zostalo = {k: v - biore[k] for k, v in zostalo.items()}
        plan.append({"kg": kg, "szt": {k: v for k, v in biore.items() if v}})
    return plan


def _czesci(loading_id: str, order_id: str) -> List[Dict[str, Any]]:
    """Ostatnie zlecenie każdej części (jedna faktura = jedna część o numerze 0). Korygowane to już historia."""
    return query_all(f"""SELECT DISTINCT ON (czesc) {_POLA} FROM faktury_subiekt WHERE loading_id=%s AND order_id=%s
                          AND status NOT IN ('anulowana','korygowana') ORDER BY czesc, created_at DESC, id""", (loading_id, order_id))


def _rozpoczety(loading_id: str, order_id: str) -> Optional[Dict[str, Any]]:
    """Plan kilku faktur, z których choć jedna już jest: dalej można tylko dokończyć pozostałe."""
    zajete = {f["czesc"]: f for f in _czesci(loading_id, order_id) if f["status"] in _ZAJMUJE}
    if not zajete or 0 in zajete:
        return None
    return {"plan": _json(next(iter(zajete.values()))["podzial"]), "zajete": zajete}


def _sztuki_planu(linie: List[Dict[str, Any]], plan: List[Dict[str, Any]]) -> Dict[str, int]:
    return {l["id"]: sum(int(c["szt"].get(l["id"]) or 0) for c in plan) for l in linie}


_WAZNOSC = ("do_sprawdzenia", "w_toku", "czeka", "blad", "wystawiona")


def _scal(wiersze: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Kilka faktur jednej wysyłki jako jedna pozycja dla okna i papierów: razem kg i sztuki, wszystkie numery.
    Stan bierze z faktury, przy której jest coś do zrobienia; jej też dotyczy `id`."""
    if not wiersze[0]["podzial"]:
        return {**wiersze[0], "czesci": []}
    plan, po = _json(wiersze[0]["podzial"]), {f["czesc"]: f for f in wiersze}
    brak = {**wiersze[0], "status": "blad", "error": "Jeszcze nie wystawiona", "invoice_no": "", "invoice_gross": None, "has_pdf": False, "brak_towarow": None}
    lista = [po.get(i + 1) or {**brak, "czesc": i + 1} for i in range(len(plan))]
    g = min(lista, key=lambda f: _WAZNOSC.index(f["status"]))
    wystawione = [f for f in lista if f["status"] == "wystawiona"]
    kwoty = [f["invoice_gross"] for f in lista]
    szt: Dict[str, int] = {}
    for c in plan:
        for k, v in c["szt"].items():
            szt[k] = szt.get(k, 0) + int(v)
    kg = round(sum(c["kg"] for c in plan), 3)
    return {**g, "kg": kg, "cel_kg": kg, "szt": szt, "invoice_no": ", ".join(f["invoice_no"] for f in wystawione),
            "invoice_gross": None if any(k is None for k in kwoty) else sum(kwoty),
            "has_pdf": all(f["has_pdf"] for f in lista), "pdf_czeka": any(f["pdf_czeka"] for f in lista),
            "error": f"Faktura {g['czesc']} z {len(plan)}: {g['error']}" if g["error"] else "",
            "czesci": [{"id": f["id"], "kg": c["kg"], "status": f["status"], "invoice_no": f["invoice_no"], "gross": f["invoice_gross"],
                        "has_pdf": f["has_pdf"], "pdf_czeka": f["pdf_czeka"]} for f, c in zip(lista, plan)]}


def _numery_czesci(f: Dict[str, Any], numer: str) -> Optional[List[str]]:
    """Numery z papierów przypisane do kolejnych faktur. Brakującą biuro mogło wystawić samo w Subiekcie."""
    wpisane = [n.strip() for n in str(numer or "").split(",") if n.strip()]
    reszta = [n for n in wpisane if n not in {c["invoice_no"] for c in f["czesci"]}]
    brak = sum(1 for c in f["czesci"] if not c["invoice_no"])
    if len(wpisane) != len(f["czesci"]) or len(set(wpisane)) != len(wpisane) or len(reszta) != brak:
        return None
    return [c["invoice_no"] or reszta.pop(0) for c in f["czesci"]]


def do_salda(loading_id: str, order_id: str, numer: str) -> Optional[List[Dict[str, Any]]]:
    """Osobny numer i kilogramy każdej z kilku faktur; None = zwykła, jedna faktura."""
    f = next((f for f in faktury_kursu(loading_id) if f["order_id"] == order_id and f["czesci"]), None)
    numery = _numery_czesci(f, numer) if f else None
    return [{"invoice_no": n, "kg": c["kg"]} for n, c in zip(numery, f["czesci"])] if numery else None


def propozycja(loading_id: str, order_id: str, cel_kg: float, szt_fv: Optional[Dict[str, int]] = None,
               czesci: Optional[List[float]] = None) -> Dict[str, Any]:
    r = _pozycja_kursu(loading_id, order_id)
    if not r["client_id"]:
        raise HTTPException(409, "Zamówienie nie ma klienta z kartoteki")
    linie = linie_do_podzialu(r, order_id)
    zaczete = _rozpoczety(loading_id, order_id)
    plan = zaczete["plan"] if zaczete else []
    szt = _sztuki_planu(linie, plan) if zaczete else _sztuki(linie, cel_kg, szt_fv)
    plan = plan or _plan(linie, szt, czesci)
    kg = _kg_pozycji(linie, szt)
    if not kg:
        raise HTTPException(409, "Nic nie idzie na fakturę")
    nazwy = {(l.get("product_type_id") or "", l.get("recipe_id") or ""):
             f"{l.get('product_type_name') or ''} {l.get('recipe_name') or ''}".strip() for l in linie}
    inne = [t for t in towary_service.wysylki(order_id, None if loading_id == klucz_przed(order_id) else loading_id, True)
            if t["strona"] == "fv"]
    faktury = []
    for i, c in enumerate(plan):
        # Inne towary (jogurt) idą na pierwszą fakturę.
        w = _wycena(r, _kg_pozycji(linie, {l["id"]: int(c["szt"].get(l["id"]) or 0) for l in linie}), nazwy, [] if i else inne)
        zajeta = (zaczete or {"zajete": {}})["zajete"].get(i + 1)
        faktury.append({"kg": w["kg"], "lines": w["lines"], "numer": (zajeta["invoice_no"] or "w trakcie") if zajeta else ""})
    return {"loading_id": loading_id, "order_id": order_id, "szt": szt, "plan": plan, "faktury": faktury, **_wycena(r, kg, nazwy, inne)}


def _wycena(r: Dict[str, Any], kg: Dict[tuple, Decimal], nazwy: Dict[tuple, str], inne: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Pozycje faktury dla firmy `r`: nazwy z faktury, ceny z jej cennika, VAT i termin."""
    c = cennik_service.cennik(r["client_id"])
    ceny = {(p["product_type_id"], p["recipe_id"]): p for p in c["items"]}
    na_fakturze = dla_pozycji(kg)
    for t, rec in kg:
        if not na_fakturze.get((t, rec)):
            rodzaj = query_one("SELECT name FROM product_types WHERE id=%s", (t,)) or {}
            raise HTTPException(409, f"Nie wiem, jak nazwać na fakturze „{rodzaj.get('name') or 'nieznany rodzaj'}”. "
                                     "Wpisz nazwę w Magazynie, w Kartotece towarów")
    ceny_innych = towary_service.ceny(r["client_id"], c["currency"], inne)
    return {"client_id": r["client_id"], "client_name": r["client_name"],
            "currency": c["currency"], **_vat(r), "termin_dni": _termin_klienta(r), "kg": float(sum(kg.values())),
            "lines": [{"product_type_id": t, "recipe_id": rec, "name": (ceny.get((t, rec)) or {}).get("name") or nazwy[(t, rec)],
                       "invoice_name": na_fakturze[(t, rec)]["nazwa"], "symbol": na_fakturze[(t, rec)]["symbol"],
                       "kg": float(v), "price": (ceny.get((t, rec)) or {}).get("price")} for (t, rec), v in kg.items()]
                     # Inny towar (jogurt): `ilosc` + `jm` zamiast kilogramów, reszta jak kebab.
                     + [{"product_type_id": towary_service.RODZAJ, "recipe_id": t["towar_id"], "name": t["nazwa"],
                         "invoice_name": t["nazwa_faktury"], "symbol": t["symbol"], "kg": 0.0, "ilosc": t["ilosc"],
                         "jm": t["jednostka"], "price": ceny_innych[t["towar_id"]],
                         # Do sprawdzenia marży w oknie; biuro może przełączyć walutę.
                         "zakup": {w: towary_service.zakup_w(t["cena_zakupu"], w) for w in cennik_service.WALUTY}} for t in inne]}


# ── Zlecenie z biura ───────────────────────────────────────────────────

def _oznacz_przerwane() -> None:
    execute("""UPDATE faktury_subiekt SET status='do_sprawdzenia',
                      error='Program przy Subiekcie nie odpowiedział — sprawdź w Subiekcie, czy faktura powstała'
                WHERE status='w_toku' AND claimed_at < now() - make_interval(mins => %s)""", (MINUTY_NA_ODPOWIEDZ,))


def _faktura(faktura_id: str) -> Dict[str, Any]:
    r = query_one(f"SELECT {_POLA} FROM faktury_subiekt WHERE id=%s", (faktura_id,))
    if not r:
        raise HTTPException(404, "Nie ma takiego zlecenia faktury")
    return r


def faktury_kursu(loading_id: str) -> List[Dict[str, Any]]:
    """Ostatnie zlecenie każdego odbiorcy kursu (anulowane pomijamy)."""
    _oznacz_przerwane()
    out = []
    for r in query_all(f"""SELECT DISTINCT ON (order_id) {_POLA} FROM faktury_subiekt
                            WHERE loading_id=%s AND status<>'anulowana' ORDER BY order_id, created_at DESC, id""", (loading_id,)):
        out.append(_scal([f for f in _czesci(loading_id, r["order_id"]) if f["podzial"] == r["podzial"]] or [r]) if r["podzial"] else {**r, "czesci": []})
    return out


def _wysylki(loading_id: str, order_id: str) -> Dict[str, Any]:
    return next(f for f in faktury_kursu(loading_id) if f["order_id"] == order_id)


def sprawdz_platnosc(currency: str, gotowka: bool, termin_dni: Optional[int]) -> None:
    """Waluta, termin i czy program przy Subiekcie działa — zanim cokolwiek zapiszemy."""
    if currency not in cennik_service.WALUTY:
        raise HTTPException(400, f"Nieznana waluta: {currency}")
    if not stan()["polaczony"]:
        raise HTTPException(409, "Program przy Subiekcie nie jest połączony — włącz komputer z Subiektem")
    if termin_dni is not None and not 0 <= termin_dni <= 365:
        raise HTTPException(400, "Termin płatności: od 0 do 365 dni")
    if gotowka and not (query_one("SELECT gotowka FROM subiekt_polaczenie WHERE id=1") or {}).get("gotowka"):
        raise HTTPException(409, "Program przy Subiekcie jest starszy i nie zna gotówki — zaktualizuj PROTRIMĘ na komputerze "
                                 "z Subiektem i połącz go tam przyciskiem „Połącz ten komputer”")


def _ceny_z_okna(lines: Optional[List[Dict[str, Any]]]) -> Dict[tuple, Dict[str, Any]]:
    return {(str(l.get("product_type_id") or ""), str(l.get("recipe_id") or "")): l for l in lines or []}


def z_cenami(wycena: List[Dict[str, Any]], lines: Optional[List[Dict[str, Any]]], zaloz: Optional[Dict[str, int]] = None):
    """Pozycje z cenami z okna i wartość netto, zaokrąglona pozycja po pozycji jak w Subiekcie."""
    if any(l.get("jm") for l in wycena) and not (query_one("SELECT towary FROM subiekt_polaczenie WHERE id=1") or {}).get("towary"):
        raise HTTPException(409, "Program przy Subiekcie jest starszy i nie zna innych towarów — zaktualizuj PROTRIMĘ na komputerze "
                                 "z Subiektem albo przenieś te towary na WZ")
    ceny = _ceny_z_okna(lines)
    pozycje, netto = [], Decimal(0)
    for l in wycena:
        cena = cennik_service._cena((ceny.get((l["product_type_id"], l["recipe_id"])) or {}).get("price"))
        if cena is None:
            raise HTTPException(400, f"Brak ceny: {l['name']}")
        netto += (Decimal(str(l.get("ilosc") or l["kg"])) * cena).quantize(Decimal("0.01"), ROUND_HALF_UP)
        pozycja = {**l, "price": float(cena)}
        pozycja.pop("zakup", None)
        if l.get("jm") and l["recipe_id"] in (zaloz or {}):
            pozycja["zaloz_vat"] = int(zaloz[l["recipe_id"]])
        pozycje.append(pozycja)
    return pozycje, netto


def zapamietaj_ceny(client_id: str, currency: str, pozycje: List[Dict[str, Any]], lines: Optional[List[Dict[str, Any]]], operator: str) -> None:
    """Ceny zaznaczone w oknie „zapisz w cenniku”."""
    ceny = _ceny_z_okna(lines)
    wybrane = [l for l in pozycje if (ceny.get((l["product_type_id"], l["recipe_id"])) or {}).get("zapisz")]
    innych = {l["recipe_id"]: l["price"] for l in wybrane if l.get("jm")}
    kebab = [l for l in wybrane if not l.get("jm")]
    if innych:
        towary_service.zapisz_ceny(client_id, currency, innych, operator)
    if kebab:
        cennik_service.zapisz_cennik(client_id, currency, kebab, operator)


def zlec(loading_id: str, order_id: str, cel_kg: float, currency: str,
         lines: List[Dict[str, Any]], operator: str, gotowka: bool = False, termin_dni: Optional[int] = None,
         szt_fv: Optional[Dict[str, int]] = None, zaloz: Optional[Dict[str, int]] = None,
         czesci: Optional[List[float]] = None) -> Dict[str, Any]:
    """Zleć fakturę, a przy `czesci` (kilogramy) kilka naraz; z rozpoczętych zleca tylko te, których jeszcze nie ma. `zaloz` = towar → VAT, które biuro kazało założyć w Subiekcie. Kilogramy liczy serwer; z okna przychodzą ceny i płatność."""
    _oznacz_przerwane()
    sprawdz_platnosc(currency, gotowka, termin_dni)
    if loading_id != klucz_przed(order_id):
        from app.services.faktury_zbiorcze_service import na_fakturach
        if na_fakturach(loading_id, order_id):
            raise HTTPException(409, "Ta dostawa jest już na fakturze z działu Faktury")
    p = propozycja(loading_id, order_id, cel_kg, szt_fv, czesci)
    pozycje, netto = z_cenami(p["lines"], lines, zaloz)
    # (część, kg, sztuki, pozycje, netto); przy jednej fakturze część ma numer 0
    zlecenia = [(i + 1, f["kg"], p["plan"][i]["szt"], *z_cenami(f["lines"], lines, zaloz)) for i, f in enumerate(p["faktury"]) if not f["numer"]] \
        if p["plan"] else [(0, p["kg"], p["szt"], pozycje, netto)]
    with transaction() as conn:
        # Blokada odbiorcy kursu: dwa kliknięcia albo dwa komputery = jedna faktura.
        przed = loading_id == klucz_przed(order_id)
        if przed:
            cx_query_one(conn, "SELECT id FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
            from app.services.dokumenty_przed_zaladunkiem_service import przeszkoda
            powod, _ = przeszkoda(order_id)
            if powod:
                raise HTTPException(409, powod)
            poz = None
        else:
            poz = cx_query_one(conn, "SELECT wz_status FROM loading_orders WHERE loading_id=%s AND order_id=%s FOR UPDATE",
                               (loading_id, order_id))
            # Faktura sprzed załadunku obejmuje całe zamówienie, także to, co pojedzie następnym autem.
            wczesniej = cx_query_one(conn, "SELECT invoice_no FROM faktury_subiekt WHERE order_id=%s AND loading_id<>%s "
                                           "AND przed_zaladunkiem AND status = ANY(%s)", (order_id, loading_id, list(_ZAJMUJE)))
            if wczesniej:
                raise HTTPException(409, f"To zamówienie ma już fakturę {wczesniej['invoice_no'] or 'w trakcie wystawiania'} "
                                         "wystawioną na całość przed załadunkiem")
        # Kolidują: ta sama część, a przy jednej fakturze (0) cokolwiek; przy kilku także jedna na całość albo inny plan.
        jest = cx_query_one(conn, "SELECT invoice_no FROM faktury_subiekt WHERE loading_id=%s AND order_id=%s AND status = ANY(%s) "
                                  "AND (czesc = ANY(%s) OR %s OR podzial IS DISTINCT FROM %s::jsonb) ORDER BY czesc LIMIT 1",
                            (loading_id, order_id, list(_ZAJMUJE), [z[0] for z in zlecenia], not p["plan"], json.dumps(p["plan"])))
        if jest or not zlecenia:
            jest = jest or {"invoice_no": ", ".join(f["numer"] for f in p["faktury"])}
            raise HTTPException(409, f"Ta wysyłka ma już fakturę {jest['invoice_no'] or 'w trakcie wystawiania'}")
        if (poz or {}).get("wz_status") == "wystawiony":
            # Po zmianie podziału (`zmiana_podzialu_service`) stara faktura jest korygowana, a nowa
            # musi mieć dokładnie te sztuki, które są już na papierach.
            from app.services.zmiana_podzialu_service import czeka_na_fakture
            if not czeka_na_fakture(loading_id, order_id):
                raise HTTPException(409, "Dokumenty tego odbiorcy są już wystawione — fakturę wystaw w Subiekcie")
            na_papierach = {l["id"]: int(l.get("qty_invoice") or 0) for l in linie_do_podzialu(_pozycja_kursu(loading_id, order_id), order_id)}
            if na_papierach != p["szt"]:
                raise HTTPException(409, "Papiery mają inny podział niż ta faktura. Odśwież okno")
        for czesc, kg, szt, linie, wartosc in zlecenia:
            # clock_timestamp: numery w Subiekcie idą w kolejności faktur z okna.
            cx_execute(conn, """INSERT INTO faktury_subiekt (id, loading_id, order_id, client_id, client_name, currency, wdt, cel_kg, kg,
                                    lines, net_value, status, created_by, przed_zaladunkiem, gotowka, termin_dni, szt, czesc, podzial, created_at)
                                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,'czeka',%s,%s,%s,%s,%s::jsonb,%s,%s::jsonb,clock_timestamp())""",
                       (cuid(), loading_id, order_id, p["client_id"], p["client_name"], currency, p["wdt"], kg if czesc else cel_kg, kg,
                        json.dumps(linie), wartosc, operator, przed, gotowka,
                        0 if gotowka else p["termin_dni"] if termin_dni is None else termin_dni,
                        json.dumps(szt), czesc, json.dumps(p["plan"]) if czesc else None))
    zapamietaj_ceny(p["client_id"], currency, pozycje, lines, operator)
    logger.info("faktura_subiekt.zlecona", extra={"loading_id": loading_id, "order_id": order_id, "faktur": len(zlecenia)})
    return _wysylki(loading_id, order_id)


def zaloz_i_wystaw(faktura_id: str, towary: List[Dict[str, Any]], cel_kg: float, szt_fv: Optional[Dict[str, int]],
                   operator: str) -> Dict[str, Any]:
    """Biuro zgodziło się założyć brakujące towary w Subiekcie. Nazwy zostają w kartotece, faktura idzie z tymi
    samymi cenami i płatnością. Zakładamy tylko to, czego Subiekt przed chwilą nie znalazł."""
    r = query_one("SELECT loading_id, order_id, currency, lines, gotowka, termin_dni, status, brak_towarow, podzial "
                  "FROM faktury_subiekt WHERE id=%s", (faktura_id,))
    if not r:
        raise HTTPException(404, "Nie ma takiego zlecenia faktury")
    if r["status"] != "blad" or not r["brak_towarow"]:
        raise HTTPException(409, "W tej fakturze nie brakuje już towarów, odśwież papiery")
    linie = _json(r["lines"])
    brak = {l["recipe_id"]: l["name"] for l in linie if l.get("jm") and l["symbol"] in _json(r["brak_towarow"])}
    podane = {str(t.get("id") or ""): t for t in towary}
    if set(podane) != set(brak):
        raise HTTPException(400, f"Podaj nazwę i VAT dla każdego towaru: {', '.join(brak.values())}")
    zaloz = {tid: towary_service.nazwij_w_subiekcie(tid, t.get("nazwa"), t.get("vat"))["vat"] for tid, t in podane.items()}
    if r["loading_id"].startswith(ZBIORCZA):
        from app.services.faktury_zbiorcze_service import ponow
        return ponow(faktura_id, operator, zaloz)
    plan = _json(r["podzial"]) or []
    if plan:                        # ceny pozycji, których na tej fakturze nie było, są na pozostałych
        linie += [l for f in _czesci(r["loading_id"], r["order_id"]) for l in _json(f["lines"])]
    return zlec(r["loading_id"], r["order_id"], cel_kg, r["currency"], [{**l, "zapisz": False} for l in linie], operator,
                gotowka=r["gotowka"], termin_dni=r["termin_dni"], szt_fv=szt_fv, zaloz=zaloz, czesci=[c["kg"] for c in plan] or None)


def anuluj(faktura_id: str) -> Dict[str, Any]:
    """Wycofaj zlecenie, którego program jeszcze nie wziął albo które się nie udało."""
    # Z kilku faktur jednej wysyłki żadna jeszcze nie zaczęła powstawać → wycofujemy wszystkie, podział wraca do biura.
    r = query_one("""UPDATE faktury_subiekt f SET status='anulowana' FROM faktury_subiekt w
                      WHERE w.id=%s AND w.status IN ('czeka','blad') AND f.status IN ('czeka','blad') AND (f.id=w.id OR (w.czesc > 0
                        AND f.loading_id=w.loading_id AND f.order_id=w.order_id AND NOT EXISTS (SELECT 1 FROM faktury_subiekt x
                            WHERE x.loading_id=w.loading_id AND x.order_id=w.order_id AND x.status IN ('w_toku','wystawiona','do_sprawdzenia'))))
                  RETURNING f.id""", (faktura_id,))
    if not r:
        _faktura(faktura_id)
        raise HTTPException(409, "Tego zlecenia nie można już wycofać")
    return _faktura(faktura_id)


def rozstrzygnij(faktura_id: str, numer: Optional[str], brutto: Any = None) -> Dict[str, Any]:
    """Człowiek sprawdził w Subiekcie: jest (podaje numer i kwotę) albo nie ma (można wystawić ponownie)."""
    _oznacz_przerwane()
    numer = (numer or "").strip()
    if numer:
        kwota = _kwota(brutto, "kwota brutto")
        r = query_one("""UPDATE faktury_subiekt SET status='wystawiona', invoice_no=%s, invoice_gross=%s, error='', issued_at=now()
                          WHERE id=%s AND status='do_sprawdzenia' RETURNING id""", (numer, kwota, faktura_id))
    else:
        r = query_one("UPDATE faktury_subiekt SET status='anulowana' WHERE id=%s AND status='do_sprawdzenia' RETURNING id", (faktura_id,))
    if not r:
        _faktura(faktura_id)
        raise HTTPException(409, "To zlecenie nie wymaga sprawdzenia")
    if numer:
        _po_zmianie_podzialu(faktura_id)
    return _faktura(faktura_id)


def odlacz(faktura_id: str) -> Dict[str, Any]:
    """Biuro usunęło w Subiekcie fakturę wystawioną przed załadunkiem (np. zmieniło się zamówienie) albo z kilku dostaw."""
    if _faktura(faktura_id)["loading_id"].startswith(ZBIORCZA):
        from app.services import faktury_zbiorcze_service
        faktury_zbiorcze_service.odlacz(faktura_id)
        return _faktura(faktura_id)
    r = query_one("UPDATE faktury_subiekt SET status='anulowana' WHERE id=%s AND status='wystawiona' AND loading_id LIKE %s RETURNING id",
                  (faktura_id, _PRZED + "%"))
    if not r:
        _faktura(faktura_id)
        raise HTTPException(409, "Tej faktury nie można odłączyć — auto jest już załadowane albo faktura jeszcze powstaje")
    logger.info("faktura_subiekt.odlaczona", extra={"faktura_id": faktura_id})
    return _faktura(faktura_id)


def pdf(faktura_id: str) -> Dict[str, Any]:
    r = query_one("SELECT invoice_no, pdf, order_id, client_name FROM faktury_subiekt WHERE id=%s", (faktura_id,))
    if not r or r["pdf"] is None:
        raise HTTPException(404, "Nie ma PDF tej faktury — wydrukuj ją z Subiekta")
    return {"numer": r["invoice_no"], "order_id": r["order_id"], "klient": r["client_name"], "pdf": na_jednej(bytes(r["pdf"]))}


# ── Program przy Subiekcie ─────────────────────────────────────────────

def pobierz(podmiot: str = "", gotowka: bool = False, towary: bool = False, pdfy: bool = False, uwagi: bool = False) -> Optional[Dict[str, Any]]:
    """Znak życia programu i — jeśli czeka — jedno zlecenie. Każde wydajemy tylko raz."""
    execute("UPDATE subiekt_polaczenie SET last_seen_at=now(), podmiot=%s, gotowka=%s, towary=%s, pdfy=%s, uwagi=%s WHERE id=1",
            ((podmiot or "")[:120], gotowka, towary, pdfy, uwagi))
    r = query_one("""UPDATE faktury_subiekt SET status='w_toku', claimed_at=now()
                      WHERE id=(SELECT id FROM faktury_subiekt WHERE status='czeka' ORDER BY created_at, id
                                 LIMIT 1 FOR UPDATE SKIP LOCKED)
                  RETURNING id, client_id, currency, wdt, lines, net_value, gotowka, termin_dni, uwagi, data_dostawy""")
    if not r:
        return None
    k = query_one("SELECT name, nip, country, rozl_termin_fv FROM clients WHERE id=%s", (r["client_id"],)) or {}
    return {"id": r["id"], "waluta": r["currency"], "wdt": bool(r["wdt"]), "netto": float(r["net_value"]),
            "uwagi": r["uwagi"], "data_dostawy": r["data_dostawy"].isoformat() if r["data_dostawy"] else None,
            "gotowka": r["gotowka"], "termin_dni": _termin_klienta(k) if r["termin_dni"] is None else r["termin_dni"],
            "klient": {"nazwa": k.get("name") or "", "nip": k.get("nip") or "", "kraj": k.get("country") or "PL"},
            # `kg` = ilość w jednostce `jm`; nazwa pola została ze starszego programu.
            "pozycje": [{"nazwa": l["invoice_name"], "symbol": l["symbol"], "kg": l.get("ilosc") or l["kg"], "jm": l.get("jm") or "kg",
                         "cena": l["price"], "inny": bool(l.get("jm")), "zaloz_vat": l.get("zaloz_vat")} for l in _json(r["lines"])]}


def _kwota(v: Any, co: str) -> Decimal:
    try:
        d = Decimal(str(v).replace(",", ".").replace(" ", ""))
        if not d.is_finite() or d <= 0:
            raise ValueError
    except (ArithmeticError, ValueError):
        raise HTTPException(400, f"Nieprawidłowa {co}")
    return d.quantize(Decimal("0.01"), ROUND_HALF_UP)


def _plik_pdf(b64: str) -> bytes:
    try:
        plik = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(400, "Nieprawidłowy plik PDF")
    if not plik.startswith(b"%PDF") or len(plik) > _MAX_PDF:
        raise HTTPException(400, "Nieprawidłowy plik PDF")
    return plik


_POLE = rb"\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]"
_ZLA_STRONA = "strona ma rozmiar etykiety, a nie A4"
#: Początek uwagi o PDF: po udanym pobraniu znika, inne uwagi (np. skutek magazynowy) zostają.
_BEZ_PDF = "Faktura jest w Subiekcie, ale nie udalo sie zrobic PDF: "


def _na_etykiecie(plik: bytes) -> bool:
    """Subiekt układa stronę według drukarki domyślnej — przy drukarce etykiet tnie fakturę na kawałki.
    Rozmiaru, którego nie da się odczytać, nie oceniamy."""
    m = re.search(rb"/MediaBox\s*" + _POLE, plik)
    if not m:
        r = re.search(rb"/MediaBox\s+(\d+)\s+(\d+)\s+R", plik)
        m = r and re.search(rb"(?<!\d)" + r[1] + rb"\s+" + r[2] + rb"\s+obj\s*" + _POLE, plik)
    if not m:
        return False
    try:
        a, b, c, d = (float(x) for x in m.groups())
    except ValueError:
        return False
    krotszy, dluzszy = sorted((abs(c - a), abs(d - b)))
    return krotszy < 560 or dluzszy < 780


def popros_o_pdf(faktura_id: str) -> Dict[str, Any]:
    """Biuro chce ten sam wydruk jeszcze raz. Faktura w Subiekcie zostaje bez zmian."""
    if not stan()["polaczony"]:
        raise HTTPException(409, "Na komputerze z Subiektem włącz PROTRIMĘ")
    if not query_one("SELECT 1 AS ok FROM subiekt_polaczenie WHERE id=1 AND pdfy"):
        raise HTTPException(409, "Zaktualizuj PROTRIMĘ na komputerze z Subiektem i spróbuj jeszcze raz")
    if not query_one("UPDATE faktury_subiekt SET pdf_prosba_at=now(), pdf_wydano=false "
                     "WHERE id=%s AND status='wystawiona' RETURNING id", (faktura_id,)):
        _faktura(faktura_id)
        raise HTTPException(409, "Ta faktura nie jest jeszcze wystawiona")
    return _faktura(faktura_id)


def pdfy_do_zrobienia() -> List[Dict[str, Any]]:
    """Świeże prośby biura; program dostaje każdą raz."""
    return query_all("""UPDATE faktury_subiekt SET pdf_wydano=true
                         WHERE status='wystawiona' AND NOT pdf_wydano AND pdf_prosba_at > now() - interval '5 minutes'
                     RETURNING id, invoice_no AS numer, currency AS waluta""")


def nowy_pdf(faktura_id: str, numer: str, pdf_b64: Optional[str], uwaga: str) -> Dict[str, Any]:
    """Dobry plik podmienia stary. Zły zostawia stary i mówi biuru dlaczego."""
    f = _faktura(faktura_id)
    plik = _plik_pdf(pdf_b64) if pdf_b64 else None
    powod = ""
    if re.sub(r"\s", "", numer or "") != re.sub(r"\s", "", f["invoice_no"]):
        powod = "Subiekt podał inny numer faktury"
    elif plik is None:
        powod = uwaga or "Subiekt nie zrobił pliku"
    elif _na_etykiecie(plik):
        powod = _ZLA_STRONA
    inne = f["error"].split(_BEZ_PDF)[0]
    execute("UPDATE faktury_subiekt SET pdf=COALESCE(%s, pdf), error=%s, pdf_prosba_at=NULL WHERE id=%s AND status='wystawiona'",
            (None if powod else plik, (inne + (_BEZ_PDF + powod if powod else ""))[:500].strip(), faktura_id))
    logger.info("faktura_subiekt.pdf_ponownie", extra={"faktura_id": faktura_id, "powod": powod})
    return {"ok": True, "podmieniony": not powod}


def wynik(faktura_id: str, dane: Dict[str, Any]) -> Dict[str, Any]:
    """Faktura powstała. Powtórzone zgłoszenie tego samego numeru niczego nie zmienia."""
    numer = str(dane.get("numer") or "").strip()
    if not numer:
        raise HTTPException(400, "Brak numeru faktury")
    brutto = _kwota(dane.get("brutto"), "kwota brutto")
    netto = _kwota(dane.get("netto"), "kwota netto")
    termin = None
    if dane.get("termin"):
        try:
            termin = date.fromisoformat(str(dane["termin"])[:10])
        except ValueError:
            raise HTTPException(400, "Nieprawidłowy termin płatności")
    plik = None
    if dane.get("pdf"):
        plik = _plik_pdf(dane["pdf"])
        if _na_etykiecie(plik):
            plik, dane = None, {**dane, "uwaga": f"{dane.get('uwaga') or ''}{_BEZ_PDF}{_ZLA_STRONA}"}
    r = query_one("""UPDATE faktury_subiekt SET status='wystawiona', invoice_no=%s, invoice_net=%s, invoice_gross=%s,
                            invoice_vat=%s, due_date=%s, pdf=COALESCE(%s, pdf), error=%s, issued_at=COALESCE(issued_at, now())
                      WHERE id=%s AND (status IN ('w_toku','do_sprawdzenia') OR (status='wystawiona' AND invoice_no=%s)) RETURNING id""",
                  (numer, netto, brutto, brutto - netto, termin, plik, str(dane.get("uwaga") or "")[:500], faktura_id, numer))
    if not r:
        _faktura(faktura_id)
        raise HTTPException(409, "To zlecenie jest już zamknięte")
    logger.info("faktura_subiekt.wystawiona", extra={"faktura_id": faktura_id, "numer": numer})
    _po_zmianie_podzialu(faktura_id)
    return {"ok": True}


def _po_zmianie_podzialu(faktura_id: str) -> None:
    """Numer nowej faktury na CMR i do rozrachunków. Nigdy nie odrzuca wyniku z Subiekta."""
    from app.services import faktury_zbiorcze_service, zmiana_podzialu_service
    f = query_one("SELECT loading_id, order_id FROM faktury_subiekt WHERE id=%s", (faktura_id,))
    try:
        if f["loading_id"].startswith(ZBIORCZA):
            faktury_zbiorcze_service.do_rozrachunkow(faktura_id)
            return
        zmiana_podzialu_service.po_nowej_fakturze(f["loading_id"], f["order_id"])
    except Exception:
        logger.exception("faktura_subiekt.po_zmianie_podzialu", extra={"faktura_id": faktura_id})


def blad(faktura_id: str, komunikat: str, mogla_powstac: bool, brak_towarow: Optional[List[str]] = None) -> Dict[str, Any]:
    brak = json.dumps(brak_towarow) if brak_towarow and not mogla_powstac else None
    r = query_one("UPDATE faktury_subiekt SET status=%s, error=%s, brak_towarow=%s::jsonb WHERE id=%s AND status='w_toku' RETURNING id",
                  ("do_sprawdzenia" if mogla_powstac else "blad", (komunikat or "Nieznany błąd Subiekta")[:500], brak, faktura_id))
    if not r:
        _faktura(faktura_id)
        raise HTTPException(409, "To zlecenie jest już zamknięte")
    logger.warning("faktura_subiekt.blad", extra={"faktura_id": faktura_id, "mogla_powstac": mogla_powstac})
    return {"ok": True}


# ── Papiery kursu i rozrachunki ────────────────────────────────────────

def sprawdz_decyzje(loading_id: str, decyzje: List[Dict[str, Any]]) -> None:
    """Papiery nie mogą rozjechać się z wystawioną fakturą: ten sam numer i te same kilogramy."""
    po = {f["order_id"]: f for f in faktury_kursu(loading_id)}
    for d in decyzje or []:
        f = po.get(str(d.get("order_id") or ""))
        wystawiona_czesc = bool(f) and any(c["invoice_no"] for c in f["czesci"])
        if not f or (f["status"] == "blad" and not wystawiona_czesc):
            continue
        kto = f["client_name"] or "odbiorca"
        if f["status"] == "blad":
            # Jedna z kilku faktur już jest, drugiej Subiekt odmówił: albo ponowić, albo wpisać numer wystawionej ręcznie.
            if not _numery_czesci(f, d.get("invoice_no")):
                raise HTTPException(409, f"{kto}: {f['error']}. Wystaw ją ponownie albo wpisz wszystkie numery po przecinku ({len(f['czesci'])})")
            f = {**f, "status": "wystawiona", "invoice_no": str(d.get("invoice_no") or "").strip()}
        if f["status"] != "wystawiona":
            raise HTTPException(409, f"{kto}: faktura jest w trakcie wystawiania w Subiekcie — poczekaj na numer")
        cel = float(f["cel_kg"])
        if f["przed_zaladunkiem"] and loading_id != klucz_przed(f["order_id"]):
            # Faktura powstała z zamówienia. Gdy na auto weszło mniej, papiery opisują to, co wyjechało,
            # a fakturę koryguje biuro w Subiekcie (okno o tym mówi).
            linie = linie_do_podzialu(_pozycja_kursu(loading_id, f["order_id"]), f["order_id"])
            cel = min(cel, round(sum(int(l["qty"]) * float(l["kg_per_unit"] or 0) for l in linie), 3))
        if f["szt"] is not None:
            linie = linie_do_podzialu(_pozycja_kursu(loading_id, f["order_id"]), f["order_id"])
            na_fv = {l["id"]: min(int(l["qty"]), int(f["szt"].get(l["id"]) or 0)) for l in linie}
            if d.get("szt_fv") is None:
                d["szt_fv"] = na_fv             # starsza PROTRIMA zna tylko kilogramy — sztuki bierzemy z faktury
            elif {k: int(v) for k, v in d["szt_fv"].items()} != na_fv:
                raise HTTPException(409, f"{kto}: na fakturze {f['invoice_no']} są inne pozycje — papiery muszą mieć te same sztuki")
            else:
                cel = float(d.get("cel_kg") or 0)
        if min(abs(float(d.get("cel_kg") or 0) - x) for x in (cel, float(f["kg"]))) > 1e-3 or str(d.get("invoice_no") or "").strip() != f["invoice_no"]:
            raise HTTPException(409, f"{kto}: faktura {f['invoice_no']} jest na {float(f['kg']):g} kg — papiery muszą mieć ten sam numer i te same kilogramy")


def dopisz_kwoty(loading_id: str) -> None:
    """Kwoty faktur z Subiekta do rozrachunków (pierwsze wpisanie kwoty FV z kursu). Nigdy nie blokuje papierów."""
    from app.services.rozliczenia_service import edytuj_dokument
    for f in query_all("SELECT client_id, currency, invoice_no, invoice_gross, due_date FROM faktury_subiekt "
                       "WHERE loading_id=%s AND status='wystawiona' AND invoice_gross IS NOT NULL", (loading_id,)):
        try:
            d = query_one("SELECT id, waluta, data_dok FROM rozl_dokumenty WHERE client_id=%s AND numer=%s AND zrodlo='kurs' "
                          "AND kwota IS NULL AND usuniety_at IS NULL", (f["client_id"], f["invoice_no"]))
            if not d:
                continue
            if d["waluta"] != f["currency"]:
                # Kwota w złej walucie zafałszowałaby saldo — zostaje „czeka na kwotę".
                logger.warning("faktura_subiekt.inna_waluta_salda", extra={"numer": f["invoice_no"]})
                continue
            zmiany: Dict[str, Any] = {"kwota": f["invoice_gross"]}
            if f["due_date"]:
                # Gotówka wczoraj, papiery dziś: termin sprzed dokumentu odrzuciłby całą kwotę (30.12.2026).
                zmiany["termin"] = max(f["due_date"], d["data_dok"]).isoformat()
            edytuj_dokument(d["id"], zmiany, "Subiekt")
        except Exception:
            logger.exception("faktura_subiekt.kwota_do_salda", extra={"numer": f["invoice_no"]})


# ── Kwoty faktur wystawionych w Subiekcie ręcznie ──────────────────────

_NUMER_FS = re.compile(r"^(?:FV|FS|FA)?\s*(\d{1,6})\s*/\s*(\d{1,2})\s*/\s*(\d{4})$", re.I)


def numery_w_subiekcie(numer: str) -> List[str]:
    """„FV 7/01/2027” z PROTRIMY to w Subiekcie „FS 7/01/2027” albo „FS 7/1/2027”. Inny zapis — nie zgadujemy."""
    m = _NUMER_FS.match((numer or "").strip())
    if not m:
        return []
    nr, mc, rok = int(m[1]), int(m[2]), m[3]
    if not 1 <= mc <= 12:
        return []
    return list(dict.fromkeys([f"FS {nr}/{mc:02d}/{rok}", f"FS {nr}/{mc}/{rok}"]))


def kwoty_do_sprawdzenia(limit: int = 5) -> List[Dict[str, Any]]:
    """Faktury z papierów kursu bez kwoty — po kilka naraz. Bez odpowiedzi pytamy znów po 10 min,
    z odpowiedzią „nie ma / nie pasuje” po 6 godzinach (faktura mogła powstać później)."""
    wynik = []
    for r in query_all("""SELECT d.id, d.numer FROM rozl_dokumenty d LEFT JOIN rozl_subiekt_kwoty s ON s.dokument_id=d.id
                           WHERE d.zrodlo='kurs' AND d.ksiega='fv' AND d.kwota IS NULL AND d.usuniety_at IS NULL
                             AND d.client_id IS NOT NULL AND d.stan_zrodla <> 'anulowany'
                             AND (s.dokument_id IS NULL OR s.pytano_at < now() - CASE WHEN s.odpowiedz
                                  THEN interval '6 hours' ELSE interval '10 minutes' END)
                           ORDER BY s.pytano_at NULLS FIRST, d.data_dok DESC, d.id LIMIT %s""", (limit,)):
        numery = numery_w_subiekcie(r["numer"])
        _pytano(r["id"], not numery, "" if numery else "numer faktury zapisany inaczej niż w Subiekcie")
        if numery:
            wynik.append({"id": r["id"], "numery": numery})
    return wynik


def _pytano(dokument_id: str, odpowiedz: bool, powod: str) -> None:
    execute("""INSERT INTO rozl_subiekt_kwoty (dokument_id, odpowiedz, powod) VALUES (%s,%s,%s)
               ON CONFLICT (dokument_id) DO UPDATE SET pytano_at=now(), odpowiedz=EXCLUDED.odpowiedz,
                   powod=CASE WHEN EXCLUDED.odpowiedz THEN EXCLUDED.powod ELSE rozl_subiekt_kwoty.powod END""",
            (dokument_id, odpowiedz, powod))


def _nip_cyfry(nip: Any) -> str:
    return re.sub(r"[^A-Z0-9]", "", re.sub(r"^\s*[A-Za-z]{2}", "", str(nip or "")).upper())


def kwota_z_subiekta(dokument_id: str, dane: Dict[str, Any]) -> Dict[str, Any]:
    """Odpowiedź programu przy Subiekcie. Kwota wchodzi do salda tylko, gdy zgadza się klient (NIP) i waluta."""
    from app.services.rozliczenia_service import edytuj_dokument
    d = query_one("""SELECT d.id, d.numer, d.waluta, d.kwota, d.data_dok, d.usuniety_at, c.nip FROM rozl_dokumenty d
                       JOIN clients c ON c.id=d.client_id WHERE d.id=%s AND d.zrodlo='kurs' AND d.ksiega='fv'""", (dokument_id,))
    if not d or d["usuniety_at"] is not None or d["kwota"] is not None:
        return {"ok": True, "wpisana": False}        # biuro zdążyło wpisać samo — nic nie nadpisujemy
    powod = ""
    if not dane.get("jest"):
        powod = "nie ma jej jeszcze w Subiekcie"
    elif not _nip_cyfry(d["nip"]) or _nip_cyfry(dane.get("nip")) != _nip_cyfry(d["nip"]):
        powod = "w Subiekcie ten numer jest na innego klienta"
    elif str(dane.get("waluta") or "").strip().upper() != d["waluta"]:
        powod = f"w Subiekcie jest w innej walucie ({str(dane.get('waluta') or '?')[:5]})"
    if not powod:
        try:
            zmiany: Dict[str, Any] = {"kwota": _kwota(dane.get("brutto"), "kwota brutto")}
            termin = str(dane.get("termin") or "")[:10]
            if termin and date.fromisoformat(termin) >= d["data_dok"]:
                zmiany["termin"] = termin
            edytuj_dokument(d["id"], zmiany, "Subiekt")
            logger.info("faktura_subiekt.kwota_dociagnieta", extra={"numer": d["numer"]})
        except (HTTPException, ValueError):
            logger.exception("faktura_subiekt.kwota_odrzucona", extra={"numer": d["numer"]})
            powod = "kwoty z Subiekta nie udało się wpisać"
    _pytano(d["id"], True, powod)
    return {"ok": True, "wpisana": not powod}


def prosba_o_kwoty() -> bool:
    """Świeża prośba biura — oddawana programowi tylko raz (nie otwieramy Subiekta w kółko)."""
    return query_one("UPDATE subiekt_polaczenie SET kwoty_prosba_at=NULL WHERE id=1 "
                     "AND kwoty_prosba_at > now() - interval '5 minutes' RETURNING id") is not None


def sprawdz_kwoty_teraz() -> Dict[str, Any]:
    """Przycisk „Pobierz z Subiekta”: zapomnij, kiedy pytaliśmy — program weźmie wszystkie przy najbliższych obiegach."""
    execute("UPDATE rozl_subiekt_kwoty SET pytano_at='epoch'")
    execute("UPDATE subiekt_polaczenie SET kwoty_prosba_at=now() WHERE id=1")
    r = query_one("""SELECT count(*) AS ile FROM rozl_dokumenty WHERE zrodlo='kurs' AND ksiega='fv' AND kwota IS NULL
                      AND usuniety_at IS NULL AND stan_zrodla <> 'anulowany' AND client_id IS NOT NULL""")
    return {"ile": int(r["ile"]), "polaczony": stan()["polaczony"]}
