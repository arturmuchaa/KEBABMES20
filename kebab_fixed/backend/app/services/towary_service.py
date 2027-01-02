"""Inne towary — to, co jedzie z kebabem, a nie jest z naszej produkcji (jogurt, tortilla).

Właściciel 24.12.2026: dopisać przy zamówieniu i mieć od razu na fakturze albo WZ;
prosty magazyn, przyjęcia POZA HACCP. Dlatego osobne tabele: `client_order_lines`
czyta produkcja, masowanie, palety i HDI — jogurt nie może tam trafić.

Towar jedzie w całości pierwszym autem, które zabiera zamówienie: kurs wpisuje się
w `loading_id` i wtedy schodzi stan. Każdy dokument bierze tylko towar swojego auta,
więc drugi kurs tego samego zamówienia nie policzy go drugi raz.
"""
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.utils.ids import cuid

logger = get_logger(__name__)

JEDNOSTKI = ("szt", "kg", "opak.")
STRONY = ("auto", "fv", "wz")
#: Tyle mieści Subiekt GT w symbolu i nazwie towaru.
_MAX_SYMBOL, _MAX_NAZWA = 20, 50
#: Znacznik pozycji faktury, która jest innym towarem (w miejscu rodzaju kebabu).
RODZAJ = "towar"
#: Stawki, z którymi zakładamy towar w Subiekcie.
STAWKI_VAT = (5, 8, 23)


def _liczba(v: Any, pole: str, miejsc: int, *, zero: bool = False) -> Decimal:
    try:
        x = Decimal(str(v).strip().replace(" ", "").replace(",", "."))
    except InvalidOperation:
        raise HTTPException(400, f"Nieprawidłowa wartość: {pole}")
    if not x.is_finite() or x < 0 or (x == 0 and not zero) or x > 1_000_000:
        raise HTTPException(400, f"{pole}: podaj liczbę większą od zera")
    if x != x.quantize(Decimal(1).scaleb(-miejsc)):
        raise HTTPException(400, f"{pole}: najwyżej {miejsc} miejsca po przecinku")
    return x


def _ilosc(v: Any, jednostka: str, *, zero: bool = False) -> Decimal:
    x = _liczba(v, "Ilość", 3, zero=zero)
    if jednostka != "kg" and x != x.to_integral_value():
        raise HTTPException(400, "Sztuki i opakowania podaj w pełnych liczbach")
    return x


def _opcjonalna(v: Any, pole: str, miejsc: int) -> Optional[Decimal]:
    return None if v is None or str(v).strip() == "" else _liczba(v, pole, miejsc)


def liczba(x: Any) -> Any:
    """Pełne sztuki bez „.0” — tak idą na dokumenty."""
    f = float(x)
    return int(f) if f == int(f) else f


# ── Kartoteka i stan ───────────────────────────────────────────────────

_SQL_LISTA = """
    SELECT t.id, t.nazwa, t.jednostka, t.kg_szt::float, t.cena_pln::float, t.cena_eur::float, t.symbol, t.nazwa_faktury,
           t.aktywny, t.cena_zakupu::float, t.vat, t.wlasciciel,
           (SELECT COALESCE(g.name, NULLIF(k.display_name,''), k.name) FROM clients k LEFT JOIN client_groups g ON g.id=k.group_id
             WHERE COALESCE(NULLIF(k.group_id,''), k.id)=t.wlasciciel ORDER BY k.id LIMIT 1) AS wlasciciel_nazwa, COALESCE(r.stan, 0)::float AS stan, COALESCE(r.liczony, false) AS liczony,
           COALESCE(z.zamowione, 0)::float AS zamowione
      FROM towary t
      LEFT JOIN (SELECT towar_id, sum(ilosc) AS stan, bool_or(rodzaj <> 'wydanie') AS liczony
                   FROM towary_ruchy GROUP BY 1) r ON r.towar_id = t.id
      LEFT JOIN (SELECT p.towar_id, sum(p.ilosc) AS zamowione FROM zamowienie_towary p
                   JOIN client_orders o ON o.id = p.order_id
                  WHERE p.loading_id IS NULL AND o.status NOT IN ('done','cancelled') GROUP BY 1) z ON z.towar_id = t.id"""


def lista() -> List[Dict[str, Any]]:
    """`liczony` = towar miał przyjęcie albo spis; bez tego stan nic nie mówi."""
    return query_all(_SQL_LISTA + " ORDER BY t.aktywny DESC, lower(t.nazwa)")


def jeden(towar_id: str) -> Dict[str, Any]:
    t = query_one(_SQL_LISTA + " WHERE t.id=%s", (towar_id,))
    if not t:
        raise HTTPException(404, "Nie ma takiego towaru")
    return t


def stawka_vat(v: Any) -> Optional[int]:
    if v is None or str(v).strip() == "":
        return None
    if str(v) not in {str(s) for s in STAWKI_VAT}:
        raise HTTPException(400, f"Stawka VAT: wybierz {', '.join(str(s) for s in STAWKI_VAT)} %")
    return int(v)


def nazwij_w_subiekcie(towar_id: str, nazwa: str, vat: Any) -> Dict[str, Any]:
    """Biuro zakłada towar w Subiekcie: wpisana nazwa i stawka zostają przy towarze na stałe."""
    t = jeden(towar_id)
    if stawka_vat(vat) is None:
        raise HTTPException(400, f"{t['nazwa']}: wybierz stawkę VAT")
    if not str(nazwa or "").strip():
        raise HTTPException(400, f"{t['nazwa']}: wpisz nazwę do Subiekta")
    return zapisz({**t, "nazwa_faktury": nazwa, "vat": vat}, towar_id)


def zapisz(dane: Dict[str, Any], towar_id: Optional[str] = None) -> Dict[str, Any]:
    nazwa = " ".join(str(dane.get("nazwa") or "").split())
    if not nazwa or len(nazwa) > _MAX_NAZWA:
        raise HTTPException(400, f"Podaj nazwę towaru (najwyżej {_MAX_NAZWA} znaków)")
    jednostka = str(dane.get("jednostka") or "")
    if jednostka not in JEDNOSTKI:
        raise HTTPException(400, f"Jednostka musi być jedną z: {', '.join(JEDNOSTKI)}")
    symbol = " ".join(str(dane.get("symbol") or "").split()) or nazwa.upper()[:_MAX_SYMBOL].strip()
    na_fakturze = " ".join(str(dane.get("nazwa_faktury") or "").split()) or nazwa
    if len(symbol) > _MAX_SYMBOL:
        raise HTTPException(400, f"Symbol w Subiekcie: najwyżej {_MAX_SYMBOL} znaków")
    if len(na_fakturze) > _MAX_NAZWA:
        raise HTTPException(400, f"Nazwa w Subiekcie: najwyżej {_MAX_NAZWA} znaków")
    pola = (nazwa, jednostka, None if jednostka == "kg" else _opcjonalna(dane.get("kg_szt"), "Waga", 3),
            _opcjonalna(dane.get("cena_pln"), "Cena w złotych", 4), _opcjonalna(dane.get("cena_eur"), "Cena w euro", 4),
            symbol, na_fakturze, dane.get("aktywny") is not False, _opcjonalna(dane.get("cena_zakupu"), "Cena zakupu", 4),
            stawka_vat(dane.get("vat")))
    with transaction() as conn:
        cx_execute(conn, "SELECT pg_advisory_xact_lock(202612240001)")
        # Towar klienta (31.12.2026): przechowujemy go i wydajemy, nie sprzedajemy — więc bez cen.
        # `None` = starszy program nie zna tego pola, zostaje jak było.
        wlasciciel = dane.get("wlasciciel")
        if wlasciciel is None and towar_id:
            wlasciciel = (cx_query_one(conn, "SELECT wlasciciel FROM towary WHERE id=%s", (towar_id,)) or {}).get("wlasciciel")
        elif wlasciciel:
            k = cx_query_one(conn, "SELECT COALESCE(NULLIF(group_id,''), id) AS pula FROM clients WHERE id=%s OR group_id=%s ORDER BY id LIMIT 1", (wlasciciel, wlasciciel))
            if not k:
                raise HTTPException(400, "Wybierz właściciela towaru z kartoteki klientów")
            wlasciciel = k["pula"]
        wlasciciel = wlasciciel or None
        if wlasciciel:
            pola = (*pola[:3], None, None, *pola[5:8], None, pola[9])
        if towar_id and cx_query_one(conn, "SELECT 1 AS x FROM towary t WHERE id=%s AND wlasciciel IS DISTINCT FROM %s AND EXISTS "
                                           "(SELECT 1 FROM zamowienie_towary p WHERE p.towar_id=t.id)", (towar_id, wlasciciel)):
            raise HTTPException(409, "Ten towar już wyjeżdżał, więc właściciela nie można zmienić. Dodaj nowy towar.")
        for kolumna, wartosc, co in (("nazwa", nazwa, "nazwie"), ("symbol", symbol, "symbolu w Subiekcie")):
            jest = cx_query_one(conn, f"SELECT nazwa FROM towary WHERE lower({kolumna})=lower(%s) AND id<>%s",
                                (wartosc, towar_id or ""))
            if jest:
                raise HTTPException(409, f"Towar o takiej {co} już jest: {jest['nazwa']}" if kolumna == "nazwa"
                                    else f"Towar o takim {co} już jest: {jest['nazwa']}")
        if towar_id:
            stary = cx_query_one(conn, "SELECT jednostka FROM towary WHERE id=%s FOR UPDATE", (towar_id,))
            if not stary:
                raise HTTPException(404, "Nie ma takiego towaru")
            # Zmiana sztuk na kilogramy przepisałaby stan i zamówienia na inną miarę.
            if stary["jednostka"] != jednostka and cx_query_one(
                    conn, "SELECT 1 AS x FROM towary_ruchy WHERE towar_id=%s UNION ALL "
                          "SELECT 1 FROM zamowienie_towary WHERE towar_id=%s LIMIT 1", (towar_id, towar_id)):
                raise HTTPException(409, "Ten towar był już używany, więc jednostki nie można zmienić. Dodaj nowy towar.")
            cx_execute(conn, "UPDATE towary SET nazwa=%s, jednostka=%s, kg_szt=%s, cena_pln=%s, cena_eur=%s, symbol=%s, "
                             "nazwa_faktury=%s, aktywny=%s, cena_zakupu=%s, vat=%s, wlasciciel=%s WHERE id=%s", (*pola, wlasciciel, towar_id))
        else:
            towar_id = cuid()
            cx_execute(conn, "INSERT INTO towary (nazwa, jednostka, kg_szt, cena_pln, cena_eur, symbol, nazwa_faktury, aktywny, "
                             "cena_zakupu, vat, wlasciciel, id) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)", (*pola, wlasciciel, towar_id))
    return jeden(towar_id)


def _blokuj_cx(conn, towar_id: str) -> Dict[str, Any]:
    t = cx_query_one(conn, "SELECT * FROM towary WHERE id=%s FOR UPDATE", (towar_id,))
    if not t:
        raise HTTPException(404, "Nie ma takiego towaru")
    return t


def przyjmij(towar_id: str, dane: Dict[str, Any], kto: str) -> Dict[str, Any]:
    with transaction() as conn:
        t = _blokuj_cx(conn, towar_id)
        zakup = _opcjonalna(dane.get("cena_zakupu"), "Cena zakupu", 4)
        if zakup is not None:           # ostatnia dostawa mówi, po ile dziś kupujemy
            cx_execute(conn, "UPDATE towary SET cena_zakupu=%s WHERE id=%s", (zakup, towar_id))
        cx_execute(conn, "INSERT INTO towary_ruchy (id, towar_id, rodzaj, ilosc, data, dostawca, dokument, kto, cena_zakupu) "
                         "VALUES (%s,%s,'przyjecie',%s,COALESCE(%s::date, CURRENT_DATE),%s,%s,%s,%s)",
                   (cuid(), towar_id, _ilosc(dane.get("ilosc"), t["jednostka"]), dane.get("data"),
                    str(dane.get("dostawca") or "").strip()[:120], str(dane.get("dokument") or "").strip()[:60], kto, zakup))
    return jeden(towar_id)


def spis(towar_id: str, policzone: Any, uwagi: str, kto: str) -> Dict[str, Any]:
    """Biuro policzyło towar: zapisujemy różnicę, historia zostaje."""
    with transaction() as conn:
        t = _blokuj_cx(conn, towar_id)
        ile = _ilosc(policzone, t["jednostka"], zero=True)
        stan = cx_query_one(conn, "SELECT COALESCE(sum(ilosc),0) AS s FROM towary_ruchy WHERE towar_id=%s", (towar_id,))["s"]
        cx_execute(conn, "INSERT INTO towary_ruchy (id, towar_id, rodzaj, ilosc, uwagi, kto) VALUES (%s,%s,'korekta',%s,%s,%s)",
                   (cuid(), towar_id, ile - stan, str(uwagi or "").strip()[:200], kto))
    return jeden(towar_id)


def historia(towar_id: str) -> List[Dict[str, Any]]:
    return query_all("""SELECT r.id, r.rodzaj, r.ilosc::float, r.data, r.dostawca, r.dokument, r.uwagi, r.kto, r.created_at, r.cena_zakupu::float,
                               o.order_no, o.client_name
                          FROM towary_ruchy r LEFT JOIN zamowienie_towary p ON p.id = r.pozycja_id
                          LEFT JOIN client_orders o ON o.id = p.order_id
                         WHERE r.towar_id=%s ORDER BY r.created_at DESC, r.id LIMIT 300""", (towar_id,))


# ── Zamówienie ─────────────────────────────────────────────────────────

_SQL_POZYCJE = """SELECT p.id, p.order_id, p.towar_id, p.ilosc::float, p.strona, p.loading_id, t.nazwa, t.jednostka, t.kg_szt::float,
                         t.symbol, t.nazwa_faktury, t.cena_pln::float, t.cena_eur::float, t.cena_zakupu::float, t.vat, t.wlasciciel
                    FROM zamowienie_towary p JOIN towary t ON t.id = p.towar_id"""


def dla_zamowien(order_ids: List[str]) -> Dict[str, List[Dict[str, Any]]]:
    out: Dict[str, List[Dict[str, Any]]] = {}
    for r in query_all(_SQL_POZYCJE + " WHERE p.order_id = ANY(%s) ORDER BY p.position, p.id", (order_ids,)):
        out.setdefault(r["order_id"], []).append(r)
    return out


def zapisz_w_zamowieniu_cx(conn, order_id: str, pozycje: Optional[List[Dict[str, Any]]]) -> None:
    """`None` = starszy program nie zna innych towarów, więc niczego nie ruszamy."""
    if pozycje is None:
        return
    jest = {r["id"]: r for r in cx_query_all(conn, "SELECT * FROM zamowienie_towary WHERE order_id=%s FOR UPDATE", (order_id,))}
    towary = {t["id"]: t for t in cx_query_all(conn, "SELECT * FROM towary WHERE id = ANY(%s)", ([p["towar_id"] for p in pozycje],))}
    sztuki = (cx_query_one(conn, "SELECT rodzaj FROM client_orders WHERE id=%s", (order_id,)) or {}).get("rodzaj") == "sztuki"
    zostaje, uzyte = set(), set()
    for poz, p in enumerate(pozycje):
        t = towary.get(p["towar_id"])
        if not t:
            raise HTTPException(400, "Wybierz towar z listy innych towarów")
        if t["wlasciciel"] and not sztuki:
            raise HTTPException(400, f"{t['nazwa']} to towar klienta — wydaje się go tylko w wyjeździe sztuk")
        ile = _ilosc(p.get("ilosc"), t["jednostka"])
        stara = jest.get(p.get("id") or "")
        if stara and stara["loading_id"]:
            if stara["towar_id"] != t["id"] or stara["ilosc"] != ile:
                raise HTTPException(409, f"{t['nazwa']}: ten towar już wyjechał, nie można go zmienić")
            zostaje.add(stara["id"])
            continue
        if t["id"] in uzyte:
            raise HTTPException(400, f"{t['nazwa']} jest na liście dwa razy — wpisz jedną pozycję z sumą")
        uzyte.add(t["id"])
        if not t["aktywny"] and not (stara and stara["towar_id"] == t["id"]):
            raise HTTPException(400, f"{t['nazwa']} jest wycofany z listy towarów")
        if stara:
            zostaje.add(stara["id"])
            cx_execute(conn, "UPDATE zamowienie_towary SET towar_id=%s, ilosc=%s, position=%s WHERE id=%s",
                       (t["id"], ile, poz, stara["id"]))
        else:
            cx_execute(conn, "INSERT INTO zamowienie_towary (id, order_id, towar_id, ilosc, position) VALUES (%s,%s,%s,%s,%s)",
                       (cuid(), order_id, t["id"], ile, poz))
    for r in jest.values():
        if r["id"] in zostaje:
            continue
        if r["loading_id"]:
            raise HTTPException(409, "Towar, który już wyjechał, musi zostać w zamówieniu")
        cx_execute(conn, "DELETE FROM zamowienie_towary WHERE id=%s", (r["id"],))


def przejmij_do_kursu_cx(conn, loading_id: str, order_ids: List[str]) -> None:
    """Auto odjechało: towar jest jego i schodzi ze stanu. Braku nie blokujemy — stan pokaże minus."""
    for oid in sorted(order_ids):
        for p in cx_query_all(conn, "UPDATE zamowienie_towary SET loading_id=%s WHERE order_id=%s AND loading_id IS NULL "
                                    "RETURNING id, towar_id, ilosc", (loading_id, oid)):
            cx_execute(conn, "INSERT INTO towary_ruchy (id, towar_id, rodzaj, ilosc, pozycja_id) VALUES (%s,%s,'wydanie',%s,%s)",
                       (cuid(), p["towar_id"], -p["ilosc"], p["id"]))


# ── Dokumenty ──────────────────────────────────────────────────────────

def _na_wystawionej_fakturze(order_id: str, loading_id: Optional[str]) -> Optional[set]:
    """Towary z faktury, która już jest (albo powstaje); None = faktury nie ma."""
    from app.services.faktury_subiekt_service import _ZAJMUJE, klucz_przed
    # Przy kilku fakturach inne towary są na pierwszej; dopóki jej nie ma, nic nie rozstrzyga.
    f = query_one("SELECT lines FROM faktury_subiekt WHERE order_id=%s AND loading_id=%s AND status = ANY(%s) AND czesc <= 1",
                  (order_id, loading_id or klucz_przed(order_id), list(_ZAJMUJE)))
    return None if not f else {l["recipe_id"] for l in f["lines"] if l["product_type_id"] == RODZAJ}


def wysylki(order_id: str, loading_id: Optional[str], ma_fakture: bool) -> List[Dict[str, Any]]:
    """Inne towary jednej wysyłki ze stroną `fv` albo `wz`.

    Wystawiona faktura rozstrzyga: co na niej jest, nie może być na WZ, i odwrotnie.
    Bez kebabu na fakturze nie ma faktury, więc towar idzie na WZ.
    """
    poz = [p for p in dla_zamowien([order_id]).get(order_id, []) if p["loading_id"] == loading_id and not p["wlasciciel"]]
    if not poz:
        return []
    faktura = _na_wystawionej_fakturze(order_id, loading_id)
    for p in poz:
        if faktura is not None:
            p["strona"] = "fv" if p["towar_id"] in faktura else "wz"
        elif p["strona"] != "wz":
            p["strona"] = "fv" if ma_fakture else "wz"
    return poz


def ustaw_strone(order_id: str, loading_id: Optional[str], strony: Dict[str, str]) -> None:
    """Biuro wybrało w papierach: na fakturę czy na WZ."""
    if any(s not in STRONY for s in strony.values()):
        raise HTTPException(400, "Wybierz fakturę albo WZ")
    with transaction() as conn:
        cx_query_one(conn, "SELECT id FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
        if _na_wystawionej_fakturze(order_id, loading_id) is not None:
            raise HTTPException(409, "Faktura jest już zlecona — podziału towarów nie można zmienić")
        if loading_id and cx_query_one(conn, "SELECT 1 AS x FROM loading_orders WHERE loading_id=%s AND order_id=%s "
                                             "AND wz_status='wystawiony'", (loading_id, order_id)):
            raise HTTPException(409, "Dokumenty tego odbiorcy są już wystawione")
        for pid, s in strony.items():
            cx_execute(conn, "UPDATE zamowienie_towary SET strona=%s WHERE id=%s AND order_id=%s AND loading_id IS NOT DISTINCT FROM %s",
                       (s, pid, order_id, loading_id))


def ceny(client_id: Optional[str], waluta: str, poz: List[Dict[str, Any]]) -> Dict[str, Optional[float]]:
    """Cena klienta, a gdy jej nie ma — cena z kartoteki towaru."""
    klienta = {r["towar_id"]: float(r["cena"]) for r in query_all(
        "SELECT towar_id, cena FROM towary_ceny WHERE client_id=%s AND waluta=%s", (client_id or "", waluta))}
    return {p["towar_id"]: klienta.get(p["towar_id"], p["cena_eur" if waluta == "EUR" else "cena_pln"]) for p in poz}


def zakup_w(zakup_pln: Optional[float], waluta: str) -> Optional[float]:
    """Cena zakupu w walucie sprzedaży; bez kursu NBP nie zgadujemy (None = marży nie sprawdzono)."""
    if zakup_pln is None or waluta == "PLN":
        return zakup_pln
    from app.services import fx_service
    kurs = fx_service.nbp_eur_rate()
    return round(zakup_pln / kurs["rate"], 4) if kurs and kurs.get("rate") else None


def _waluta_wz(client_id: Optional[str]) -> str:
    from app.services.ceny_wz_service import waluta_wz
    return waluta_wz(client_id)        # jeden WZ = jedna waluta, ta sama co kebabów


def do_papierow(order_id: str, loading_id: Optional[str], client_id: Optional[str]) -> List[Dict[str, Any]]:
    """Towary dla okna papierów: cena na WZ i cena zakupu w tej samej walucie, żeby biuro widziało marżę."""
    poz = wysylki(order_id, loading_id, True)
    if not poz:
        return []
    waluta = _waluta_wz(client_id)
    cena = ceny(client_id, waluta, poz)
    return [{**p, "cena": cena[p["towar_id"]], "waluta": waluta, "zakup": zakup_w(p["cena_zakupu"], waluta)} for p in poz]


def ustaw_cene(order_id: str, towar_id: str, cena: Any, kto: str) -> Dict[str, Any]:
    """Cena na WZ poprawiona w papierach — zostaje przy kliencie na następny raz."""
    o = query_one("SELECT client_id FROM client_orders WHERE id=%s", (order_id,))
    if not o or not o["client_id"]:
        raise HTTPException(409, "Zamówienie nie ma klienta z kartoteki")
    jeden(towar_id)
    c = _liczba(cena, "Cena", 4)
    waluta = _waluta_wz(o["client_id"])
    zapisz_ceny(o["client_id"], waluta, {towar_id: c}, kto)
    return {"cena": float(c), "waluta": waluta}


def zakup_na_wz(wz_id: str) -> Dict[str, float]:
    """Cena zakupu (zł) pozycji WZ, które przyszły z zamówienia. Osobno od WZ, żeby nigdy nie trafiła na wydruk."""
    w = query_one("SELECT lines FROM wz_documents WHERE id=%s", (wz_id,))
    if not w:
        raise HTTPException(404, "Nie ma takiej WZ")
    ids = [l["line_id"] for l in w["lines"] or [] if l.get("z_zamowienia") and l.get("line_id")]
    return {r["id"]: r["cena_zakupu"] for r in query_all(
        "SELECT p.id, t.cena_zakupu::float FROM zamowienie_towary p JOIN towary t ON t.id=p.towar_id "
        "WHERE p.id = ANY(%s) AND t.cena_zakupu IS NOT NULL", (ids,))}


def zapisz_ceny(client_id: str, waluta: str, ceny_: Dict[str, Any], kto: str) -> None:
    with transaction() as conn:
        for towar_id, cena in ceny_.items():
            cx_execute(conn, """INSERT INTO towary_ceny (client_id, towar_id, waluta, cena, zapisal) VALUES (%s,%s,%s,%s,%s)
                                ON CONFLICT (client_id, towar_id, waluta) DO UPDATE
                                   SET cena=EXCLUDED.cena, zapisal=EXCLUDED.zapisal, zapisano=now()""",
                       (client_id, towar_id, waluta, cena, kto))


def linie_wm(order_id: str, loading_id: Optional[str]) -> List[Dict[str, Any]]:
    """Wyjazd sztuk: WM jest jedynym papierem kierowcy, więc pokazuje też inne towary i towar klienta — bez cen."""
    if (query_one("SELECT rodzaj FROM client_orders WHERE id=%s", (order_id,)) or {}).get("rodzaj") != "sztuki":
        return []
    return [{"name": p["nazwa"], "qty": liczba(p["ilosc"]), "unit": p["jednostka"], "batch_no": None, "price": None, "value": None,
             "stock_type": "reczna", "line_id": p["id"], "z_zamowienia": True, **({"wlasnosc_klienta": True} if p["wlasciciel"] else {}),
             **({"total_kg": p["ilosc"]} if p["jednostka"] == "kg" else {})}
            for p in sorted(dla_zamowien([order_id]).get(order_id, []), key=lambda p: bool(p["wlasciciel"])) if p["loading_id"] == loading_id]


def linie_wz(order: Dict[str, Any], poz: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Pozycje WZ klienta: jak dopisane z ręki, ale z zamówienia — przeliczenie WZ je odświeża."""
    cena = ceny(order.get("client_id"), _waluta_wz(order.get("client_id")), poz)
    out = []
    for p in poz:
        c = cena[p["towar_id"]]
        l = {"name": p["nazwa"], "qty": liczba(p["ilosc"]), "unit": p["jednostka"], "batch_no": None, "price": c,
             "value": None if c is None else round(p["ilosc"] * c + 1e-9, 2), "stock_type": "reczna",
             "line_id": p["id"], "z_zamowienia": True}
        if p["jednostka"] == "kg":
            l["total_kg"] = p["ilosc"]
        out.append(l)
    return out


def na_cmr(poz: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Jadą tym samym autem, więc są na liście przewozowym. `auto` = nie do ręcznej edycji."""
    return [{"name": p["nazwa"], "qty": 0 if p["jednostka"] == "kg" else int(p["ilosc"]),
             "kg": round(p["ilosc"] * (1 if p["jednostka"] == "kg" else p["kg_szt"] or 0), 3), "auto": True} for p in poz]
