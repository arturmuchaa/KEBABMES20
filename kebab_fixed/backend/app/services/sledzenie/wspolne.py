"""Wspólne drobiazgi śledzenia: daty, wsady, JSON."""
from __future__ import annotations

import json
from datetime import date, datetime
from typing import Any, List, Optional

from app.services.archiwum_partii import wsady_wyrobow

#: Wsady partii wyrobu w SQL — porównanie dokładne (743 ≠ 1743).
SQL_WSADY = "string_to_array(split_part(fg.batch_no, ' ', 2), '/')"


def iso(v: Any) -> Optional[str]:
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    s = str(v or "").strip()
    if len(s) == 10 and s[2] == "." and s[5] == ".":      # dd.mm.rrrr (HDI)
        return f"{s[6:10]}-{s[3:5]}-{s[0:2]}"
    return s[:10] or None


def js(v: Any) -> Any:
    return json.loads(v) if isinstance(v, str) else (v or [])


def wsady(partie: List[str]) -> List[str]:
    """Partie surowca (numery w bazie, stare z rokiem) dla partii wyrobu."""
    mapa = wsady_wyrobow(partie)
    return list(dict.fromkeys(w for p in partie for w in mapa[p].values()))
