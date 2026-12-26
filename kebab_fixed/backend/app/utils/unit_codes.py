"""Czysta logika kodów sztuk (bez DB/IO).

Token QR sztuki: 'U|<unit_id>' (analogicznie do 'PAL|<order>|<no>' palet).
Statusy sztuki: planned → produced → packed → shipped.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple

from app.utils.kod_krotki import id_z_kodu

PLANNED = "planned"
PRODUCED = "produced"
PACKED = "packed"
SHIPPED = "shipped"

_PREFIX = "U|"


def unit_qr(unit_id: str) -> str:
    """Token QR dla sztuki."""
    return f"{_PREFIX}{unit_id}"


# Kod wystukany przez skaner HID w innym układzie klawiatury: `U` (albo `u`
# przy CapsLocku), dowolny JEDEN znak nie-alfanumeryczny zamiast `|` albo
# żaden, i 20 znaków hex identyfikatora (`cuid()`), w dowolnej wielkości.
_AIM = re.compile(r"^\][A-Za-z][0-9A-Za-z]")
_UNIT_LUZNY = re.compile(r"^[uU][^0-9A-Za-z]?([0-9a-fA-F]{20})$")
# Ostatnia deska: kod sztuki OTOCZONY śmieciami (prefiks symbologii skanera
# typu „]Q1", znaki sterujące, sufiks). Szukamy go w środku napisu, ale tylko
# jako samodzielnego tokenu — 20 hex nie może być fragmentem dłuższego ciągu.
_UNIT_W_SRODKU = re.compile(r"(?<![0-9A-Za-z])[uU][^0-9A-Za-z]?([0-9a-fA-F]{20})(?![0-9A-Za-z])")


def parse_unit_qr(code: Optional[str]) -> Optional[str]:
    """Wyciąga unit_id z tokenu 'U|<id>'. Zwraca None gdy to nie token sztuki.

    Hala 25.09.2026: etykiety wydrukowane z systemu odbijały się 400, bo
    skaner wystukiwał `|` jako inny znak (układ klawiatury skanera ≠ układ
    Windows), a CapsLock odwraca wielkość liter. Dokładny token idzie
    pierwszy; potem luźny wzorzec po kształcie identyfikatora.
    """
    if not code:
        return None
    krotki = id_z_kodu(code)  # `S00012340` (26.12.2026)
    if krotki:
        return krotki
    # Prefiks identyfikatora symbologii AIM („]Q1" dla QR), który skaner
    # potrafi doklejać przed każdym kodem — zdejmujemy go przed rozpoznaniem.
    s = _AIM.sub("", code.strip()).strip()
    if s.startswith(_PREFIX):
        unit_id = s[len(_PREFIX):]
        return unit_id or None
    m = _UNIT_LUZNY.match(s) or _UNIT_W_SRODKU.search(s)
    return m.group(1).lower() if m else None


def next_produced_status(current: str) -> str:
    """Przejście przy skanie produkcyjnym. Tylko z 'planned'.

    Skan sztuki już 'produced'/'packed'/'shipped' to DUBEL → ValueError.
    """
    if current == PLANNED:
        return PRODUCED
    raise ValueError("Sztuka już zeskanowana na produkcji")


def best_before(produced_date: str, shelf_life_days: int) -> str:
    """Termin przydatności = data produkcji + dni. Pusta data → ''."""
    if not produced_date:
        return ""
    d = datetime.strptime(produced_date[:10], "%Y-%m-%d").date()
    return (d + timedelta(days=int(shelf_life_days or 0))).isoformat()


def validate_pack(unit: Dict, carton: Dict) -> Tuple[bool, str]:
    """Walidacja sztuki do kartonu. Zwraca (ok, powód_błędu)."""
    if unit.get("status") != PRODUCED:
        if unit.get("status") == PACKED:
            return False, "Sztuka już spakowana"
        return False, "Sztuka nie potwierdzona na produkcji"
    if unit.get("carton_id"):
        return False, "Sztuka już spakowana"
    if int(carton.get("packed_qty") or 0) >= int(carton.get("target_qty") or 0):
        return False, "Karton pełny"
    if (unit.get("product_type_id") or "") != (carton.get("product_type_id") or ""):
        return False, "Inny produkt niż w kartonie"
    if (unit.get("recipe_id") or "") != (carton.get("recipe_id") or ""):
        return False, "Inna receptura niż w kartonie"
    if abs(float(unit.get("weight_kg") or 0) - float(carton.get("target_weight_kg") or 0)) > 0.001:
        return False, f"Inna waga: {float(unit.get('weight_kg') or 0):g} kg, karton wymaga {float(carton.get('target_weight_kg') or 0):g} kg"
    carton_client = (carton.get("client_name") or "")
    if carton_client and carton_client != "STAN" and (unit.get("client_name") or "") != carton_client:
        return False, "Inny klient niż w kartonie"
    return True, ""


def pallet_line_key(product_type_id: Optional[str], recipe_id: Optional[str], weight) -> tuple:
    """Klucz grupujący pozycję: (produkt, receptura, waga zaokrąglona do 3 miejsc)."""
    return (
        (product_type_id or ""),
        (recipe_id or ""),
        round(float(weight or 0), 3),
    )


# Klienci „magazynowi" — produkcja bez konkretnego odbiorcy. Wildcard przy pakowaniu.
# Kanoniczny: "na magazyn". "stan"/"magazyn" — legacy. "" — brak klienta.
_STOCK_CLIENTS = {"", "na magazyn", "magazyn", "stan"}


def _is_stock(client) -> bool:
    return (client or "").strip().lower() in _STOCK_CLIENTS


def _client_matches(unit_client, pallet_client) -> bool:
    """Klient sztuki pasuje do klienta palety (magazynowy = wildcard, bez wielkości liter).

    `pallet_client` może być jedną nazwą albo ZBIOREM nazw tego samego klienta
    (`client_aliases.nazwy_klienta`) — kartoteka ma pełną nazwę firmy i skrót,
    a sztuka i zamówienie potrafią nieść różne z nich.
    """
    nazwy = [pallet_client] if isinstance(pallet_client, str) or pallet_client is None \
        else list(pallet_client)
    if _is_stock(unit_client) or any(_is_stock(n) for n in nazwy) or not nazwy:
        return True
    u = (unit_client or "").strip().lower()
    return any(u == (n or "").strip().lower() for n in nazwy)


def validate_loose_dispatch(unit: Dict, dispatch_client: Optional[str]) -> Tuple[bool, str]:
    """Czy sztukę można wydać luzem na to wydanie.

    unit: {status, client_name, dispatch_id}; dispatch_client: klient wydania.
    """
    status = unit.get("status")
    if status == SHIPPED:
        return False, "Sztuka już wydana"
    if status == PACKED:
        return False, "Sztuka spakowana na paletę — wydaj przez wyjazd"
    if status != PRODUCED:
        return False, "Sztuka nie potwierdzona na produkcji"
    if unit.get("dispatch_id"):
        return False, "Sztuka już na innym wydaniu"
    if not _client_matches(unit.get("client_name"), dispatch_client):
        return False, "Inny klient niż wydanie"
    return True, ""


def group_units_by_goods(units) -> Tuple[Dict[str, dict], List[Dict]]:
    """Grupuj sztuki po twardym linku source_finished_goods_id → {goods_id: {count, kg}}.

    Sztuki bez linku (dzień produkcji niezamknięty) wracają osobno — wydanie
    musi je odrzucić. Zgadywanie po stringu partii jest ZABRONIONE:
    unit.batch_no to partia MIĘSA (np. "353"), a finished_goods.batch_no to
    partia WYROBU ("ddmmrr partia", np. "100626 353") — to różne przestrzenie
    i dopasowanie po równości nigdy nie zachodzi.
    """
    groups: Dict[str, dict] = {}
    unlinked: List[Dict] = []
    for u in units:
        gid = u.get("source_finished_goods_id")
        if not gid:
            unlinked.append(u)
            continue
        g = groups.setdefault(gid, {"count": 0, "kg": 0.0})
        g["count"] += 1
        g["kg"] += float(u.get("weight_kg") or 0)
    return groups, unlinked


def validate_pack_to_pallet(unit: Dict, pallet_client: Optional[str], planned_by_key: Dict, packed_by_key: Dict) -> Tuple[bool, str, Optional[tuple]]:
    """Czysta walidacja pakowania sztuki do palety.

    unit: dict {status, client_name, product_type_id, recipe_id, weight_kg}
    pallet_client: nazwa klienta palety (z zamówienia)
    planned_by_key: {pallet_line_key: planowana liczba szt}
    packed_by_key:  {pallet_line_key: już spakowane szt}
    Zwraca (ok: bool, reason: str, key | None).
    Partia (batch_no) ani order_id NIE są kryterium. Klient „na magazyn" = wildcard.
    """
    status = unit.get("status")
    if status != PRODUCED:
        if status == PACKED:
            return False, "Sztuka już spakowana", None
        return False, "Sztuka nie potwierdzona na produkcji", None

    if not _client_matches(unit.get("client_name"), pallet_client):
        return False, "Inny klient niż na palecie", None

    key = pallet_line_key(
        unit.get("product_type_id"), unit.get("recipe_id"), unit.get("weight_kg"))
    if key not in planned_by_key:
        return False, "Inny produkt/waga niż na palecie", None

    if int(packed_by_key.get(key) or 0) >= int(planned_by_key.get(key) or 0):
        return False, "Pozycja palety pełna", None

    return True, "", key
