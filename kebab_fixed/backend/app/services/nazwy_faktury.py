"""Nazwa pozycji na fakturze — według mięsa, po polsku i angielsku (właściciel 22.12.2026).

Na fakturze nie ma receptur ani proporcji: jest „Kebab mrożony kurczak / Frozen kebab chicken”.
Subiekt bierze nazwę z kartoteki towaru, dlatego każdej nazwie odpowiada jeden towar o stałym
symbolu; program przy Subiekcie sprawdza przed zapisem, czy nazwa się zgadza.
Nazwa towaru w Subiekcie GT mieści 50 znaków, symbol 20.
"""
import json
from typing import Any, Dict, Optional

NAZWY: Dict[str, Dict[str, str]] = {
    "kurczak": {"symbol": "KEBAB KURCZAK", "nazwa": "Kebab mrożony kurczak / Frozen kebab chicken"},
    # Udo z filetem (właściciel 24.12.2026); pełny angielski opis nie mieści się w 50 znakach.
    "kurczak-mix": {"symbol": "KEBAB KURCZAK MIX", "nazwa": "Kebab mrożony kurczak mix udo/filet / Chicken mix"},
    # Sebzeli osobno od zwykłego kurczaka (właściciel 28.12.2026); pełny angielski opis ma 60 znaków.
    "sebzeli": {"symbol": "KEBAB SEBZELI", "nazwa": "Kebab mrożony kurczak sebzeli / Chicken sebzeli"},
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
