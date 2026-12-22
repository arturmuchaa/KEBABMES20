from typing import List

from pydantic import BaseModel, field_validator

from app.utils.nazwy import nazwa_klienta


class ClientRecipeName(BaseModel):
    """Własna nazwa receptury na dokumentach TEGO odbiorcy."""
    recipe_id: str
    name: str = ""


class ClientCreate(BaseModel):
    name: str
    display_name: str = ""
    nip: str = ""
    regon: str = ""
    address: str = ""
    # Kod pocztowy OSOBNO od adresu — dokumenty (CMR pole 2) drukują
    # "kod, miasto, kraj" w linii pod adresem; bez tego pola operatorzy
    # doklejali kod do adresu i wychodził w złej linii.
    postal_code: str = ""
    city: str = ""
    # Kraj ISO-2; pusty = wyliczony z prefiksu numeru VAT (cyfry → PL).
    country: str = ""
    contact_name: str = ""
    phone: str = ""
    email: str = ""
    language: str = ""
    dest_name: str = ""
    dest_address: str = ""
    dest_city: str = ""
    # Na których dokumentach stosować miejsce przeznaczenia (ptaszki w kartotece).
    dest_for_hdi: bool = True
    dest_for_cmr: bool = True
    # Nazwa pozycji HDI: rodzaj + receptura (domyślnie), sam rodzaj albo
    # sama receptura — życzenie odbiorcy (POLAT vs TRUVA).
    hdi_name_mode: str = "type_recipe"
    # Czy to nazewnictwo obowiązuje także na WZ (ptaszek w kartotece).
    wz_uses_hdi_names: bool = True
    # Własne nazwy receptur dla tego odbiorcy (BEYAZ AFIYET → BEYAZ).
    hdi_recipe_names: List[ClientRecipeName] = []
    halal_supervision: bool = False
    # Produkujemy dla niego także na usługę — w zamówieniu pole „Usługa" przy pozycji.
    uslugi: bool = False

    _wielkie = field_validator("name", "display_name", "dest_name")(nazwa_klienta)
