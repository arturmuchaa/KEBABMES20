"""Nazwa pozycji na fakturze — według mięsa, po polsku i angielsku (właściciel 22.12.2026).

Na fakturze nie ma receptur ani proporcji: jest „Kebab mrożony kurczak / Frozen kebab chicken”.
Subiekt bierze nazwę z kartoteki towaru, dlatego każdej nazwie odpowiada jeden towar o stałym
symbolu; program przy Subiekcie sprawdza przed zapisem, czy nazwa się zgadza.
Nazwa towaru w Subiekcie GT mieści 50 znaków, symbol 20.

Od 2.01.2027 biuro może w kartotece towarów wpisać własną nazwę i symbol: dla całego rodzaju
albo dla jednej jego receptury (WROCŁAW inaczej niż KIRMIZI). Receptura bez wpisu ma nazwę
rodzaju, a rodzaj bez wpisu nazwę według mięsa.
"""
import json
from typing import Any, Dict, Iterable, List, Optional, Tuple

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, query_all, transaction

NAZWY: Dict[str, Dict[str, str]] = {
    "kurczak": {"symbol": "KEBAB KURCZAK", "nazwa": "Kebab mrożony kurczak / Frozen kebab chicken"},
    # Udo z filetem (właściciel 24.12.2026); pełny angielski opis nie mieści się w 50 znakach.
    "kurczak-mix": {"symbol": "KEBAB KURCZAK MIX", "nazwa": "Kebab mrożony kurczak mix udo/filet / Chicken mix"},
    # Sebzeli osobno od zwykłego kurczaka — nazwa podana przez właściciela 28.12.2026.
    "sebzeli": {"symbol": "KEBAB SEBZELI", "nazwa": "Kebab mrożony SEBZELI / Frozen chicken SEBZELI"},
    # „Frozen kebab chicken-turkey” nie mieści się w 50 znakach nazwy towaru.
    "kurczak-indyk": {"symbol": "KEBAB KURCZAK-INDYK", "nazwa": "Kebab mrożony kurczak-indyk/Frozen chicken-turkey"},
    "indyk": {"symbol": "KEBAB INDYK", "nazwa": "Kebab mrożony indyk / Frozen kebab turkey"},
    "wolowina": {"symbol": "KEBAB WOLOWINA", "nazwa": "Kebab mrożony wołowina / Frozen kebab beef"},
    "dana-hindi": {"symbol": "KEBAB DANA-HINDI", "nazwa": "Kebab mrożony dana-hindi / Frozen kebab dana-hindi"},
    "yaprak": {"symbol": "KEBAB YAPRAK", "nazwa": "Kebab mrożony yaprak / Frozen kebab yaprak"},
}
#: „Mięso z/s” to udo kurczaka ze skórą.
_MIESO = (("indyk", "indyk"), ("wołow", "wolowina"), ("kurcz", "kurczak"), ("z/s", "kurczak"))


def nazwa_na_fakturze(nazwa_rodzaju: Any, skladniki: Any) -> Optional[Dict[str, str]]:
    """Kurczak z indykiem, udo z filetem z kurczaka i dana-hindi (indyk z wołowiną) mają własne nazwy; poza tym mięso, którego jest najwięcej. None = nie wiadomo, nie zgadujemy."""
    if "yaprak" in str(nazwa_rodzaju or "").lower():
        return NAZWY["yaprak"]
    if "sebzeli" in str(nazwa_rodzaju or "").lower():
        return NAZWY["sebzeli"]
    if isinstance(skladniki, str):
        skladniki = json.loads(skladniki or "[]")
    udzial: Dict[str, float] = {}
    filet = set()
    for s in skladniki or []:
        n = str(s.get("name") or "").lower()
        mieso = next((m for wzor, m in _MIESO if wzor in n), None)
        if mieso is None:
            return None
        udzial[mieso] = udzial.get(mieso, 0.0) + float(s.get("pct") or 0)
        if mieso == "kurczak" and float(s.get("pct") or 0) > 0:
            filet.add("filet" in n)
    if {"kurczak", "indyk"} <= udzial.keys():
        return NAZWY["kurczak-indyk"]
    if udzial.keys() == {"indyk", "wolowina"}:
        return NAZWY["dana-hindi"]
    if udzial.keys() == {"kurczak"} and filet == {True, False}:
        return NAZWY["kurczak-mix"]
    return NAZWY[max(udzial, key=lambda m: udzial[m])] if udzial else None


# ── Kartoteka: nazwa wpisana przez biuro ───────────────────────────────

Klucz = Tuple[str, str]   # (rodzaj, receptura); receptura '' = cały rodzaj


def _wpisy() -> Dict[Klucz, Dict[str, str]]:
    return {(r["product_type_id"], r["recipe_id"]): {"nazwa": r["nazwa"], "symbol": r["symbol"]}
            for r in query_all("SELECT product_type_id, recipe_id, nazwa, symbol FROM nazwy_faktury_rodzajow")}


def dla_pozycji(pary: Iterable[Tuple[Any, Any]]) -> Dict[Klucz, Optional[Dict[str, str]]]:
    """Nazwa i symbol dla rodzaju z recepturą: wpis receptury, potem rodzaju, potem według mięsa. None = nie wiadomo."""
    klucze = {(t or "", r or "") for t, r in pary}
    wpisy = _wpisy()
    wg_miesa = {r["id"]: nazwa_na_fakturze(r["name"], r["components"]) for r in query_all(
        "SELECT id, name, components FROM product_types WHERE id = ANY(%s)", (list({t for t, _ in klucze}),))}
    return {(t, r): wpisy.get((t, r)) or wpisy.get((t, "")) or wg_miesa.get(t) for t, r in klucze}


def kartoteka() -> List[Dict[str, Any]]:
    rodzaje = query_all("SELECT id, name, components FROM product_types WHERE active ORDER BY name")
    wpisy = _wpisy()
    # Receptury, w których ten rodzaj naprawdę się robi albo zamawia, oraz te z własną nazwą.
    pary = query_all("""SELECT x.t, r.id, r.name FROM (
                          SELECT product_type_id AS t, recipe_id AS r FROM client_order_lines
                          UNION SELECT product_type_id, recipe_id FROM finished_goods
                          UNION SELECT product_type_id, recipe_id FROM nazwy_faktury_rodzajow) x
                        JOIN recipes r ON r.id=x.r ORDER BY r.name, r.id""")
    opis = {(r["id"], ""): r["name"] for r in rodzaje}
    opis.update({(p["t"], p["id"]): f"{opis[(p['t'], '')]} {p['name']}" for p in pary if (p["t"], "") in opis})
    nazwy = dla_pozycji(opis)
    # Wspólny towar w Subiekcie pokazujemy tylko wśród rodzajów i receptur z własną nazwą; reszta idzie za rodzajem.
    swoje = [k for k in opis if not k[1] or k in wpisy]

    def wiersz(k: Klucz) -> Dict[str, Any]:
        n = nazwy[k] or {"nazwa": "", "symbol": ""}
        return {"nazwa_faktury": n["nazwa"], "symbol": n["symbol"], "wlasna": k in wpisy,
                "razem_z": [opis[x] for x in swoje if k in swoje and n["symbol"] and x != k and (nazwy[x] or {}).get("symbol") == n["symbol"]]}

    out = []
    for r in rodzaje:
        sklad = json.loads(r["components"] or "[]") if isinstance(r["components"], str) else r["components"] or []
        out.append({"id": r["id"], "nazwa": r["name"], "sklad": [{"nazwa": s.get("name") or "", "pct": float(s.get("pct") or 0)} for s in sklad],
                    **wiersz((r["id"], "")),
                    "receptury": [{"id": p["id"], "nazwa": p["name"], **wiersz((r["id"], p["id"]))} for p in pary if p["t"] == r["id"]]})
    return out


def zapisz(rodzaj_id: str, nazwa: Any, symbol: Any, kto: str, receptura_id: str = "") -> List[Dict[str, Any]]:
    """Symbol to jeden towar w Subiekcie, a on ma jedną nazwę: zmieniamy ją wszędzie, gdzie jest ten symbol."""
    nazwa, symbol = " ".join(str(nazwa or "").split()), " ".join(str(symbol or "").split()).upper()
    if bool(nazwa) != bool(symbol):
        raise HTTPException(400, "Wpisz nazwę na fakturze i symbol towaru w Subiekcie")
    if len(nazwa) > 50 or len(symbol) > 20:
        raise HTTPException(400, "Subiekt mieści najwyżej 50 znaków nazwy i 20 znaków symbolu")
    klucz = (rodzaj_id, receptura_id or "")
    with transaction() as conn:
        cx_execute(conn, "SELECT pg_advisory_xact_lock(202701020001)")
        rodzaje = {r["id"]: r["name"] for r in cx_query_all(conn, "SELECT id, name FROM product_types WHERE active OR id=%s", (rodzaj_id,))}
        if rodzaj_id not in rodzaje:
            raise HTTPException(404, "Nie ma takiego rodzaju kebabu")
        if klucz[1] and not cx_query_all(conn, "SELECT 1 AS x FROM recipes WHERE id=%s", (klucz[1],)):
            raise HTTPException(404, "Nie ma takiej receptury")
        if not symbol:
            cx_execute(conn, "DELETE FROM nazwy_faktury_rodzajow WHERE product_type_id=%s AND recipe_id=%s", klucz)
        else:
            if cx_query_all(conn, "SELECT 1 AS x FROM towary WHERE lower(symbol)=lower(%s)", (symbol,)):
                raise HTTPException(409, f"Symbol {symbol} ma już inny towar z kartoteki. Wpisz inny")
            # Rodzaje i receptury z własnym wpisem. Receptura bez wpisu tylko pożycza nazwę rodzaju, więc nie może jej zmienić.
            nazwy = dla_pozycji([*((i, "") for i in rodzaje), *_wpisy()])
            z_symbolem = [k for k, n in nazwy.items() if n and n["symbol"] == symbol]
            obcy = next((k for k in z_symbolem if k != klucz and nazwy[k]["nazwa"] != nazwa), None)
            if obcy and (nazwy.get(klucz) or {}).get("symbol") != symbol:
                raise HTTPException(409, f"Symbol {symbol} ma w Subiekcie nazwę „{nazwy[obcy]['nazwa']}” ({rodzaje.get(obcy[0], 'inny kebab')}). Wpisz tę samą nazwę albo inny symbol")
            for t, r in {klucz, *z_symbolem}:
                cx_execute(conn, "INSERT INTO nazwy_faktury_rodzajow (product_type_id, recipe_id, nazwa, symbol, zapisal) VALUES (%s,%s,%s,%s,%s) "
                                 "ON CONFLICT (product_type_id, recipe_id) DO UPDATE SET nazwa=EXCLUDED.nazwa, symbol=EXCLUDED.symbol, zapisal=EXCLUDED.zapisal, zapisano=now()",
                           (t, r, nazwa, symbol, kto or ""))
    return kartoteka()
