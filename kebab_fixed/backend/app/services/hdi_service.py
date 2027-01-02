"""HDI — generowanie dokumentu wstępnego z zamówienia."""
import json
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.utils.ids import cuid, now_iso
from app.utils.batch_numbers import kebab_batch_no, kebab_batch_wsad
from app.utils.unit_codes import best_before
from app.utils.hdi_lang import lang_from_nip
from app.utils.product_key import Klucz, kandydaci, klucz_wyrobu
from app.utils.zakres import ZAKRES_CALOSC, ZAKRES_FV, ZAKRES_USLUGA, ZAKRESY_HDI, sprawdz_zakres
from app.services.order_stock_service import (
    produced_by_key_from_plan_lines,
    stock_portions_for_order,
)
from app.services.settings_service import get_company
from app.services.document_naming import tuleja_suffix

logger = get_logger(__name__)


def _product_label(product_type_name: str, weight_kg, tuleja: str = "") -> str:
    """Nazwa pozycji z wagą i ewentualnym rozmiarem tulei NA KOŃCU.

    Dopisek za wagą, tak samo jak na WZ („KEBAB UDO KIRMIZI 30KG (80cm)") —
    inaczej ten sam wyrób miałby na dwóch dokumentach dwa różne napisy
    i nie dałoby się ich zestawić.
    """
    base = f"{(product_type_name or '').strip()} {int(round(float(weight_kg or 0)))}KG".strip()
    return base + (tuleja or "")


def hdi_product_base(type_label: str, recipe_name: str, mode: str = "type_recipe") -> str:
    """Nazwa pozycji HDI bez wagi: RODZAJ + RECEPTURA.

    Do 29.08.2026 pozycja brała samą recepturę, więc rodzaje „KEBAB UDO 100%"
    i „KEBAB MIX 95/5" zrobione na tej samej recepturze schodziły na dokument
    jako jedna pozycja „KIRMIZI" — odbiorca nie widział, że dostał dwa różne
    wyroby (zgłoszenie klienta TRUVA). Rodzaj wchodzi do nazwy, a nazwa jest
    kluczem grupowania w `group_hdi_items`, więc pozycje już się nie scalają.

    Rodzaj bierzemy nazwą Z DOKUMENTÓW (`product_types.document_name`) —
    proporcji składu („95/5") klientowi nie pokazujemy.

    Gdy jedna nazwa zawiera się w drugiej, zostaje ta dłuższa: rodzaj
    „KEBAB YAPRAK" z recepturą „YAPRAK" dałby inaczej „KEBAB YAPRAK YAPRAK".

    `mode` z kartoteki odbiorcy (31.08.2026, HDI 20/08 dla POLATA): odbiorcy
    różnią się tym, co chcą widzieć na papierze — POLAT sam rodzaj i wagę
    („nazwa receptury to nasza kuchnia"), TRUVA odwrotnie: rodzaj ORAZ
    recepturę, żeby odróżnić dwa wyroby zrobione z jednej receptury.

    - `type_recipe` (domyślnie) — rodzaj + receptura,
    - `type`        — sam rodzaj,
    - `recipe`      — sama receptura.

    Brakujący człon nie zostawia pozycji bez nazwy — wchodzi ten drugi.
    """
    t = (type_label or "").strip()
    r = (recipe_name or "").strip()
    if mode == "type":
        return t or r
    if mode == "recipe":
        return r or t
    if not t or not r:
        return t or r
    if r.upper() in t.upper():
        return t
    if t.upper() in r.upper():
        return r
    return f"{t} {r}"


def klucz_nazwy(product_type_id: Any, recipe_id: Any) -> str:
    """Klucz własnej nazwy WYROBU (rodzaj + receptura) w mapie nazw odbiorcy."""
    return f"{product_type_id or ''}|{recipe_id or ''}"


def nazwa_u_odbiorcy(w: Dict[str, Any], doc_names: Optional[Dict[str, str]],
                     nazwy: Optional[Dict[str, str]], mode: str = "type_recipe") -> str:
    """Nazwa wyrobu bez wagi tak, jak zna ją TEN odbiorca — jedna reguła dla WZ, HDI i cennika.

    Własna nazwa wyrobu wygrywa ze składaniem: nazwa wpisana przy samej recepturze doklejała się
    do każdego rodzaju („KEBAB UDO KIRMIZI SEBZELI” przy wyrobie bez warzyw, 22.12.2026).
    """
    nazwy = nazwy or {}
    return nazwy.get(klucz_nazwy(w.get("product_type_id"), w.get("recipe_id"))) or hdi_product_base(
        (doc_names or {}).get(w.get("product_type_id") or "") or w.get("product_type_name") or "",
        nazwy.get(w.get("recipe_id") or "") or w.get("recipe_name") or "", mode)


def document_type_names() -> Dict[str, str]:
    """Mapa rodzaj_id → nazwa na dokumentach (puste pole = nazwa rodzaju)."""
    return {
        r["id"]: ((r.get("document_name") or r.get("name") or "").strip())
        for r in query_all("SELECT id, name, document_name FROM product_types")
    }


def _fmt_date(iso) -> str:
    s = (iso or "")[:10]
    if len(s) != 10 or s[4] != "-" or s[7] != "-":
        return ""
    return f"{s[8:10]}.{s[5:7]}.{s[0:4]}"


def format_hdi_number(seq: int, year_month: str) -> str:
    # year_month = "RRMM" (np. "2605"); numer = NN/MM/RR
    yy, mm = year_month[:2], year_month[2:]
    return f"{seq}/{mm}/{yy}"


def _pd_iso(val) -> str:
    """Zamień produced-date (datetime/str/None) → 'RRRR-MM-DD' lub dzisiejszą datę."""
    if val is None:
        return datetime.now().date().isoformat()
    if hasattr(val, "isoformat"):
        return val.isoformat()[:10]
    s = str(val)[:10]
    if len(s) == 10 and s[4] == "-" and s[7] == "-":
        return s
    return datetime.now().date().isoformat()


def units_from_plan_lines(lines: List[Dict[str, Any]], shelf_by_recipe: Dict[str, int],
                          doc_names: Optional[Dict[str, str]] = None,
                          mode: str = "type_recipe",
                          recipe_names: Optional[Dict[str, str]] = None) -> List[Dict[str, Any]]:
    """Zsyntetyzuj sztuki HDI z linii planu produkcji.

    Źródłem prawdy o faktycznej produkcji jest ``production_plan_lines.qty_done``
    (zaraportowane przez pracownika), NIE ``finished_units`` (zasilane dopiero przy
    zamknięciu dnia). Dzięki temu HDI da się wystawić w każdym momencie, ze stanem
    faktycznym tego, co wyprodukowano.

    Numer partii bierzemy z ``batch_allocation`` (mapa partia_wsadu → {pieces}),
    rozbijając sztuki per partia mięsa. Gdy alokacja nie sumuje się do ``qty_done``
    lub jej brak — całość trafia do jednej partii (``seasoned_batch_no``).
    """
    units: List[Dict[str, Any]] = []
    for line in lines:
        qty_done = int(line.get("qty_done") or 0)
        if qty_done <= 0:
            continue
        name = nazwa_u_odbiorcy(line, doc_names, recipe_names, mode)
        # Tuleja niestandardowa wchodzi do NAZWY, a nazwa jest kluczem
        # grupowania — dzięki temu 80 cm dostaje własną pozycję zamiast
        # scalać się z 65 cm w jedną liczbę sztuk.
        tul = tuleja_suffix(line.get("packaging_name"))
        weight = line.get("kg_per_unit") or 0
        shelf = int(shelf_by_recipe.get(line.get("recipe_id"), 0) or 0)
        pd = _pd_iso(line.get("progress_updated_at"))

        ba = line.get("batch_allocation") or {}
        alloc = {bno: int((info or {}).get("pieces") or 0) for bno, info in ba.items()} if isinstance(ba, dict) else {}
        if alloc and sum(alloc.values()) == qty_done:
            buckets = list(alloc.items())
        else:
            sbn = line.get("seasoned_batch_no")
            if not sbn:
                lst = line.get("seasoned_batch_nos") or []
                sbn = lst[0] if lst else ""
            buckets = [(sbn or "", qty_done)]

        for bno, pieces in buckets:
            for _ in range(int(pieces)):
                units.append({
                    "product_type_name": name,
                    "tuleja": tul,
                    "weight_kg": weight,
                    "batch_no": bno,
                    "produced_date": pd,
                    "shelf_life_days": shelf,
                    # Tożsamość wyrobu (receptura+waga+rodzaj+tuleja) — po niej
                    # wariant „do faktury" przycina sztuki do `qty_invoice`.
                    # `group_hdi_items` pól z podkreśleniem nie czyta.
                    "_klucz": klucz_wyrobu(line.get("recipe_id"), weight,
                                           line.get("product_type_id"),
                                           line.get("packaging_id")),
                })
    return units


def units_from_stock_portions(
    portions: List[Dict[str, Any]], shelf_by_recipe: Dict[str, int],
    doc_names: Optional[Dict[str, str]] = None,
    mode: str = "type_recipe",
    recipe_names: Optional[Dict[str, str]] = None,
) -> List[Dict[str, Any]]:
    """Zsyntetyzuj sztuki HDI z porcji magazynowych finished_goods (pokrycie
    zamówienia towarem zrobionym "na magazyn", bez linku w liniach planu).

    ``batch_no`` sztuki to GOŁY wsad (kebab_batch_wsad) — pełną partię
    'ddmmrr wsad' odtwarza group_hdi_items z produced_date, identycznie jak
    dla sztuk z linii planu."""
    units: List[Dict[str, Any]] = []
    for p in portions or []:
        fg = p.get("fg") or {}
        take = int(p.get("take") or 0)
        if take <= 0:
            continue
        name = nazwa_u_odbiorcy(fg, doc_names, recipe_names, mode)
        tul = tuleja_suffix(fg.get("packaging_name"))
        pd = _pd_iso(fg.get("produced_date"))
        bno = kebab_batch_wsad(fg.get("batch_no") or "")
        shelf = int(shelf_by_recipe.get(fg.get("recipe_id"), 0) or 0)
        for _ in range(take):
            units.append({
                "product_type_name": name,
                "tuleja": tul,
                "weight_kg": fg.get("kg_per_unit") or 0,
                "batch_no": bno,
                "produced_date": pd,
                "shelf_life_days": shelf,
                "_klucz": klucz_wyrobu(fg.get("recipe_id"), fg.get("kg_per_unit"),
                                       fg.get("product_type_id"),
                                       fg.get("packaging_id")),
            })
    return units


#: Do części wydawanej na WZ HDI NIE POWSTAJE.
#:
#: Właściciel (2026-09-09): „tylko HDI i na całość i HDI drugie do faktury,
#: do WZ nie". To nie jest niedoróbka do uzupełnienia później — HDI jest
#: dokumentem identyfikacyjnym dla odbiorcy, a część niefakturowana jedzie
#: na tym samym aucie i jest już objęta dokumentem na całość.
KOMUNIKAT_BEZ_HDI_NA_WZ = (
    "Do części wydawanej na WZ nie wystawiamy HDI — wystarczy "
    "HDI na całość (i opcjonalnie drugie do faktury)")


def _sprawdz_zakres(scope: str) -> str:
    return sprawdz_zakres(scope, "HDI", komunikat_wz=KOMUNIKAT_BEZ_HDI_NA_WZ,
                          dozwolone=ZAKRESY_HDI)


def ma_pozycje_uslugowe(linie: List[Dict[str, Any]]) -> bool:
    return any(l.get("usluga") and int(l.get("qty") or 0) > 0 for l in linie or [])


def ma_pozycje_sprzedazy(linie: List[Dict[str, Any]]) -> bool:
    return any(not l.get("usluga") and int(l.get("qty") or 0) > 0 for l in linie or [])


def rozdziel_usluge(units: List[Dict[str, Any]],
                    linie: List[Dict[str, Any]]) -> tuple:
    """Sztuki HDI → (usługa, towar własny) wg pozycji zamówienia.

    Zamówienie z pozycjami usługowymi (VATAN, 13.11.2026) dostaje DWA HDI:
    jedno na nasz towar, drugie na towar usługobiorcy. Wyrób, który w
    zamówieniu występuje WYŁĄCZNIE jako usługa, idzie na HDI „usługa" cały
    (także nadwyżka produkcji — to nadal jego towar). Gdy ten sam wyrób jest
    i usługą, i sprzedażą, usługa dostaje dokładnie tyle sztuk, ile jej
    zamówiono, a reszta zostaje na HDI własnym. Kolejność sztuk zostaje, więc
    oba dokumenty razem dają dokładnie to, co dawało jedno HDI na całość.
    """
    usl: Dict[Klucz, int] = {}
    sprz: Dict[Klucz, int] = {}
    for l in linie or []:
        k = klucz_wyrobu(l.get("recipe_id"), l.get("kg_per_unit"),
                         l.get("product_type_id"), l.get("packaging_id"))
        cel = usl if l.get("usluga") else sprz
        cel[k] = cel.get(k, 0) + int(l.get("qty") or 0)
    if not any(v > 0 for v in usl.values()):
        return [], list(units)
    usluga: List[Dict[str, Any]] = []
    wlasne: List[Dict[str, Any]] = []
    for u in units:
        k = u.get("_klucz") or klucz_wyrobu(None, u.get("weight_kg"))
        cele = kandydaci(usl, k)
        if not cele:
            wlasne.append(u)
        elif not kandydaci(sprz, k):
            usluga.append(u)
        else:
            for c in cele:
                if usl[c] > 0:
                    usl[c] -= 1
                    usluga.append(u)
                    break
            else:
                wlasne.append(u)
    return usluga, wlasne


def _limity_fakturowane(order_id: str) -> Dict[Klucz, int]:
    """Ile sztuk każdego wyrobu idzie na fakturę — z `qty_invoice` pozycji.

    Ten sam podział, z którego liczy się WZ dla klienta (dopełnienie
    `qty - qty_invoice`) i CMR pod fakturę. Jedno źródło, bo papiery muszą
    się zgadzać co do sztuki."""
    linie = query_all(
        "SELECT recipe_id, kg_per_unit, product_type_id, packaging_id, qty, qty_invoice "
        "FROM client_order_lines WHERE order_id=%s", (order_id,))
    from app.services import shipment_documents as shipment
    linie = shipment.lines_for(order_id, linie)
    if not linie:
        raise HTTPException(404, "Zamówienie nie ma pozycji")
    if any(l.get("qty_invoice") is None for l in linie):
        raise HTTPException(400, "Zamówienie nie ma podziału na fakturę i WZ")
    limity: Dict[Klucz, int] = {}
    for l in linie:
        k = klucz_wyrobu(l.get("recipe_id"), l.get("kg_per_unit"),
                         l.get("product_type_id"), l.get("packaging_id"))
        limity[k] = limity.get(k, 0) + int(l.get("qty_invoice") or 0)
    return limity


def _przytnij_do_fakturowanych(units: List[Dict[str, Any]],
                               limity: Dict[Klucz, int]) -> List[Dict[str, Any]]:
    """Zostaw tylko tyle sztuk każdego wyrobu, ile idzie na fakturę.

    Sztuki zostają w kolejności, w jakiej powstały (produkcja z planu, potem
    zapas magazynowy od najstarszego), więc wariant do faktury jest ZAWSZE
    podzbiorem dokumentu na całość — te same partie, mniej sztuk. Dopasowanie
    idzie przez `kandydaci`, tak samo jak pokrycie zamówienia: wyrób bez
    rodzaju albo bez tulei (starsze dane) pasuje do półki opisanej dokładnie.
    """
    zostalo = dict(limity)
    wynik: List[Dict[str, Any]] = []
    for u in units:
        k = u.get("_klucz") or klucz_wyrobu(None, u.get("weight_kg"))
        for cel in kandydaci(zostalo, k):
            if zostalo.get(cel, 0) > 0:
                zostalo[cel] -= 1
                wynik.append(u)
                break
    return wynik


def group_hdi_items(units: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Grupuj sztuki po (produkt, waga) → pozycje HDI z partiami."""
    by_prod: Dict[tuple, Dict[str, Any]] = {}
    for u in units:
        w = round(float(u.get("weight_kg") or 0), 3)
        # Tuleja w KLUCZU: ta sama receptura i waga w 65 cm i 80 cm to dwie
        # różne pozycje na papierze, nie jedna zsumowana.
        key = ((u.get("product_type_name") or "").strip(), w, u.get("tuleja") or "")
        grp = by_prod.setdefault(key, {"name": _product_label(key[0], w, key[2]),
                                       "qty": 0, "kg": 0.0,
                                       "_base": key[0], "_w": w, "_t": key[2], "_b": {}})
        grp["qty"] += 1
        grp["kg"] += w
        pd = u.get("produced_date") or ""
        partia = kebab_batch_no(pd, u.get("batch_no") or "") if pd else (u.get("batch_no") or "")
        bb = best_before(pd, int(u.get("shelf_life_days") or 0)) if pd else ""
        bkey = (partia, bb)
        b = grp["_b"].setdefault(bkey, {"partia": partia, "termin": _fmt_date(bb), "qty": 0})
        b["qty"] += 1
    out: List[Dict[str, Any]] = []
    for grp in by_prod.values():
        batches = list(grp.pop("_b").values())
        # Najliczniejsza partia pierwsza (jak na wzorze HDI).
        batches.sort(key=lambda b: b["qty"], reverse=True)
        grp["batches"] = batches
        grp["kg"] = round(grp["kg"], 3)
        out.append(grp)
    # Kolejność pozycji: wg przepisu (nazwa rosnąco), w obrębie przepisu
    # od najwyższej wagi do najniższej (jak na wzorze HDI klienta).
    # Standardowa tuleja przed niestandardową w obrębie tego samego wyrobu —
    # tak samo jak w kolejności pozycji zamówienia.
    out.sort(key=lambda g: (g["_base"], 1 if g["_t"] else 0, -g["_w"]))
    for grp in out:
        grp.pop("_base", None)
        grp.pop("_w", None)
        grp.pop("_t", None)
    return out


CLIENT_COLS = ("id, name, address, city, nip, language, dest_name, dest_address, "
               "dest_city, dest_for_hdi, hdi_name_mode")


def client_recipe_names(client_id: str) -> Dict[str, str]:
    """Własne nazwy receptur odbiorcy: receptura → nazwa na JEGO dokumentach
    („BEYAZ AFIYET" u POLATA schodzi jako samo „BEYAZ"). Pod kluczem
    `klucz_nazwy` są w tej samej mapie własne nazwy całych wyrobów."""
    if not client_id:
        return {}
    wyroby = {klucz_nazwy(r["product_type_id"], r["recipe_id"]): r["name"] for r in query_all(
        "SELECT product_type_id, recipe_id, name FROM client_product_names WHERE client_id=%s", (client_id,))}
    return wyroby | {
        r["recipe_id"]: (r.get("name") or "").strip()
        for r in query_all(
            "SELECT recipe_id, name FROM client_recipe_names WHERE client_id=%s",
            (client_id,))
        if (r.get("name") or "").strip()
    }


def client_naming(client: Optional[Dict[str, Any]]) -> tuple:
    """(tryb nazwy, mapa własnych nazw receptur) dla odbiorcy z kartoteki."""
    c = client or {}
    return (c.get("hdi_name_mode") or "type_recipe"), client_recipe_names(c.get("id") or "")


def miejsce_rozladunku(client: Dict[str, Any], fallback_name: str = "") -> str:
    """Rozładunek na HDI z kartoteki odbiorcy.

    Ptaszek „stosuj na HDI": wyłączony → rozładunek = adres odbiorcy, nawet gdy miejsce
    przeznaczenia jest wypełnione (np. ISSA: CMR jedzie na Farmex, HDI na adres klienta).
    Brak kolumny (None) = true."""
    dest = "" if client.get("dest_for_hdi") is False else " ".join(
        x for x in [client.get('dest_name', ''), client.get('dest_address', ''), client.get('dest_city', '')] if x).strip()
    adres = f"{client.get('address','')}, {client.get('city','')}".strip(", ")
    return dest or ", ".join(x for x in [client.get("name") or fallback_name, adres] if x)


def _hdi_header(client: Dict[str, Any], fallback_name: str) -> tuple:
    """Nagłówek HDI z kartoteki odbiorcy. Wspólny dla HDI z zamówienia i z WZ."""
    co = get_company()
    lang = client.get("language") or lang_from_nip(client.get("nip") or "")
    company_addr = f"{co.get('address','')}, {co.get('postal_code','')} {co.get('city','')}".strip(", ")
    client_addr = f"{client.get('address','')}, {client.get('city','')}".strip(", ")
    client_name = client.get("name") or fallback_name
    recipient = ", ".join(x for x in [client_name, client_addr, client.get("nip", "")] if x)
    header = {
        "producer_name": co.get("name", ""), "producer_addr": company_addr,
        "producer_nip": co.get("nip", ""), "producer_email": co.get("email", ""),
        "vet_number": co.get("vet_number", ""),
        "market_domestic": bool(co.get("market_domestic", True)),
        "market_eu": bool(co.get("market_eu", True)),
        "recipient": recipient,
        "unload": miejsce_rozladunku(client, fallback_name),
        "load": co.get("load_place") or company_addr,
        "seller": f"{co.get('name', '')}, {company_addr}".strip(", "),
        # Nr rejestracyjny / typ samochodu — uzupełniany przy załadunku (wybór
        # pojazdu); pusty, dopóki sztuki nie zostaną zeskanowane na konkretny wóz.
        "reg_number": "",
    }
    return header, lang


def build_hdi(order_id: str, scope: str = ZAKRES_CALOSC) -> Dict[str, Any]:
    scope = _sprawdz_zakres(scope)
    order = query_one("SELECT * FROM client_orders WHERE id=%s", (order_id,))
    if not order:
        raise HTTPException(404, "Zamówienie nie znalezione")
    # Źródło prawdy = produkcja zaraportowana na planie (qty_done), aby HDI dało
    # się wystawić w każdym momencie ze stanem faktycznym (NIE finished_units,
    # które są zasilane dopiero przy zamknięciu dnia).
    # Plany anulowane wykluczone — qty_done mógł zostać wpisany przed anulowaniem.
    lines = query_all(
        """SELECT pl.qty_done, pl.kg_per_unit, pl.recipe_id, pl.recipe_name,
                  pl.product_type_id, pl.packaging_id,
                  pl.product_type_name, pl.batch_allocation, pl.seasoned_batch_no,
                  pl.seasoned_batch_nos, pl.progress_updated_at, pl.packaging_name
           FROM production_plan_lines pl
           JOIN production_plans pp ON pp.id = pl.plan_id
           WHERE pl.client_order_id=%s AND COALESCE(pl.qty_done,0) > 0
             AND pp.status <> 'cancelled'""",
        (order_id,),
    )
    # Braki względem zamówienia pokryj zapasem magazynowym (produkcja "na
    # magazyn" sprzed zamówienia nie ma linku w liniach planu).
    order_lines = query_all(
        "SELECT recipe_id, kg_per_unit, product_type_id, packaging_id, qty, usluga "
        "FROM client_order_lines WHERE order_id=%s",
        (order_id,))
    portions = stock_portions_for_order(
        order_id, order.get("order_no") or "", order_lines,
        produced_by_key_from_plan_lines(lines))
    from app.services import shipment_documents as shipment
    actual = shipment.current(order_id)
    if actual:
        lines = []
        portions = actual["portions"]
        order_lines = actual["lines"]

    recipe_ids = sorted(
        {l.get("recipe_id") for l in lines if l.get("recipe_id")}
        | {(p.get("fg") or {}).get("recipe_id") for p in portions
           if (p.get("fg") or {}).get("recipe_id")})
    shelf_by_recipe: Dict[str, int] = {}
    if recipe_ids:
        for r in query_all(
            "SELECT id, shelf_life_days FROM recipes WHERE id = ANY(%s)", (recipe_ids,)):
            shelf_by_recipe[r["id"]] = int(r.get("shelf_life_days") or 0)
    # Kartotekę odbiorcy czytamy PRZED pozycjami — ptaszek „Na HDI tylko
    # rodzaj" (POLAT) decyduje o nazwie pozycji, nie tylko o nagłówku.
    # Klient: najpierw po client_id (pewny klucz obcy zamówienia), dopiero potem
    # po nazwie. Bez tego zamówienia, gdzie client_name jest wolnym tekstem
    # niepasującym do słownika, gubiły pełne dane odbiorcy (NIP, adres, język).
    client = None
    if order.get("client_id"):
        client = query_one(f"SELECT {CLIENT_COLS} FROM clients WHERE id=%s", (order.get("client_id"),))
    if not client:
        client = query_one(f"SELECT {CLIENT_COLS} FROM clients WHERE name=%s", (order.get("client_name"),))
    client = client or {}
    mode, recipe_names = client_naming(client)

    doc_names = document_type_names()
    units = units_from_plan_lines(lines, shelf_by_recipe, doc_names, mode, recipe_names)
    units += units_from_stock_portions(portions, shelf_by_recipe, doc_names, mode, recipe_names)
    if not units:
        raise HTTPException(400, "Brak wyprodukowanej produkcji dla tego zamówienia")
    # Pozycje usługowe: HDI „usługa" bierze towar usługobiorcy, a HDI na
    # całość i do faktury — wyłącznie nasz towar. Zamówienie bez usługi:
    # `rozdziel_usluge` oddaje wszystkie sztuki jako własne, czyli bez zmian.
    jest_usluga = ma_pozycje_uslugowe(order_lines)
    if scope == ZAKRES_USLUGA and not jest_usluga:
        raise HTTPException(400, "Zamówienie nie ma pozycji usługowych — HDI usługa nie ma czego opisać")
    units_usluga, units = rozdziel_usluge(units, order_lines)
    if scope == ZAKRES_USLUGA:
        units = units_usluga
        if not units:
            raise HTTPException(400, "Brak wyprodukowanego towaru usługowego dla tego zamówienia")
    elif not units:
        raise HTTPException(
            400, "Zamówienie ma tylko pozycje usługowe — wystaw HDI usługa")
    if scope == ZAKRES_FV:
        units = _przytnij_do_fakturowanych(units, _limity_fakturowane(order_id))
        if not units:
            raise HTTPException(
                400, "Podział nie przewiduje ani jednej sztuki na fakturę")
    items = group_hdi_items(units)
    total_qty = sum(i["qty"] for i in items)
    total_kg = round(sum(i["kg"] for i in items), 3)

    # „Niekompletne" znaczy: wyprodukowano mniej, niż zamówiono. Wariant do
    # faktury jest mniejszy Z ZAŁOŻENIA, więc porównujemy go z tym, co podział
    # przewidział na fakturę, a nie z całym zamówieniem — inaczej KAŻDY taki
    # dokument szedłby z ostrzeżeniem o brakach.
    if scope == ZAKRES_FV:
        ordered_qty = sum(int(ln.get("qty_invoice") or 0) for ln in query_all(
            "SELECT qty_invoice FROM client_order_lines WHERE order_id=%s", (order_id,)))
        if actual:
            ordered_qty = sum(int(ln.get("qty_invoice") or 0) for ln in actual["lines"])
    else:
        # HDI na całość przy zamówieniu z usługą opisuje tylko sprzedaż,
        # HDI „usługa" — tylko usługę; każde porównujemy z SWOJĄ częścią.
        ordered_qty = sum(int(ln.get("ordered_qty", ln.get("qty")) or 0) for ln in order_lines
                          if bool(ln.get("usluga")) == (scope == ZAKRES_USLUGA))
    incomplete = ordered_qty > 0 and total_qty < ordered_qty

    header, lang = _hdi_header(client, order.get("client_name", ""))
    if order.get("rodzaj") == "sztuki":
        # Wyjazd sztuk może jechać w inne miejsce, niż firma ma w kartotece — wybiera je biuro.
        wybrane = query_one("SELECT rozladunek FROM wyjazdy_sztuk WHERE order_id=%s LIMIT 1", (order_id,))
        header["unload"] = (wybrane or {}).get("rozladunek") or header["unload"]
    return {"order_id": order_id, "client_name": order.get("client_name", ""), "language": lang,
            "incomplete": incomplete, "header": header, "items": items, "scope": scope,
            "totals": {"qty": total_qty, "kg": total_kg}}


def build_hdi_from_wz(wz_id: str) -> Dict[str, Any]:
    """HDI dla RĘCZNEGO WZ — sprzedaży wyrobu prosto z magazynu.

    Do 28.08.2026 handlowy dokument identyfikacyjny dało się wystawić WYŁĄCZNIE
    z zamówienia, bo pozycje brał z linii planu produkcji. Sprzedaż z magazynu
    zamówienia nie ma i zostawała bez HDI — a wyrób jedzie do klienta tak samo
    i tak samo musi mieć identyfikację partii.

    Pozycje idą wprost z linii WZ: każda wskazuje wiersz `finished_goods`
    i liczbę sztuk, czyli dokładnie to, czego oczekuje `units_from_stock_portions`.
    Odbiorcę bierzemy z kartoteki po NIP-ie z dokumentu (najpewniejszy klucz),
    potem po nazwie; brak kartoteki nie blokuje wystawienia — nagłówek schodzi
    wtedy do danych wpisanych na WZ.
    """
    wz = query_one("SELECT * FROM wz_documents WHERE id=%s", (wz_id,))
    if not wz:
        raise HTTPException(404, "Dokument WZ nie istnieje")
    if (wz.get("status") or "") == "anulowany":
        raise HTTPException(409, "WZ jest anulowany — nie wystawiamy do niego HDI")
    if (wz.get("source_type") or "") == "order":
        raise HTTPException(
            409, "WZ z zamówienia ma własne HDI — wystaw je z poziomu zamówienia")

    lines = wz.get("lines")
    if isinstance(lines, str):
        lines = json.loads(lines or "[]")

    portions: List[Dict[str, Any]] = []
    for line in lines or []:
        if (line.get("stock_type") or "") != "fg":
            continue          # surowiec i uboczne nie są wyrobem gotowym
        sid, ile = line.get("stock_id"), int(round(float(line.get("qty") or 0)))
        if not sid or ile <= 0:
            continue
        fg = query_one("SELECT * FROM finished_goods WHERE id=%s", (sid,))
        if fg:
            portions.append({"fg": fg, "take": ile})
    if not portions:
        raise HTTPException(400, "Ten WZ nie wydaje wyrobu gotowego — nie ma z czego zrobić HDI")

    recipe_ids = sorted({(p["fg"].get("recipe_id") or "") for p in portions} - {""})
    shelf_by_recipe: Dict[str, int] = {}
    if recipe_ids:
        for r in query_all(
                "SELECT id, shelf_life_days FROM recipes WHERE id = ANY(%s)", (recipe_ids,)):
            shelf_by_recipe[r["id"]] = int(r.get("shelf_life_days") or 0)

    # Kartoteka PRZED pozycjami — ptaszek „Na HDI tylko rodzaj" (POLAT)
    # decyduje o nazwie pozycji, nie tylko o nagłówku.
    nazwa = wz.get("buyer_name") or ""
    client = None
    if (wz.get("buyer_nip") or "").strip():
        client = query_one(f"SELECT {CLIENT_COLS} FROM clients WHERE nip=%s",
                           (wz.get("buyer_nip"),))
    if not client:
        client = query_one(
            f"SELECT {CLIENT_COLS} FROM clients WHERE name=%s OR display_name=%s "
            "ORDER BY (name=%s) DESC LIMIT 1", (nazwa, nazwa, nazwa))
    if not client:
        # Nabywca spoza kartoteki (np. sprzedaż jednorazowa) — nagłówek z WZ.
        client = {"name": nazwa, "address": wz.get("buyer_address") or "",
                  "city": "", "nip": wz.get("buyer_nip") or ""}

    mode, recipe_names = client_naming(client)
    items = group_hdi_items(units_from_stock_portions(
        portions, shelf_by_recipe, document_type_names(), mode, recipe_names))
    total_qty = sum(i["qty"] for i in items)
    total_kg = round(sum(i["kg"] for i in items), 3)

    header, lang = _hdi_header(client, nazwa)
    return {"wz_id": wz_id, "client_name": nazwa, "language": lang,
            "incomplete": False, "header": header, "items": items,
            "totals": {"qty": total_qty, "kg": total_kg}}


def numer_hdi_do_faktury(numer_calosci: str) -> str:
    """Numer HDI do faktury = numer HDI na całość + „/1" (56/09/26 → 56/09/26/1)."""
    return f"{numer_calosci}/1"


def _next_hdi_seq(conn, ym: str) -> int:
    """Kolejny numer HDI w miesiącu (RRMM).

    Numer raz nadany jest SPALONY — papier z nim pojechał już z towarem,
    więc skasowanie dokumentu nie może oddać numeru następnemu transportowi.
    Stan licznika trzyma `sequences` (klucz `hdi_seq:RRMM`); wpisanie tam
    wartości pozwala też ustawić numer startowy, gdy część miesiąca była
    wystawiana poza systemem (biuro, sierpień 2026: kolejny ma być 11).
    """
    key = f"hdi_seq:{ym}"
    cx_execute(
        conn,
        "INSERT INTO sequences (key, value) VALUES (%s, 0) ON CONFLICT (key) DO NOTHING",
        (key,),
    )
    # Blokada na wiersz licznika — dwa wydania naraz nie dostaną tego samego numeru.
    stan = cx_query_one(conn, "SELECT value FROM sequences WHERE key=%s FOR UPDATE", (key,))
    row = cx_query_one(
        conn, "SELECT COALESCE(MAX(seq),0) AS n FROM hdi_documents WHERE year_month=%s", (ym,)
    )
    seq = max(int(row["n"] or 0), int((stan or {}).get("value") or 0)) + 1
    cx_execute(conn, "UPDATE sequences SET value=%s WHERE key=%s", (seq, key))
    return seq


def _zachowaj_numer_auta(nowy: Dict[str, Any], stary: Any) -> Dict[str, Any]:
    """Nagłówek po przeliczeniu, ale z numerem rejestracyjnym STAREGO dokumentu.

    `build_hdi` zawsze oddaje `reg_number: ""` — numer auta zna wyłącznie
    załadunek i wpisuje go po fakcie (`loading_service._ensure_hdi`).
    Odświeżenie nadpisuje CAŁY `header`, więc bez tego ponowne „Wystaw
    komplet" po załadunku kasowało stempel z OBU dokumentów naraz
    (review Task 7, runda 1). Nowa wartość ma pierwszeństwo, gdy jest —
    tu tylko nie gubimy tej, której przeliczenie i tak nie zna.
    """
    naglowek = dict(nowy or {})
    if isinstance(stary, str):
        stary = json.loads(stary or "{}")
    stary = stary or {}
    if not str(naglowek.get("reg_number") or "").strip():
        naglowek["reg_number"] = stary.get("reg_number") or ""
    return naglowek


from app.services import shipment_documents as shipment


@shipment.shipment_operation
def generate_hdi(order_id: str, scope: str = ZAKRES_CALOSC, *,
                 preliminary: bool = False) -> Dict[str, Any]:
    scope = _sprawdz_zakres(scope)
    # Wyjątek dotyczy WYŁĄCZNIE jawnie wybranego HDI wstępnego. WM/WZ/CMR
    # i komplet dokumentów nadal wymagają skanów. Bez migracji: znacznik jest
    # częścią zapisanego nagłówka, więc trafia także na wydruk i PDF.
    if preliminary and scope not in (ZAKRES_CALOSC, ZAKRES_USLUGA, ZAKRES_FV):
        raise HTTPException(400, "HDI wstępne przed załadunkiem wystawiamy na całość")
    actual = shipment.current(order_id)
    # Numer HDI jest STAŁY per zamówienie/wydanie. Jeśli dokument dla tego
    # zamówienia już istnieje, NIE nabijamy kolejnego numeru — zwracamy ten sam.
    # Dopóki status to 'wstepny', odświeżamy jego treść (stan produkcji mógł się
    # zmienić), zachowując numer; po potwierdzeniu zwracamy bez zmian.
    #
    # `COALESCE(scope,'calosc')` — zamówienie z podziałem ma DWA dokumenty
    # o tym samym `order_id`. Bez tego warunku wariant do faktury dostawałby
    # dokument na całość jako „już wystawiony" (a numer HDI jest SPALANY po
    # wydaniu, [[kebab-hdi-numeracja]], więc pomyłki nie da się cicho cofnąć).
    existing = query_one(
        "SELECT id, number, status, incomplete, totals, header FROM hdi_documents "
        "WHERE order_id=%s AND COALESCE(scope,%s)=%s "
        "AND COALESCE(status,'')<>'anulowany' AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1",
        (order_id, ZAKRES_CALOSC, scope, shipment.scope_id()))

    # Pierwszy zakończony kurs przejmuje numer wstępnego HDI, ale NIGDY jego
    # ilości/partie. Przeliczamy je niżej z zapisu skanów. Kolejne kursy mają
    # osobne numery; historycznych HDI bez znacznika nie przepinamy.
    if not preliminary and actual and actual.get("loading_id") and not existing:
        existing = query_one(
            "SELECT id, number, status, incomplete, totals, header FROM hdi_documents "
            "WHERE order_id=%s AND COALESCE(scope,%s)=%s AND loading_id IS NULL "
            "AND status='wstepny' AND header->>'preliminary'='true' "
            "AND NOT EXISTS (SELECT 1 FROM loading_orders WHERE order_id=%s AND loading_id<>%s) "
            "ORDER BY created_at LIMIT 1",
            (order_id, ZAKRES_CALOSC, scope, order_id, actual["loading_id"]))
    old_header = (existing or {}).get("header") or {}
    if isinstance(old_header, str):
        old_header = json.loads(old_header)
    was_preliminary = (old_header.get("preliminary") is True
                       and (existing or {}).get("status") == "wstepny")

    # Zamówienie ZREALIZOWANE (albo anulowane) — dokument jest zamknięty.
    # Towar wyjechał, papier z nim pojechał; ponowne „Generuj" tylko go
    # otwiera do podglądu. Przeliczenie po zamknięciu przepisało HDI YALCINA
    # z 12 920 kg na 5 220 kg (biuro, 27.08.2026).
    zamowienie = query_one("SELECT status FROM client_orders WHERE id=%s", (order_id,))
    if not zamowienie:
        raise HTTPException(404, "Zamówienie nie znalezione")
    if preliminary:
        if (zamowienie.get("status") or "") in ("done", "cancelled"):
            raise HTTPException(409, "Zamówienie jest zamknięte — nie wystawiamy HDI wstępnego")
        if actual or query_one(
                "SELECT loading_id AS id FROM loading_orders WHERE order_id=%s "
                "UNION ALL SELECT id FROM wz_documents WHERE source_type='order' AND source_id=%s "
                "AND COALESCE(status,'')<>'anulowany' AND NOT przed_zaladunkiem LIMIT 1", (order_id, order_id)):
            raise HTTPException(409, "Załadunek lub wydanie już istnieje — wybierz HDI z załadunku")
        if existing and (existing["status"] != "wstepny" or not was_preliminary):
            raise HTTPException(409, "Istniejącego HDI nie można zastąpić dokumentem wstępnym")
    if (zamowienie.get("status") or "") in ("done", "cancelled"):
        # Pełny pierwszy kurs może już zamknąć zamówienie. Tylko jego jawny
        # dokument wstępny wolno wówczas przeliczyć, nigdy wydany wcześniej HDI.
        finalize_preliminary = (zamowienie.get("status") == "done" and was_preliminary
                                and actual and actual.get("loading_id"))
        # Biuro oznaczyło zamówienie jako zrealizowane zaraz po wyjeździe, a papiery kursu
        # wystawia dopiero teraz (25.12.2026): treść i tak idzie z zapisu tego kursu.
        papiery_kursu = (zamowienie.get("status") == "done" and actual and actual.get("loading_id") and query_one(
            "SELECT 1 AS x FROM loading_orders WHERE order_id=%s AND loading_id=%s AND wz_status='do_wystawienia'",
            (order_id, actual["loading_id"])))
        if not existing and not papiery_kursu:
            raise HTTPException(
                400, "Zamówienie jest już zamknięte — nowego HDI nie wystawiamy")
        if existing and not finalize_preliminary:
            return {"id": existing["id"], "number": existing["number"],
                    "status": existing["status"], "frozen": True, "scope": scope,
                    "incomplete": bool(existing.get("incomplete")),
                    "totals": existing.get("totals") or {}}

    if existing and not was_preliminary and (not actual or actual.get("loading_id") or existing["status"] != "wstepny"):
        return {**existing, "scope": scope, "frozen": True}
    if not preliminary:
        shipment.require_current(order_id)
    data = build_hdi(order_id, scope)
    # W trakcie skanowania nadal jest to wersja wstępna. Znacznik znika
    # dopiero po przeliczeniu z zapisanego kursu, nie po pierwszym skanie.
    if preliminary or (was_preliminary and not (actual or {}).get("loading_id")):
        data["header"]["preliminary"] = True
    elif was_preliminary and actual and actual.get("loading_id"):
        course = query_one("SELECT finished_at FROM loadings WHERE id=%s", (actual["loading_id"],))
        if course and course.get("finished_at"):
            # Wystawienie dziś nie oznacza wysyłki dziś — po jutrzejszym
            # załadunku zachowaj datę wystawienia, wpisz osobno datę wysyłki.
            data["header"]["shipment_date"] = _fmt_date(_pd_iso(course["finished_at"]))
    if existing:
        if existing["status"] == "wstepny":
            naglowek = _zachowaj_numer_auta(data["header"], existing.get("header"))
            with transaction() as conn:
                cx_execute(conn,
                    """UPDATE hdi_documents
                       SET client_name=%s, language=%s, incomplete=%s,
                           header=%s::jsonb, items=%s::jsonb, totals=%s::jsonb,
                           scope=%s, loading_id=%s
                       WHERE id=%s""",
                    (data["client_name"], data["language"], data["incomplete"],
                     json.dumps(naglowek), json.dumps(data["items"]),
                     json.dumps(data["totals"]), scope, shipment.scope_id(), existing["id"]))
        logger.info("hdi.reused", extra={"hdi_id": existing["id"], "number": existing["number"]})
        return {"id": existing["id"], "number": existing["number"], "status": existing["status"],
                "scope": scope, "incomplete": data["incomplete"], "totals": data["totals"]}

    today = datetime.now()
    ym = today.strftime("%y%m")  # RRMM
    hid = cuid()
    with transaction() as conn:
        if scope == ZAKRES_FV:
            # HDI do faktury NIE bierze kolejnego numeru z licznika — nosi
            # numer HDI na całość z dopiskiem „/1" (biuro, 29.09.2026:
            # „nie może być kolejnym, tylko 56/09/26/1"). To ten sam transport
            # i ta sama przesyłka, drugi papier jest jej wycinkiem.
            calosc = cx_query_one(conn,
                "SELECT number, seq, year_month FROM hdi_documents WHERE order_id=%s "
                "AND COALESCE(scope,%s)=%s AND COALESCE(status,'')<>'anulowany' "
                "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1",
                (order_id, ZAKRES_CALOSC, ZAKRES_CALOSC, shipment.scope_id()))
            if not calosc:
                raise HTTPException(
                    400, "Najpierw wystaw HDI na całość — HDI do faktury nosi jego numer z /1")
            number = numer_hdi_do_faktury(calosc["number"])
            seq, ym = int(calosc["seq"]), calosc["year_month"]
        else:
            seq = _next_hdi_seq(conn, ym)
            number = format_hdi_number(seq, ym)
        # Powtórny odczyt TUŻ PRZED INSERT-em, tak jak w `generate_cmr`.
        # Odczyt `existing` wyżej poszedł POZA transakcją, a `build_hdi` między
        # nimi robi kilkanaście zapytań — komplet dokumentów kliknięty dwa razy
        # zdąży w tym oknie zatwierdzić swój dokument. Numer HDI raz nadany
        # jest SPALONY ([[kebab-hdi-numeracja]]), więc duplikat to realny
        # problem na realnym papierze, nie kosmetyka.
        #
        # Miejsce jest DOKŁADNIE po `_next_hdi_seq`, nie przed: ta funkcja
        # bierze blokadę `FOR UPDATE` na wierszu licznika, więc drugie żądanie
        # czeka tu na zatwierdzenie pierwszego i naprawdę widzi jego dokument.
        # Ceną jest spalony numer w liczniku (luka w numeracji) dla
        # przegranego wyścigu — nieporównanie tańsza niż dwa papiery HDI na
        # jedno wydanie.
        raced = cx_query_one(conn,
            "SELECT id, number, status FROM hdi_documents WHERE order_id=%s "
            "AND COALESCE(scope,%s)=%s AND COALESCE(status,'')<>'anulowany' "
            "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1",
            (order_id, ZAKRES_CALOSC, scope, shipment.scope_id()))
        if raced:
            logger.info("hdi.raced", extra={"hdi_id": raced["id"], "number": raced["number"],
                                            "zakres": scope})
            return {"id": raced["id"], "number": raced["number"], "status": raced["status"],
                    "scope": scope, "incomplete": data["incomplete"],
                    "totals": data["totals"]}
        cx_execute(conn,
            """INSERT INTO hdi_documents
               (id, number, seq, year_month, order_id, client_name, language, status,
                incomplete, header, items, totals, issue_date, scope, created_at)
               VALUES (%s,%s,%s,%s,%s,%s,%s,'wstepny',%s,%s::jsonb,%s::jsonb,%s::jsonb,%s,%s,%s)""",
            (hid, number, seq, ym, order_id, data["client_name"], data["language"],
             data["incomplete"], json.dumps(data["header"]), json.dumps(data["items"]),
             json.dumps(data["totals"]), today.strftime("%d.%m.%Y"), scope, now_iso()))
        cx_execute(conn, "UPDATE hdi_documents SET loading_id=%s WHERE id=%s", (shipment.scope_id(), hid))
    logger.info("hdi.generated", extra={"hdi_id": hid, "number": number, "zakres": scope})
    return {"id": hid, "number": number, "status": "wstepny", "scope": scope,
            "incomplete": data["incomplete"], "totals": data["totals"]}


def generate_hdi_from_wz(wz_id: str) -> Dict[str, Any]:
    """HDI do ręcznego WZ. Numer STAŁY per dokument WZ — ponowne „Generuj"
    odświeża treść dokumentu wstępnego, tak samo jak przy zamówieniu."""
    data = build_hdi_from_wz(wz_id)
    existing = query_one(
        "SELECT id, number, status FROM hdi_documents WHERE wz_id=%s "
        "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at LIMIT 1", (wz_id,))
    if existing:
        if existing["status"] == "wstepny":
            with transaction() as conn:
                cx_execute(conn,
                    """UPDATE hdi_documents
                       SET client_name=%s, language=%s,
                           header=%s::jsonb, items=%s::jsonb, totals=%s::jsonb
                       WHERE id=%s""",
                    (data["client_name"], data["language"], json.dumps(data["header"]),
                     json.dumps(data["items"]), json.dumps(data["totals"]), existing["id"]))
        logger.info("hdi.wz.reused", extra={"hdi_id": existing["id"], "wz_id": wz_id})
        return {"id": existing["id"], "number": existing["number"],
                "status": existing["status"], "incomplete": False,
                "totals": data["totals"]}

    today = datetime.now()
    ym = today.strftime("%y%m")
    hid = cuid()
    with transaction() as conn:
        seq = _next_hdi_seq(conn, ym)
        number = format_hdi_number(seq, ym)
        cx_execute(conn,
            """INSERT INTO hdi_documents
               (id, number, seq, year_month, wz_id, client_name, language, status,
                incomplete, header, items, totals, issue_date, created_at)
               VALUES (%s,%s,%s,%s,%s,%s,%s,'wstepny',false,%s::jsonb,%s::jsonb,%s::jsonb,%s,%s)""",
            (hid, number, seq, ym, wz_id, data["client_name"], data["language"],
             json.dumps(data["header"]), json.dumps(data["items"]),
             json.dumps(data["totals"]), today.strftime("%d.%m.%Y"), now_iso()))
    logger.info("hdi.wz.generated", extra={"hdi_id": hid, "number": number, "wz_id": wz_id})
    return {"id": hid, "number": number, "status": "wstepny",
            "incomplete": False, "totals": data["totals"]}


def anuluj_hdi(hdi_id: str) -> Dict[str, Any]:
    """Anuluj HDI — dokument zostaje w rejestrze, numer jest SPALONY.

    Do 25.09.2026 HDI nie dało się anulować wcale. Numeru NIE oddajemy do
    puli (inaczej niż przy WZ): HDI to papier, który jedzie z towarem, więc
    mógł już wyjechać — ten sam numer na dwóch transportach to dokładnie
    błąd, przed którym chroni licznik ([[kebab-hdi-numeracja]]).

    Towaru nie ruszamy: HDI niczego nie zdejmuje ze stanu. Wszystkie odczyty
    „istniejącego HDI" (wystawienie, CMR, kurs, ślad partii) pomijają
    anulowane, więc kolejne „HDI" z zamówienia wystawi nowy dokument.
    """
    with transaction() as conn:
        row = cx_query_one(conn, "SELECT id, number, status FROM hdi_documents "
                                 "WHERE id=%s FOR UPDATE", (hdi_id,))
        if not row:
            raise HTTPException(404, "HDI nie znaleziony")
        if (row.get("status") or "") == "anulowany":
            raise HTTPException(409, f"HDI {row['number']} jest już anulowane")
        cx_execute(conn, "UPDATE hdi_documents SET status='anulowany' WHERE id=%s", (hdi_id,))
    logger.info("hdi.cancelled", extra={"hdi_id": hdi_id, "number": row["number"]})
    return {"id": hdi_id, "number": row["number"], "status": "anulowany"}


def get_hdi(hdi_id: str) -> Dict[str, Any]:
    row = query_one("SELECT * FROM hdi_documents WHERE id=%s", (hdi_id,))
    if not row:
        raise HTTPException(404, "HDI nie znaleziony")
    return row


def list_hdi() -> List[Dict[str, Any]]:
    return query_all(
        "SELECT h.id, h.number, h.client_name, h.status, h.incomplete, h.issue_date, h.created_at, "
        "h.order_id, o.order_no, o.rodzaj AS order_rodzaj, h.scope, h.wz_id, h.loading_id "
        "FROM hdi_documents h LEFT JOIN client_orders o ON o.id = h.order_id "
        "ORDER BY h.created_at DESC")
