"""Nazwa pozycji na fakturze — według mięsa, po polsku i angielsku (właściciel 22.12.2026).

Na fakturze nie ma receptur ani proporcji: jest „Kebab mrożony kurczak / Frozen kebab chicken”.
Subiekt bierze nazwę z kartoteki towaru, dlatego każdej nazwie odpowiada jeden towar o stałym
symbolu; program przy Subiekcie sprawdza przed zapisem, czy nazwa się zgadza.
Nazwa towaru w Subiekcie GT mieści 50 znaków, symbol 20.

Od 2.01.2027 biuro może w kartotece towarów wpisać własną nazwę i symbol rodzaju; bez wpisu
obowiązuje nazwa według mięsa.
"""
import json
from typing import Any, Dict, Iterable, List, Optional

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

def dla_rodzajow(ids: Iterable[Any]) -> Dict[str, Optional[Dict[str, str]]]:
    """Nazwa i symbol każdego rodzaju: z kartoteki, a bez wpisu według mięsa. None = nie wiadomo."""
    return {r["id"]: {"nazwa": r["nazwa"], "symbol": r["symbol"]} if r["symbol"] else nazwa_na_fakturze(r["name"], r["components"])
            for r in query_all("SELECT t.id, t.name, t.components, n.nazwa, n.symbol FROM product_types t "
                               "LEFT JOIN nazwy_faktury_rodzajow n ON n.product_type_id=t.id WHERE t.id = ANY(%s)", (list(ids),))}


def kartoteka() -> List[Dict[str, Any]]:
    rodzaje = query_all("SELECT t.id, t.name, t.components, n.symbol IS NOT NULL AS wlasna FROM product_types t "
                        "LEFT JOIN nazwy_faktury_rodzajow n ON n.product_type_id=t.id WHERE t.active ORDER BY t.name")
    nazwy = dla_rodzajow([r["id"] for r in rodzaje])
    out = []
    for r in rodzaje:
        n, sklad = nazwy[r["id"]] or {"nazwa": "", "symbol": ""}, r["components"]
        sklad = json.loads(sklad or "[]") if isinstance(sklad, str) else sklad or []
        out.append({"id": r["id"], "nazwa": r["name"], "sklad": [{"nazwa": s.get("name") or "", "pct": float(s.get("pct") or 0)} for s in sklad],
                    "nazwa_faktury": n["nazwa"], "symbol": n["symbol"], "wlasna": r["wlasna"],
                    "razem_z": [x["name"] for x in rodzaje if n["symbol"] and x["id"] != r["id"] and (nazwy[x["id"]] or {}).get("symbol") == n["symbol"]]})
    return out


def zapisz(rodzaj_id: str, nazwa: Any, symbol: Any, kto: str) -> List[Dict[str, Any]]:
    """Symbol to jeden towar w Subiekcie, a on ma jedną nazwę: zmieniamy ją u wszystkich rodzajów z tym symbolem."""
    nazwa, symbol = " ".join(str(nazwa or "").split()), " ".join(str(symbol or "").split()).upper()
    if bool(nazwa) != bool(symbol):
        raise HTTPException(400, "Wpisz nazwę na fakturze i symbol towaru w Subiekcie")
    if len(nazwa) > 50 or len(symbol) > 20:
        raise HTTPException(400, "Subiekt mieści najwyżej 50 znaków nazwy i 20 znaków symbolu")
    with transaction() as conn:
        cx_execute(conn, "SELECT pg_advisory_xact_lock(202701020001)")
        rodzaje = {r["id"]: r["name"] for r in cx_query_all(conn, "SELECT id, name FROM product_types WHERE active OR id=%s", (rodzaj_id,))}
        if rodzaj_id not in rodzaje:
            raise HTTPException(404, "Nie ma takiego rodzaju kebabu")
        if not symbol:
            cx_execute(conn, "DELETE FROM nazwy_faktury_rodzajow WHERE product_type_id=%s", (rodzaj_id,))
        else:
            if cx_query_all(conn, "SELECT 1 AS x FROM towary WHERE lower(symbol)=lower(%s)", (symbol,)):
                raise HTTPException(409, f"Symbol {symbol} ma już inny towar z kartoteki. Wpisz inny")
            nazwy = dla_rodzajow(rodzaje)
            z_symbolem = [i for i, n in nazwy.items() if n and n["symbol"] == symbol]
            obcy = next((i for i in z_symbolem if i != rodzaj_id and nazwy[i]["nazwa"] != nazwa), None)
            if obcy and (nazwy[rodzaj_id] or {}).get("symbol") != symbol:
                raise HTTPException(409, f"Symbol {symbol} ma w Subiekcie nazwę „{nazwy[obcy]['nazwa']}” ({rodzaje[obcy]}). Wpisz tę samą nazwę albo inny symbol")
            for i in {rodzaj_id, *z_symbolem}:
                cx_execute(conn, "INSERT INTO nazwy_faktury_rodzajow (product_type_id, nazwa, symbol, zapisal) VALUES (%s,%s,%s,%s) "
                                 "ON CONFLICT (product_type_id) DO UPDATE SET nazwa=EXCLUDED.nazwa, symbol=EXCLUDED.symbol, zapisal=EXCLUDED.zapisal, zapisano=now()",
                           (i, nazwa, symbol, kto or ""))
    return kartoteka()
