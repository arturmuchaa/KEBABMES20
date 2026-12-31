"""Kiosk magazynu — pakowanie kartonów i stan pod kaflami ekranu startowego.

Zapis sztuki idzie przez istniejące ścieżki (`pack_unit_into_pallet`,
`scan_unit_into_carton`) — tu żyje tylko decyzja, DO KTÓREGO kartonu.
"""
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from app.auth.audit import _subject_label
from app.services.packing_correction_service import undo_pack
from pydantic import BaseModel, Field

from app.services import magazyn_pakowanie_service as svc
from app.models.reception_checks import PrzyjecieHalaIn
from app.services import mroznia_wazenie_service, przyjecie_hala_service, settings_service, ujecie_kartonu_service
from app.services import mroznia_lokalizacje_service as lokalizacje
from app.logging_config import get_logger

_log = get_logger(__name__)

router = APIRouter(prefix="/api/magazyn", tags=["magazyn"])


class SkanSztuki(BaseModel):
    code: str
    active_id: Optional[str] = None


@router.get("/podsumowanie")
def podsumowanie():
    return svc.podsumowanie_kafli()


@router.get("/pakowanie")
def pakowanie():
    return svc.stan_pakowania()


@router.post("/pakowanie/skan")
def pakowanie_skan(body: SkanSztuki):
    return svc.skanuj_sztuke(body.code, body.active_id)


class SkanKodu(BaseModel):
    code: str


class KorektaPakowania(BaseModel):
    code: str
    container_id: str


@router.post("/pakowanie/cofnij")
def cofnij_pakowanie(body: KorektaPakowania, request: Request):
    return undo_pack(body.code, body.container_id,
                     _subject_label(getattr(request.state, "subject", None)) or "")


@router.post("/mroznia/karton")
def mroznia_karton(body: SkanKodu):
    """Karta pełnego kartonu magazynowego = wjazd do mroźni."""
    return svc.wstaw_karton_do_mrozni(body.code)


@router.get("/mroznia/kartony")
def mroznia_kartony():
    return svc.kartony_w_mrozni()


class Lokalizacja(BaseModel):
    kind: Literal['order', 'stock', 'waiting']
    container_id: str
    slot: str
    rotation: Literal[0, 90] = 0
    expected_revision: Optional[str] = None


@router.get('/mroznia/plan')
def mroznia_plan():
    return lokalizacje.plan()


@router.put('/mroznia/lokalizacja')
def mroznia_lokalizacja(body: Lokalizacja, request: Request):
    return lokalizacje.save(body.kind, body.container_id, body.slot, body.rotation,
                           body.expected_revision, _operator(request))


class KartonDoZamiany(BaseModel):
    kind: Literal['order', 'stock', 'waiting']
    container_id: str = Field(min_length=1)
    expected_revision: str = Field(min_length=1)


class ZamianaMiejsc(BaseModel):
    first: KartonDoZamiany
    second: KartonDoZamiany


@router.post('/mroznia/zamiana')
def mroznia_zamiana(body: ZamianaMiejsc, request: Request):
    return lokalizacje.swap(body.first.kind, body.first.container_id, body.first.expected_revision,
                           body.second.kind, body.second.container_id, body.second.expected_revision, _operator(request))


class ZajeteMiejsce(BaseModel):
    slot: str
    description: str = Field(default='', max_length=160)
    expected_revision: Optional[str] = None


class ZwolnienieMiejsca(BaseModel):
    slot: str
    expected_revision: str


@router.put('/mroznia/zajete')
def mroznia_zajete(body: ZajeteMiejsce, request: Request):
    return lokalizacje.block(body.slot, body.description, body.expected_revision, _operator(request))


@router.post('/mroznia/zajete/zwolnij')
def mroznia_zwolnij(body: ZwolnienieMiejsca):
    return lokalizacje.unblock(body.slot, body.expected_revision)


# ── Przyjęcie dostawy z rampy (25.12.2026) ──────────────────────────────────

@router.get("/przyjecia")
def przyjecia():
    """Dostawy zapisane przez biuro, które czekają na magazyn, i dzisiaj przyjęte."""
    return przyjecie_hala_service.lista()


@router.get("/przyjecia/historia")
def przyjecia_historia():
    """Przyjęcia zapisane w ostatnich dniach — tylko podgląd."""
    return przyjecie_hala_service.historia()


@router.get("/przyjecia/osoby")
def przyjecia_osoby():
    return przyjecie_hala_service.osoby()


@router.post("/przyjecia/{reception_id}")
def przyjmij_dostawe(reception_id: str, body: PrzyjecieHalaIn):
    return przyjecie_hala_service.przyjmij(reception_id, body)


# ── Ważenie pełnego kartonu przy wjeździe do mroźni (29.09.2026) ───────────

def _operator(request: Request) -> str:
    s = getattr(request.state, "subject", None)
    if isinstance(s, dict) and s.get("name"):
        return str(s["name"])
    return _subject_label(s) or ""


class ZapisPalet(BaseModel):
    pallets: list


class Wazenie(BaseModel):
    code: str
    pallet_type_id: str
    gross_kg: float
    mode: str = "auto"
    dolozone: bool = False  # ujęte sztuki wróciły do kartonu (22.12.2026)


@router.get("/mroznia/palety")
def mroznia_palety():
    return {"pallets": settings_service.get_pallet_types()}


@router.put("/mroznia/palety")
def mroznia_palety_zapis(body: ZapisPalet):
    try:
        return {"pallets": settings_service.save_pallet_types(body.pallets)}
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/mroznia/sprawdz")
def mroznia_sprawdz(body: SkanKodu, request: Request):
    """Co to za karton, czy pełny (= ważenie obowiązkowe), netto i skład."""
    wynik = mroznia_wazenie_service.sprawdz(body.code)
    # „Nieznana kartka" wraca jako 200 z result=INVALID, więc bez tego wpisu
    # w logu nie zostaje żaden ślad nieudanego skanu w mroźni.
    _log.info("magazyn.mroznia.sprawdz", extra={
        "kod": (body.code or "")[:120], "wynik": wynik.get("result"),
        "status_kartonu": wynik.get("status"), "carton_no": wynik.get("cartonNo"),
        "order_no": wynik.get("orderNo"), "pallet_no": wynik.get("palletNo"),
        "operator": _operator(request)})
    return wynik


@router.post("/mroznia/wazenie")
def mroznia_wazenie(body: Wazenie, request: Request):
    return mroznia_wazenie_service.zwaz_i_wstaw(
        body.code, body.pallet_type_id, body.gross_kg, body.mode, _operator(request),
        dolozone=body.dolozone)


@router.get("/mroznia/wazenie/{container_id}")
def mroznia_ostatnie_wazenie(container_id: str):
    w = mroznia_wazenie_service.ostatnie_wazenie(container_id)
    if not w:
        raise HTTPException(404, "Ten karton nie był ważony")
    return w


@router.post("/mroznia/wyjazd")
def mroznia_wyjazd(body: SkanKodu, request: Request):
    """Wyjazd kartonu z mroźni do pakowania (poprawki)."""
    return mroznia_wazenie_service.wyjedz_z_mrozni(body.code, _operator(request))


@router.post("/zaladunek/zmniejsz-karton")
def zmniejsz_karton(body: SkanKodu, request: Request):
    """„Nie ma z czego dołożyć" przy załadunku — karton maleje i wraca na wagę."""
    return ujecie_kartonu_service.zmniejsz_przy_zaladunku(body.code, _operator(request))


@router.get("/mroznia/wazenia")
def mroznia_wazenia():
    return mroznia_wazenie_service.wazenia_w_mrozni()


# ── Wydanie pojedynczych sztuk (30.09.2026) ────────────────────────────────
# Kiosk: klient → skan sztuk (schodzą z kartonów) → przekaż do biura.
# Biuro wystawia WZ przez /api/dispatches/{id}/close, potem HDI i CMR.

from app.services import wydanie_sztuk_service as wydanie_sztuk  # noqa: E402
from app.services import wezwanie_zaladunku_service as wezwanie
from app.services import wyjazd_sztuk_service as wyjazd_sztuk


class NoweWydanieSztuk(BaseModel):
    client_id: str
    pickup: str
    vehicle_id: Optional[str] = None


class SkanWydania(BaseModel):
    code: str


class CofnijSztuke(BaseModel):
    unit_id: str


@router.get("/wydanie-sztuk/klienci")
def wydanie_sztuk_klienci():
    return wydanie_sztuk.klienci()


@router.get("/wydanie-sztuk")
def wydanie_sztuk_otwarte():
    return wydanie_sztuk.otwarte()


@router.get("/wydanie-sztuk/do-wystawienia")
def wydanie_sztuk_do_wystawienia():
    return wydanie_sztuk.do_wystawienia()


@router.post("/wydanie-sztuk")
def wydanie_sztuk_zaloz(body: NoweWydanieSztuk, request: Request):
    return wydanie_sztuk.zaloz(body.client_id, body.pickup, body.vehicle_id, _operator(request))


@router.get("/wydanie-sztuk/{dispatch_id}")
def wydanie_sztuk_szczegoly(dispatch_id: str):
    return wydanie_sztuk.szczegoly(dispatch_id)


@router.post("/wydanie-sztuk/{dispatch_id}/skan")
def wydanie_sztuk_skan(dispatch_id: str, body: SkanWydania, request: Request):
    return wydanie_sztuk.skanuj(dispatch_id, body.code, _operator(request))


@router.post("/wydanie-sztuk/{dispatch_id}/cofnij")
def wydanie_sztuk_cofnij(dispatch_id: str, body: CofnijSztuke):
    return wydanie_sztuk.cofnij(dispatch_id, body.unit_id)


@router.post("/wydanie-sztuk/{dispatch_id}/przekaz")
def wydanie_sztuk_przekaz(dispatch_id: str, request: Request):
    return wydanie_sztuk.przekaz_do_biura(dispatch_id, _operator(request))


@router.delete("/wydanie-sztuk/{dispatch_id}")
def wydanie_sztuk_porzuc(dispatch_id: str):
    return wydanie_sztuk.porzuc(dispatch_id)


# ── Wyjazd sztuk i auto pod rampą (31.12.2026) ──────────────────────────────

class WyborPartii(BaseModel):
    pozycja_id: str
    goods_id: str
    pallet_id: Optional[str] = None
    qty: int


class BezPartii(BaseModel):
    pozycja_id: str
    qty: int


class TowarWyjazdu(BaseModel):
    id: str
    jest: bool


class ZmianaIlosci(BaseModel):
    id: str
    qty: float
    powod: str


class Zaladowane(BaseModel):
    niepelny: bool = False


class UwagaBraku(BaseModel):
    uwaga: str = ""


@router.get("/wyjazdy")
def wyjazdy_hala():
    """Wszystko, na co magazyn ma dzwonek: wyjazdy sztuk i auta, które podjechały."""
    return {"sztuki": wyjazd_sztuk.na_hale(), "auta": wezwanie.oczekujace()}


@router.post("/wyjazdy/auto/{vehicle_id}/odbierz")
def wyjazdy_odbierz(vehicle_id: str, request: Request):
    return wezwanie.odbierz(vehicle_id, _operator(request))


@router.get("/wyjazdy/{wyjazd_id}")
def wyjazd_hala(wyjazd_id: str):
    return wyjazd_sztuk.szczegoly(wyjazd_id)


@router.post("/wyjazdy/{wyjazd_id}/skan")
def wyjazd_skan(wyjazd_id: str, body: SkanWydania):
    return wyjazd_sztuk.skanuj(wyjazd_id, body.code)


@router.post("/wyjazdy/{wyjazd_id}/partia")
def wyjazd_partia(wyjazd_id: str, body: WyborPartii):
    return wyjazd_sztuk.wybierz(wyjazd_id, body.pozycja_id, body.goods_id, body.pallet_id, body.qty)


@router.post("/wyjazdy/{wyjazd_id}/bez-partii")
def wyjazd_bez_partii(wyjazd_id: str, body: BezPartii):
    return wyjazd_sztuk.bez_partii(wyjazd_id, body.pozycja_id, body.qty)


@router.delete("/wyjazdy/{wyjazd_id}/partia/{wiersz_id}")
def wyjazd_cofnij(wyjazd_id: str, wiersz_id: str):
    return wyjazd_sztuk.cofnij(wyjazd_id, wiersz_id)


@router.post("/wyjazdy/{wyjazd_id}/towar")
def wyjazd_towar(wyjazd_id: str, body: TowarWyjazdu):
    return wyjazd_sztuk.ustaw_towar(wyjazd_id, body.id, body.jest)


@router.post("/wyjazdy/{wyjazd_id}/ilosc")
def wyjazd_ilosc(wyjazd_id: str, body: ZmianaIlosci, request: Request):
    return wyjazd_sztuk.zmien_ilosc(wyjazd_id, body.id, body.qty, body.powod, _operator(request))


@router.post("/wyjazdy/{wyjazd_id}/brak")
def wyjazd_brak(wyjazd_id: str, body: UwagaBraku, request: Request):
    return wyjazd_sztuk.zglos_brak(wyjazd_id, body.uwaga, _operator(request))


@router.post("/wyjazdy/{wyjazd_id}/zaladowane")
def wyjazd_zaladowane(wyjazd_id: str, body: Zaladowane, request: Request):
    return wyjazd_sztuk.zaladuj(wyjazd_id, body.niepelny, _operator(request))
