"""Komunikat o wycofaniu dla odbiorcy — treść z instrukcji oPRP 2.7 zakładu."""
from __future__ import annotations

from typing import Any, Dict


def _dpl(iso: Any) -> str:
    s = str(iso or "")
    return f"{s[8:10]}.{s[5:7]}.{s[0:4]}" if len(s) >= 10 and s[4] == "-" else (s or "……")


def komunikat(s: Dict[str, Any], o: Dict[str, Any]) -> str:
    partie = ", ".join(p["batch_no"] for p in (s.get("snapshot") or {}).get("do_przodu", {}).get("partie", [])) or "……"
    tel = s.get("phone_24h") or "……"
    tekst = (
        "PILNE WYCOFANIE PRODUKTU SPOŻYWCZEGO\n"
        f"Sprawa {s.get('number')} · do: {o.get('name')} (dokumenty: {', '.join(o.get('documents') or []) or '—'})\n\n"
        f"Proszę natychmiast zaprzestać sprzedaży naszego wyrobu sprzedanego pod nazwą {s.get('product_name') or '……'}, "
        f"o następującym numerze partii {partie}, terminie przydatności do spożycia {_dpl(s.get('tps'))}, "
        f"zapakowanego w {s.get('packaging') or '……'}.\n\n"
        "Pozostałą część wyrobu gotowego należy zdjąć z półki sklepowej oraz oddzielić i zabezpieczyć posiadany w magazynie "
        "od reszty wyrobów i oznakować czytelnie jako towar nie do sprzedaży. Następnie proszę przeliczyć i zważyć posiadany "
        f"wyrób gotowy i przekazać informację o jego ilości pod następujący numer alarmowy {tel} czynny przez całą dobę. "
        "Jeśli przekazali Państwo ten wyrób dalej, prosimy poinformować o wycofaniu swoich odbiorców.\n\n"
        "Prosimy o potwierdzenie otrzymania niniejszej informacji."
    )
    if s.get("kind") == "test":
        return "TEST WYCOFANIA — ĆWICZENIE, NIE WYCOFUJEMY TOWARU\n\n" + tekst
    return tekst
