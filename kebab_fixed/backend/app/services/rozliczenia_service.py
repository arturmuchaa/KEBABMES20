"""Rozliczenia z odbiorcami — karta klienta, lista kontrahentów i zapisy biura
(faktury, wpłaty z podglądem, saldo otwarcia, ustawienia, dziennik).

Księgi WZ i FV klienta budowane są z bazy i liczone wyłącznie przez
`rozliczenia_ksiega.rozlicz_ksiege` (jedno źródło sald dla panelu i wydruków).

Wejście księgi:
  * dokumenty — aktywne (`stan_zrodla='aktywny'`), nieusunięte, w walucie
    kontrahenta, z kwotą > 0;
  * dokument z kwotą < 0 (faktura korygująca) staje się kredytem — na karcie
    pokazywany jako ujemny wiersz księgi (`korekta: true`, `rozliczyla`);
  * saldo otwarcia ujemne — najstarszy dokument „Saldo otwarcia”, dodatnie —
    kredyt z datą startu;
  * wpłaty nieusunięte — kredyty;
  * dokumenty i wpłaty liczą się od daty startu włącznie (wcześniejsze są
    w saldzie otwarcia).
Dokumenty, wpłaty i salda otwarcia w innej walucie niż kontrahent nie wchodzą
do sum — są zgłaszane (`inna_waluta`, z polem `rodzaj`). Niewycenione WZ
trafiają na listę „czeka na ceny”. WZ „nie licz do rozrachunków” (`nie_licz`)
nie wchodzą nigdzie: ani do salda, ani do zestawień, obrotu i kg — karta
pokazuje je osobno (`nie_licz: true`). Klient wyłączony (`rozl_wylaczony`)
nie pojawia się na liście ani w sumach, a saldo nie drukuje mu się na WZ.

Obrót i sprzedane kg za okres liczy `rozliczenia_ksiega.obrot_okresu`
(saldo otwarcia nie wchodzi — „liczymy od dzisiaj”).

FV z papierów kursu (`zrodlo='kurs'`, `zapisz_fv_z_kursu`) przychodzi bez
kwoty (`stan_zrodla='czeka_na_kwote'`): na karcie jest wierszem „czeka na
kwotę”, liczy się do kg, ale do salda i obrotu wchodzi dopiero po wpisaniu
kwoty przez biuro (`edytuj_dokument`). Zaległe dokumenty sprzed startu
(`zrodlo='otwarcie'`, `dodaj_zalegle`) to saldo otwarcia rozpisane na
dokumenty: wchodzą do księgi mimo daty sprzed startu (jedyny wyjątek od
filtra daty), nigdy do obrotu ani kg.

Na granicy API kwoty to `float` zaokrąglony do 2 miejsc, daty — ISO.
"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, execute, query_all, query_one, transaction
from app.services.rozliczenia_ksiega import (faktura_bez_kwoty, grosze, kilogramy,
                                             na_dzien as _na_dzien, obrot_okresu,
                                             rozlicz_ksiege, stan_dokumentu,
                                             waluta_z_nip)
from app.logging_config import get_logger
from app.services.rozliczenia_wz import (KTO_MES, data_startu, historia, synchronizuj_wz,
                                         zablokuj_ksiege_wz)
from app.utils.ids import cuid

logger = get_logger(__name__)

KSIEGI = ("wz", "fv")
_ZERO = Decimal("0.00")

_SQL_KLIENT = ("SELECT id, name, display_name, nip, settlement_currency, rozl_termin_wz, "
               "       rozl_termin_fv, rozl_forma_wz, rozl_forma_fv, rozl_notatka, rozl_wylaczony, "
               "       rozl_saldo_na_wz, rozl_saldo_zakres "
               "FROM clients")
_SQL_DOKUMENTY = ("SELECT id, client_id, ksiega, zrodlo, numer, data_dok, kwota, waluta, "
                  "       termin, forma, stan_zrodla, brak_vat, uwagi, kg, nie_licz, nie_licz_powod "
                  "FROM rozl_dokumenty WHERE usuniety_at IS NULL")
_SQL_WPLATY = ("SELECT id, client_id, ksiega, forma, kwota, waluta, data, dokument_id, "
               "       uwagi, utworzyl "
               "FROM rozl_wplaty WHERE usuniety_at IS NULL")
_SQL_OTWARCIA = "SELECT client_id, ksiega, kwota, waluta, zalegle_od, uwagi FROM rozl_otwarcia"
# Zaległe dokumenty sprzed startu (saldo otwarcia rozpisane na dokumenty).
ZRODLO_OTWARCIE = "otwarcie"
ZRODLO_KURS = "kurs"


def _w_ksiedze_od(r: dict, start: date) -> bool:
    """Czy dokument jest w okresie rozliczeń: od daty startu, a zaległe
    dokumenty sprzed startu — zawsze (to one są saldem otwarcia)."""
    return r["data_dok"] >= start or r["zrodlo"] == ZRODLO_OTWARCIE


# ── Konwersje na granicy API ────────────────────────────────────────────

def _f(x: Any) -> float:
    return float(grosze(x))


def _d(x: Optional[date]) -> Optional[str]:
    return x.isoformat() if x is not None else None


def _kg(x: Any) -> Optional[float]:
    """Kilogramy na granicy API (3 miejsca); brak → None."""
    return None if x is None else float(kilogramy(x))


# ── Budowa ksiąg (bez bazy) ─────────────────────────────────────────────

def _nazwa(k: dict) -> str:
    return k.get("display_name") or k["name"]


def _wejscie_ksiegi(klient: dict, ksiega: str, dokumenty: list[dict], wplaty: list[dict],
                    otwarcie: Optional[dict], start: date) -> tuple[list, list]:
    """Dokumenty i kredyty jednej księgi (dokumenty już odfiltrowane: aktywne,
    w walucie kontrahenta, tej księgi)."""
    docs: list[dict] = []
    kredyty: list[dict] = []
    for r in dokumenty:
        kwota = grosze(r["kwota"])
        if kwota > 0:
            docs.append({"id": r["id"], "numer": r["numer"], "data": r["data_dok"],
                         "kwota": kwota, "termin": r["termin"], "forma": r["forma"],
                         "uwagi": r["uwagi"] or "", "zrodlo": r["zrodlo"],
                         "brak_vat": bool(r["brak_vat"]), "otwarcie": False,
                         "kg": r.get("kg")})
        elif kwota < 0:
            kredyty.append({"id": r["id"], "data": r["data_dok"], "kwota": -kwota,
                            "dokument_id": None, "rodzaj": "korekta", "numer": r["numer"],
                            "forma": "", "uwagi": r["uwagi"] or "", "termin": r["termin"],
                            "zrodlo": r["zrodlo"], "kg": r.get("kg")})
    if otwarcie is not None:
        kwota = grosze(otwarcie["kwota"])
        oid = f"otwarcie-{ksiega}"
        if kwota < 0:
            dzien = otwarcie["zalegle_od"] or start
            docs.append({"id": oid, "numer": "Saldo otwarcia", "data": dzien,
                         "kwota": -kwota, "termin": dzien,
                         "forma": klient[f"rozl_forma_{ksiega}"],
                         "uwagi": otwarcie["uwagi"] or "", "zrodlo": "otwarcie",
                         "brak_vat": False, "otwarcie": True})
        elif kwota > 0:
            kredyty.append({"id": oid, "data": start, "kwota": kwota, "dokument_id": None,
                            "rodzaj": "otwarcie", "numer": "Saldo otwarcia", "forma": "",
                            "uwagi": otwarcie["uwagi"] or ""})
    for w in wplaty:
        kredyty.append({"id": w["id"], "data": w["data"], "kwota": grosze(w["kwota"]),
                        "dokument_id": w["dokument_id"], "rodzaj": "wplata", "numer": "",
                        "forma": w["forma"], "uwagi": w["uwagi"] or "",
                        "utworzyl": w["utworzyl"] or "", "ksiega": ksiega})
    return docs, kredyty


def _zbuduj(klient: dict, dokumenty: list[dict], wplaty: list[dict], otwarcia: list[dict],
            start: date, na_dzien: Optional[date], dzis: date) -> dict:
    """Księgi WZ/FV klienta z wierszy bazy (wspólne dla karty i listy)."""
    waluta = klient["settlement_currency"]
    # Pozycje sprzed startu siedzą w saldzie otwarcia (spec 5) — także wtedy,
    # gdy biuro przesunęło datę startu po zapisaniu dokumentów i wpłat.
    # Wyjątek: zaległe dokumenty sprzed startu (`zrodlo='otwarcie'`).
    dokumenty = [r for r in dokumenty if _w_ksiedze_od(r, start)]
    wplaty = [w for w in wplaty if w["data"] >= start]
    # WZ „nie licz” — poza wszystkimi sumami; karta pokazuje je osobno.
    nieliczone = [r for r in dokumenty if r.get("nie_licz")]
    wszystkie = dokumenty
    dokumenty = [r for r in dokumenty if not r.get("nie_licz")]
    # Pozycje w innej walucie nie wchodzą do sum, ale nie znikają po cichu.
    inna_waluta = (
        [{"id": r["id"], "numer": r["numer"], "data": r["data_dok"], "kwota": r["kwota"],
          "waluta": r["waluta"], "rodzaj": "dokument"}
         for r in dokumenty if r["stan_zrodla"] == "aktywny" and r["waluta"] != waluta]
        + [{"id": w["id"], "numer": "Wpłata", "data": w["data"], "kwota": w["kwota"],
            "waluta": w["waluta"], "rodzaj": "wplata"}
           for w in wplaty if w["waluta"] != waluta]
        + [{"id": f"otwarcie-{o['ksiega']}", "numer": "Saldo otwarcia",
            "data": o["zalegle_od"] or start, "kwota": o["kwota"], "waluta": o["waluta"],
            "rodzaj": "otwarcie"}
           for o in otwarcia if o["waluta"] != waluta])
    wplaty = [w for w in wplaty if w["waluta"] == waluta]
    otwarcia = [o for o in otwarcia if o["waluta"] == waluta]
    czeka = [r for r in dokumenty if r["stan_zrodla"] == "czeka_na_ceny"]
    # FV z kursu czekające na kwotę — poza saldem, ale widoczne na karcie.
    bez_kwoty = [r for r in dokumenty if faktura_bez_kwoty(r)
                 and r["stan_zrodla"] != "anulowany"]
    wynik: dict[str, Any] = {"klient": klient, "inna_waluta": inna_waluta,
                             "czeka_na_ceny": czeka, "nieliczone": nieliczone,
                             "bez_kwoty": bez_kwoty, "wiersze": wszystkie}
    for ksiega in KSIEGI:
        docs, kredyty = _wejscie_ksiegi(
            klient, ksiega,
            [r for r in dokumenty if r["ksiega"] == ksiega and r["stan_zrodla"] == "aktywny"
             and r["waluta"] == waluta],
            [w for w in wplaty if w["ksiega"] == ksiega],
            next((o for o in otwarcia if o["ksiega"] == ksiega), None), start)
        if na_dzien is not None:
            docs, kredyty = _na_dzien(docs, kredyty, na_dzien)
        k = rozlicz_ksiege(docs, kredyty)
        po_terminie, najstarsza = _ZERO, 0
        for d in k["dokumenty"]:
            d["stan"] = stan_dokumentu(d, dzis)
            if d["stan"]["kod"] == "po_terminie":
                po_terminie += d["zostalo"]
                najstarsza = max(najstarsza, d["stan"]["dni"])
        k["po_terminie"] = po_terminie
        k["najstarsza_dni"] = najstarsza
        wynik[ksiega] = k
    return wynik


# ── Odczyt z bazy ───────────────────────────────────────────────────────

def _klient(client_id: str) -> dict:
    row = query_one(_SQL_KLIENT + " WHERE id=%s", (client_id,))
    if not row:
        raise HTTPException(404, "Kontrahent nie znaleziony")
    return row


def ksiegi_klienta(client_id: str, na_dzien: Optional[date] = None,
                   dzis: Optional[date] = None) -> dict:
    """Księgi WZ i FV klienta (wewnętrzny budulec karty, zestawień, zapisów).

    Nie synchronizuje WZ — robią to funkcje publiczne, raz na żądanie.
    """
    klient = _klient(client_id)
    return _zbuduj(
        klient,
        query_all(_SQL_DOKUMENTY + " AND client_id=%s", (client_id,)),
        query_all(_SQL_WPLATY + " AND client_id=%s", (client_id,)),
        query_all(_SQL_OTWARCIA + " WHERE client_id=%s", (client_id,)),
        data_startu(), na_dzien, dzis or date.today())


def _dok_json(d: dict) -> dict:
    return {"id": d["id"], "numer": d["numer"], "data": _d(d["data"]),
            "kwota": _f(d["kwota"]), "zaplacono": _f(d["zaplacono"]),
            "zostalo": _f(d["zostalo"]), "termin": _d(d["termin"]), "forma": d["forma"],
            "uwagi": d["uwagi"], "zrodlo": d["zrodlo"], "otwarcie": bool(d["otwarcie"]),
            "stan": d["stan"], "zamkniety": _d(d["zamkniety"]),
            "brak_vat": bool(d["brak_vat"]), "korekta": False, "kg": _kg(d.get("kg")),
            "nie_licz": False, "nie_licz_powod": None}


_STAN_KOREKTY = {"kod": "korekta", "dni": 0, "czesciowo": False}


def _rozliczyla(kr: dict, numery: dict) -> list[dict]:
    """Na co poszedł kredyt (wpłata, korekta): numer dokumentu i kwota."""
    return [{"numer": numery.get(p["dokument_id"], ""), "kwota": _f(p["kwota"])}
            for p in kr["przydzialy"]]


def _korekta_json(kr: dict, numery: dict) -> dict:
    """Faktura korygująca jako wiersz księgi: kwota ujemna, bez „zapłacono”
    i „zostało” (sama jest kredytem), z dokumentami, które zmniejszyła."""
    return {"id": kr["id"], "numer": kr["numer"], "data": _d(kr["data"]),
            "kwota": _f(-kr["kwota"]), "zaplacono": 0.0, "zostalo": 0.0,
            "termin": _d(kr.get("termin")), "forma": "", "uwagi": kr["uwagi"],
            "zrodlo": kr.get("zrodlo") or "reczna", "otwarcie": False,
            "stan": dict(_STAN_KOREKTY), "zamkniety": None, "brak_vat": False,
            "korekta": True, "rozliczyla": _rozliczyla(kr, numery), "kg": _kg(kr.get("kg")),
            "nie_licz": False, "nie_licz_powod": None}


def _nieliczona_json(r: dict) -> dict:
    """WZ „nie licz do rozrachunków” jako wiersz karty — poza rozliczeniem."""
    return {"id": r["id"], "numer": r["numer"], "data": _d(r["data_dok"]),
            "kwota": _f(r["kwota"]), "zaplacono": 0.0, "zostalo": 0.0,
            "termin": _d(r["termin"]), "forma": r["forma"], "uwagi": r["uwagi"] or "",
            "zrodlo": r["zrodlo"], "otwarcie": False,
            "stan": {"kod": "nie_licz", "dni": 0, "czesciowo": False}, "zamkniety": None,
            "brak_vat": bool(r["brak_vat"]), "korekta": False, "kg": _kg(r.get("kg")),
            "nie_licz": True, "nie_licz_powod": r.get("nie_licz_powod")}


def _bez_kwoty_json(r: dict) -> dict:
    """FV z papierów kursu czekająca na kwotę — wiersz karty poza rozliczeniem
    (`kwota: None`, `stan.kod = "czeka_na_kwote"`)."""
    return {"id": r["id"], "numer": r["numer"], "data": _d(r["data_dok"]),
            "kwota": None, "zaplacono": 0.0, "zostalo": 0.0,
            "termin": _d(r["termin"]), "forma": r["forma"], "uwagi": r["uwagi"] or "",
            "zrodlo": r["zrodlo"], "otwarcie": False,
            "stan": {"kod": "czeka_na_kwote", "dni": 0, "czesciowo": False},
            "zamkniety": None, "brak_vat": bool(r["brak_vat"]), "korekta": False,
            "kg": _kg(r.get("kg")), "nie_licz": False, "nie_licz_powod": None}


def _wiersze_karty(ks: dict, numery: dict, w_okresie, nieliczone: list,
                   bez_kwoty: list = ()) -> list[dict]:
    """Dokumenty i korekty księgi do karty — najnowsze na górze; WZ „nie licz”
    i FV czekające na kwotę wmieszane po dacie."""
    wiersze = [((d["data"], str(d["numer"]), str(d["id"])), _dok_json(d))
               for d in ks["dokumenty"] if w_okresie(d)]
    wiersze += [((kr["data"], str(kr["numer"]), str(kr["id"])), _korekta_json(kr, numery))
                for kr in ks["kredyty"] if kr["rodzaj"] == "korekta" and w_okresie(kr)]
    wiersze += [((r["data_dok"], str(r["numer"]), str(r["id"])), _nieliczona_json(r))
                for r in nieliczone if w_okresie({"data": r["data_dok"]})]
    wiersze += [((r["data_dok"], str(r["numer"]), str(r["id"])), _bez_kwoty_json(r))
                for r in bez_kwoty if w_okresie({"data": r["data_dok"]})]
    return [w for _, w in sorted(wiersze, key=lambda x: x[0], reverse=True)]


def _dolacz_pdf(client_id: str, dokumenty: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """`pdf` przy wierszu karty: nasza WZ albo faktura, której PDF oddał Subiekt; None — nie ma czego otworzyć."""
    pdf = {r["id"]: {"rodzaj": r["rodzaj"], "id": r["dok"]} for r in query_all(
        "SELECT d.id, 'wz' AS rodzaj, d.source_id AS dok FROM rozl_dokumenty d JOIN wz_documents w ON w.id=d.source_id "
        " WHERE d.client_id=%s AND d.zrodlo='mes_wz' "
        "UNION ALL SELECT d.id, 'faktura', f.id FROM rozl_dokumenty d JOIN faktury_subiekt f "
        "    ON f.client_id=d.client_id AND f.invoice_no=d.numer AND f.status='wystawiona' AND f.pdf IS NOT NULL "
        " WHERE d.client_id=%s AND d.ksiega='fv'", (client_id, client_id))}
    for w in (w for lista in dokumenty.values() for w in lista):
        w["pdf"] = pdf.get(w["id"])
    return dokumenty


def _okres(od: Optional[date], do: Optional[date], start: date) -> tuple[date, Optional[date]]:
    """Okres obrotu/kg: bez `od` — od daty startu; wcześniej niż start też od
    startu (dokumenty sprzed startu siedzą w saldzie otwarcia). Najpierw
    sprawdzamy surowe `do < od`, dopiero potem obcinamy: okres w całości przed
    startem (np. poprzedni miesiąc) jest poprawny i pusty — obrót i kg 0
    (wtedy w odpowiedzi `od` > `do`)."""
    if od is not None and do is not None and do < od:
        raise HTTPException(400, "Data „do” jest wcześniejsza niż „od”")
    od = max(od, start) if od is not None else start
    return od, do


def karta(client_id: str, dzis: Optional[date] = None, od: Optional[date] = None,
          do: Optional[date] = None, okres_od: Optional[date] = None,
          okres_do: Optional[date] = None) -> dict:
    """Karta klienta: salda obu ksiąg, dokumenty (najnowsze na górze), wpłaty,
    salda otwarcia, ostrzeżenia, notatki oraz obrót i kg za okres.

    Filtr `od`/`do` (po dacie dokumentu) zawęża tylko listę dokumentów — salda
    zawsze pełne. `okres_od`/`okres_do` — okres obrotu i kg (domyślnie od
    daty startu, bez końca). Klient bez żadnych danych dostaje pustą kartę."""
    synchronizuj_wz()
    dzis = dzis or date.today()
    start = data_startu()
    p_od, p_do = _okres(okres_od, okres_do, start)
    k = ksiegi_klienta(client_id, dzis=dzis)
    klient = k["klient"]
    wz, fv = k["wz"], k["fv"]

    def w_okresie(d: dict) -> bool:
        return (od is None or d["data"] >= od) and (do is None or d["data"] <= do)

    numery = {d["id"]: d["numer"] for ks in KSIEGI for d in k[ks]["dokumenty"]}
    wplaty = []
    for ks in KSIEGI:
        for kr in k[ks]["kredyty"]:
            if kr["rodzaj"] != "wplata":
                continue
            wplaty.append({
                "id": kr["id"], "ksiega": ks, "forma": kr["forma"], "kwota": _f(kr["kwota"]),
                "data": kr["data"], "uwagi": kr["uwagi"], "utworzyl": kr["utworzyl"],
                "dokument_id": kr["dokument_id"],
                "przydzialy": _rozliczyla(kr, numery),
                "reszta": _f(kr["reszta"])})
    wplaty.sort(key=lambda w: (w["data"], w["id"]), reverse=True)
    for w in wplaty:
        w["data"] = _d(w["data"])

    otwarcia = {o["ksiega"]: o for o in query_all(
        _SQL_OTWARCIA + " WHERE client_id=%s", (client_id,))}
    dziennik = query_all(
        "SELECT id, tresc, przypomnij, odhaczono_at, kto, kiedy FROM rozl_dziennik "
        "WHERE client_id=%s AND usunieto_at IS NULL ORDER BY kiedy DESC, id DESC",
        (client_id,))
    podpowiedz = waluta_z_nip(klient["nip"])
    obrot = obrot_okresu([r for r in k["wiersze"] if r["stan_zrodla"] != "anulowany"],
                         klient["settlement_currency"], p_od, p_do)

    return {
        "klient": {"id": klient["id"], "nazwa": _nazwa(klient), "nip": klient["nip"] or "",
                   "waluta": klient["settlement_currency"],
                   "termin_wz": klient["rozl_termin_wz"], "termin_fv": klient["rozl_termin_fv"],
                   "forma_wz": klient["rozl_forma_wz"], "forma_fv": klient["rozl_forma_fv"],
                   "notatka": klient["rozl_notatka"] or "",
                   "wylaczony": bool(klient["rozl_wylaczony"]),
                   "saldo_na_wz": bool(klient["rozl_saldo_na_wz"]),
                   "saldo_zakres": zakres_salda(klient["rozl_saldo_na_wz"], klient["rozl_saldo_zakres"]),
                   "waluta_podpowiedz": (podpowiedz if podpowiedz != klient["settlement_currency"]
                                         else None)},
        "start": start.isoformat(),
        "okres": {"od": p_od.isoformat(), "do": _d(p_do)},
        "obrot": _f(obrot["obrot"]),
        "kg": _kg(obrot["kg"]),
        "ksiegi": {"fv": _ksiega_na_liste(fv, obrot["kg_fv"]), "wz": _ksiega_na_liste(wz, obrot["kg_wz"])},
        "jak_placi": _jak_placi(fv["dokumenty"] + wz["dokumenty"]),
        "fv_bez_kwoty": obrot["fv_bez_kwoty"],
        # Rozliczenia „otwarte” = biuro wprowadziło saldo otwarcia (choćby 0).
        # Dopiero wtedy saldo drukuje się na WZ i w papierach kursu.
        # Saldo drukuje się na WZ i w papierach kursu tylko wtedy (jak
        # `rozliczenia_otwarte()`): wyłączony klient — nigdy. Zaległe
        # dokumenty sprzed startu też „otwierają” rozliczenia.
        "rozliczenia_otwarte": ((bool(otwarcia) or any(
            r["zrodlo"] == ZRODLO_OTWARCIE for r in k["wiersze"]))
            and not klient["rozl_wylaczony"]),
        "saldo": {"wz": _f(wz["saldo"]), "fv": _f(fv["saldo"]),
                  "lacznie": _f(wz["saldo"] + fv["saldo"]),
                  "po_terminie_wz": _f(wz["po_terminie"]), "po_terminie_fv": _f(fv["po_terminie"]),
                  "najstarsza_dni_wz": wz["najstarsza_dni"],
                  "najstarsza_dni_fv": fv["najstarsza_dni"]},
        "otwarcia": {ks: ({"kwota": _f(otwarcia[ks]["kwota"]),
                           "zalegle_od": _d(otwarcia[ks]["zalegle_od"]),
                           "uwagi": otwarcia[ks]["uwagi"] or ""} if ks in otwarcia else None)
                     for ks in KSIEGI},
        "dokumenty": _dolacz_pdf(client_id, {ks: _wiersze_karty(
            k[ks], numery, w_okresie,
            [r for r in k["nieliczone"] if r["ksiega"] == ks and r["stan_zrodla"] != "anulowany"],
            [r for r in k["bez_kwoty"] if r["ksiega"] == ks])
            for ks in KSIEGI}),
        "wplaty": wplaty,
        "subiekt": {r["dokument_id"]: r["powod"] for r in query_all(
            "SELECT s.dokument_id, s.powod FROM rozl_subiekt_kwoty s JOIN rozl_dokumenty d ON d.id=s.dokument_id "
            "WHERE d.client_id=%s AND d.kwota IS NULL AND s.powod <> ''", (client_id,))},
        "czeka_na_ceny": [{"id": r["id"], "numer": r["numer"], "data": _d(r["data_dok"])}
                          for r in k["czeka_na_ceny"]],
        "inna_waluta": [{**r, "data": _d(r["data"]), "kwota": _f(r["kwota"])}
                        for r in k["inna_waluta"]],
        "dziennik": [{"id": r["id"], "tresc": r["tresc"], "przypomnij": _d(r["przypomnij"]),
                      "odhaczono": (r["odhaczono_at"].isoformat() if r["odhaczono_at"] else None),
                      "kto": r["kto"], "kiedy": r["kiedy"].isoformat()} for r in dziennik],
    }


# ── Lista kontrahentów ──────────────────────────────────────────────────

def _stan_klienta(wz: dict, fv: dict, inna_waluta: int = 0) -> str:
    if wz["po_terminie"] + fv["po_terminie"] > 0:
        return "po_terminie"
    if wz["do_zaplaty"] + fv["do_zaplaty"] > 0:
        return "w_terminie"
    if wz["nadplata"] + fv["nadplata"] > 0:
        return "nadplata"
    # Nic w sumach, ale są pozycje w innej walucie (typowo: klient zagraniczny
    # z domyślnym PLN) — to nie „rozliczony”, tylko „sprawdź walutę”.
    if inna_waluta:
        return "sprawdz_walute"
    return "rozliczony"


#: Kwoty z podsumowania listy przeliczane na złotówki (D14).
_POLA_PLN = ("naleznosci", "po_terminie", "obrot", "nadplaty")


def _w_zlotowkach(podsumowanie: dict[str, dict], dzis: date) -> dict[str, Any]:
    """Łączne kwoty KPI w PLN (D14): PLN + EUR × kurs średni NBP (tabela A,
    ostatnia nie późniejsza niż `dzis`), half-up do groszy.

    Kurs wyłącznie z `fx_service.nbp_eur_rate` (cache, krótki timeout, awaria
    zapamiętana na minutę) — lista nie pada, gdy NBP nie odpowiada: wtedy
    `kurs_eur` i kwoty `*_pln` są None, a UI pokazuje kwoty osobno. Gdy
    w euro nie ma nic do przeliczenia, NBP nie jest pytany: `kurs_eur` None,
    a kwoty `*_pln` to same złotówki. Inne waluty niż PLN/EUR — None
    (nie ma dla nich kursu)."""
    from app.services import fx_service
    pln = podsumowanie.get("PLN", {})
    eur = podsumowanie.get("EUR", {})
    inne = [w for w, s in podsumowanie.items() if w not in ("PLN", "EUR")
            and any(grosze(s.get(p)) != 0 for p in _POLA_PLN)]
    puste = {"kurs_eur": None, **{f"{p}_pln": None for p in _POLA_PLN}}
    if inne:
        return puste
    kurs: Optional[Decimal] = None
    kurs_eur = None
    if any(grosze(eur.get(p)) != 0 for p in _POLA_PLN):
        r = fx_service.nbp_eur_rate(dzis.isoformat())
        if not r or not r.get("rate"):
            return puste
        kurs = Decimal(str(r["rate"]))
        kurs_eur = {"kurs": float(kurs), "tabela": r.get("numer") or "",
                    "data": r.get("date") or ""}
    wynik: dict[str, Any] = {"kurs_eur": kurs_eur}
    for p in _POLA_PLN:
        razem = grosze(pln.get(p))
        if kurs is not None:
            razem += grosze(eur.get(p)) * kurs
        wynik[f"{p}_pln"] = _f(razem)
    return wynik


def _ksiega_na_liste(k: dict, kg: Decimal) -> dict:
    """Jedna księga klienta na liście: ile do zapłaty, ile po terminie, ile kg."""
    return {"do_zaplaty": _f(k["do_zaplaty"]), "po_terminie": _f(k["po_terminie"]),
            "nadplata": _f(k["nadplata"]), "najstarsza_dni": k["najstarsza_dni"], "kg": _kg(kg)}


#: „Powinno wpłynąć” — dokumenty z terminem od dziś przez tyle dni.
DNI_NAPRZOD = 7


def _jak_placi(dokumenty: list[dict]) -> Optional[dict]:
    """Średnio ile dni po (+) albo przed (−) terminem klient płacił ostatnie 10 dokumentów.
    Mniej niż 3 zapłacone — za mało, żeby coś mówić. Saldo otwarcia nie ma prawdziwego terminu."""
    z = sorted((d for d in dokumenty if d["zamkniety"] is not None and d["zaplacono"] > 0 and not d["otwarcie"]
                and d["zrodlo"] != ZRODLO_OTWARCIE), key=lambda d: (d["zamkniety"], d["data"]))[-10:]
    if len(z) < 3:
        return None
    return {"dni": round(sum((d["zamkniety"] - d["termin"]).days for d in z) / len(z)), "z_ilu": len(z)}


def lista(dzis: Optional[date] = None, od: Optional[date] = None,
          do: Optional[date] = None) -> dict:
    """Lista kontrahentów z saldami, obrotem i kg za okres oraz podsumowanie
    per waluta.

    Księgi wszystkich klientów liczone z zapytań zbiorczych (bez zapytania
    per klient). Na liście są klienci niewyłączeni z nieusuniętym dokumentem
    (poza anulowanymi), wpłatą albo wierszem salda otwarcia (choćby 0).
    Wyłączeni — osobno w `wylaczeni` (do przywrócenia). Okres `od`/`do`
    dotyczy tylko obrotu i kg (domyślnie od daty startu, bez końca)."""
    synchronizuj_wz()
    dzis = dzis or date.today()
    start = data_startu()
    p_od, p_do = _okres(od, do, start)
    wszyscy = query_all(_SQL_KLIENT)
    klienci = {k["id"]: k for k in wszyscy if not k["rozl_wylaczony"]}
    wylaczeni = sorted(
        ({"id": k["id"], "nazwa": _nazwa(k), "nip": k["nip"] or "",
          "waluta": k["settlement_currency"]} for k in wszyscy if k["rozl_wylaczony"]),
        key=lambda r: (r["nazwa"].lower(), r["id"]))
    dokumenty: dict[str, list] = defaultdict(list)
    for r in query_all(_SQL_DOKUMENTY + " AND client_id IS NOT NULL "
                       "AND (data_dok >= %s OR zrodlo='otwarcie')", (start,)):
        dokumenty[r["client_id"]].append(r)
    wplaty: dict[str, list] = defaultdict(list)
    for r in query_all(_SQL_WPLATY + " AND data >= %s", (start,)):
        wplaty[r["client_id"]].append(r)
    otwarcia: dict[str, list] = defaultdict(list)
    for r in query_all(_SQL_OTWARCIA):
        otwarcia[r["client_id"]].append(r)
    z_przypomnieniem = {r["client_id"] for r in query_all(
        "SELECT DISTINCT client_id FROM rozl_dziennik "
        "WHERE przypomnij <= %s AND odhaczono_at IS NULL AND usunieto_at IS NULL", (dzis,))}
    bez_kontrahenta = [
        {"id": r["id"], "numer": r["numer"], "data": _d(r["data_dok"]), "kwota": _f(r["kwota"]),
         "waluta": r["waluta"], "nabywca": r["buyer_name"] or ""}
        for r in query_all(
            "SELECT d.id, d.numer, d.data_dok, d.kwota, d.waluta, w.buyer_name "
            "FROM rozl_dokumenty d LEFT JOIN wz_documents w ON w.id = d.source_id "
            "WHERE d.client_id IS NULL AND d.zrodlo='mes_wz' AND d.usuniety_at IS NULL "
            "  AND d.stan_zrodla <> 'anulowany' AND NOT d.nie_licz AND d.data_dok >= %s "
            "ORDER BY d.data_dok, d.numer", (start,))]

    zero = {"naleznosci": _ZERO, "po_terminie": _ZERO, "gotowka_wz": _ZERO, "nadplaty": _ZERO,
            "obrot": _ZERO, "kg": kilogramy(0), "kg_fv": kilogramy(0), "kg_wz": kilogramy(0),
            "fv_do_zaplaty": _ZERO, "fv_po_terminie": _ZERO, "wz_do_zaplaty": _ZERO,
            "wz_po_terminie": _ZERO, "do_7_dni": _ZERO, "wplynelo": _ZERO,
            "wiek_7": _ZERO, "wiek_30": _ZERO, "wiek_ponad_30": _ZERO}
    podsumowanie: dict[str, dict] = {"PLN": dict(zero), "EUR": dict(zero)}
    kontrahenci = []
    inna_waluta = 0
    for cid, klient in klienci.items():
        docs = [r for r in dokumenty[cid] if r["stan_zrodla"] != "anulowany"]
        # Wiersz salda otwarcia (choćby 0) wystarcza, żeby klient był na liście
        # (kontrahent dodany bez dokumentów); do ksiąg idą tylko niezerowe.
        # WZ „nie licz” same w sobie nie robią z klienta pozycji listy.
        liczone = [r for r in docs if not r["nie_licz"]]
        if not liczone and not wplaty[cid] and not otwarcia[cid]:
            continue
        otw = [o for o in otwarcia[cid] if grosze(o["kwota"]) != 0]
        k = _zbuduj(klient, docs, wplaty[cid], otw, start, None, dzis)
        obrot = obrot_okresu(docs, klient["settlement_currency"], p_od, p_do)
        wz, fv = k["wz"], k["fv"]
        inna_waluta += len(k["inna_waluta"])
        otwarte = [d for ks in KSIEGI for d in k[ks]["dokumenty"] if d["zostalo"] > 0]
        terminy = [d["stan"]["dni"] for d in otwarte if d["stan"]["kod"] != "po_terminie"]
        kontrahenci.append({
            "id": cid, "nazwa": _nazwa(klient), "nip": klient["nip"] or "",
            "waluta": klient["settlement_currency"],
            "saldo_wz": _f(wz["saldo"]), "saldo_fv": _f(fv["saldo"]),
            "saldo": _f(wz["saldo"] + fv["saldo"]),
            "po_terminie": _f(wz["po_terminie"] + fv["po_terminie"]),
            "najstarsza_dni": max(wz["najstarsza_dni"], fv["najstarsza_dni"]),
            "najblizszy_termin_dni": min(terminy) if terminy else None,
            "stan": _stan_klienta(wz, fv, len(k["inna_waluta"])),
            "inna_waluta": len(k["inna_waluta"]),
            "przypomnienie": cid in z_przypomnieniem,
            "obrot": _f(obrot["obrot"]), "kg": _kg(obrot["kg"]),
            "fv": _ksiega_na_liste(fv, obrot["kg_fv"]), "wz": _ksiega_na_liste(wz, obrot["kg_wz"]),
            "ostatnia_wplata": _d(max((kr["data"] for ks in KSIEGI for kr in k[ks]["kredyty"]
                                       if kr["rodzaj"] == "wplata"), default=None)),
            "czeka_na_ceny": len(k["czeka_na_ceny"]),
            "fv_bez_kwoty": obrot["fv_bez_kwoty"]})
        suma = podsumowanie.setdefault(klient["settlement_currency"], dict(zero))
        suma["naleznosci"] += wz["do_zaplaty"] + fv["do_zaplaty"]
        suma["po_terminie"] += wz["po_terminie"] + fv["po_terminie"]
        suma["nadplaty"] += wz["nadplata"] + fv["nadplata"]
        suma["gotowka_wz"] += sum((d["zostalo"] for d in wz["dokumenty"]
                                   if d["forma"] == "gotowka"), _ZERO)
        suma["obrot"] += obrot["obrot"]
        for p in ("kg", "kg_fv", "kg_wz"):
            suma[p] += obrot[p]
        for ks in KSIEGI:
            suma[f"{ks}_do_zaplaty"] += k[ks]["do_zaplaty"]
            suma[f"{ks}_po_terminie"] += k[ks]["po_terminie"]
            suma["wplynelo"] += sum((kr["kwota"] for kr in k[ks]["kredyty"] if kr["rodzaj"] == "wplata"
                                     and kr["data"] >= p_od and (p_do is None or kr["data"] <= p_do)), _ZERO)
        for d in otwarte:
            dni = d["stan"]["dni"]
            if d["stan"]["kod"] != "po_terminie":
                if dni <= DNI_NAPRZOD:
                    suma["do_7_dni"] += d["zostalo"]
            else:
                suma["wiek_7" if dni <= 7 else "wiek_30" if dni <= 30 else "wiek_ponad_30"] += d["zostalo"]
    # Rozliczeni zawsze na końcu (spec 8.1), reszta: najdłużej zalegający na górze.
    kontrahenci.sort(key=lambda r: (r["stan"] == "rozliczony", -r["najstarsza_dni"],
                                    r["saldo"]))
    wynik_sum: dict[str, Any] = {w: {p: (_kg(v) if p.startswith("kg") else _f(v)) for p, v in s.items()}
                                 for w, s in podsumowanie.items()}
    wynik_sum.update(_w_zlotowkach(podsumowanie, dzis))
    return {"start": start.isoformat(),
            "okres": {"od": p_od.isoformat(), "do": _d(p_do)},
            "podsumowanie": wynik_sum,
            "kontrahenci": kontrahenci, "bez_kontrahenta": bez_kontrahenta,
            "inna_waluta": inna_waluta, "wylaczeni": wylaczeni}


# ── Szczegóły dokumentu ─────────────────────────────────────────────────

def dokument(dokument_id: str) -> dict:
    """Dokument z rozliczeniem (`Dok`), wpłatami, które go pokryły,
    i historią zmian (od najstarszej)."""
    wynik, pokrycie = _dok_z_rozliczeniem(dokument_id)
    wpisy = query_all(
        "SELECT akcja, opis, przed, po, powod, kto, kiedy FROM rozl_historia "
        "WHERE obiekt='dokument' AND obiekt_id=%s ORDER BY kiedy, id", (dokument_id,))
    # `pokrycie[]`: data, forma, kwota (ile z kredytu poszło na ten dokument),
    # kwota_wplaty (cała kwota wpłaty / kredytu), uwagi, kto, rodzaj
    # ('wplata'|'korekta'|'otwarcie'), wplata_id (id wpłaty; None dla innych).
    return {**wynik, "pokrycie": pokrycie,
            "historia": [{**h, "kiedy": h["kiedy"].isoformat()} for h in wpisy]}


def _dok_z_rozliczeniem(dokument_id: str) -> tuple[dict, list]:
    """`Dok` (stan z bieżącego rozliczenia księgi) i lista wpłat, które go pokryły."""
    row = query_one("SELECT d.*, c.settlement_currency FROM rozl_dokumenty d "
                    "LEFT JOIN clients c ON c.id = d.client_id WHERE d.id=%s", (dokument_id,))
    if not row:
        raise HTTPException(404, "Dokument nie znaleziony")
    wynik, pokrycie = None, []
    if row["client_id"] and row["settlement_currency"]:
        k = ksiegi_klienta(row["client_id"])
        ks = k[row["ksiega"]]
        d = next((d for d in ks["dokumenty"] if d["id"] == dokument_id), None)
        kor = next((kr for kr in ks["kredyty"]
                    if kr["id"] == dokument_id and kr["rodzaj"] == "korekta"), None)
        if kor is not None:
            numery = {x["id"]: x["numer"] for x in ks["dokumenty"]}
            wynik = {**_dok_poza_ksiega(row), "rozliczyla": _rozliczyla(kor, numery)}
        if d is not None:
            wynik = _dok_json(d)
            kredyty = {kr["id"]: kr for kr in ks["kredyty"]}
            for p in d["pokrycie"]:
                kr = kredyty[p["kredyt_id"]]
                uwagi = kr["uwagi"]
                if kr["rodzaj"] != "wplata":
                    uwagi = " ".join(x for x in (kr["numer"], uwagi) if x)
                pokrycie.append({"data": _d(kr["data"]), "forma": kr["forma"],
                                 "kwota": _f(p["kwota"]), "kwota_wplaty": _f(kr["kwota"]),
                                 "uwagi": uwagi, "kto": kr.get("utworzyl") or "",
                                 "rodzaj": kr["rodzaj"],
                                 "wplata_id": kr["id"] if kr["rodzaj"] == "wplata" else None})
    if wynik is None:
        wynik = _dok_poza_ksiega(row)
    wynik["ksiega"] = row["ksiega"]
    wynik["client_id"] = row["client_id"]
    return wynik, pokrycie


def _dok_poza_ksiega(row: dict) -> dict:
    """Dokument, który nie bierze udziału w rozliczeniu (usunięty, anulowany,
    czeka na ceny, korekta, inna waluta, bez kontrahenta)."""
    if row["usuniety_at"] is not None:
        kod = "usuniety"
    elif row.get("nie_licz"):
        kod = "nie_licz"
    elif row["stan_zrodla"] != "aktywny":
        kod = row["stan_zrodla"]
    elif row["settlement_currency"] and row["waluta"] != row["settlement_currency"]:
        kod = "inna_waluta"
    elif grosze(row["kwota"]) < 0:
        kod = "korekta"
    else:
        kod = "bez_kontrahenta"
    # FV z kursu czekająca na kwotę (Task 2) — kwota None, nie 0.
    kwota = None if faktura_bez_kwoty(row) else _f(row["kwota"])
    return {"id": row["id"], "numer": row["numer"], "data": _d(row["data_dok"]),
            "kwota": kwota, "zaplacono": 0.0, "zostalo": 0.0,
            "termin": _d(row["termin"]), "forma": row["forma"], "uwagi": row["uwagi"] or "",
            "zrodlo": row["zrodlo"], "otwarcie": False,
            "stan": {"kod": kod, "dni": 0, "czesciowo": False},
            "zamkniety": None, "brak_vat": bool(row["brak_vat"]),
            "korekta": kod == "korekta", "rozliczyla": [], "kg": _kg(row.get("kg")),
            "nie_licz": bool(row.get("nie_licz")), "nie_licz_powod": row.get("nie_licz_powod")}


# ═══ Zapisy biura ═══════════════════════════════════════════════════════
#
# Każdy zapis i jego wiersze historii idą w jednej transakcji. Zapisy do
# `rozl_dokumenty` biorą najpierw blokadę księgi WZ — nie mogą ścigać się
# z synchronizacją. Pieniądze przychodzą jako liczby (parsowanie polskiego
# tekstu robi warstwa tras) i zamieniane są na `Decimal(str(x))`.

FORMY = ("gotowka", "przelew")
WALUTY = ("PLN", "EUR")
_MAX_KWOTA = Decimal("1e12")  # NUMERIC(14,2)


def _kwota(x: Any) -> Decimal:
    """Kwota z liczby: skończona, w groszach, mieszcząca się w NUMERIC(14,2)."""
    try:
        d = Decimal(str(x))
    except (ArithmeticError, ValueError, TypeError):
        raise HTTPException(400, "Nieprawidłowa kwota")
    if isinstance(x, bool) or not d.is_finite():
        raise HTTPException(400, "Nieprawidłowa kwota")
    d = grosze(d)
    if abs(d) >= _MAX_KWOTA:
        raise HTTPException(400, "Kwota jest za duża")
    return d


_MAX_KG = Decimal("1e9")  # NUMERIC(12,3)


def _kg_wartosc(x: Any) -> Optional[Decimal]:
    """Kilogramy z liczby (pusta → None): skończone, >= 0, w NUMERIC(12,3)."""
    if x is None or x == "":
        return None
    try:
        d = Decimal(str(x))
    except (ArithmeticError, ValueError, TypeError):
        raise HTTPException(400, "Nieprawidłowa liczba kg")
    if isinstance(x, bool) or not d.is_finite():
        raise HTTPException(400, "Nieprawidłowa liczba kg")
    d = kilogramy(d)
    if d < 0:
        raise HTTPException(400, "Kilogramy nie mogą być ujemne")
    if d >= _MAX_KG:
        raise HTTPException(400, "Za dużo kilogramów")
    return d


def _kg_pl(x: Any) -> str:
    """Kilogramy w opisie historii: `12,5 kg`, brak — `—`."""
    if x is None:
        return "—"
    txt = f"{kilogramy(x):,.3f}".rstrip("0").rstrip(".")
    return txt.replace(",", " ").replace(".", ",") + " kg"


def _data(x: Any, pole: str) -> date:
    if isinstance(x, date):
        return x
    if isinstance(x, str):
        try:
            return date.fromisoformat(x)
        except ValueError:
            pass
    raise HTTPException(400, f"Nieprawidłowa data: {pole}")


def _ksiega(ksiega: str) -> str:
    if ksiega not in KSIEGI:
        raise HTTPException(400, "Księga musi być WZ albo FV")
    return ksiega


def _forma(forma: Any) -> str:
    if forma not in FORMY:
        raise HTTPException(400, "Forma płatności musi być gotówka albo przelew")
    return forma


def _pl(d: date) -> str:
    return d.strftime("%d.%m.%Y")


def _po_starcie(d: date, co: str) -> None:
    start = data_startu()
    if d < start:
        raise HTTPException(400, f"{co} sprzed daty startu rozliczeń ({_pl(start)}) "
                                 "jest już w saldzie otwarcia")


def _json(x: Any) -> Any:
    """Wartość pola do `przed/po` w historii."""
    if isinstance(x, Decimal):
        return float(x)
    if isinstance(x, date):
        return x.isoformat()
    return x


def _w_opisie(x: Any) -> str:
    """Wartość w opisie historii po polsku: kwota `1 250,00` (minus typograficzny),
    data `20.09.2026`, pusta — `—`."""
    if x is None or x == "":
        return "—"
    if isinstance(x, (Decimal, float)) and not isinstance(x, bool):
        return _kwota_pl(x)
    if isinstance(x, date):
        return _pl(x)
    return str(x)


def _powod(powod: Optional[str], komunikat: str) -> str:
    powod = (powod or "").strip()
    if not powod:
        raise HTTPException(400, komunikat)
    return powod


def _dok(dokument_id: str) -> dict:
    return _dok_z_rozliczeniem(dokument_id)[0]


def _klient_cx(conn, client_id: str, zablokuj: bool = False) -> dict:
    row = cx_query_one(conn, _SQL_KLIENT + " WHERE id=%s" + (" FOR UPDATE" if zablokuj else ""),
                       (client_id,))
    if not row:
        raise HTTPException(404, "Kontrahent nie znaleziony")
    return row


def _numer_wolny(conn, client_id: str, numer: str, poza_id: str = "") -> None:
    if cx_query_one(conn, "SELECT 1 FROM rozl_dokumenty WHERE client_id=%s AND numer=%s "
                          "AND ksiega='fv' AND usuniety_at IS NULL AND id<>%s",
                    (client_id, numer, poza_id)):
        raise HTTPException(400, f"Faktura {numer} jest już wpisana temu kontrahentowi")


# ── Faktury i edycja dokumentów ─────────────────────────────────────────

def dodaj_fakture(client_id: str, *, numer: str, data: date, kwota: Any,
                  termin: Optional[date], forma: Optional[str], uwagi: str,
                  kto: str, kg: Any = None) -> dict:
    """Ręczna faktura w księdze FV (kwota ujemna = korekta), opcjonalnie z kg.
    Zwraca `Dok`."""
    numer = (numer or "").strip()
    if not numer:
        raise HTTPException(400, "Podaj numer faktury")
    data = _data(data, "data faktury")
    k = _kwota(kwota)
    if k == 0:
        raise HTTPException(400, "Kwota faktury nie może być zerowa")
    _po_starcie(data, "Faktura")
    kg = _kg_wartosc(kg)
    dok_id = cuid()
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        klient = _klient_cx(conn, client_id)
        termin = (_data(termin, "termin") if termin is not None
                  else data + timedelta(days=klient["rozl_termin_fv"]))
        if termin < data:
            raise HTTPException(400, "Termin płatności nie może być przed datą faktury")
        forma = _forma(forma if forma is not None else klient["rozl_forma_fv"])
        _numer_wolny(conn, client_id, numer)
        cx_execute(
            conn,
            "INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, numer, data_dok, "
            " kwota, waluta, termin, forma, uwagi, utworzyl, kg) "
            "VALUES (%s,%s,'fv','reczna',%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (dok_id, client_id, numer, data, k, klient["settlement_currency"], termin, forma,
             uwagi or "", kto or "", kg))
        po = {"kwota": float(k), "termin": termin.isoformat(), "forma": forma}
        if kg is not None:
            po["kg"] = float(kg)
        historia(conn, client_id=client_id, obiekt="dokument", obiekt_id=dok_id,
                 akcja="dodano", opis=f"dodano fakturę {numer}", po=po, kto=kto)
    return _dok(dok_id)


def dodaj_wz_reczna(client_id: str, *, numer: str, data: date, kwota: Any,
                    termin: Optional[date], forma: Optional[str], uwagi: str,
                    kto: str, kg: Any = None) -> dict:
    """Ręczna WZ w księdze WZ — towar wydany poza MES albo dokument, którego
    system nie wystawił (właściciel 13.11.2026: „jak w FV: z systemu +
    możliwość ręcznego dodania WZ"). Kwota brutto > 0; korekty robi się
    wpłatą/edycją, nie ujemną WZ. Zwraca `Dok`."""
    numer = (numer or "").strip()
    if not numer:
        raise HTTPException(400, "Podaj numer WZ")
    data = _data(data, "data WZ")
    k = _kwota(kwota)
    if k <= 0:
        raise HTTPException(400, "Kwota WZ musi być większa od zera")
    _po_starcie(data, "WZ")
    kg = _kg_wartosc(kg)
    dok_id = cuid()
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        klient = _klient_cx(conn, client_id)
        termin = (_data(termin, "termin") if termin is not None
                  else data + timedelta(days=klient["rozl_termin_wz"]))
        if termin < data:
            raise HTTPException(400, "Termin płatności nie może być przed datą WZ")
        forma = _forma(forma if forma is not None else klient["rozl_forma_wz"])
        _numer_wolny_w_ksiedze(conn, client_id, "wz", numer)
        cx_execute(
            conn,
            "INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, numer, data_dok, "
            " kwota, waluta, termin, termin_reczny, forma, uwagi, utworzyl, kg) "
            "VALUES (%s,%s,'wz','reczna',%s,%s,%s,%s,%s,true,%s,%s,%s,%s)",
            (dok_id, client_id, numer, data, k, klient["settlement_currency"], termin, forma,
             uwagi or "", kto or "", kg))
        po = {"kwota": float(k), "termin": termin.isoformat(), "forma": forma}
        if kg is not None:
            po["kg"] = float(kg)
        historia(conn, client_id=client_id, obiekt="dokument", obiekt_id=dok_id,
                 akcja="dodano", opis=f"dodano ręcznie WZ {numer}", po=po, kto=kto)
    return _dok(dok_id)


_POLA_KAZDEGO = ("termin", "forma", "uwagi")
_POLA_RECZNEJ = ("kwota", "numer", "data", "kg")
# Pola poza `_POLA_KAZDEGO`, które wolno zmienić — wg źródła dokumentu.
_POLA_ZRODLA = {"reczna": set(_POLA_RECZNEJ),
                ZRODLO_OTWARCIE: {"kwota", "numer", "data"},
                ZRODLO_KURS: {"kwota", "kg"}}
_ODMOWA_ZRODLA = {"mes_wz": "Kwotę, numer i datę WZ zmienia się w dokumentach WZ",
                  "subiekt": "Fakturę z Subiekta poprawia się w Subiekcie",
                  ZRODLO_OTWARCIE: "Zaległy dokument sprzed startu nie ma kilogramów — "
                                   "nie wchodzi do obrotu ani kg",
                  ZRODLO_KURS: "Numer i datę faktury z kursu zmienia się w papierach kursu"}
_KOLUMNA = {"termin": "termin", "forma": "forma", "uwagi": "uwagi", "kwota": "kwota",
            "numer": "numer", "data": "data_dok", "kg": "kg"}
_OPIS_POLA = {"termin": "termin płatności", "forma": "forma płatności", "uwagi": "uwagi",
              "kwota": "kwota", "numer": "numer", "data": "data dokumentu", "kg": "kilogramy"}


def _numer_wolny_w_ksiedze(conn, client_id: str, ksiega: str, numer: str,
                           poza_id: str = "") -> None:
    """Numer dokumentu wolny w księdze klienta (FV — każde źródło; WZ — też)."""
    if ksiega == "fv":
        _numer_wolny(conn, client_id, numer, poza_id)
        return
    if cx_query_one(conn, "SELECT 1 FROM rozl_dokumenty WHERE client_id=%s AND numer=%s "
                          "AND ksiega='wz' AND usuniety_at IS NULL AND id<>%s "
                          "AND stan_zrodla<>'anulowany'",
                    (client_id, numer, poza_id)):
        raise HTTPException(400, f"Dokument {numer} jest już w księdze WZ tego kontrahenta")


def _nie_z_przyszlosci(d: date) -> None:
    """Zaległy dokument może mieć każdą datę do dziś, także po starcie rozliczeń
    (właściciel 28.12.2026). Dzień zapasu: serwer liczy w UTC."""
    if d > date.today() + timedelta(days=1):
        raise HTTPException(400, f"Data zaległego dokumentu jest z przyszłości ({_pl(d)})")


def edytuj_dokument(dokument_id: str, zmiany: dict, kto: str, powod: str = "") -> dict:
    """Zmiana pól dokumentu. `termin`/`forma`/`uwagi` — każdy dokument (ręczny
    termin przeżywa synchronizację WZ); `kwota`/`numer`/`data`/`kg` — ręczne;
    `kwota`/`numer`/`data` — zaległe (data najpóźniej dzisiejsza);
    `kwota`/`kg` — FV z kursu. Zmiana kwoty z powodem — poza PIERWSZYM
    wpisaniem kwoty FV z kursu: wtedy faktura wchodzi do salda, a termin
    (gdy nie był ustawiony ręcznie) liczy się od daty i terminu FV klienta.
    Każde zmienione pole → wiersz historii."""
    nieznane = set(zmiany) - set(_POLA_KAZDEGO) - set(_POLA_RECZNEJ)
    if nieznane:
        raise HTTPException(400, f"Nie można zmienić pola: {', '.join(sorted(nieznane))}")
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        dok = cx_query_one(conn, "SELECT * FROM rozl_dokumenty WHERE id=%s FOR UPDATE",
                           (dokument_id,))
        if not dok:
            raise HTTPException(404, "Dokument nie znaleziony")
        if dok["usuniety_at"] is not None:
            raise HTTPException(400, "Dokument jest usunięty")
        dozwolone = _POLA_ZRODLA.get(dok["zrodlo"], set())
        if set(zmiany) & (set(_POLA_RECZNEJ) - dozwolone):
            raise HTTPException(400, _ODMOWA_ZRODLA.get(dok["zrodlo"], _ODMOWA_ZRODLA["mes_wz"]))
        czeka_na_kwote = dok["zrodlo"] == ZRODLO_KURS and dok["kwota"] is None

        nowe: dict[str, Any] = {}
        for pole, wartosc in zmiany.items():
            if pole in ("termin", "data"):
                wartosc = _data(wartosc, _OPIS_POLA[pole])
            elif pole == "forma":
                wartosc = _forma(wartosc)
            elif pole == "uwagi":
                wartosc = str(wartosc or "")
            elif pole == "numer":
                wartosc = str(wartosc or "").strip()
                if not wartosc:
                    raise HTTPException(400, "Podaj numer dokumentu" if dok["ksiega"] == "wz"
                                        else "Podaj numer faktury")
            elif pole == "kwota":
                wartosc = _kwota(wartosc)
                if dok["zrodlo"] == "reczna" and dok["ksiega"] == "wz":
                    if wartosc <= 0:
                        raise HTTPException(400, "Kwota WZ musi być większa od zera")
                elif dok["zrodlo"] == "reczna":
                    if wartosc == 0:
                        raise HTTPException(400, "Kwota faktury nie może być zerowa")
                elif wartosc <= 0:
                    raise HTTPException(400, "Kwota musi być większa od zera")
            elif pole == "kg":
                wartosc = _kg_wartosc(wartosc)
            if wartosc != dok[_KOLUMNA[pole]]:
                nowe[pole] = wartosc
        if not nowe:
            return _dok(dokument_id)

        if "kwota" in nowe and not czeka_na_kwote:
            powod = _powod(powod, "Podaj powód zmiany kwoty")
        if "data" in nowe:
            if dok["zrodlo"] == ZRODLO_OTWARCIE:
                _nie_z_przyszlosci(nowe["data"])
            else:
                _po_starcie(nowe["data"], "Faktura")
        if "numer" in nowe:
            _numer_wolny_w_ksiedze(conn, dok["client_id"], dok["ksiega"], nowe["numer"],
                                   dokument_id)
        dodatkowe: list[str] = []
        if "kwota" in nowe and czeka_na_kwote:
            # Pierwsza kwota FV z kursu: faktura wchodzi do salda.
            dodatkowe.append("stan_zrodla='aktywny'")
            if "termin" not in nowe and not dok["termin_reczny"] and dok["client_id"]:
                klient = _klient_cx(conn, dok["client_id"])
                termin = dok["data_dok"] + timedelta(days=klient["rozl_termin_fv"])
                if termin != dok["termin"]:
                    nowe["termin"] = termin
        if nowe.get("termin", dok["termin"]) < nowe.get("data", dok["data_dok"]):
            raise HTTPException(400, "Termin płatności nie może być przed datą dokumentu")

        ustaw = [f"{_KOLUMNA[p]}=%s" for p in nowe] + dodatkowe
        if "termin" in zmiany and "termin" in nowe:
            ustaw.append("termin_reczny=true")
        cx_execute(conn, f"UPDATE rozl_dokumenty SET {', '.join(ustaw)} WHERE id=%s",
                   (*nowe.values(), dokument_id))
        for pole, wartosc in nowe.items():
            przed = _json(dok[_KOLUMNA[pole]])
            po = _json(wartosc)
            opis = _kg_pl if pole == "kg" else _w_opisie
            historia(conn, client_id=dok["client_id"], obiekt="dokument",
                     obiekt_id=dokument_id,
                     akcja=pole if pole in ("kwota", "termin", "forma", "uwagi") else "zmiana",
                     opis=f"{dok['numer']}: {_OPIS_POLA[pole]} {opis(dok[_KOLUMNA[pole]])} "
                          f"→ {opis(wartosc)}",
                     przed={pole: przed}, po={pole: po}, powod=powod, kto=kto)
    return _dok(dokument_id)


def ustaw_nie_licz(dokument_id: str, nie_licz: Any, powod: str, kto: str) -> dict:
    """WZ „nie licz do rozrachunków” (albo cofnięcie) — zawsze z powodem.
    Tylko księga WZ: faktury liczą się zawsze. Zwraca `Dok`."""
    if not isinstance(nie_licz, bool):
        raise HTTPException(400, "Pole nie_licz musi być tak albo nie")
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        dok = cx_query_one(conn, "SELECT id, client_id, ksiega, numer, nie_licz, usuniety_at "
                                 "FROM rozl_dokumenty WHERE id=%s FOR UPDATE", (dokument_id,))
        if not dok:
            raise HTTPException(404, "Dokument nie znaleziony")
        if dok["ksiega"] != "wz":
            raise HTTPException(400, "Faktury zawsze liczą się do rozrachunków")
        if dok["usuniety_at"] is not None:
            raise HTTPException(400, "Dokument jest usunięty")
        powod = _powod(powod, "Podaj powód" if nie_licz else "Podaj powód cofnięcia")
        if dok["nie_licz"] != nie_licz:
            cx_execute(conn, "UPDATE rozl_dokumenty SET nie_licz=%s, nie_licz_powod=%s "
                             "WHERE id=%s", (nie_licz, powod if nie_licz else None, dokument_id))
            historia(conn, client_id=dok["client_id"], obiekt="dokument",
                     obiekt_id=dokument_id, akcja="nie_licz" if nie_licz else "licz",
                     opis=(f"{dok['numer']}: nie liczona do rozrachunków" if nie_licz
                           else f"{dok['numer']}: znów liczona do rozrachunków"),
                     przed={"nie_licz": dok["nie_licz"]}, po={"nie_licz": nie_licz},
                     powod=powod, kto=kto)
    return _dok(dokument_id)


def usun_dokument(dokument_id: str, powod: str, kto: str) -> None:
    """Miękkie usunięcie dokumentu wpisanego ręcznie, zaległego sprzed startu
    albo FV z kursu (z powodem; ponowne wystawienie kursu jej nie wskrzesza).
    Wpłaty do niego przypięte nie giną — w rozliczeniu idą na najstarsze
    otwarte dokumenty."""
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        dok = cx_query_one(conn, "SELECT id, client_id, zrodlo, numer, kwota, usuniety_at "
                                 "FROM rozl_dokumenty WHERE id=%s FOR UPDATE", (dokument_id,))
        if not dok:
            raise HTTPException(404, "Dokument nie znaleziony")
        if dok["zrodlo"] == "mes_wz":
            raise HTTPException(400, "WZ anuluje się w dokumentach WZ")
        if dok["zrodlo"] not in ("reczna", ZRODLO_OTWARCIE, ZRODLO_KURS):
            raise HTTPException(400, "Fakturę z Subiekta poprawia się w Subiekcie")
        if dok["usuniety_at"] is not None:
            raise HTTPException(400, "Dokument jest już usunięty")
        powod = _powod(powod, "Podaj powód usunięcia")
        cx_execute(conn, "UPDATE rozl_dokumenty SET usuniety_at=now(), usuniety_przez=%s, "
                         "powod_usuniecia=%s WHERE id=%s", (kto or "", powod, dokument_id))
        historia(conn, client_id=dok["client_id"], obiekt="dokument", obiekt_id=dokument_id,
                 akcja="usunieto", opis=f"usunięto {dok['numer']}",
                 przed={"kwota": None if dok["kwota"] is None else float(dok["kwota"])},
                 powod=powod, kto=kto)


# ── Zaległe dokumenty (saldo otwarcia rozpisane, każda data do dziś) ─────────

def dodaj_zalegle(client_id: str, dokumenty: list, kto: str) -> list[dict]:
    """Zaległe dokumenty z dowolną datą do dziś (`zrodlo='otwarcie'`) — paczka
    wierszy `{ksiega, numer, data, termin?, kwota, uwagi?}`, zapisywana w całości
    albo wcale. `kwota` to kwota POZOSTAŁA do zapłaty (> 0); termin domyślnie
    data + termin klienta tej księgi; forma — domyślna klienta dla księgi.
    Wchodzą do księgi (wpłatę można do nich przypiąć, dni po terminie od
    prawdziwego terminu), nigdy do obrotu ani kg. Zwraca listę `Dok`."""
    if not isinstance(dokumenty, list) or not dokumenty:
        raise HTTPException(400, "Dodaj co najmniej jeden zaległy dokument")
    wiele = len(dokumenty) > 1
    wiersze: list[dict] = []
    for i, w in enumerate(dokumenty, start=1):
        try:
            if not isinstance(w, dict):
                raise HTTPException(400, "Nieprawidłowy wiersz")
            ksiega = _ksiega(w.get("ksiega"))
            numer = str(w.get("numer") or "").strip()
            if not numer:
                raise HTTPException(400, "Podaj numer dokumentu")
            data = _data(w.get("data"), "data wystawienia")
            _nie_z_przyszlosci(data)
            k = _kwota(w.get("kwota"))
            if k <= 0:
                raise HTTPException(400, "Kwota do zapłaty musi być większa od zera")
            termin = None if w.get("termin") in (None, "") else _data(w.get("termin"), "termin")
            if termin is not None and termin < data:
                raise HTTPException(400, "Termin płatności nie może być przed datą dokumentu")
            if any(x["ksiega"] == ksiega and x["numer"] == numer for x in wiersze):
                raise HTTPException(400, f"Numer {numer} powtarza się na liście")
        except HTTPException as e:
            if wiele:
                raise HTTPException(e.status_code, f"Wiersz {i}: {e.detail}")
            raise
        wiersze.append({"ksiega": ksiega, "numer": numer, "data": data, "kwota": k,
                        "termin": termin, "uwagi": str(w.get("uwagi") or ""), "nr": i})
    ids: list[str] = []
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)
        klient = _klient_cx(conn, client_id)
        for w in wiersze:
            try:
                _numer_wolny_w_ksiedze(conn, client_id, w["ksiega"], w["numer"])
            except HTTPException as e:
                if wiele:
                    raise HTTPException(e.status_code, f"Wiersz {w['nr']}: {e.detail}")
                raise
            termin = w["termin"] or w["data"] + timedelta(
                days=klient[f"rozl_termin_{w['ksiega']}"])
            forma = klient[f"rozl_forma_{w['ksiega']}"]
            dok_id = cuid()
            cx_execute(
                conn,
                "INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, numer, data_dok, "
                " kwota, waluta, termin, termin_reczny, forma, uwagi, utworzyl) "
                "VALUES (%s,%s,%s,'otwarcie',%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (dok_id, client_id, w["ksiega"], w["numer"], w["data"], w["kwota"],
                 klient["settlement_currency"], termin, w["termin"] is not None, forma,
                 w["uwagi"], kto or ""))
            historia(conn, client_id=client_id, obiekt="dokument", obiekt_id=dok_id,
                     akcja="dodano",
                     opis=f"dodano zaległy dokument {w['numer']} ({w['ksiega'].upper()}) "
                          f"z {_pl(w['data'])}: do zapłaty {_kwota_pl(w['kwota'])} "
                          f"{klient['settlement_currency']}",
                     po={"ksiega": w["ksiega"], "kwota": float(w["kwota"]),
                         "data": w["data"].isoformat(), "termin": termin.isoformat()},
                     kto=kto)
            ids.append(dok_id)
    return [_dok(i) for i in ids]


# ── FV z papierów kursu (D4) ────────────────────────────────────────────

def _klucz_kursu(loading_id: str, order_id: Any, czesc: Optional[int] = None) -> str:
    """Klucz zamówienia kursu w `rozl_dokumenty.kurs_zamowienia`; druga i następna faktura tej samej wysyłki ma „#2”."""
    return f"{loading_id}/{order_id}" + (f"#{czesc}" if (czesc or 0) > 1 else "")


def _mapa(x: Any) -> dict:
    if isinstance(x, str):
        x = json.loads(x or "{}")
    return dict(x or {})


def _kg_mapy(mapa: dict) -> Decimal:
    return kilogramy(sum((Decimal(str(v)) for v in mapa.values()), Decimal(0)))


def zapisz_fv_z_kursu(loading_id: str, pozycje: list[dict]) -> list[str]:
    """Faktury z papierów kursu do rozrachunków — BEZ KWOTY.

    `pozycje`: `[{"order_id", "invoice_no", "kg"}]` — numer faktury, który
    poszedł na CMR odbiorcy, i kg części fakturowanej zamówienia. Pozycje bez
    numeru albo bez kg (brak części fakturowanej) nic nie zapisują (gdy
    zamówienie już zasila FV z kursu — ostrzeżenie w logu, nic nie usuwamy).

    Każda FV z kursu pamięta, które zamówienia ją zasilają
    (`kurs_zamowienia`: `{"<kurs>/<zamówienie>": kg}`), a jej kg to suma tej
    mapy — więc kursy wystawiane po kawałku (biuro wystawia tylko zamówienia
    „do wystawienia”) i ten sam numer na kilku zamówieniach dają jedną FV
    z pełną sumą kg. Zamówienie, które przy ponownym wystawieniu dostało inny
    numer, przechodzi do FV o nowym numerze; gdy WSZYSTKIE zamówienia starej
    FV przechodzą razem pod numer, którego jeszcze nie ma — to poprawka numeru:
    stara FV zmienia numer (wpisana kwota zostaje). Kwoty wpisanej przez biuro
    upsert nie rusza nigdy. FV usunięta przez biuro (ten kurs, ten numer) nie
    wraca; faktura o tym numerze z innego źródła (ręczna) — zostaje, nic nie
    dublujemy. Wołający (wystawienie kursu) łapie każdy błąd: rozrachunki
    nigdy nie blokują papierów. Zwraca id zapisanych/zmienionych dokumentów."""
    grupy: dict[tuple, dict] = {}
    for p in pozycje or []:
        numer = str(p.get("invoice_no") or "").strip()
        kg = kilogramy(p.get("kg"))
        klucz = _klucz_kursu(loading_id, p.get("order_id"), p.get("czesc"))
        if not numer or kg <= 0:
            stara = query_one(
                "SELECT numer FROM rozl_dokumenty WHERE zrodlo='kurs' AND usuniety_at IS NULL "
                "AND kurs_zamowienia ? %s", (klucz,))
            if stara:
                logger.warning("rozliczenia.fv_z_kursu.bez_faktury_przy_ponownym",
                               extra={"loading_id": loading_id, "order_id": p.get("order_id"),
                                      "numer": stara["numer"],
                                      "powod": "brak numeru" if not numer else "kg 0"})
            continue
        zam = query_one("SELECT client_id FROM client_orders WHERE id=%s",
                        (p.get("order_id"),))
        if not zam or not zam.get("client_id"):
            logger.warning("rozliczenia.fv_z_kursu.bez_klienta",
                           extra={"loading_id": loading_id, "order_id": p.get("order_id")})
            continue
        g = grupy.setdefault((zam["client_id"], numer), {})
        g[klucz] = float(kg)
    if not grupy:
        return []
    zapisane: list[str] = []
    dzis = date.today()
    _SQL = ("SELECT id, zrodlo, kg, numer, source_id, kurs_zamowienia FROM rozl_dokumenty "
            "WHERE client_id=%s AND ksiega='fv' AND usuniety_at IS NULL ")
    with transaction() as conn:
        zablokuj_ksiege_wz(conn)

        def ustaw_mape(dok: dict, mapa: dict, numer: str) -> None:
            kg = _kg_mapy(mapa)
            cx_execute(conn, "UPDATE rozl_dokumenty SET kurs_zamowienia=%s::jsonb, kg=%s "
                             "WHERE id=%s", (json.dumps(mapa), kg, dok["id"]))
            if dok["kg"] is None or kilogramy(dok["kg"]) != kg:
                historia(conn, client_id=dok.get("client_id"), obiekt="dokument",
                         obiekt_id=dok["id"], akcja="zmiana",
                         opis=f"{numer}: kilogramy {_kg_pl(dok['kg'])} → {_kg_pl(kg)} "
                              "(papiery kursu)",
                         przed={"kg": _json(dok["kg"])}, po={"kg": float(kg)}, kto=KTO_MES)

        for (client_id, numer), nowe in sorted(grupy.items()):
            klient = _klient_cx(conn, client_id)
            obecny = cx_query_one(conn, _SQL + "AND numer=%s FOR UPDATE", (client_id, numer))
            if obecny is not None and obecny["zrodlo"] != ZRODLO_KURS:
                logger.info("rozliczenia.fv_z_kursu.juz_wpisana",
                            extra={"loading_id": loading_id, "numer": numer})
                continue
            if obecny is None and cx_query_one(
                    conn, "SELECT 1 FROM rozl_dokumenty WHERE client_id=%s AND ksiega='fv' "
                          "AND zrodlo='kurs' AND source_id=%s AND numer=%s "
                          "AND usuniety_at IS NOT NULL", (client_id, loading_id, numer)):
                continue  # biuro usunęło — ponowne wystawienie jej nie wskrzesza
            # FV z kursu tego klienta, które dziś zasilają zamówienia z tego
            # wywołania pod INNYM numerem.
            inne = [d for d in cx_query_all(
                conn, _SQL + "AND zrodlo='kurs' AND numer<>%s AND kurs_zamowienia ?| %s "
                             "ORDER BY utworzono, id FOR UPDATE",
                (client_id, numer, list(nowe)))]
            if obecny is None:
                # Poprawka numeru: wszystkie zamówienia starej FV przechodzą
                # razem pod numer, którego jeszcze nie ma.
                kandydat = next((d for d in inne
                                 if _mapa(d["kurs_zamowienia"])
                                 and set(_mapa(d["kurs_zamowienia"])) <= set(nowe)), None)
                if kandydat is not None:
                    cx_execute(conn, "UPDATE rozl_dokumenty SET numer=%s WHERE id=%s",
                               (numer, kandydat["id"]))
                    historia(conn, client_id=client_id, obiekt="dokument",
                             obiekt_id=kandydat["id"], akcja="zmiana",
                             opis=f"{kandydat['numer']}: numer {kandydat['numer']} → {numer} "
                                  "(papiery kursu)",
                             przed={"numer": kandydat["numer"]}, po={"numer": numer},
                             kto=KTO_MES)
                    inne = [d for d in inne if d["id"] != kandydat["id"]]
                    obecny = {**kandydat, "numer": numer}
            # Zamówienia przeniesione pod nowy numer znikają ze starych FV.
            for d in inne:
                mapa = {k: v for k, v in _mapa(d["kurs_zamowienia"]).items() if k not in nowe}
                ustaw_mape({**d, "client_id": client_id}, mapa, d["numer"])
                if not mapa:
                    logger.warning("rozliczenia.fv_z_kursu.fv_bez_zamowien",
                                   extra={"loading_id": loading_id, "numer": d["numer"]})
            if obecny is not None:
                mapa = {**_mapa(obecny["kurs_zamowienia"]), **nowe}
                ustaw_mape({**obecny, "client_id": client_id}, mapa, numer)
                zapisane.append(obecny["id"])
                continue
            dok_id = cuid()
            termin = dzis + timedelta(days=klient["rozl_termin_fv"])
            kg = _kg_mapy(nowe)
            cx_execute(
                conn,
                "INSERT INTO rozl_dokumenty (id, client_id, ksiega, zrodlo, source_id, numer, "
                " data_dok, kwota, waluta, termin, forma, stan_zrodla, kg, kurs_zamowienia, "
                " utworzyl) "
                "VALUES (%s,%s,'fv','kurs',%s,%s,%s,NULL,%s,%s,%s,'czeka_na_kwote',%s,%s::jsonb,%s)",
                (dok_id, client_id, loading_id, numer, dzis, klient["settlement_currency"],
                 termin, klient["rozl_forma_fv"], kg, json.dumps(nowe), KTO_MES))
            historia(conn, client_id=client_id, obiekt="dokument", obiekt_id=dok_id,
                     akcja="dodano",
                     opis=f"faktura {numer} z papierów kursu — czeka na kwotę ({_kg_pl(kg)})",
                     po={"kg": float(kg), "zamowienia": sorted(nowe)}, kto=KTO_MES)
            zapisane.append(dok_id)
    logger.info("rozliczenia.fv_z_kursu", extra={"loading_id": loading_id,
                                                  "dokumenty": len(zapisane)})
    return zapisane


# ── Wpłaty ──────────────────────────────────────────────────────────────

_NOWA_WPLATA = "__nowa_wplata__"


def _podglad(client_id: str, ksiega: str, kwota: Decimal, dokument_id: Optional[str],
             data: date) -> dict:
    """Co rozliczy wpłata: księga przeliczona z dopisanym hipotetycznym
    kredytem, porównana dokument po dokumencie ze stanem bieżącym."""
    teraz = ksiegi_klienta(client_id)[ksiega]
    if dokument_id is not None and dokument_id not in {d["id"] for d in teraz["dokumenty"]}:
        raise HTTPException(400, "Wskazany dokument nie należy do tej księgi kontrahenta")
    po = rozlicz_ksiege(teraz["dokumenty"], teraz["kredyty"] + [
        {"id": _NOWA_WPLATA, "data": data, "kwota": kwota, "dokument_id": dokument_id}])
    przed = {d["id"]: d["zostalo"] for d in teraz["dokumenty"]}
    przydzialy = []
    for d in po["dokumenty"]:
        roznica = przed[d["id"]] - d["zostalo"]
        if roznica > 0:
            przydzialy.append({"dokument_id": d["id"], "numer": d["numer"],
                               "kwota": _f(roznica), "zostalo_przed": _f(przed[d["id"]]),
                               "zostalo_po": _f(d["zostalo"]), "zamyka": d["zostalo"] == 0})
    # Wskazany dokument pokrywany jest pierwszy — tak też go pokazujemy.
    przydzialy.sort(key=lambda p: p["dokument_id"] != dokument_id)
    return {"przydzialy": przydzialy, "nadwyzka": _f(po["nadplata"] - teraz["nadplata"])}


def _wplata_dane(client_id: str, ksiega: str, kwota: Any, data: Any) -> tuple[Decimal, date]:
    _ksiega(ksiega)
    k = _kwota(kwota)
    if k <= 0:
        raise HTTPException(400, "Kwota wpłaty musi być większa od zera")
    data = _data(data, "data wpłaty")
    _klient(client_id)
    _po_starcie(data, "Wpłata")
    return k, data


def podglad_wplaty(client_id: str, *, ksiega: str, kwota: Any,
                   dokument_id: Optional[str] = None, data: Optional[date] = None) -> dict:
    """Podgląd rozliczenia wpłaty — bez zapisu."""
    k, data = _wplata_dane(client_id, ksiega, kwota, data or date.today())
    synchronizuj_wz()
    return _podglad(client_id, ksiega, k, dokument_id, data)


def dodaj_wplate(client_id: str, *, ksiega: str, forma: str, kwota: Any, data: date,
                 dokument_id: Optional[str], uwagi: str, kto: str) -> dict:
    """Wpłata w walucie kontrahenta. Zwraca podgląd rozliczenia i `id`."""
    k, data = _wplata_dane(client_id, ksiega, kwota, data)
    _forma(forma)
    synchronizuj_wz()
    wynik = _podglad(client_id, ksiega, k, dokument_id, data)
    wplata_id = cuid()
    with transaction() as conn:
        klient = _klient_cx(conn, client_id)
        cx_execute(
            conn,
            "INSERT INTO rozl_wplaty (id, client_id, ksiega, forma, kwota, waluta, data, "
            " dokument_id, uwagi, utworzyl) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (wplata_id, client_id, ksiega, forma, k, klient["settlement_currency"], data,
             dokument_id, uwagi or "", kto or ""))
        historia(conn, client_id=client_id, obiekt="wplata", obiekt_id=wplata_id,
                 akcja="dodano", opis=f"wpłata {_kwota_pl(k)} {klient['settlement_currency']} "
                                      f"do księgi {ksiega.upper()}",
                 po={"kwota": float(k), "ksiega": ksiega, "forma": forma,
                     "data": data.isoformat()}, kto=kto)
    return {**wynik, "id": wplata_id}


def usun_wplate(wplata_id: str, powod: str, kto: str) -> None:
    """Miękkie usunięcie wpłaty (z powodem); rozliczenie przelicza się od zera."""
    with transaction() as conn:
        w = cx_query_one(conn, "SELECT id, client_id, ksiega, kwota, waluta, usuniety_at "
                               "FROM rozl_wplaty WHERE id=%s FOR UPDATE", (wplata_id,))
        if not w:
            raise HTTPException(404, "Wpłata nie znaleziona")
        if w["usuniety_at"] is not None:
            raise HTTPException(400, "Wpłata jest już usunięta")
        powod = _powod(powod, "Podaj powód usunięcia")
        cx_execute(conn, "UPDATE rozl_wplaty SET usuniety_at=now(), usuniety_przez=%s, "
                         "powod_usuniecia=%s WHERE id=%s", (kto or "", powod, wplata_id))
        historia(conn, client_id=w["client_id"], obiekt="wplata", obiekt_id=wplata_id,
                 akcja="usunieto", opis=f"usunięto wpłatę {_kwota_pl(w['kwota'])} {w['waluta']}",
                 przed={"kwota": float(w["kwota"])}, powod=powod, kto=kto)


# ── Saldo otwarcia ──────────────────────────────────────────────────────

_OPIS_OTWARCIA = {"kwota": "kwota", "waluta": "waluta", "zalegle_od": "zaległe od",
                  "uwagi": "uwagi"}


def ustaw_otwarcie(client_id: str, ksiega: str, *, kwota: Any, zalegle_od: Optional[date],
                   uwagi: str, kto: str) -> None:
    """Saldo otwarcia księgi (minus dług, plus nadpłata) w walucie kontrahenta.
    Każde zmienione pole → wiersz historii `zmiana`."""
    _ksiega(ksiega)
    k = _kwota(kwota)
    if zalegle_od is not None:
        zalegle_od = _data(zalegle_od, "zaległe od")
        start = data_startu()
        if zalegle_od > start:
            raise HTTPException(400, "Data „zaległe od” nie może być późniejsza niż data "
                                     f"startu rozliczeń ({_pl(start)})")
    with transaction() as conn:
        klient = _klient_cx(conn, client_id, zablokuj=True)
        stare = cx_query_one(conn, "SELECT kwota, waluta, zalegle_od, uwagi FROM rozl_otwarcia "
                                   "WHERE client_id=%s AND ksiega=%s", (client_id, ksiega))
        przed = stare or {"kwota": _ZERO, "waluta": klient["settlement_currency"],
                          "zalegle_od": None, "uwagi": ""}
        nowe = {"kwota": k, "waluta": klient["settlement_currency"], "zalegle_od": zalegle_od,
                "uwagi": uwagi or ""}
        rozne = [p for p in nowe if nowe[p] != przed[p]]
        if stare is not None and not rozne:
            return
        cx_execute(
            conn,
            "INSERT INTO rozl_otwarcia (client_id, ksiega, kwota, waluta, zalegle_od, uwagi, "
            " zmieniono, zmienil) VALUES (%s,%s,%s,%s,%s,%s,now(),%s) "
            "ON CONFLICT (client_id, ksiega) DO UPDATE SET kwota=EXCLUDED.kwota, "
            " waluta=EXCLUDED.waluta, zalegle_od=EXCLUDED.zalegle_od, uwagi=EXCLUDED.uwagi, "
            " zmieniono=now(), zmienil=EXCLUDED.zmienil",
            (client_id, ksiega, k, nowe["waluta"], zalegle_od, nowe["uwagi"], kto or ""))
        if stare is None and not rozne:
            # Pierwszy zapis zera: rozliczenia klienta stają się „otwarte”
            # (saldo zaczyna drukować się na WZ) — to też musi zostać w historii.
            historia(conn, client_id=client_id, obiekt="otwarcie",
                     obiekt_id=f"otwarcie-{ksiega}", akcja="dodano",
                     opis=f"saldo otwarcia {ksiega.upper()} wprowadzone: "
                          f"{_kwota_pl(k)} {nowe['waluta']}",
                     po={"kwota": float(k)}, kto=kto)
        for pole in rozne:
            historia(conn, client_id=client_id, obiekt="otwarcie",
                     obiekt_id=f"otwarcie-{ksiega}", akcja="zmiana",
                     opis=f"saldo otwarcia {ksiega.upper()}: {_OPIS_OTWARCIA[pole]} "
                          f"{_w_opisie(przed[pole])} → {_w_opisie(nowe[pole])}",
                     przed={pole: _json(przed[pole])}, po={pole: _json(nowe[pole])}, kto=kto)


# ── Ustawienia kontrahenta ──────────────────────────────────────────────

_POLA_KLIENTA = {"waluta": "settlement_currency", "termin_wz": "rozl_termin_wz",
                 "termin_fv": "rozl_termin_fv", "forma_wz": "rozl_forma_wz",
                 "forma_fv": "rozl_forma_fv", "notatka": "rozl_notatka",
                 "wylaczony": "rozl_wylaczony", "saldo_na_wz": "rozl_saldo_na_wz",
                 "saldo_zakres": "rozl_saldo_zakres"}
_OPIS_KLIENTA = {"waluta": "waluta rozliczeń", "termin_wz": "termin płatności WZ (dni)",
                 "termin_fv": "termin płatności FV (dni)", "forma_wz": "forma płatności WZ",
                 "forma_fv": "forma płatności FV", "notatka": "notatka o kliencie",
                 "wylaczony": "rozrachunki", "saldo_na_wz": "saldo na WZ",
                 "saldo_zakres": "które saldo na WZ"}


# Które saldo drukuje się pod WZ (właściciel 31.12.2026); „brak” = bez salda.
_ZAKRESY_SALDA = {"wszystko": "WZ i faktury", "wz": "tylko WZ", "fv": "tylko faktury"}


def zakres_salda(na_wz: Any, zakres: Any) -> str:
    """Jeden wybór dla biura z dwóch pól klienta: tak/nie i które saldo."""
    if na_wz is False:
        return "brak"
    return zakres if zakres in _ZAKRESY_SALDA else "wszystko"


def _wartosc_opisu(x: Any, pole: str = "") -> str:
    if pole == "wylaczony":
        return "wyłączone" if x else "prowadzone"
    if pole == "saldo_na_wz":
        return "drukowane" if x else "bez salda"
    if pole == "saldo_zakres":
        return _ZAKRESY_SALDA.get(x, str(x))
    return "—" if x is None or x == "" else {"gotowka": "gotówka"}.get(str(x), str(x))


def ustaw_klienta(client_id: str, zmiany: dict, kto: str) -> None:
    """Waluta, domyślne terminy i formy płatności, stała notatka, wyłączenie
    z rozrachunków (`wylaczony`). Nowe ustawienia dotyczą dokumentów dodanych
    później — istniejących nie rusza."""
    nieznane = set(zmiany) - set(_POLA_KLIENTA)
    if nieznane:
        raise HTTPException(400, f"Nie można zmienić pola: {', '.join(sorted(nieznane))}")
    if "saldo_zakres" in zmiany:
        zakres = zmiany["saldo_zakres"]
        if zakres != "brak" and zakres not in _ZAKRESY_SALDA:
            raise HTTPException(400, "Saldo na WZ: WZ i faktury, tylko WZ, tylko faktury albo bez salda")
        # „Bez salda” zostawia ostatni zakres — wróci po ponownym włączeniu.
        zmiany = {k: v for k, v in zmiany.items() if k != "saldo_zakres"} | (
            {"saldo_na_wz": False} if zakres == "brak" else {"saldo_na_wz": True, "saldo_zakres": zakres})
    nowe: dict[str, Any] = {}
    for pole, wartosc in zmiany.items():
        if pole == "waluta":
            if wartosc not in WALUTY:
                raise HTTPException(400, "Waluta rozliczeń musi być PLN albo EUR")
        elif pole in ("termin_wz", "termin_fv"):
            if isinstance(wartosc, bool) or not isinstance(wartosc, (int, float)) \
                    or wartosc != int(wartosc) or not 0 <= wartosc <= 365:
                raise HTTPException(400, "Termin płatności to liczba dni od 0 do 365")
            wartosc = int(wartosc)
        elif pole in ("forma_wz", "forma_fv"):
            _forma(wartosc)
        elif pole == "wylaczony":
            if not isinstance(wartosc, bool):
                raise HTTPException(400, "Prowadzenie rozrachunków: tak albo nie")
        elif pole == "saldo_na_wz":
            if not isinstance(wartosc, bool):
                raise HTTPException(400, "Saldo na WZ: tak albo nie")
        elif pole != "saldo_zakres":
            wartosc = str(wartosc or "")
        nowe[pole] = wartosc
    with transaction() as conn:
        klient = _klient_cx(conn, client_id, zablokuj=True)
        rozne = {p: v for p, v in nowe.items() if klient[_POLA_KLIENTA[p]] != v}
        if not rozne:
            return
        cx_execute(conn, "UPDATE clients SET "
                         + ", ".join(f"{_POLA_KLIENTA[p]}=%s" for p in rozne)
                         + " WHERE id=%s", (*rozne.values(), client_id))
        for pole, wartosc in rozne.items():
            przed = klient[_POLA_KLIENTA[pole]]
            historia(conn, client_id=client_id, obiekt="klient", obiekt_id=client_id,
                     akcja="zmiana",
                     opis=f"{_OPIS_KLIENTA[pole]}: {_wartosc_opisu(przed, pole)} → "
                          f"{_wartosc_opisu(wartosc, pole)}",
                     przed={pole: przed}, po={pole: wartosc}, kto=kto)


# ── Notatki (dawniej dziennik ustaleń, tabela rozl_dziennik) ───────────

def dodaj_wpis_dziennika(client_id: str, tresc: str, przypomnij: Optional[date],
                         kto: str) -> dict:
    """Notatka o kliencie; z datą przypomnienia klient jest wyróżniony
    na liście od tego dnia, dopóki notatka nie zostanie odhaczona."""
    tresc = (tresc or "").strip()
    if not tresc:
        raise HTTPException(400, "Wpisz treść notatki")
    if przypomnij is not None:
        przypomnij = _data(przypomnij, "przypomnij")
    _klient(client_id)
    wpis_id = cuid()
    execute("INSERT INTO rozl_dziennik (id, client_id, tresc, przypomnij, kto) "
            "VALUES (%s,%s,%s,%s,%s)", (wpis_id, client_id, tresc, przypomnij, kto or ""))
    r = query_one("SELECT id, tresc, przypomnij, odhaczono_at, kto, kiedy FROM rozl_dziennik "
                  "WHERE id=%s", (wpis_id,))
    return {"id": r["id"], "tresc": r["tresc"], "przypomnij": _d(r["przypomnij"]),
            "odhaczono": None, "kto": r["kto"], "kiedy": r["kiedy"].isoformat()}


def odhacz_wpis(wpis_id: str, kto: str) -> None:
    """Odhacza przypomnienie (ponowne odhaczenie nic nie zmienia)."""
    if not query_one("SELECT 1 FROM rozl_dziennik WHERE id=%s AND usunieto_at IS NULL",
                     (wpis_id,)):
        raise HTTPException(404, "Notatka nie znaleziona")
    execute("UPDATE rozl_dziennik SET odhaczono_at=now() "
            "WHERE id=%s AND odhaczono_at IS NULL", (wpis_id,))


def usun_wpis_dziennika(wpis_id: str, kto: str, powod: str = "") -> None:
    """Miękkie usunięcie notatki (znika z karty i z przypomnień na liście);
    wpis w historii klienta z treścią notatki i opcjonalnym powodem."""
    with transaction() as conn:
        w = cx_query_one(conn, "SELECT id, client_id, tresc, usunieto_at FROM rozl_dziennik "
                               "WHERE id=%s FOR UPDATE", (wpis_id,))
        if not w:
            raise HTTPException(404, "Notatka nie znaleziona")
        if w["usunieto_at"] is not None:
            raise HTTPException(400, "Notatka jest już usunięta")
        cx_execute(conn, "UPDATE rozl_dziennik SET usunieto_at=now(), usunieto_przez=%s "
                         "WHERE id=%s", (kto or "", wpis_id))
        tresc = w["tresc"] if len(w["tresc"]) <= 80 else w["tresc"][:79] + "…"
        historia(conn, client_id=w["client_id"], obiekt="notatka", obiekt_id=wpis_id,
                 akcja="usunieto", opis=f"usunięto notatkę: {tresc}",
                 przed={"tresc": w["tresc"]}, powod=(powod or "").strip(), kto=kto)


# ── Wydruki: zestawienie na dzień i historia za okres ───────────────────

def _adres_klienta(client_id: str) -> str:
    """Adres z istniejących kolumn clients (brakujące pomijamy)."""
    kolumny = {r["column_name"] for r in query_all(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_schema = current_schema() AND table_name='clients' "
        "  AND column_name IN ('address','postal_code','city')")}
    wybrane = [c for c in ("address", "postal_code", "city") if c in kolumny]
    if not wybrane:
        return ""
    row = query_one(f"SELECT {', '.join(wybrane)} FROM clients WHERE id=%s", (client_id,)) or {}
    ulica = (row.get("address") or "").strip()
    miasto = " ".join(x for x in ((row.get("postal_code") or "").strip(),
                                  (row.get("city") or "").strip()) if x)
    return ", ".join(x for x in (ulica, miasto) if x)


# ── Rachunki bankowe do wpłat (PLN i EUR) ───────────────────────────────
# Osobny klucz ustawień, nie „company": dane firmy zapisuje też stary MES
# całym obiektem i starszy klient zgubiłby nowe pola.
KONTA_KEY = "rozliczenia_konta"
_WALUTY_KONT = ("pln", "eur")
_POLA_KONTA = ("numer", "bank", "swift")


def konta() -> dict:
    """Rachunki do wpłat: `{pln: {numer, bank, swift}, eur: {...}}` (puste = nie podano)."""
    row = query_one("SELECT value FROM app_settings WHERE key=%s", (KONTA_KEY,))
    val = (row or {}).get("value") or {}
    if isinstance(val, str):
        try:
            val = json.loads(val)
        except ValueError:
            val = {}
    return {w: {p: str(((val.get(w) or {}).get(p)) or "") for p in _POLA_KONTA} for w in _WALUTY_KONT}


def ustaw_konta(dane: dict, kto: str) -> dict:
    """Zapis rachunków do wpłat. Numer: litery/cyfry/spacje, do 42 znaków."""
    nowe = {}
    for w in _WALUTY_KONT:
        wej = (dane or {}).get(w) or {}
        k = {p: " ".join(str(wej.get(p) or "").split())[:80] for p in _POLA_KONTA}
        k["numer"] = k["numer"].upper()
        k["swift"] = k["swift"].upper().replace(" ", "")
        if k["numer"] and not re.fullmatch(r"[A-Z0-9 ]{10,42}", k["numer"]):
            raise HTTPException(400, f"Numer rachunku {w.upper()} może mieć tylko litery, cyfry i spacje (10–42 znaki)")
        if k["swift"] and not re.fullmatch(r"[A-Z0-9]{8}([A-Z0-9]{3})?", k["swift"]):
            raise HTTPException(400, f"SWIFT/BIC rachunku {w.upper()} ma 8 albo 11 znaków")
        nowe[w] = k
    execute("""INSERT INTO app_settings (key, value, updated_at) VALUES (%s, %s::jsonb, now())
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()""",
            (KONTA_KEY, json.dumps(nowe)))
    logger.info("rozliczenia.konta.zapis")
    return konta()


def _konto_do_wplat(waluta: str) -> Optional[dict]:
    """Rachunek w walucie kontrahenta na dokumenty dla klienta; None, gdy nie podano."""
    k = konta().get((waluta or "").lower())
    return {**k, "waluta": (waluta or "").upper()} if k and k["numer"] else None


def _jezyk_klienta(klient: dict) -> str:
    """Drugi język dokumentów klienta — jak w HDI: kartoteka, a gdy pusta, prefiks NIP."""
    from app.utils.hdi_lang import lang_from_nip
    row = query_one("SELECT language FROM clients WHERE id=%s", (klient["id"],)) or {}
    return (row.get("language") or "").strip().lower() or lang_from_nip(klient.get("nip") or "")


def _klient_wydruku(klient: dict) -> dict:
    # Papier idzie do klienta: oficjalna nazwa firmy z kartoteki, nie nazwa
    # wyświetlana w panelu (zgłoszenie 13.11.2026).
    return {"nazwa": klient.get("name") or _nazwa(klient), "nip": klient["nip"] or "",
            "adres": _adres_klienta(klient["id"]), "jezyk": _jezyk_klienta(klient)}


def zestawienie(client_id: str, na_dzien: Optional[date] = None,
                wz_id: Optional[str] = None) -> dict:
    """Dokumenty niezapłacone klienta wg stanu na dzień (domyślnie dziś).

    `wz_id` (id z wz_documents) oznacza pozycję powstałą z drukowanej WZ.
    """
    synchronizuj_wz()
    dzien = na_dzien or date.today()
    k = ksiegi_klienta(client_id, na_dzien=dzien, dzis=dzien)
    ten_id = None
    if wz_id:
        r = query_one("SELECT id FROM rozl_dokumenty WHERE zrodlo='mes_wz' AND source_id=%s",
                      (wz_id,))
        ten_id = r["id"] if r else None
    wynik: dict[str, Any] = {
        "klient": _klient_wydruku(k["klient"]), "waluta": k["klient"]["settlement_currency"],
        "na_dzien": dzien.isoformat(), "policzono": datetime.now().isoformat(timespec="seconds"),
        "konto": _konto_do_wplat(k["klient"]["settlement_currency"])}
    po_terminie = _ZERO
    for ks in KSIEGI:
        pozycje, razem = [], _ZERO
        for d in k[ks]["dokumenty"]:
            if d["zostalo"] <= 0:
                continue
            dni = max(0, (dzien - d["termin"]).days)
            if dni > 0:
                po_terminie += d["zostalo"]
            razem += d["zostalo"]
            pozycje.append({"numer": d["numer"], "data": _d(d["data"]), "termin": _d(d["termin"]),
                            "kwota": _f(d["kwota"]), "zaplacono": _f(d["zaplacono"]),
                            "pozostalo": _f(d["zostalo"]), "dni_po_terminie": dni,
                            "ten_dokument": ten_id is not None and d["id"] == ten_id})
        wynik[ks] = {"pozycje": pozycje, "razem": _f(razem)}
    wynik["razem"] = _f(k["wz"]["do_zaplaty"] + k["fv"]["do_zaplaty"])
    wynik["po_terminie"] = _f(po_terminie)
    wynik["nadplata_wz"] = _f(k["wz"]["nadplata"])
    wynik["nadplata_fv"] = _f(k["fv"]["nadplata"])
    return wynik


def rozliczenia_otwarte(client_id: Optional[str]) -> bool:
    """Czy biuro wprowadziło klientowi saldo otwarcia (choćby 0) albo zaległe
    dokumenty sprzed startu. Bez tego
    saldo nie drukuje się klientowi — klient wciąż winny z Excela dostałby
    „Brak należności — dziękujemy”."""
    return bool(client_id) and bool(query_one(
        "SELECT 1 FROM clients c WHERE c.id=%s AND NOT c.rozl_wylaczony AND ("
        "  EXISTS (SELECT 1 FROM rozl_otwarcia o WHERE o.client_id = c.id) "
        "  OR EXISTS (SELECT 1 FROM rozl_dokumenty d WHERE d.client_id = c.id "
        "             AND d.zrodlo='otwarcie' AND d.usuniety_at IS NULL))",
        (client_id,)))


def zestawienie_dla_wz(wz_id: str) -> Optional[dict]:
    """Zestawienie dla drukowanej WZ albo None, gdy tabelka nie może się
    wydrukować: WM, WZ bez kontrahenta, sprzed daty startu, niewyceniona
    lub anulowana, w innej walucie niż kontrahent, albo kontrahent bez
    wprowadzonego salda otwarcia (rozliczenia nieotwarte), kontrahent
    wyłączony z rozrachunków albo WZ „nie licz do rozrachunków”.

    Stan na dziś, a gdy WZ ma późniejszą datę wydania — na ten dzień: WZ
    drukowana przed wydaniem jest w swojej tabelce (spec 10.1), a wpłaty
    liczą się do tego samego dnia."""
    synchronizuj_wz()
    row = query_one(
        "SELECT d.client_id, d.data_dok, d.waluta, d.stan_zrodla, d.nie_licz, "
        "       c.settlement_currency, COALESCE(c.rozl_saldo_na_wz, true) AS saldo_na_wz, "
        "       c.rozl_saldo_zakres "
        "FROM rozl_dokumenty d LEFT JOIN clients c ON c.id = d.client_id "
        "WHERE d.zrodlo='mes_wz' AND d.source_id=%s AND d.usuniety_at IS NULL", (wz_id,))
    if not row or not row["client_id"] or row["data_dok"] < data_startu():
        return None
    if row["stan_zrodla"] != "aktywny" or row["waluta"] != row["settlement_currency"]:
        return None
    if row["nie_licz"] or not row["saldo_na_wz"]:
        return None
    if not rozliczenia_otwarte(row["client_id"]):
        return None
    dzien = max(date.today(), row["data_dok"])
    return _tylko_zakres(zestawienie(row["client_id"], na_dzien=dzien, wz_id=wz_id),
                         zakres_salda(True, row["rozl_saldo_zakres"]))


def _tylko_zakres(z: dict, zakres: str) -> dict:
    """Zostawia z zestawienia to, co biuro wybrało. Przy samych fakturach kwota
    drukowanej WZ zostaje (ma być na papierze zawsze), znikają zaległe WZ."""
    if zakres == "wz":
        z["fv"], z["nadplata_fv"] = {"pozycje": [], "razem": 0.0}, 0.0
    elif zakres == "fv":
        ta = [p for p in z["wz"]["pozycje"] if p["ten_dokument"]]
        z["wz"], z["nadplata_wz"] = {"pozycje": ta, "razem": _f(sum(p["pozostalo"] for p in ta))}, 0.0
    if zakres != "wszystko":
        z["razem"] = _f(grosze(z["wz"]["razem"]) + grosze(z["fv"]["razem"]))
        z["po_terminie"] = _f(sum(grosze(p["pozostalo"]) for ks in KSIEGI
                                  for p in z[ks]["pozycje"] if p["dni_po_terminie"] > 0))
    return {**z, "zakres": zakres}


def _wiersze_ksiegi(k: dict, poczatek: Decimal, od: date, do: date) -> dict:
    wiersze: list[dict] = []
    for d in k["dokumenty"]:
        if od <= d["data"] <= do:
            # Księga `k` jest policzona na dzień `do` — `zostalo` to reszta
            # niezapłacona na koniec okresu; tylko wtedy dokument jest po terminie.
            dni = max(0, (do - d["termin"]).days) if d["zostalo"] > 0 else 0
            wiersze.append({"_k": (d["data"], 0, str(d["numer"]), str(d["id"])),
                            "data": d["data"], "rodzaj": "dokument", "opis": d["numer"],
                            "obciazenie": d["kwota"], "wplata": _ZERO,
                            "dni_po_terminie": dni})
    for kr in k["kredyty"]:
        if not od <= kr["data"] <= do:
            continue
        if kr["rodzaj"] == "wplata":
            opis = "Wpłata gotówką" if kr["forma"] == "gotowka" else "Wpłata przelewem"
            if kr["uwagi"]:
                opis += f" — {kr['uwagi']}"
            rodzaj = "wplata"
        elif kr["rodzaj"] == "korekta":
            opis, rodzaj = f"Korekta {kr['numer']}", "korekta"
        else:
            opis, rodzaj = "Saldo otwarcia", "dokument"
        wiersze.append({"_k": (kr["data"], 1, "", str(kr["id"])), "data": kr["data"],
                        "rodzaj": rodzaj, "opis": opis, "obciazenie": _ZERO,
                        "wplata": kr["kwota"], "dni_po_terminie": 0})
    wiersze.sort(key=lambda w: w["_k"])
    saldo, wynik = poczatek, []
    for w in wiersze:
        saldo += w["wplata"] - w["obciazenie"]
        wynik.append({"data": _d(w["data"]), "rodzaj": w["rodzaj"], "opis": w["opis"],
                      "obciazenie": _f(w["obciazenie"]), "wplata": _f(w["wplata"]),
                      "saldo": _f(saldo), "dni_po_terminie": w["dni_po_terminie"]})
    return {"saldo_poczatek": _f(poczatek), "wiersze": wynik, "saldo_koniec": _f(k["saldo"])}


def historia_okresu(client_id: str, od: date, do: date) -> dict:
    """Wyciąg rozliczeń za okres: saldo początkowe, dokumenty i wpłaty w
    kolejności dat z saldem narastającym, saldo końcowe — osobno WZ i FV."""
    if do < od:
        raise HTTPException(400, "Data „do” jest wcześniejsza niż „od”")
    synchronizuj_wz()
    przed = ksiegi_klienta(client_id, na_dzien=od - timedelta(days=1), dzis=od)
    po = ksiegi_klienta(client_id, na_dzien=do, dzis=do)
    wynik: dict[str, Any] = {"klient": _klient_wydruku(po["klient"]),
                             "waluta": po["klient"]["settlement_currency"],
                             "od": od.isoformat(), "do": do.isoformat(),
                             "konto": _konto_do_wplat(po["klient"]["settlement_currency"])}
    for ks in KSIEGI:
        wynik[ks] = _wiersze_ksiegi(po[ks], przed[ks]["saldo"], od, do)
    wynik["saldo_poczatek"] = _f(przed["wz"]["saldo"] + przed["fv"]["saldo"])
    wynik["saldo_koniec"] = _f(po["wz"]["saldo"] + po["fv"]["saldo"])
    return wynik


# ── Historia zmian klienta ──────────────────────────────────────────────

_USUNIECIA = ("usunieto", "anulowano")


def _kwota_pl(x: Any) -> str:
    """`1234.5` → `1 234,50`, `-50` → `−50,00` (do opisów w historii)."""
    return f"{grosze(x):,.2f}".replace(",", " ").replace(".", ",").replace("-", "−")


def _czego(r: dict) -> str:
    """Czego dotyczy wpis historii — po ludzku, także dla usuniętych pozycji."""
    if r["obiekt"] == "dokument":
        return r["dok_numer"] or "Dokument"
    if r["obiekt"] == "wplata":
        if r["wpl_kwota"] is None:
            return "Wpłata"
        return f"Wpłata {_kwota_pl(r['wpl_kwota'])} {r['wpl_waluta']} z {_pl(r['wpl_data'])}"
    if r["obiekt"] == "otwarcie":
        return f"Saldo otwarcia {r['obiekt_id'].removeprefix('otwarcie-').upper()}"
    if r["obiekt"] == "notatka":
        return "Notatka"
    return "Ustawienia klienta"


def historia_zmian(client_id: str, limit: int = 200) -> dict:
    """Wszystkie wpisy `rozl_historia` klienta, najnowsze pierwsze: dokumenty
    (także usunięte i anulowane), wpłaty (także usunięte), salda otwarcia,
    ustawienia i usunięte notatki. `wiecej` — są starsze wpisy poza limitem."""
    _klient(client_id)
    limit = max(1, min(int(limit), 1000))
    wiersze = query_all(
        "SELECT h.id, h.obiekt, h.obiekt_id, h.akcja, h.opis, h.przed, h.po, h.powod, "
        "       h.kto, h.kiedy, d.numer AS dok_numer, w.kwota AS wpl_kwota, "
        "       w.waluta AS wpl_waluta, w.data AS wpl_data "
        "FROM rozl_historia h "
        "LEFT JOIN rozl_dokumenty d ON h.obiekt = 'dokument' AND d.id = h.obiekt_id "
        "LEFT JOIN rozl_wplaty w ON h.obiekt = 'wplata' AND w.id = h.obiekt_id "
        "WHERE h.client_id = %s ORDER BY h.kiedy DESC, h.id DESC LIMIT %s",
        (client_id, limit + 1))
    return {
        "wpisy": [{"id": r["id"], "kiedy": r["kiedy"].isoformat(), "kto": r["kto"],
                   "obiekt": r["obiekt"], "akcja": r["akcja"], "czego": _czego(r),
                   "opis": r["opis"], "powod": r["powod"], "przed": r["przed"],
                   "po": r["po"], "usuniete": r["akcja"] in _USUNIECIA}
                  for r in wiersze[:limit]],
        "wiecej": len(wiersze) > limit,
    }
