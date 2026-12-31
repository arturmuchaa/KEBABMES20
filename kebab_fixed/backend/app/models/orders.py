from typing import Dict, List, Optional

from pydantic import BaseModel


class OrderLineCreate(BaseModel):
    #: Identyfikator ISTNIEJĄCEJ pozycji przy edycji. Pusty = pozycja nowa.
    #: Dzięki niemu edycja UZGADNIA wiersze zamiast kasować je i tworzyć od
    #: nowa — a paleta wskazuje pozycję po id, więc nowy id zrywa jej rozpis.
    id: str = ""
    qty: int
    kg_per_unit: float
    product_type_id: str = ""
    product_type_name: str = ""
    recipe_id: str
    recipe_name: str = ""
    packaging_id: str = ""
    packaging_name: str = ""
    #: Pozycja usługowa (towar usługobiorcy, bez WZ/faktury od nas). `None` =
    #: klient nie wysłał pola — przy edycji zostaje dotychczasowa wartość, żeby
    #: starszy formularz nie kasował flagi ustawionej w PROTRIMA.
    usluga: Optional[bool] = None


class TowarZamowienia(BaseModel):
    id: str = ""
    towar_id: str
    ilosc: float


class ClientOrderCreate(BaseModel):
    client_id: str
    order_date: str
    delivery_date: str = ""
    notes: str = ""
    lines: List[OrderLineCreate]
    #: Inne towary (jogurt, tortilla). `None` = starszy formularz ich nie zna, zostają bez zmian.
    towary: Optional[List[TowarZamowienia]] = None


class ZmniejszOBraki(BaseModel):
    #: pozycja zamówienia → ile brakujących sztuk zdjąć
    linie: Dict[str, int]


class PrzelozWyjazd(BaseModel):
    data: str


class RequirementsPreviewItem(BaseModel):
    qty: float = 0
    kg_per_unit: float = 0
    recipe_id: str = ""
    product_type_id: str = ""


class RequirementsPreviewRequest(BaseModel):
    items: List[RequirementsPreviewItem]


# ── Palety wydania ────────────────────────────────────────────────
class PalletItemDto(BaseModel):
    order_line_id: str
    qty: int


class PalletDto(BaseModel):
    id: str = ""
    pallet_no: int | None = None  # stały adres QR; None/0 bez id = NOWA paleta
    notes: str = ""
    items: List[PalletItemDto]


class PalletsRequest(BaseModel):
    pallets: List[PalletDto]


# ── Skanowanie palet (QR) ────────────────────────────────────────
class PalletScanRequest(BaseModel):
    code: str
    action: str
    operator: str = ""
    vehicle_id: str = ""
    # Karton z ujętymi sztukami: dolozone = sztuki wróciły (22.12.2026).
    ujecie: str = ""
    include_vehicle_state: bool = False  # HMI: zapis + potwierdzony stan auta w jednym żądaniu


class PackUnitRequest(BaseModel):
    code: str
