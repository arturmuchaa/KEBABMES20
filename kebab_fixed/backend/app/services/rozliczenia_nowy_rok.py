"""Rozrachunki od nowego roku: stan wszystkich klientów na 1 stycznia 2027.

Biuro przegląda klientów po kolei: program podstawia dokumenty, które już zna
(WZ i faktury sprzed 1 stycznia, z tym, co po wpłatach zostało do zapłaty),
a biuro poprawia kwoty, dopisuje starsze dokumenty albo zaznacza zero.

Do `zacznij` wszystko jest ROBOCZE (`rozl_nowy_rok`) — bieżące salda się nie
zmieniają. `zacznij` w jednej transakcji zapisuje te stany jako zaległe
dokumenty (`zrodlo='otwarcie'`) i nadpłaty, po czym przesuwa datę startu.
Dokumenty i wpłaty sprzed startu zostają w bazie, tylko nie wchodzą do ksiąg
(`rozliczenia_service._zbuduj`).

Dokument albo wpłata, które doszły po zapisaniu klienta, zmieniają `odcisk`
znanych dokumentów — klient wraca do sprawdzenia, a `zacznij` odmawia.
"""
from __future__ import annotations

import hashlib
import json
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, query_all, transaction
from app.logging_config import get_logger
from app.services import rozliczenia_service as svc
from app.services.rozliczenia_wz import (START_KEY, _data_startu_cx, data_startu, historia,
                                         synchronizuj_wz, zablokuj_ksiege_wz)
from app.utils.ids import cuid

logger = get_logger(__name__)

NOWY_START = date(2027, 1, 1)
#: Klient z zamówieniem z tylu dni jest na liście, nawet gdy nie ma żadnego dokumentu.
DNI_ZAMOWIEN = 90
_POWOD = "przeniesione do stanu na 01.01.2027"


def _znane(klient: dict) -> tuple[list[dict], dict[str, float], list[str]]:
    """Dokumenty klienta sprzed nowego startu z tym, co zostało do zapłaty
    na koniec 31 grudnia (`zostalo` None = brak kwoty), nadpłaty ksiąg i numery pozycji w innej
    walucie niż klient (nie wchodzą do sald — biuro musi je zobaczyć)."""
    k = svc.ksiegi_klienta(klient["id"], na_dzien=NOWY_START - timedelta(days=1))
    wynik = [{"id": d["id"], "ksiega": ks, "numer": d["numer"], "data": d["data"].isoformat(),
              "termin": d["termin"].isoformat(), "kwota": svc._f(d["kwota"]),
              "zostalo": svc._f(d["zostalo"])}
             for ks in svc.KSIEGI for d in k[ks]["dokumenty"]]
    wynik += [{"id": r["id"], "ksiega": r["ksiega"], "numer": r["numer"],
               "data": r["data_dok"].isoformat(), "termin": r["termin"].isoformat(),
               "kwota": None, "zostalo": None}
              for r in k["czeka_na_ceny"] + k["bez_kwoty"] if r["data_dok"] < NOWY_START]
    wynik.sort(key=lambda d: (d["ksiega"], d["data"], d["numer"], d["id"]))
    return wynik, {ks: svc._f(k[ks]["nadplata"]) for ks in svc.KSIEGI}, \
        [r["numer"] for r in k["inna_waluta"] if r["data"] < NOWY_START]


def _odcisk(klient: dict, znane: list[dict], nadplata: dict) -> str:
    dane = [klient["settlement_currency"], nadplata,
            [[d["id"], d["numer"], d["kwota"], d["zostalo"]] for d in znane]]
    return hashlib.sha1(json.dumps(dane, sort_keys=True).encode()).hexdigest()


def _wiersz(klient: dict, zapis: Optional[dict]) -> dict:
    znane, nadplata, inna = _znane(klient)
    odcisk = _odcisk(klient, znane, nadplata)
    dane = (zapis or {}).get("dane") or {}
    stan = "czeka" if zapis is None else "wpisany" if dane["odcisk"] == odcisk else "sprawdz"
    dokumenty = [{**d, "reczny": False, "nowy": False} for d in znane]
    if zapis is not None:
        zapisane = {d["id"]: d for d in dane["dokumenty"]}
        for d in dokumenty:
            z = zapisane.get(d["id"])
            # Zmieniona kwota albo nowa wpłata: liczy się świeża wartość, nie wpis sprzed zmiany.
            if z is not None and z["bylo"] == [d["kwota"], d["zostalo"]]:
                d["zostalo"] = z["zostalo"]
                d["termin"] = z["termin"]
            else:
                d["nowy"] = True
        dokumenty += [{**{p: d[p] for p in ("id", "ksiega", "numer", "data", "termin", "zostalo")},
                       "kwota": None, "reczny": True, "nowy": False}
                      for d in dane["dokumenty"] if d["reczny"]]
        if stan == "wpisany":
            nadplata = dane["nadplata"]
    return {"id": klient["id"], "nazwa": svc._nazwa(klient), "waluta": klient["settlement_currency"],
            "termin_wz": klient["rozl_termin_wz"], "termin_fv": klient["rozl_termin_fv"],
            "stan": stan, "odcisk": odcisk, "dokumenty": dokumenty, "nadplata": nadplata,
            "inna_waluta": inna}


def _na_liscie() -> list[dict]:
    """Klienci, którzy muszą mieć stan na 1 stycznia: z czymkolwiek w rozrachunkach
    albo z zamówieniem z ostatnich `DNI_ZAMOWIEN` dni."""
    klienci = query_all(
        svc._SQL_KLIENT + " c WHERE NOT c.rozl_wylaczony AND ("
        " EXISTS (SELECT 1 FROM rozl_dokumenty d WHERE d.client_id=c.id AND d.usuniety_at IS NULL"
        "         AND d.stan_zrodla<>'anulowany' AND NOT d.nie_licz)"
        " OR EXISTS (SELECT 1 FROM rozl_otwarcia o WHERE o.client_id=c.id)"
        " OR EXISTS (SELECT 1 FROM rozl_wplaty w WHERE w.client_id=c.id AND w.usuniety_at IS NULL)"
        " OR EXISTS (SELECT 1 FROM rozl_nowy_rok n WHERE n.client_id=c.id)"
        " OR EXISTS (SELECT 1 FROM client_orders z WHERE z.client_id=c.id"
        "            AND z.created_at > now() - make_interval(days => %s)))", (DNI_ZAMOWIEN,))
    return sorted(klienci, key=lambda k: (svc._nazwa(k).lower(), k["id"]))


def _otwarte() -> None:
    if data_startu() >= NOWY_START:
        raise HTTPException(409, "Rozrachunki od 1 stycznia już działają — zmiany wpisuj na karcie klienta")


def stan(dzis: Optional[date] = None) -> dict:
    if data_startu() >= NOWY_START:
        return {"start": NOWY_START.isoformat(), "rozpoczety": True, "mozna_zaczac": False,
                "bez_kontrahenta": [], "klienci": []}
    synchronizuj_wz()
    zapisy = {r["client_id"]: r for r in query_all("SELECT client_id, dane FROM rozl_nowy_rok")}
    klienci = [_wiersz(k, zapisy.get(k["id"])) for k in _na_liscie()]
    # Po starcie WZ bez wskazanego klienta zniknęłyby z oczu — biuro przypisuje je wcześniej.
    bez = [r["numer"] for r in query_all(
        "SELECT numer FROM rozl_dokumenty WHERE client_id IS NULL AND zrodlo='mes_wz' AND usuniety_at IS NULL "
        "AND stan_zrodla<>'anulowany' AND NOT nie_licz AND data_dok >= %s AND data_dok < %s ORDER BY data_dok, numer",
        (data_startu(), NOWY_START))]
    return {"start": NOWY_START.isoformat(), "rozpoczety": False, "bez_kontrahenta": bez,
            "mozna_zaczac": (dzis or date.today()) >= NOWY_START, "klienci": klienci}


def _dokument(w: Any, znane: dict[str, dict], klient: dict) -> dict:
    if not isinstance(w, dict):
        raise HTTPException(400, "Nieprawidłowy wiersz")
    zn = znane.get(str(w.get("id") or ""))
    numer = zn["numer"] if zn else " ".join(str(w.get("numer") or "").split())
    if not numer:
        raise HTTPException(400, "Podaj numer dokumentu")
    if w.get("zostalo") is None:
        raise HTTPException(400, f"{numer}: wpisz, ile zostało do zapłaty")
    zostalo = svc._kwota(w["zostalo"])
    if zostalo < 0:
        raise HTTPException(400, f"{numer}: kwota nie może być ujemna")
    if zn:
        data, ksiega = date.fromisoformat(zn["data"]), zn["ksiega"]
    else:
        ksiega = svc._ksiega(w.get("ksiega"))
        data = svc._data(w.get("data"), "data wystawienia")
        if data >= NOWY_START:
            raise HTTPException(400, f"{numer}: data musi być sprzed 01.01.2027")
        if zostalo == 0:
            raise HTTPException(400, f"{numer}: wpisz kwotę większą od zera albo usuń wiersz")
    termin = (svc._data(w["termin"], "termin") if w.get("termin")
              else data + timedelta(days=klient[f"rozl_termin_{ksiega}"]))
    if termin < data:
        raise HTTPException(400, f"{numer}: termin nie może być przed datą dokumentu")
    return {"id": zn["id"] if zn else cuid(), "ksiega": ksiega, "numer": numer, "reczny": zn is None,
            "data": data.isoformat(), "termin": termin.isoformat(), "zostalo": svc._f(zostalo),
            "bylo": [zn["kwota"], zn["zostalo"]] if zn else None}


def zapisz(client_id: str, dane: dict, kto: str) -> dict:
    """Roboczy stan klienta na 1 stycznia. Bieżących rozrachunków nie rusza."""
    _otwarte()
    synchronizuj_wz()
    klient = svc._klient(client_id)
    lista, nadplata, _ = _znane(klient)
    odcisk = _odcisk(klient, lista, nadplata)
    if dane.get("odcisk") != odcisk:
        raise HTTPException(409, "U tego klienta zmieniły się dokumenty albo wpłaty — odśwież i sprawdź jeszcze raz")
    znane = {d["id"]: d for d in lista}
    wiersze = [_dokument(w, znane, klient) for w in dane.get("dokumenty") or []]
    brak = set(znane) - {w["id"] for w in wiersze}
    if brak:
        raise HTTPException(400, f"Brakuje dokumentu {znane[sorted(brak)[0]]['numer']}")
    numery: set = set()
    for w in wiersze:
        klucz = (w["ksiega"], w["numer"].upper())
        if klucz in numery:
            raise HTTPException(400, f"Dokument {w['numer']} jest na liście dwa razy")
        numery.add(klucz)
    nad = {ks: svc._f(svc._kwota((dane.get("nadplata") or {}).get(ks) or 0)) for ks in svc.KSIEGI}
    if min(nad.values()) < 0:
        raise HTTPException(400, "Nadpłatę wpisz bez minusa")
    zapis = {"odcisk": odcisk, "waluta": klient["settlement_currency"], "dokumenty": wiersze, "nadplata": nad}
    with transaction() as conn:
        cx_execute(conn, "INSERT INTO rozl_nowy_rok (client_id, dane, zapisal) VALUES (%s,%s::jsonb,%s) "
                         "ON CONFLICT (client_id) DO UPDATE SET dane=EXCLUDED.dane, "
                         "zapisal=EXCLUDED.zapisal, zapisano=now()", (client_id, json.dumps(zapis), kto or ""))
    return _wiersz(klient, {"dane": zapis})


def zacznij(kto: str, dzis: Optional[date] = None) -> dict:
    """Stany robocze stają się saldem otwarcia, a rozrachunki liczą się od 1 stycznia.
    Wszystko w jednej transakcji: albo wszyscy klienci, albo nikt."""
    _otwarte()
    if (dzis or date.today()) < NOWY_START:
        raise HTTPException(409, "Nowy rok w rozrachunkach można zacząć dopiero 1 stycznia")
    lista = stan(dzis)["klienci"]
    brak = [k["nazwa"] for k in lista if k["stan"] != "wpisany"]
    if brak:
        raise HTTPException(409, f"Najpierw wpisz stan wszystkich klientów. Zostało: {', '.join(brak[:5])}"
                                 + (f" i {len(brak) - 5} innych" if len(brak) > 5 else ""))
    odciski = {k["id"]: k["odcisk"] for k in lista}
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        przed = _data_startu_cx(conn)
        if przed >= NOWY_START:
            raise HTTPException(409, "Rozrachunki od 1 stycznia już działają")
        zapisy = {r["client_id"]: r["dane"] for r in cx_query_all(
            conn, "SELECT client_id, dane FROM rozl_nowy_rok ORDER BY client_id FOR UPDATE")}
        for cid, odcisk in odciski.items():
            if zapisy[cid]["odcisk"] != odcisk:
                raise HTTPException(409, "Ktoś właśnie zmienił stan klienta — odśwież i spróbuj ponownie")
            _przenies(conn, svc._klient_cx(conn, cid, zablokuj=True), zapisy[cid], kto)
        cx_execute(conn, "INSERT INTO app_settings (key, value, updated_at) VALUES (%s,%s::jsonb,now()) "
                         "ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()",
                   (START_KEY, json.dumps(NOWY_START.isoformat())))
        historia(conn, client_id=None, obiekt="klient", obiekt_id=START_KEY, akcja="zmiana",
                 opis=f"rozrachunki od nowego roku: start {przed.isoformat()} → {NOWY_START.isoformat()}",
                 przed={"data_startu": przed.isoformat()}, po={"data_startu": NOWY_START.isoformat()}, kto=kto)
    logger.info("rozliczenia.nowy_rok.start", extra={"klienci": len(odciski)})
    return {"klienci": len(odciski)}


def _przenies(conn, klient: dict, dane: dict, kto: str) -> None:
    cid, waluta = klient["id"], klient["settlement_currency"]
    niezaplacone = [d for d in dane["dokumenty"] if d["zostalo"] > 0]
    # Zaległe z poprzedniego startu liczyłyby się dalej (omijają filtr daty), a faktura
    # o tym samym numerze zajmuje go w bazie — obie zastępuje nowy zaległy dokument.
    cx_execute(conn, "UPDATE rozl_dokumenty SET usuniety_at=now(), usuniety_przez=%s, powod_usuniecia=%s "
                     "WHERE client_id=%s AND usuniety_at IS NULL AND (zrodlo='otwarcie' OR "
                     " (ksiega='fv' AND data_dok < %s AND numer = ANY(%s)))",
               (kto or "", _POWOD, cid, NOWY_START, [d["numer"] for d in niezaplacone if d["ksiega"] == "fv"]))
    for d in niezaplacone:
        nowy = cuid()
        cx_execute(conn, "INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, numer, data_dok, kwota, "
                         " waluta, termin, termin_reczny, forma, utworzyl) "
                         "VALUES (%s,%s,%s,'otwarcie',%s,%s,%s,%s,%s,true,%s,%s)",
                   (nowy, cid, d["ksiega"], d["numer"], d["data"], Decimal(str(d["zostalo"])), waluta,
                    d["termin"], klient[f"rozl_forma_{d['ksiega']}"], kto or ""))
        # Wpłata z nowego roku przypięta do starego dokumentu dalej go spłaca.
        cx_execute(conn, "UPDATE rozl_wplaty SET dokument_id=%s WHERE client_id=%s AND dokument_id=%s "
                         "AND data >= %s AND usuniety_at IS NULL", (nowy, cid, d["id"], NOWY_START))
        historia(conn, client_id=cid, obiekt="dokument", obiekt_id=nowy, akcja="dodano",
                 opis=f"stan na 01.01.2027: {d['numer']} ({d['ksiega'].upper()}) — do zapłaty "
                      f"{svc._kwota_pl(d['zostalo'])} {waluta}",
                 po={"kwota": d["zostalo"], "termin": d["termin"]}, kto=kto)
    for ks in svc.KSIEGI:
        cx_execute(conn, "INSERT INTO rozl_otwarcia (client_id, ksiega, kwota, waluta, zalegle_od, uwagi, zmienil) "
                         "VALUES (%s,%s,%s,%s,NULL,'',%s) ON CONFLICT (client_id, ksiega) DO UPDATE SET "
                         "kwota=EXCLUDED.kwota, waluta=EXCLUDED.waluta, zalegle_od=NULL, uwagi='', "
                         "zmieniono=now(), zmienil=EXCLUDED.zmienil",
                   (cid, ks, Decimal(str(dane["nadplata"][ks])), waluta, kto or ""))
    razem = sum((Decimal(str(d["zostalo"])) for d in niezaplacone), Decimal(0))
    historia(conn, client_id=cid, obiekt="otwarcie", obiekt_id="otwarcie-2027", akcja="zmiana",
             opis=f"stan na 01.01.2027: do zapłaty {svc._kwota_pl(razem)} {waluta}, nadpłata "
                  f"{svc._kwota_pl(dane['nadplata']['wz'] + dane['nadplata']['fv'])} {waluta}",
             po={"do_zaplaty": float(razem), "nadplata": dane["nadplata"]}, kto=kto)
