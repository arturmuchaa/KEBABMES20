"""Nazwa klienta — zawsze WIELKIMI literami (właściciel 22.12.2026).

Rozliczenia, pokrycie zamówień i szablony etykiet dopasowują klienta po
NAZWIE, więc zapis musi być jeden w całej bazie. Reguła jest taka sama jak
`upper()` w Postgresie (ß zostaje ß), bo stare wiersze poprawia migracja.
"""
from typing import Optional


def nazwa_klienta(nazwa: Optional[str]) -> str:
    return "ß".join(czesc.upper() for czesc in (nazwa or "").strip().split("ß"))
