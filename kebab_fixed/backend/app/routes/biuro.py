"""Zamówienia z biura (PROTRIMA) — kurs, wyjazd kartonem, przeniesienie sztuk i palet, usunięcie kartonu.

Prefiks `/api/biuro` nie ma własnej reguły w `auth/permissions.py`, więc
obowiązuje domyślna: wyłącznie konta biura.
"""
from typing import List, Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.auth.audit import _subject_label
from app.services import biuro_zamowienia_service as svc
from app.services import statusy_dnia_service as statusy
from app.services import ujecie_kartonu_service as ujecie
from app.services import wspolny_karton_service as wspolny
from app.services import wyrob_przeniesienie_service as wyrob

router = APIRouter(prefix="/api/biuro", tags=["biuro"])


def _operator(request: Request) -> str:
    s = getattr(request.state, "subject", None)
    if isinstance(s, dict) and s.get("name"):
        return str(s["name"])
    return _subject_label(s) or "biuro"


class ZakonczKurs(BaseModel):
    partial_confirmation: Optional[str] = None


class Wyjazd(BaseModel):
    vehicle_id: str
    container_ids: List[str]
    partial_confirmation: Optional[str] = None


class PozycjaPrzeniesienia(BaseModel):
    line_id: str
    qty: int = Field(ge=0)
    target_line_id: str = ""
    change_packaging: bool = False


class PrzeniesieniePalet(BaseModel):
    pallet_ids: List[str]
    target_order_id: str = ""
    new_delivery_date: str = ""


class SztukiDostawy(BaseModel):
    line_id: str
    qty: int = Field(ge=0)


class PodzialDostaw(BaseModel):
    pallet_ids: List[str] = []
    lines: List[SztukiDostawy] = []
    delivery_date: str = ""


class NaMagazyn(BaseModel):
    pallet_ids: List[str]
    zrodlo: str = ""


class PrzypiszZMagazynu(BaseModel):
    orphan_id: str
    line_id: str


class Przeniesienie(BaseModel):
    target_order_id: str
    zrodlo: str
    items: List[PozycjaPrzeniesienia]


class WspolnyKarton(BaseModel):
    target_order_id: str
    sposob: str                 # z_kartonu | dokladam
    zrodlo: str = "zmniejsz"
    items: List[PozycjaPrzeniesienia]


class Ujecie(BaseModel):
    target_order_id: str
    tryb: str
    items: List[SztukiDostawy]


class DecyzjaUjecia(BaseModel):
    decyzja: str


class SztukiWyrobu(BaseModel):
    goods_id: str
    qty: int = Field(ge=0)


class PrzeniesienieWyrobu(BaseModel):
    items: List[SztukiWyrobu]


@router.post("/zamowienia/{order_id}/przenies-wyrob")
def przenies_wyrob(order_id: str, dto: PrzeniesienieWyrobu, request: Request):
    """Sztuki z wyrobu gotowego do tego zamówienia — bez tworzenia kartonu."""
    return wyrob.przenies_wyrob(order_id, [i.model_dump() for i in dto.items], _operator(request))


@router.get("/kursy-otwarte")
def kursy_otwarte():
    return svc.kursy_otwarte()


@router.get("/statusy-dnia")
def statusy_dnia():
    """Kropki działów na Pulpicie: w trakcie, przerwa, zakończone, nie rozpoczęte."""
    return statusy.statusy_dnia()


@router.get("/zaladunek-na-zywo")
def zaladunek_na_zywo():
    return svc.zaladunek_na_zywo()


@router.post("/kursy/{vehicle_id}/zakoncz")
def zakoncz_kurs(vehicle_id: str, body: ZakonczKurs, request: Request):
    return svc.zakoncz_kurs(vehicle_id, _operator(request), body.partial_confirmation)


@router.get("/zamowienia/{order_id}/kartony-do-wyjazdu")
def kartony_do_wyjazdu(order_id: str):
    return svc.kartony_do_wyjazdu(order_id)


@router.post("/zamowienia/{order_id}/wyjazd")
def wyjazd(order_id: str, body: Wyjazd, request: Request):
    return svc.wyjazd_z_biura(order_id, body.vehicle_id, body.container_ids,
                              _operator(request), body.partial_confirmation)


@router.get("/palety/{pallet_id}/przeniesienie")
def cele_przeniesienia(pallet_id: str):
    return svc.cele_przeniesienia(pallet_id)


@router.post("/palety/{pallet_id}/przeniesienie")
def przenies(pallet_id: str, body: Przeniesienie, request: Request):
    return svc.przenies_sztuki(pallet_id, body.target_order_id,
                               [i.model_dump() for i in body.items], body.zrodlo, _operator(request))


@router.post("/palety/{pallet_id}/wspolny")
def wspolny_dolacz(pallet_id: str, body: WspolnyKarton, request: Request):
    """Sztuki innego klienta w tym samym kartonie — jeden numer i jedna kartka, dokumenty osobne."""
    return wspolny.dolacz(pallet_id, body.target_order_id, [i.model_dump() for i in body.items],
                          body.sposob, body.zrodlo, _operator(request))


@router.post("/palety/{pallet_id}/wspolny/rozdziel")
def wspolny_rozdziel(pallet_id: str, request: Request):
    return wspolny.rozdziel(pallet_id, _operator(request))


@router.get("/palety/{pallet_id}/ujecie")
def ujecie_opcje(pallet_id: str):
    return ujecie.opcje(pallet_id)


@router.post("/palety/{pallet_id}/ujecie")
def ujmij(pallet_id: str, body: Ujecie, request: Request):
    """Sztuki ze spakowanego kartonu dla innego zamówienia — karton zostaje, nowy nie powstaje."""
    return ujecie.ujmij(pallet_id, body.target_order_id, [i.model_dump() for i in body.items], body.tryb,
                        _operator(request))


@router.post("/palety/{pallet_id}/ujecie/decyzja")
def ujecie_decyzja(pallet_id: str, body: DecyzjaUjecia, request: Request):
    return ujecie.rozstrzygnij(pallet_id, body.decyzja, _operator(request))


@router.post("/zamowienia/{order_id}/przenies-palety")
def przenies_palety(order_id: str, body: PrzeniesieniePalet, request: Request):
    """Całe palety (także zważone) do innego zamówienia klienta albo do nowego — kartki działają dalej."""
    from app.services.order_pallet_move_service import przenies_palety as przenies_cale
    return przenies_cale(order_id, body.pallet_ids, body.target_order_id, body.new_delivery_date, _operator(request))


@router.post("/zamowienia/{order_id}/podziel")
def podziel_na_dostawy(order_id: str, body: PodzialDostaw, request: Request):
    """Podział na dostawy: palety i/lub nierozpisane sztuki do nowego zamówienia z datą."""
    from app.services.dostawy_service import podziel_zamowienie
    return podziel_zamowienie(order_id, body.pallet_ids, {l.line_id: l.qty for l in body.lines},
                              body.delivery_date, _operator(request))


@router.post("/zamowienia/{order_id}/na-magazyn")
def na_magazyn(order_id: str, body: NaMagazyn, request: Request):
    """Odłóż palety do poczekalni — karton i mroźnia zostają, dołączą do następnego zamówienia."""
    from app.services.dostawy_service import odloz_na_magazyn
    return odloz_na_magazyn(order_id, body.pallet_ids, body.zrodlo, _operator(request))


@router.get("/zamowienia/{order_id}/magazyn-propozycje")
def magazyn_propozycje(order_id: str):
    """Kartony z magazynu różniące się od pozycji tylko tuleją — do pytania „przypisać?”."""
    from app.services.dostawy_service import propozycje_z_magazynu
    return propozycje_z_magazynu(order_id)


@router.post("/zamowienia/{order_id}/magazyn-przypisz")
def magazyn_przypisz(order_id: str, body: PrzypiszZMagazynu, request: Request):
    from app.services.dostawy_service import przypisz_z_magazynu
    return przypisz_z_magazynu(order_id, body.orphan_id, body.line_id, _operator(request))


@router.delete("/kartony-magazynowe/{carton_id}")
def usun_karton(carton_id: str, request: Request):
    return svc.usun_karton_magazynowy(carton_id, _operator(request))
