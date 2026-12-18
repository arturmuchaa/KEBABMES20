"""Kiedy paleta (karton zamówienia) ma towar — jedna reguła dla skanu, listy auta i zakończenia.

Pusta = brak pozycji rozpisu z qty > 0 ORAZ brak sztuk QR na palecie. Taką
paletę zostawiało „Przenieś sztuki" przed 18.12.2026 (karton-widmo). Kiosk
wysyła w `expected_ids` to, co widzi na liście auta, więc lista
(`vehicle_state`) i `finalize_loading` muszą liczyć dokładnie tak samo.
"""


def sql_paleta_z_towarem(alias: str) -> str:
    """Warunek SQL: paleta `alias` ma towar (pozycje rozpisu albo sztuki QR)."""
    return (f"(EXISTS (SELECT 1 FROM order_pallet_items pzt_i WHERE pzt_i.pallet_id = {alias}.id AND pzt_i.qty > 0)"
            f" OR EXISTS (SELECT 1 FROM finished_units pzt_u WHERE pzt_u.pallet_id = {alias}.id))")
