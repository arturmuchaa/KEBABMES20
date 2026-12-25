"""Śledzenie partii wstecz i do przodu — API dla PROTRIMA (tylko odczyt)."""
from datetime import date
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from app.services.sledzenie.szukaj import szukaj as _szukaj
from app.services.sledzenie.wynik import policz

router = APIRouter(prefix="/api/sledzenie", tags=["sledzenie"])


@router.get("/szukaj")
def szukaj(q: str = Query("")):
    return _szukaj(q)


@router.get("/wynik")
def wynik(typ: str, klucz: str):
    return policz(typ, klucz)


@router.get("/braki")
def braki(od: date, do: date):
    from app.services.sledzenie.braki import braki as _braki
    return _braki(od.isoformat(), do.isoformat())


@router.get("/dostawy")
def dostawy(typ: str, klucz: str):
    from app.services.sledzenie.karta_dostawy import dostawy_dla
    return dostawy_dla(typ, klucz)


@router.get("/karta-dostawy")
def karta(przyjecie: str):
    from app.services.sledzenie.karta_dostawy import karta_dostawy
    return karta_dostawy(przyjecie)


# ── Komplet dokumentów partii dla weterynarii ──
@router.get("/teczka")
def teczka(typ: str, klucz: str):
    from app.services.sledzenie.teczka import teczka as _teczka
    return _teczka(typ, klucz)


def _pdf(rob) -> Response:
    try:
        return Response(rob(), media_type="application/pdf", headers={"Cache-Control": "no-store"})
    except RuntimeError as exc:
        raise HTTPException(500, str(exc))


def _strona(czesc: str, tytul: str, **pola: str) -> Response:
    from app.services.sledzenie.teczka import pdf_strony
    return _pdf(lambda: pdf_strony(f"/office/sledzenie/druk?{urlencode({'czesc': czesc, **pola})}", tytul))


@router.get("/teczka/raport/pdf")
def teczka_raport(typ: str, klucz: str):
    from app.services.sledzenie.teczka import TYTUL_RAPORTU
    policz(typ, klucz)  # 404/409 zamiast pustej kartki
    return _strona("raport", TYTUL_RAPORTU, typ=typ, klucz=klucz)


@router.get("/teczka/karta-dostawy/pdf")
def teczka_dostawa(przyjecie: str):
    from app.services.sledzenie.teczka import TYTUL_DOSTAWY
    return _strona("dostawa", TYTUL_DOSTAWY, przyjecie=przyjecie)


@router.get("/teczka/karta-pk/pdf")
def teczka_karta(data: date, receptura: str):
    from app.services.sledzenie.teczka import TYTUL_KARTY
    return _strona("karta-pk", TYTUL_KARTY, data=data.isoformat(), receptura=receptura)


@router.get("/teczka/wz/{wz_id}/pdf")
def teczka_wz(wz_id: str):
    """WZ/WM bez cen i bez rozliczeń klienta."""
    from app.services.pdf_zapas import pdf_dokumentu
    return _pdf(lambda: pdf_dokumentu("wz-bez-cen", wz_id))
