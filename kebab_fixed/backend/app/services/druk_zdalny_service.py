"""Druk z telefonu na drukarce w biurze (2.01.2027).

Telefon zleca, a PROTRIMA na potwierdzonym komputerze sama pyta o zlecenia, pobiera PDF
swoim kontem i drukuje. Zlecenie wydawane jest raz: gdy nie wiadomo, czy papier wyszedł,
decyduje człowiek. Spec: docs/superpowers/specs/2027-01-02-druk-z-telefonu-design.md
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_one, execute, query_all, query_one, transaction
from app.live_schema import KANAL
from app.logging_config import get_logger
from app.services import druk_rejestr_service
from app.utils.ids import cuid

logger = get_logger(__name__)

#: Komputer pyta co 15 s i na każdy sygnał `druk`; lista w telefonie wysyła taki sygnał.
GOTOWY_S = 40
WAZNE = "10 minutes"      # potem nic nie wychodzi, żeby rano nie drukowały się wczorajsze papiery
NIEPEWNE = "3 minutes"    # tyle czekamy na wynik od komputera
MAX_DOKUMENTOW, MAX_KOPII, MAX_PLIK = 60, 10, 15 * 1024 * 1024

#: Etykiety i kartki palet drukuje tylko biuro na miejscu (decyzja właściciela).
RODZAJE = {"faktura", "wz", "wm", "cmr", "hdi", "wz-pojemniki", "rozrachunki", "inne"}
_ID = r"[A-Za-z0-9_-]+"
_ADRES = re.compile(rf"/(?:(?:wz|hdi|cmr|faktury-subiekt|containers/docs)/{_ID}/pdf"
                    rf"|rozliczenia/klient/{_ID}/(?:zestawienie|historia)/pdf)(?:\?[A-Za-z0-9_=&-]*)?")

_STAN = f"""CASE WHEN z.stan='czeka' AND z.utworzono <= now() - interval '{WAZNE}' THEN 'wygaslo'
                 WHEN z.stan='drukuje' AND z.pobrano <= now() - interval '{NIEPEWNE}' THEN 'niepewne'
                 ELSE z.stan END"""


def _tekst(v: Any, ile: int) -> str:
    return " ".join(str(v or "").split())[:ile]


# ── Komputery ──────────────────────────────────────────────────────────

def potwierdz(komputer: str, nazwa: str, drukarka: str, subiekt: bool, kto: str) -> Dict[str, Any]:
    komputer, nazwa = _tekst(komputer, 80), _tekst(nazwa, 60)
    if not komputer:
        raise HTTPException(400, "Nie udało się odczytać nazwy tego komputera")
    execute("""INSERT INTO druk_komputery (id, nazwa, drukarka, subiekt, potwierdzil) VALUES (%s,%s,%s,%s,%s)
               ON CONFLICT (id) DO UPDATE SET nazwa=EXCLUDED.nazwa, drukarka=EXCLUDED.drukarka, subiekt=EXCLUDED.subiekt,
                 potwierdzil=EXCLUDED.potwierdzil, potwierdzono=now()""",
            (komputer, nazwa or komputer, _tekst(drukarka, 200), bool(subiekt), kto or ""))
    logger.info("druk_zdalny.potwierdzony", extra={"komputer": komputer, "kto": kto})
    return {"ok": True}


def wylacz(komputer: str) -> Dict[str, Any]:
    with transaction() as conn:
        cx_execute(conn, "DELETE FROM druk_komputery WHERE id=%s", (komputer,))
        cx_execute(conn, "UPDATE druk_zlecenia SET stan='anulowane', powod='Na komputerze wyłączono druk z telefonu', zakonczono=now() "
                         "WHERE komputer_id=%s AND stan='czeka'", (komputer,))
    return {"ok": True}


def komputery() -> List[Dict[str, Any]]:
    """Lista dla telefonu. Sygnał budzi komputery, więc przy następnym pytaniu widać, kto naprawdę jest."""
    rows = query_all("""SELECT id, nazwa, subiekt, COALESCE(ostatnio > now() - make_interval(secs => %s), false) AS gotowy
                          FROM druk_komputery ORDER BY subiekt DESC, lower(nazwa), id""", (GOTOWY_S,))
    execute("SELECT pg_notify(%s, 'druk')", (KANAL,))
    return rows


def pobierz(komputer: str) -> Dict[str, Any]:
    """Komputer mówi „jestem” i dostaje najstarsze swoje zlecenie, każde raz."""
    with transaction() as conn:
        k = cx_query_one(conn, "UPDATE druk_komputery SET ostatnio=now() WHERE id=%s RETURNING nazwa", (komputer,))
        if not k:
            return {"potwierdzony": False, "nazwa": "", "zlecenie": None}
        z = cx_query_one(conn, f"""UPDATE druk_zlecenia SET stan='drukuje', pobrano=now(), proba=proba+1, powod=NULL
                WHERE id = (SELECT id FROM druk_zlecenia WHERE komputer_id=%s AND stan='czeka' AND utworzono > now() - interval '{WAZNE}'
                             ORDER BY utworzono, paczka, lp LIMIT 1 FOR UPDATE SKIP LOCKED)
            RETURNING id, proba, rodzaj, tytul, url, kopie, zlecil""", (komputer,))
    if z and not z["url"]:
        z["url"] = f"/druk/zlecenia/{z['id']}/pdf"
    return {"potwierdzony": True, "nazwa": k["nazwa"], "zlecenie": z}


# ── Zlecenia ───────────────────────────────────────────────────────────

def _gotowy(conn, komputer: str) -> None:
    k = cx_query_one(conn, "SELECT nazwa, COALESCE(ostatnio > now() - make_interval(secs => %s), false) AS gotowy "
                           "FROM druk_komputery WHERE id=%s", (GOTOWY_S, komputer))
    if not k:
        raise HTTPException(404, "Ten komputer nie drukuje z telefonu. Wybierz inny z listy")
    if not k["gotowy"]:
        raise HTTPException(409, f"{k['nazwa']} nie odpowiada. Włącz na nim PROTRIMĘ i zaloguj się")


def _wstaw(conn, komputer: str, paczka_id: str, lp: int, rodzaj: str, tytul: str, kopie: int, kto: str,
           url: Optional[str] = None, pdf: Optional[bytes] = None) -> None:
    cx_execute(conn, """INSERT INTO druk_zlecenia (id, paczka, lp, komputer_id, rodzaj, tytul, url, pdf, kopie, zlecil)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
               (cuid(), paczka_id, lp, komputer, rodzaj, _tekst(tytul, 120) or "Dokument", url, pdf, kopie, kto or ""))


def _nowa_paczka(conn, paczka_id: str) -> bool:
    """Druga prośba z tym samym numerem (podwójne dotknięcie, ponowione połączenie) niczego nie dodaje."""
    cx_execute(conn, "SELECT pg_advisory_xact_lock(hashtext(%s))", ("druk:" + paczka_id,))
    return not cx_query_one(conn, "SELECT 1 AS x FROM druk_zlecenia WHERE paczka=%s LIMIT 1", (paczka_id,))


def zlec(komputer: str, dokumenty: List[Dict[str, Any]], kto: str, paczka_id: str) -> List[Dict[str, Any]]:
    paczka_id = _tekst(paczka_id, 80) or cuid()
    if not dokumenty or len(dokumenty) > MAX_DOKUMENTOW:
        raise HTTPException(400, "Zaznacz dokumenty do wydruku")
    for d in dokumenty:
        if d.get("rodzaj") not in RODZAJE:
            raise HTTPException(400, "Tego dokumentu nie można drukować z telefonu")
        if not _ADRES.fullmatch(d.get("url") or ""):
            raise HTTPException(400, "Nieprawidłowy adres dokumentu")
        if not 1 <= int(d.get("kopie") or 0) <= MAX_KOPII:
            raise HTTPException(400, f"Liczba kopii: od 1 do {MAX_KOPII}")
    with transaction() as conn:
        if _nowa_paczka(conn, paczka_id):
            _gotowy(conn, komputer)
            for lp, d in enumerate(dokumenty):
                _wstaw(conn, komputer, paczka_id, lp, d["rodzaj"], d.get("tytul") or "", int(d["kopie"]), kto, url=d["url"])
            logger.info("druk_zdalny.zlecone", extra={"komputer": komputer, "ile": len(dokumenty), "kto": kto})
    return paczka(paczka_id)


def zlec_plik(komputer: str, pdf: bytes, tytul: str, kto: str, paczka_id: str, kopie: int = 1) -> List[Dict[str, Any]]:
    """Gotowy PDF spoza programu, tylko z serwera (nie ma do tego ścieżki w API)."""
    if not pdf.startswith(b"%PDF") or len(pdf) > MAX_PLIK:
        raise HTTPException(400, "Nieprawidłowy plik PDF")
    with transaction() as conn:
        if _nowa_paczka(conn, paczka_id):
            _gotowy(conn, komputer)
            _wstaw(conn, komputer, paczka_id, 0, "inne", tytul, kopie, kto, pdf=pdf)
    return paczka(paczka_id)


def paczka(paczka_id: str) -> List[Dict[str, Any]]:
    return query_all(f"""SELECT z.id, z.tytul, z.rodzaj, z.kopie, {_STAN} AS stan, COALESCE(z.powod,'') AS powod,
                                COALESCE(k.nazwa, z.komputer_id) AS komputer
                           FROM druk_zlecenia z LEFT JOIN druk_komputery k ON k.id=z.komputer_id
                          WHERE z.paczka=%s ORDER BY z.lp""", (paczka_id,))


def plik(zlecenie_id: str) -> bytes:
    r = query_one("SELECT pdf FROM druk_zlecenia WHERE id=%s AND pdf IS NOT NULL", (zlecenie_id,))
    if not r:
        raise HTTPException(404, "Nie ma już tego pliku")
    return bytes(r["pdf"])


def wynik(zlecenie_id: str, proba: int, ok: bool, powod: str = "", drukarka: str = "", zasobnik: str = "",
          stron: Optional[int] = None) -> Dict[str, Any]:
    """Odpowiedź komputera. Spóźniona, z poprzedniej próby, niczego nie zmienia."""
    z = query_one("""UPDATE druk_zlecenia SET stan=%s, powod=%s, zakonczono=now(), pdf=CASE WHEN %s THEN NULL ELSE pdf END
                      WHERE id=%s AND proba=%s AND stan='drukuje'
                  RETURNING id, rodzaj, tytul, kopie, komputer_id, zlecil""",
                  ("wydrukowane" if ok else "blad", None if ok else (_tekst(powod, 300) or "Nie udało się wydrukować"), bool(ok), zlecenie_id, proba))
    if not z:
        return {"ok": False}
    if ok:
        druk_rejestr_service.zapisz({"rodzaj": z["rodzaj"], "tytul": z["tytul"], "klientId": f"{z['id']}-{proba}", "drukarka": drukarka,
                                     "zasobnik": zasobnik, "kopie": z["kopie"], "stron": stron, "komputer": z["komputer_id"]},
                                    f"{z['zlecil']} (z telefonu)")
    else:
        logger.warning("druk_zdalny.blad", extra={"zlecenie": zlecenie_id, "powod": powod})
    return {"ok": True}


def _zmien(zlecenie_id: str, stany: str, ustaw: str) -> Dict[str, Any]:
    if not query_one(f"UPDATE druk_zlecenia z SET {ustaw} WHERE z.id=%s AND {_STAN} IN ({stany}) RETURNING z.id", (zlecenie_id,)):
        raise HTTPException(409, "Stan wydruku już się zmienił. Odśwież i sprawdź jeszcze raz")
    return {"ok": True}


def ponow(zlecenie_id: str) -> Dict[str, Any]:
    return _zmien(zlecenie_id, "'blad','wygaslo','niepewne','anulowane'", "stan='czeka', utworzono=now(), powod=NULL, zakonczono=NULL")


def wyszlo(zlecenie_id: str) -> Dict[str, Any]:
    return _zmien(zlecenie_id, "'niepewne'", "stan='wydrukowane', zakonczono=now(), pdf=NULL")


def anuluj(paczka_id: str) -> Dict[str, Any]:
    execute("UPDATE druk_zlecenia SET stan='anulowane', zakonczono=now() WHERE paczka=%s AND stan='czeka'", (paczka_id,))
    return {"ok": True}
