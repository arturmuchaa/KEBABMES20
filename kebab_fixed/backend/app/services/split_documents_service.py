"""Komplet dokumentów wydania przy podziale wysyłki na fakturę i WZ.

Klient bierze część dostawy na fakturę (wystawianą w Subiekcie, POZA tym
systemem), resztę na WZ. Tu wystawiamy DWA dokumenty na tę samą wysyłkę:

* WZ WEWNĘTRZNY (seria WM) — na CAŁOŚĆ dostawy, zostaje w biurze. TO ON
  jest jedynym dokumentem, który zdejmuje stan magazynu — wzorzec rozchodu
  skopiowany z `loading_service.finalize_loading` (gałąź bez istniejącego
  WZ), przetestowanej ścieżki działającej na produkcji.
* WZ dla klienta (seria WZ) — na część NIEFAKTUROWANĄ (qty - qty_invoice
  z każdej pozycji zamówienia). Jedzie z towarem, ale sam towar już zeszedł
  ze stanu przez WM — ten dokument NIE ROBI ŻADNEGO ruchu magazynowego.

NAJWAŻNIEJSZA REGUŁA: dwa dokumenty na tę samą wysyłkę kuszą, żeby oba
zdejmowały stan — wtedy magazyn schodzi PODWÓJNIE i wychodzi na minus.
`test_TYLKO_wz_wewnetrzny_rusza_magazyn` pilnuje tego wprost.
"""
from __future__ import annotations

import json
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.db import atomic_operation, cx_execute, cx_query_all, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.services import cmr_service, hdi_service, towary_service
from app.services.document_naming import tuleja_suffix
from app.services.hdi_service import nazwa_u_odbiorcy
from app.services.nazwy_faktury import nazwa_na_fakturze
from app.services.loading_service import _order_buyer
from app.services.order_stock_service import picks_for_order
from app.services.orders_service import zamknij_wyslane_zamowienia
from app.services.settings_service import get_company
from app.services import shipment_documents as shipment
from app.services.wz_service import (SUROWIEC, linie_wyrobu, zwroc_surowiec, _fmt_kg, _insert_wz, _rebook_wz_containers,
                                     _seller_block, build_goods_wz_lines,
                                     build_wz_lines, naming_context,
                                     wyprowadz_wz_poza_serie_cx)
from app.utils.stock import create_stock_movement

logger = get_logger(__name__)


#: Znacznik dokumentu POCHODZĄCEGO Z PODZIAŁU wysyłki (`wz_documents.split_scope`).
#: `doc_series` + `source_id` same NIE wystarczają do odróżnienia od zwykłego
#: WZ — `create_wz_from_order` (stara ścieżka) zapisuje DOKŁADNIE tę samą
#: parę (doc_series='WZ', source_type='order', source_id=order_id). Bez tego
#: `wystaw_wz_klienta` uznawał stary, niezwiązany z podziałem dokument za
#: "już wystawiony" i oddawał całe zamówienie zamiast części niefakturowanej
#: (review Task 4, fix round 1, 2026-09-10).
_SCOPE_CALOSC = "calosc"
_SCOPE_WZ_KLIENTA = "wz_klienta"

#: Odmowa anulowania kompletu, który jest już zamknięty załadunkiem.
_KOMUNIKAT_PO_ZALADUNKU = (
    "Dokument {numer} jest już zamknięty załadunkiem — towar pojechał. Anulowanie "
    "oddałoby na stan magazynu kilogramy, których w chłodni nie ma, i to bez żadnego "
    "śladu, że chodzi o towar z naczepy. Jeżeli wysyłka naprawdę nie doszła do skutku, "
    "zrób korektę stanu wyrobu gotowego (przyjęcie zwrotu) — papier zostaje, a magazyn "
    "opisuje to, co faktycznie leży.")


def _zamowienie(order_id: str) -> Dict[str, Any]:
    order = query_one(
        "SELECT id, order_no, client_id, client_name FROM client_orders WHERE id=%s",
        (order_id,))
    if not order:
        raise HTTPException(404, "Zamówienie nie znalezione")
    return order


def _dokument_koliduje(order_id: str) -> Optional[Dict[str, Any]]:
    """Zwykły dokument wydania SPOZA podziału (`split_scope IS NULL`) —
    stan magazynu mógł już zejść INNĄ ścieżką (`create_wz_from_order`,
    `finalize_loading`). Podział nie może z takim dokumentem współistnieć:
    `picks_for_order` liczyłby braki zamówienia OD ZERA, nie wiedząc nic o
    starym rozchodzie — `wystaw_wz_wewnetrzny` zdjąłby stan DRUGI RAZ
    (review Task 4, fix round 2, 2026-09-10).

    ANULOWANY stary dokument nie koliduje — anulowanie oddało towar na
    magazyn (`cancel_wz`/edycja zamówienia), więc podział jest bezpieczny."""
    return query_one(
        "SELECT id, number FROM wz_documents WHERE source_type='order' AND source_id=%s "
        "AND split_scope IS NULL AND COALESCE(status,'')<>'anulowany' "
        "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1", (order_id, shipment.scope_id()))


def _odmow_jesli_koliduje(order_id: str) -> None:
    """Twardy guard na starcie OBU funkcji wystawiających: zamówienie z już
    istniejącym zwykłym dokumentem wydania nie dostaje podziału. Odmowa, nie
    ostrzeżenie z przepuszczeniem — drugi rozchód jest nieodwracalny bez
    ręcznej korekty stanów, odmowa jest w pełni odwracalna (biuro anuluje
    stary dokument i wystawia podział ponownie)."""
    kolizja = _dokument_koliduje(order_id)
    if kolizja:
        raise HTTPException(
            400,
            f"Zamówienie ma już dokument wydania {kolizja['number']} — nie można na nim "
            "wystawić podziału. Najpierw anuluj ten dokument (anulowanie zwraca towar na "
            "stan), potem wystaw podział ponownie.")


def _istniejacy(series: str, order_id: str, split_scope: str) -> Any:
    """Dokument danej serii DLA PODZIAŁU — idempotencja per (seria, źródło,
    zakres podziału). `split_scope` w WHERE jest tu obowiązkowe: zwykły WZ
    (stara ścieżka, `split_scope IS NULL`) ma tę samą parę (doc_series,
    source_id) co dokument klienta z podziału — bez tego warunku ten
    zapytanie znajdowałoby stary dokument i błędnie uznawałoby go za
    "już wystawiony" (patrz komentarz przy `_SCOPE_CALOSC` wyżej).

    ANULOWANY dokument kandydatem nie jest, tak jak przy zwykłym WZ
    (`should_reuse` w `wz_service`) — wydał numer z powrotem do puli i nic
    już nie wydaje."""
    return query_one(
        "SELECT id, number, lines FROM wz_documents WHERE doc_series=%s AND source_id=%s "
        "AND split_scope=%s AND COALESCE(status,'')<>'anulowany' "
        "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1",
        (series, order_id, split_scope, shipment.scope_id()))


def _linie_z_dokumentu(doc: Dict[str, Any]) -> List[Dict[str, Any]]:
    """`lines` z `wz_documents` — psycopg2 zwykle rozpakowuje JSONB samo, ale
    niektóre ścieżki bazy oddają go jako surowy string (tak samo zabezpiecza
    się `loading_service.finalize_loading`)."""
    lines = (doc or {}).get("lines") or []
    if isinstance(lines, str):
        lines = json.loads(lines or "[]")
    return lines


def _kg_z_linii(lines: List[Dict[str, Any]]) -> float:
    total = 0.0
    for l in linie_wyrobu(lines):
        if l.get("total_kg") is not None:
            total += float(l["total_kg"])
        else:
            total += float(l.get("qty") or 0) * float(l.get("kg_per_unit") or 0)
    return round(total, 3)


@shipment.shipment_operation
def wystaw_wz_wewnetrzny(order_id: str) -> Dict[str, Any]:
    """WZ wewnętrzny (seria WM) na CAŁOŚĆ zamówienia — jedyny dokument tej
    wysyłki, który rusza magazyn. Idempotentny: powtórne wywołanie zwraca
    już istniejący dokument bez drugiego rozchodu."""
    already = _istniejacy("WM", order_id, _SCOPE_CALOSC)
    if already:
        return {"id": already["id"], "number": already["number"],
                "kg": _kg_z_linii(_linie_z_dokumentu(already))}

    order = _zamowienie(order_id)
    _odmow_jesli_koliduje(order_id)
    picks = shipment.require_current(order_id)["portions"]
    groups = {}
    sources = {}
    for p in picks:
        if p.get("fg") and int(p.get("take") or 0) > 0:
            gid = p["fg"]["id"]
            groups[gid] = groups.get(gid, 0) + int(p["take"])
            sources[gid] = p["fg"]
    if not groups:
        raise HTTPException(400, "Zamówienie nie ma pokrycia w magazynie wyrobów gotowych")

    issued = date.today().isoformat()
    with transaction() as conn:
        # Powtórna kontrola WEWNĄTRZ transakcji — dwa równoległe wywołania
        # nie mają wyścigu o to, kto tworzy dokument.
        raced = cx_query_one(
            conn, "SELECT id, number, lines FROM wz_documents WHERE doc_series='WM' "
                  "AND source_id=%s AND split_scope=%s AND COALESCE(status,'')<>'anulowany' "
                  "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1", (order_id, _SCOPE_CALOSC, shipment.scope_id()))
        if raced:
            return {"id": raced["id"], "number": raced["number"],
                    "kg": _kg_z_linii(_linie_z_dokumentu(raced))}

        goods_with_counts = []
        for gid in sorted(groups):
            fg = cx_query_one(
                conn,
                # `product_type_id` i `packaging_name` są tu OBOWIĄZKOWE, choć
                # rozchód ich nie potrzebuje: `build_goods_wz_lines` bierze
                # z nich nazwę rodzaju Z KARTOTEKI ODBIORCY (`doc_names`)
                # i dopisek tulei. Bez nich WM nazywał ten sam wyrób inaczej
                # niż WZ dla klienta (`_pozycje_niefakturowane` czyta oba
                # pola) — jedna wysyłka, dwa papiery, dwie nazwy, a biuro je
                # zestawia (review końcowy, minor 1, 2026-09-11).
                """SELECT id, batch_no, recipe_id, recipe_name, product_type_id,
                          product_type_name, packaging_id, packaging_name, qty_available, kg_per_unit
                   FROM finished_goods WHERE id=%s FOR UPDATE""",
                (gid,))
            if not fg:
                raise HTTPException(400, f"Wyrób gotowy {gid} nie istnieje")
            need = groups[gid]
            avail = int(fg.get("qty_available") or 0)
            if avail < need:
                raise HTTPException(
                    400, f"Za mało na stanie wyrobów (partia {fg.get('batch_no')}): "
                         f"jest {avail} szt, potrzeba {need}")
            source = sources[gid]
            if str(fg.get("recipe_id") or "") != str(source.get("recipe_id") or "") or float(fg.get("kg_per_unit") or 0) != float(source.get("kg_per_unit") or 0):
                raise HTTPException(409, "Tożsamość partii zmieniła się od załadunku — wyjaśnij przed wystawieniem dokumentów.")
            goods_with_counts.append({"goods": source, "count": need})

        lines = build_goods_wz_lines(
            goods_with_counts,
            *naming_context(str(order.get("client_id") or ""), order.get("client_name") or ""))
        lines += towary_service.linie_wm(order_id, shipment.scope_id())
        wid = _insert_wz(
            conn, source_type="order", source_id=order_id, seller=_seller_block(),
            buyer=_order_buyer(conn, order), valued=False, lines=lines, total=0.0,
            place=get_company().get("city") or "", issued=issued, released=issued,
            notes="", series="WM", split_scope=_SCOPE_CALOSC)
        shipment.bind_wm(conn, wid)

        for g in goods_with_counts:
            fg, take = g["goods"], g["count"]
            cx_execute(
                conn,
                "UPDATE finished_goods SET qty_available=qty_available-%s, "
                "qty_shipped=qty_shipped+%s WHERE id=%s",
                (take, take, fg["id"]))
            create_stock_movement(
                conn, product_type="finished_goods", batch_id=fg["id"],
                qty=take * float(fg.get("kg_per_unit") or 0),
                movement_type="OUT", source_type="wz", source_id=wid)

        number = cx_query_one(
            conn, "SELECT number FROM wz_documents WHERE id=%s", (wid,))["number"]

    kg = _kg_z_linii(lines)
    logger.info("wz.wewnetrzny.wystawiony",
               extra={"wz_id": wid, "order_id": order_id, "wz_kg": kg})
    return {"id": wid, "number": number, "kg": kg}


def _towary_na_wz(order_id: str) -> List[Dict[str, Any]]:
    """Inne towary (jogurt, tortilla) tej wysyłki, które nie idą na fakturę."""
    wysylka = shipment.current(order_id) or {}
    return [p for p in towary_service.wysylki(order_id, wysylka.get("loading_id"), _ma_czesc_fakturowana(order_id))
            if p["strona"] == "wz"]


def _ma_czesc_niefakturowana(order_id: str) -> bool:
    """Czy z zamówienia zostaje cokolwiek POZA fakturą (czyli czy WZ dla
    klienta ma co opisać). Brak podziału = nie ma o czym mówić."""
    linie = query_all(
        "SELECT qty, qty_invoice FROM client_order_lines WHERE order_id=%s", (order_id,))
    linie = shipment.lines_for(order_id, linie)
    if not linie or any(l.get("qty_invoice") is None for l in linie):
        return False
    # Usługa nie idzie na WZ klienta — fakturuje ją sam usługobiorca.
    return any(int(l.get("qty") or 0) - int(l.get("qty_invoice") or 0) > 0
               for l in linie if not l.get("usluga")) or bool(_towary_na_wz(order_id))


def _ma_czesc_fakturowana(order_id: str) -> bool:
    """Czy cokolwiek idzie na fakturę — HDI i CMR „do faktury" mają co opisać."""
    linie = query_all(
        "SELECT qty, qty_invoice FROM client_order_lines WHERE order_id=%s", (order_id,))
    linie = shipment.lines_for(order_id, linie)
    return any(int(l.get("qty_invoice") or 0) > 0 for l in linie or [])


def _pozycje_niefakturowane(order: Dict[str, Any],
                            linie: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Pozycje WZ klienta: `qty - qty_invoice` z każdej linii zamówienia.
    Nazewnictwo jak w pozostałych ścieżkach WZ (`naming_context` +
    `hdi_product_base` + `tuleja_suffix`) — inaczej ten sam wyrób nazywałby
    się różnie na dokumencie wewnętrznym i na WZ dla klienta."""
    mode, recipe_names, doc_names = naming_context(
        str(order.get("client_id") or ""), order.get("client_name") or "")
    # Właściciel 24.12.2026: na WZ klienta „zbiorczo kurczak razem, tak samo jak
    # na fakturze”. Pozycje zostają per receptura (po nich biuro wpisuje ceny),
    # a wydruk scala je po tej nazwie. Nieznane mięso → nazwa jak dotąd.
    rodzaje = {r["id"]: nazwa_na_fakturze(r["name"], r["components"]) for r in query_all(
        "SELECT id, name, components FROM product_types WHERE id = ANY(%s)",
        ([l["product_type_id"] for l in linie if l.get("product_type_id")],))}
    items: List[Dict[str, Any]] = []
    for l in linie:
        # Pozycja usługowa to towar usługobiorcy — na naszą WZ nie wchodzi.
        if l.get("usluga"):
            continue
        qty = int(l.get("qty") or 0) - int(l.get("qty_invoice") or 0)
        if qty <= 0:
            continue
        name = nazwa_u_odbiorcy(l, doc_names, recipe_names, mode) or "Kebab"
        kgpu = float(l.get("kg_per_unit") or 0)
        items.append({
            "name": (f"{name} {_fmt_kg(kgpu)}kg" if kgpu > 0 else name)
                    + tuleja_suffix(l.get("packaging_name")),
            # Nazwa BEZ gramatury i bez tulei — pozycja zbiorcza (WZ klienta)
            # scala kilka gramatur, więc żadna z nich nie może zostać w nazwie.
            "name_base": name,
            "qty": qty, "unit": "szt", "kg_per_unit": kgpu,
            "total_kg": round(qty * kgpu, 3) if kgpu > 0 else 0.0,
            # Klucz POZYCJI CENNIKOWEJ — po nim scala `_scal_pozycje_cennikowe`.
            "product_type_id": l.get("product_type_id"),
            "recipe_id": l.get("recipe_id"),
            "invoice_name": (rodzaje.get(l.get("product_type_id")) or {}).get("nazwa"),
        })
    return items


def _scal_pozycje_cennikowe(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Scal pozycje WZ klienta do POZYCJI CENNIKOWYCH (rodzaj + receptura).

    Właściciel 22.09.2026: „na WZ dla klienta ogólna nazwa, a nie każda
    sztuka". Klient dostaje jedną linię na to, co u was jest jedną ceną —
    pozycje różniące się wyłącznie gramaturą i tuleją wchodzą w jedną,
    z sumą kilogramów.

    DLACZEGO PO CENNIKU, A NIE PO CENIE: ceny uzupełnia się PO wystawieniu
    dokumentu (`wz_service.update_wz_prices`), więc w chwili składania linii
    cen jeszcze nie ma. Podział musi wynikać z czegoś, co wtedy już wiadomo.

    DLACZEGO NIE DOTYCZY WM: `loading_service.verify_wz_against_loaded`
    porównuje dokument z zawartością auta po kluczu (receptura, waga sztuki,
    PARTIA). Zbiorcza linia ten klucz niszczy i KAŻDY poprawny załadunek
    wychodziłby jako rozjazd — ta klasa błędu kosztowała już rundę poprawek
    (`build_goods_wz_lines`, review C1, 2026-09-11). WM zostaje per partia
    i to jest warunek poprawności, nie przeoczenie. Życzenie właściciela
    („na WM już każda sztuka") mówi szczęśliwie to samo.

    Nazwa jest już złożona per odbiorca (`hdi_product_base` + `mode`
    z kartoteki), więc wchodzi do klucza: dwie pozycje o tej samej nazwie są
    dla klienta tym samym towarem.
    """
    scalone: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
    for it in items or []:
        nazwa = (it.get("name_base") or it.get("name") or "").strip()
        klucz = (str(it.get("product_type_id") or ""),
                 str(it.get("recipe_id") or ""), nazwa)
        biezaca = scalone.get(klucz)
        if biezaca is None:
            scalona = {**it, "name": nazwa, "rodzaj": "|".join(klucz[:2])}
            # Gramatura przestaje opisywać scaloną linię — jej obecność
            # kłamałaby na wydruku („19 szt × 15 kg" przy 420 kg).
            scalona.pop("kg_per_unit", None)
            scalona.pop("name_base", None)
            # Rozbicie na wagi zostaje przy pozycji — biuro może wydrukować
            # „wszystkie pozycje” zamiast zbiorczych (właściciel 24.12.2026).
            scalona["szczegoly"] = [_szczegol(it)]
            scalone[klucz] = scalona
            continue
        biezaca["qty"] = int(biezaca.get("qty") or 0) + int(it.get("qty") or 0)
        biezaca["total_kg"] = round(
            float(biezaca.get("total_kg") or 0) + float(it.get("total_kg") or 0), 3)
        biezaca["szczegoly"].append(_szczegol(it))
    return list(scalone.values())


def _szczegol(it: Dict[str, Any]) -> Dict[str, Any]:
    return {"name": it.get("name") or "", "qty": int(it.get("qty") or 0),
            "kg_per_unit": float(it.get("kg_per_unit") or 0), "total_kg": float(it.get("total_kg") or 0)}


def _zachowaj_wpisane(stare: Any, nowe: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], float]:
    """Przeliczenie wstępnego WZ klienta nie gubi pracy biura: pozycje dopisane
    z ręki (jogurt) zostają, a ceny wracają na pozycje o tej samej nazwie."""
    stare = json.loads(stare) if isinstance(stare, str) else list(stare or [])
    ceny = {l.get("name"): l["price"] for l in stare if l.get("price") is not None}
    wynik = [dict(l) for l in nowe]
    for l in wynik:
        if l.get("name") in ceny:
            l["price"] = ceny[l["name"]]
            l["value"] = round(float(l.get("total_kg") or l["qty"]) * float(l["price"]), 2)
    # Towar z zamówienia przychodzi świeży w `nowe`; stara kopia mogłaby zostać po zmianie na fakturę.
    wynik += [l for l in stare if l.get("line_id") and not l.get("z_zamowienia")]
    return wynik, round(sum(float(l.get("value") or 0) for l in wynik), 2)


@shipment.shipment_operation
def wystaw_wz_klienta(order_id: str) -> Dict[str, Any]:
    """WZ dla klienta (seria WZ) na część NIEFAKTUROWANĄ dostawy. Wymaga
    zapisanego podziału (`order_split_service.zapisz_podzial`) — bez niego
    nie wiadomo, ile z każdej pozycji poszło na fakturę. ŻADNEGO ruchu
    magazynowego: towar zdjął ze stanu WZ wewnętrzny."""
    already = _istniejacy("WZ", order_id, _SCOPE_WZ_KLIENTA)
    if already:
        return {"id": already["id"], "number": already["number"],
                "kg": _kg_z_linii(_linie_z_dokumentu(already))}

    order = _zamowienie(order_id)
    _odmow_jesli_koliduje(order_id)
    linie = query_all(
        "SELECT qty, qty_invoice, kg_per_unit, product_type_id, product_type_name, "
        "recipe_id, recipe_name, packaging_name, position "
        "FROM client_order_lines WHERE order_id=%s ORDER BY position", (order_id,))
    linie = shipment.require_current(order_id)["lines"]
    if not linie:
        raise HTTPException(404, "Zamówienie nie ma pozycji")
    if any(l.get("qty_invoice") is None for l in linie):
        raise HTTPException(400, "Zamówienie nie ma podziału na fakturę i WZ")
    # KOLEJNOŚĆ JEST OBOWIĄZKOWA: najpierw WM (całość, rozchód), potem ten
    # dokument. Zamówienie mające SAM WZ klienta przechodzi obie bramki
    # `finalize_loading` (nie ma dokumentu `calosc`, nie ma zwykłego WZ) i wpada
    # w gałąź „wystaw nowy" — załadunek zrobiłby TRZECI dokument i zdjął stan
    # drugi raz, a `_odmow_jesli_koliduje` zablokowałaby już wystawienie WM
    # (re-review Task 4, fix round 4, 2026-09-10).
    if not _istniejacy("WM", order_id, _SCOPE_CALOSC):
        raise HTTPException(
            400,
            "Najpierw wystaw WZ wewnętrzny na całość (seria WM) — to on zdejmuje "
            "towar ze stanu. WZ dla klienta jest tylko dokumentem na część "
            "niefakturowaną i sam magazynu nie rusza.")

    # WZ klienta dostaje pozycje ZBIORCZE (pozycja cennikowa); WM zostaje
    # per partia — patrz `_scal_pozycje_cennikowe`.
    items = _scal_pozycje_cennikowe(_pozycje_niefakturowane(order, linie))
    towary = _towary_na_wz(order_id)
    if not items and not towary:
        raise HTTPException(400, "Cały towar poszedł na fakturę — nie ma nic do WZ dla klienta")

    lines, _ = build_wz_lines(items, valued=False)
    lines += towary_service.linie_wz(order, towary)
    total = round(sum(float(l.get("value") or 0) for l in lines), 2)
    issued = date.today().isoformat()
    with transaction() as conn:
        raced = cx_query_one(
            conn, "SELECT id, number, lines FROM wz_documents WHERE doc_series='WZ' "
                  "AND source_id=%s AND split_scope=%s AND COALESCE(status,'')<>'anulowany' "
                  "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1", (order_id, _SCOPE_WZ_KLIENTA, shipment.scope_id()))
        if raced:
            return {"id": raced["id"], "number": raced["number"],
                    "kg": _kg_z_linii(_linie_z_dokumentu(raced))}
        # Papiery przed załadunkiem: pierwszy zakończony kurs przejmuje numer
        # wstępnego WZ klienta i przelicza jego pozycje ze skanów (21.12.2026).
        wstepny = cx_query_one(
            conn, "SELECT id, number, lines FROM wz_documents WHERE doc_series='WZ' AND source_id=%s "
                  "AND split_scope=%s AND przed_zaladunkiem AND loading_id IS NULL "
                  "AND COALESCE(status,'')<>'anulowany' "
                  "AND NOT EXISTS (SELECT 1 FROM loading_orders WHERE order_id=%s AND loading_id<>%s) "
                  "ORDER BY created_at LIMIT 1 FOR UPDATE",
            (order_id, _SCOPE_WZ_KLIENTA, order_id, shipment.scope_id())) if shipment.scope_id() else None
        if wstepny:
            lines, total = _zachowaj_wpisane(wstepny["lines"], lines)
            cx_execute(conn, "UPDATE wz_documents SET lines=%s::jsonb, total_value=%s, loading_id=%s, "
                             "przed_zaladunkiem=false WHERE id=%s",
                       (json.dumps(lines), total, shipment.scope_id(), wstepny["id"]))
            logger.info("podzial.wz_klienta.przejety", extra={"order_id": order_id, "wz_id": wstepny["id"]})
            return {"id": wstepny["id"], "number": wstepny["number"], "kg": _kg_z_linii(lines)}

        wid = _insert_wz(
            conn, source_type="order", source_id=order_id, seller=_seller_block(),
            buyer=_order_buyer(conn, order), valued=False, lines=lines, total=total,
            place=get_company().get("city") or "", issued=issued, released=issued,
            notes="Część niefakturowana — dokument dla odbiorcy.", series="WZ",
            split_scope=_SCOPE_WZ_KLIENTA)
        cx_execute(conn, "UPDATE wz_documents SET loading_id=%s WHERE id=%s", (shipment.scope_id(), wid))
        number = cx_query_one(
            conn, "SELECT number FROM wz_documents WHERE id=%s", (wid,))["number"]

    kg = _kg_z_linii(lines)
    logger.info("wz.klienta.wystawiony",
               extra={"wz_id": wid, "order_id": order_id, "wz_kg": kg})
    return {"id": wid, "number": number, "kg": kg}


@atomic_operation
@atomic_operation
def anuluj_dokumenty_podzialu(order_id: str) -> Dict[str, Any]:
    """Wycofaj komplet dokumentów podziału z jednego zamówienia.

    Bez tej funkcji guard `_odmow_gdy_zamowienie_ma_podzial` (wz_service)
    zamienia jedno omyłkowe kliknięcie „Wystaw komplet dokumentów" w TRWAŁĄ
    blokadę: zwykłego WZ już nie wystawisz, a `cancel_wz` odrzuca wszystko
    z `source_type != 'manual'` (409) — czyli oba dokumenty podziału.
    Biuro musiałoby ruszać bazę ręcznie, co w tym systemie zdarzyło się raz
    (ANUL WZ/68/08/26) i nie ma się powtarzać.

    DLACZEGO NIE POLUZOWANIE `cancel_wz`: linie `build_order_wz_lines` mają
    `stock_type='fg'`, ale NIE MAJĄ `stock_id`, więc pętla zwrotu w
    `cancel_wz` je pomija — dokument dostałby status „anulowany" BEZ ZWROTU
    TOWARU, a `finalize_loading` (który od fix round 3 pomija anulowane)
    wystawiłby wtedy nowy dokument i zdjął stan drugi raz. Anulujemy więc
    SELEKTYWNIE, po `split_scope`, i tylko dla dokumentów, o których wiemy,
    jak wyglądają ich linie:

    * WM (`calosc`) — linie z `build_goods_wz_lines` MAJĄ `stock_id`, więc
      towar realnie wraca na stan (ruch `CANCEL`, symetrycznie do rozchodu).
    * WZ klienta (`wz_klienta`) — linie z `build_wz_lines` nie mają śladu
      magazynowego, bo ten dokument nigdy stanu nie ruszał. Nie ma czego
      zwracać i słusznie nic nie zwracamy.

    Numer wraca do puli swojej serii (`wyprowadz_wz_poza_serie_cx` czyta
    `doc_series` z tego samego wiersza), więc anulowanie nie zostawia dziury
    ani w serii WZ, ani w WM.

    PO ZAŁADUNKU ANULOWAĆ NIE WOLNO. Ta funkcja pisze ruchy `CANCEL`
    i podnosi `qty_available`, a po `finalize_loading` towar leży już na
    naczepie — zwrot opisywałby magazyn, którego nie ma. Do tej gałęzi taka
    droga w ogóle nie istniała (`cancel_wz` odrzuca wszystko z
    `source_type != 'manual'`), więc to ekspozycja przez nią WNIESIONA
    (review końcowy, I2, 2026-09-11). Sprawdzenie siedzi WEWNĄTRZ
    transakcji, na zablokowanym wierszu WM: załadunek zamykany równolegle
    zdąży inaczej wejść między odczyt a zwroty.
    """
    query_one("SELECT id FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
    dokumenty = query_all(
        "SELECT id, number, doc_series, split_scope FROM wz_documents "
        "WHERE source_type='order' AND source_id=%s AND split_scope IS NOT NULL "
        "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at",
        (order_id,))
    if not dokumenty:
        raise HTTPException(404, "To zamówienie nie ma dokumentów z podziału do anulowania")

    anulowane: List[Dict[str, Any]] = []
    zwrocone_szt = 0
    with transaction() as conn:
        # `loaded_at`/`loading_status` stawia `finalize_loading` na dokumencie
        # `calosc` — oba osobno, bo starszy dokument mógł dostać sam status.
        wms = cx_query_all(
            conn,
            "SELECT number, loaded_at, loading_status, loading_id FROM wz_documents "
            "WHERE source_type='order' AND source_id=%s AND split_scope=%s "
            "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at FOR UPDATE",
            (order_id, _SCOPE_CALOSC))
        for wm in wms:
            if wm.get("loaded_at") or wm.get("loading_status") or wm.get("loading_id"):
                raise HTTPException(400, _KOMUNIKAT_PO_ZALADUNKU.format(numer=wm["number"]))

        for d in dokumenty:
            row = cx_query_one(
                conn,
                "SELECT id, status, lines FROM wz_documents WHERE id=%s FOR UPDATE",
                (d["id"],))
            if not row or row.get("status") == "anulowany":
                continue
            for line in _linie_z_dokumentu(row):
                # Surowiec dopisany do WM (np. łój do yapraku) wraca na stan
                # razem z wyrobem — inaczej anulowanie zostawiałoby go zdjętym.
                if line.get("stock_type") in SUROWIEC:
                    zwroc_surowiec(conn, d["id"], line)
                    continue
                if line.get("stock_type") != "fg":
                    continue
                sid = line.get("stock_id")
                qty = int(round(float(line.get("qty") or 0)))
                if not sid or qty <= 0:
                    continue
                fg = cx_query_one(
                    conn, "SELECT kg_per_unit FROM finished_goods WHERE id=%s FOR UPDATE",
                    (sid,))
                if not fg:
                    continue
                cx_execute(
                    conn,
                    "UPDATE finished_goods SET qty_available=qty_available+%s, "
                    "qty_shipped=GREATEST(0, qty_shipped-%s) WHERE id=%s",
                    (qty, qty, sid))
                create_stock_movement(
                    conn, product_type="finished_goods", batch_id=sid,
                    qty=qty * float(fg.get("kg_per_unit") or 0),
                    movement_type="CANCEL", source_type="wz", source_id=d["id"])
                zwrocone_szt += qty
            cx_execute(
                conn, "UPDATE wz_documents SET status='anulowany' WHERE id=%s", (d["id"],))
            wyprowadz_wz_poza_serie_cx(conn, d["id"])
            _rebook_wz_containers(conn, d["id"], zero=True)
            anulowane.append({"id": d["id"], "number": d["number"],
                              "scope": d.get("split_scope")})

        # Wycofanie kompletu OTWIERA zamówienie z powrotem. Komplet je zamyka
        # (`wystaw_komplet`), więc bez tej symetrii anulowanie zostawiałoby
        # zamówienie `done` z towarem oddanym na stan: `update_order` edytuje
        # tylko szkic i potwierdzone, a `generate_hdi` dla zamkniętego oddaje
        # dokument zamrożony — czyli dokładnie ten ślepy zaułek, dla którego
        # ta funkcja w ogóle powstała, tylko przesunięty o jeden krok.
        # Wolno bezwarunkowo: `_odmow_jesli_koliduje` nie dopuszcza, by
        # zamówienie z podziałem miało JAKIKOLWIEK inny dokument wydania, więc
        # jedynym powodem, dla którego takie zamówienie jest `done`, jest
        # właśnie wycofywany teraz komplet.
        cx_execute(
            conn,
            "UPDATE client_orders SET status='confirmed' WHERE id=%s AND status='done'",
            (order_id,))

    logger.info("podzial.anulowany",
                extra={"order_id": order_id, "ile_dokumentow": len(anulowane),
                       "zwrocone_szt": zwrocone_szt})
    return {"order_id": order_id, "documents": anulowane, "returned_qty": zwrocone_szt}


def _sprawdz_gotowosc_do_kompletu(order_id: str) -> None:
    """Walidacja WSTĘPNA — przed jakimkolwiek zapisem.

    `wystaw_wz_wewnetrzny` nie zna pojęcia podziału: wystawia WM na CAŁOŚĆ
    i `qty_invoice` w ogóle nie czyta. Bez tej bramki komplet najpierw
    ZDEJMOWAŁ STAN MAGAZYNU, a dopiero potem odmawiał — biuro widziało błąd
    i słusznie zakładało, że nic się nie stało, podczas gdy towar już zszedł.
    Pogorszenie: zostawiony WM ma `split_scope='calosc'`, więc
    `wz_service._odmow_gdy_zamowienie_ma_podzial` blokował od tej chwili
    zwykłe „Wystaw WZ" na zamówieniu, które podziału nigdy nie miało.

    Trzy wejścia, każde realne (review Task 7, runda 1):

    * zamówienie BEZ podziału — `wystaw_wz_klienta` odmawiał dopiero po WM;
    * podział na 0 kg — komplet leciał aż na „Brak towaru do umieszczenia
      na CMR", czyli PO spaleniu numeru HDI;
    * cały towar na fakturę (`zapisz_podzial` na to pozwala) — „Cały towar
      poszedł na fakturę", znowu po WM.

    Odmowa musi być BEZKOSZTOWNA: żadnego dokumentu, żadnego ruchu.
    """
    linie = query_all(
        "SELECT qty, qty_invoice FROM client_order_lines WHERE order_id=%s", (order_id,))
    linie = shipment.require_current(order_id)["lines"]
    if not linie:
        raise HTTPException(404, "Zamówienie nie ma pozycji")
    if any(l.get("qty_invoice") is None for l in linie):
        raise HTTPException(
            400, "Zamówienie nie ma podziału na fakturę i WZ — najpierw zapisz podział.")
    na_fakture = sum(int(l.get("qty_invoice") or 0) for l in linie if not l.get("usluga"))
    na_wz = sum(int(l.get("qty") or 0) - int(l.get("qty_invoice") or 0)
                for l in linie if not l.get("usluga"))
    na_usluge = sum(int(l.get("qty") or 0) for l in linie if l.get("usluga"))
    # Lustro „całości na fakturę": całość na WZ (biuro 07.11.2026 — „VATAN jedzie
    # na WZ", a komplet wymagał choćby 1 kg na fakturze). Dokumentów do faktury
    # wtedy nie ma (`wystaw_komplet`), więc żaden numer się nie spali.
    # Zamówienie SAMEJ usługi też jest pełnoprawne: WM + HDI usługa + CMR.
    if na_fakture <= 0 and na_wz <= 0 and na_usluge <= 0:
        raise HTTPException(400, "Zamówienie nie ma żadnych sztuk do wystawienia.")
    # `na_wz == 0` NIE jest błędem: to odbiorca biorący wszystko na fakturę
    # (biuro, 12.09.2026 — „u NAZARA wszystko na fakturę, wtedy nie ma
    # problemu, drukujemy HDI i CMR na całość"). Powstaje wtedy WM na całe
    # zamówienie, które zdejmuje stan, oraz HDI i CMR — bez WZ dla klienta,
    # bo ten opisuje wyłącznie część niefakturowaną. Do 12.09.2026 ten
    # strażnik odrzucał taki układ i komplet nie dawał się wystawić w ogóle.
    # `wystaw_wz_klienta` wywołany WPROST dalej odmawia — tam brak części
    # niefakturowanej naprawdę znaczy pomyłkę operatora.


def _kg_zamowienia(order_id: str) -> float:
    """Kilogramy CAŁEGO zamówienia — suma `qty * kg_per_unit` z pozycji.

    Ta sama definicja, co `kg_calosc` w `order_split_service` i co liczy okno
    podziału. Zdenormalizowane `client_orders.total_kg` byłoby drugim
    źródłem tej samej liczby, a dwa źródła jednej liczby prędzej czy później
    mówią co innego."""
    row = query_one(
        "SELECT COALESCE(SUM(qty * kg_per_unit), 0) AS kg FROM client_order_lines "
        "WHERE order_id=%s", (order_id,))
    return round(float((row or {}).get("kg") or 0), 3)


def _pokrycie_wysylki(order_id: str, kg_wm: float) -> Dict[str, Any]:
    """Kilogramy tego WM i pozostałość zamówienia w chwili wyjazdu kursu.

    Kolejna dostawa nie może ponownie zgłaszać towaru wysłanego poprzednio.
    Stare dokumenty bez zapisu pokrycia zachowują dotychczasowy fallback.
    """
    kg_zam = _kg_zamowienia(order_id)
    coverage = (shipment.current(order_id) or {}).get("coverage")
    brak = (round(sum(float(r["missing_kg"]) for r in coverage["missing"]), 3) if coverage is not None
            else round(kg_zam - float(kg_wm or 0), 3))
    return {"pelne": brak <= 0.001,
            "kg_wydane": round(float(kg_wm or 0), 3),
            "kg_zamowienia": kg_zam,
            "kg_braku": brak if brak > 0.001 else 0.0}


def _listy_przewozowe(order_id: str, forma: Dict[str, Any], ma_fv: bool, **kw: Any) -> List[Dict[str, Any]]:
    """CMR na drogę i do faktury. Do faktury powstaje PIERWSZY: bierze kolejny numer
    oficjalnej serii, a list na drogę nosi ten sam z „/1” (właściciel 30.12.2026)."""
    fv = [cmr_service.generate_cmr(order_id, forma, scope=cmr_service.ZAKRES_FV, **kw)] if ma_fv else []
    return [cmr_service.generate_cmr(order_id, forma, scope=cmr_service.ZAKRES_CALOSC, **kw), *fv]


@shipment.shipment_operation
def wystaw_komplet(order_id: str, forma_cmr: Dict[str, Any],
                   hdi_fv: bool = False, z_cmr: bool = True) -> Dict[str, Any]:
    """Komplet papierów przed odjazdem auta: WM, WZ dla klienta, HDI (na
    całość zawsze, do faktury na życzenie) i dwa CMR-y.

    Każdy krok jest osobno idempotentny, więc powtórne kliknięcie oddaje TE
    SAME dokumenty zamiast wystawiać drugi komplet.

    KOLEJNOŚĆ WYNIKA Z DWÓCH ZALEŻNOŚCI, nie z upodobania:

    * WM przed WZ dla klienta — WM jako jedyny zdejmuje stan magazynu, a
      `wystaw_wz_klienta` tego pilnuje i bez niego odmawia. Zamówienie z samym
      WZ klienta przeszłoby obie bramki załadunku i stan zszedłby drugi raz.
    * HDI przed CMR — `build_cmr` wpisuje w pole „załączniki" numer HDI
      SWOJEGO wariantu. Odwrotna kolejność dawała listy przewozowe z PUSTYM
      załącznikiem, a gdy HDI odmawiał, zostawały nadane numery CMR na
      dokumentach, które nigdy nie były prawdziwe. `build_hdi` nie czyta
      `cmr_documents` w żadnym miejscu, więc odwrotnej zależności nie ma.

    Całość siedzi w serwisie, nie w trasie: w warstwie HTTP nie ma miejsca na
    walidację wstępną, a ta kolejność jest nośna dla poprawności stanu
    magazynu i treści papierów (review Task 7, runda 1, finding 2).

    W odpowiedzi wraca też `pokrycie` — jawny sygnał, gdy papier opisuje
    więcej, niż wyjechało z zakładu (patrz `_pokrycie_wysylki`). To jedyne
    miejsce, które zna OBIE liczby naraz: kilogramy WM (faktyczne pokrycie
    w magazynie) i kilogramy zamówienia, z których liczą się WZ dla klienta
    i CMR do faktury.
    """
    _sprawdz_gotowosc_do_kompletu(order_id)
    wm = wystaw_wz_wewnetrzny(order_id)
    # WZ dla klienta opisuje część NIEFAKTUROWANĄ. Gdy CAŁOŚĆ idzie na
    # fakturę (biuro, 12.09.2026: „u NAZARA wszystko na fakturę, wtedy nie ma
    # problemu — drukujemy HDI i CMR na całość"), tej części nie ma i dokument
    # nie ma czego opisać. To nie jest błąd, tylko inny układ zamówienia —
    # stan i tak zszedł w całości, bo zdejmuje go WM.
    #
    # Do tej pory `wystaw_komplet` wołał `wystaw_wz_klienta` bezwarunkowo,
    # więc komplet dla takiego odbiorcy PADAŁ na 400 i nie dawał się wystawić
    # w ogóle. Sam `wystaw_wz_klienta` dalej odmawia przy wywołaniu wprost —
    # tam brak części niefakturowanej naprawdę znaczy pomyłkę.
    wz = wystaw_wz_klienta(order_id) if _ma_czesc_niefakturowana(order_id) else None
    # Zamówienie z pozycjami usługowymi (VATAN, 13.11.2026): HDI na całość
    # opisuje tylko NASZ towar, a towar usługobiorcy dostaje osobne HDI
    # „usługa" z własnym numerem. Zamówienie bez sprzedaży nie ma HDI własnego.
    linie_wysylki = shipment.require_current(order_id)["lines"]
    hdi_calosc = (hdi_service.generate_hdi(order_id)
                  if hdi_service.ma_pozycje_sprzedazy(linie_wysylki) else None)
    hdi_usluga = (hdi_service.generate_hdi(order_id, scope=hdi_service.ZAKRES_USLUGA)
                  if hdi_service.ma_pozycje_uslugowe(linie_wysylki) else None)
    # Całość na WZ: nic nie idzie na fakturę, więc HDI i CMR „do faktury" nie
    # mają czego opisać (i odmówiłyby „Brak towaru") — tak jak WZ klienta wyżej.
    ma_fv = _ma_czesc_fakturowana(order_id)
    hdi_do_faktury = hdi_service.generate_hdi(
        order_id, scope=hdi_service.ZAKRES_FV) if hdi_fv and ma_fv else None
    # Oba listy z JEDNEGO formularza: ten sam kierowca i to samo auto,
    # różni je wyłącznie zakres.
    cmr = _listy_przewozowe(order_id, forma_cmr, ma_fv) if z_cmr else []
    pokrycie = _pokrycie_wysylki(order_id, float(wm.get("kg") or 0))
    if not pokrycie["pelne"]:
        logger.warning("podzial.komplet.niepelne_pokrycie",
                       extra={"order_id": order_id, "kg_wydane": pokrycie["kg_wydane"],
                              "kg_zamowienia": pokrycie["kg_zamowienia"],
                              "kg_braku": pokrycie["kg_braku"]})

    # Zamknięcie zamówienia, z którego WSZYSTKO wyjechało — dokładnie ta sama
    # reguła i ta sama funkcja, co po zwykłym WZ. Ścieżka podziału nie wołała
    # jej NIGDZIE: `zamknij_wyslane_zamowienia` odzywa się z `create_manual_wz`,
    # z `create_wz_from_order` (dla takiego zamówienia zablokowanego) i z
    # `update_order`. Zamykała je więc przypadkowa edycja — a od bramki
    # `odmow_edycji_gdy_dokumenty_wystawione` także ta droga jest zamknięta.
    # Zamówienie z KOMPLETEM PAPIERÓW zostawało na liście „do zrobienia"
    # na zawsze i jednocześnie nie dawało się poprawić: ta sama skarga biura,
    # którą opisuje komentarz przy `update_order` (ZAGROS/Z/1/09/26).
    #
    # NA KOŃCU, nie wcześniej i nie w `wystaw_wz_wewnetrzny`: `generate_hdi`
    # dla zamówienia w statusie `done` nie wystawia nowego dokumentu (oddaje
    # zamrożony albo odmawia), więc zamknięcie przed HDI rozbiłoby komplet,
    # którego jest częścią.
    #
    # Krótka dostawa się nie zamyka i tak ma być — pokrycie liczy się z pozycji
    # zamówienia, więc zamówienie niedowiezione zostaje magazynierowi na liście.
    zamkniete = zamknij_wyslane_zamowienia([_zamowienie(order_id).get("order_no") or ""])
    logger.info("podzial.komplet.wystawiony",
                extra={"order_id": order_id, "z_hdi_fv": bool(hdi_fv),
                       "zamkniete": bool(zamkniete)})
    return {"order_id": order_id, "wm": wm, "wz": wz, "cmr": cmr,
             "hdi_calosc": hdi_calosc, "hdi_fv": hdi_do_faktury, "hdi_usluga": hdi_usluga,
            "pokrycie": pokrycie, "invoice_data": shipment.invoice_data(shipment.current(order_id))}


# ── Papiery z podziału przed załadunkiem (właściciel 21.12.2026) ──────────

def _bez_zaladunku(order_id: str) -> bool:
    """Zamówienie bez kursu, bez palety na aucie i bez dokumentu, który ruszył stan."""
    return not query_one(
        "SELECT 1 AS x FROM loading_orders WHERE order_id=%s "
        "UNION ALL SELECT 1 FROM order_pallets WHERE order_id=%s AND status IN ('loaded','shipped') "
        "UNION ALL SELECT 1 FROM stock_cartons WHERE linked_order_id=%s AND loaded_vehicle_id IS NOT NULL "
        "UNION ALL SELECT 1 FROM wz_documents WHERE source_type='order' AND source_id=%s "
        "  AND COALESCE(status,'')<>'anulowany' AND NOT przed_zaladunkiem LIMIT 1",
        (order_id, order_id, order_id, order_id))


def _wz_klienta_przed_zaladunkiem(order_id: str) -> Dict[str, Any]:
    """WZ klienta z rozpisu zamówienia — numer od razu, bez rozchodu (rozchód
    zrobi WM po skanie). Powtórne wystawienie odświeża ten sam dokument."""
    order = _zamowienie(order_id)
    linie = query_all(
        "SELECT qty, qty_invoice, kg_per_unit, product_type_id, product_type_name, "
        "recipe_id, recipe_name, packaging_name, position, usluga "
        "FROM client_order_lines WHERE order_id=%s ORDER BY position", (order_id,))
    items = _scal_pozycje_cennikowe(_pozycje_niefakturowane(order, linie))
    towary = _towary_na_wz(order_id)
    if not items and not towary:
        raise HTTPException(400, "Cały towar poszedł na fakturę — nie ma nic do WZ dla klienta")
    lines, _ = build_wz_lines(items, valued=False)
    lines += towary_service.linie_wz(order, towary)
    total = round(sum(float(l.get("value") or 0) for l in lines), 2)
    issued = date.today().isoformat()
    with transaction() as conn:
        jest = cx_query_one(
            conn, "SELECT id, number, lines FROM wz_documents WHERE doc_series='WZ' AND source_id=%s "
                  "AND split_scope=%s AND przed_zaladunkiem AND loading_id IS NULL "
                  "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at LIMIT 1 FOR UPDATE",
            (order_id, _SCOPE_WZ_KLIENTA))
        if jest:
            lines, total = _zachowaj_wpisane(jest["lines"], lines)
            cx_execute(conn, "UPDATE wz_documents SET lines=%s::jsonb, total_value=%s WHERE id=%s",
                       (json.dumps(lines), total, jest["id"]))
            return {"id": jest["id"], "number": jest["number"], "kg": _kg_z_linii(lines)}
        wid = _insert_wz(
            conn, source_type="order", source_id=order_id, seller=_seller_block(),
            buyer=_order_buyer(conn, order), valued=False, lines=lines, total=total,
            place=get_company().get("city") or "", issued=issued, released=issued,
            notes="Część niefakturowana — dokument dla odbiorcy.", series="WZ",
            split_scope=_SCOPE_WZ_KLIENTA)
        cx_execute(conn, "UPDATE wz_documents SET przed_zaladunkiem=true WHERE id=%s", (wid,))
        number = cx_query_one(conn, "SELECT number FROM wz_documents WHERE id=%s", (wid,))["number"]
    logger.info("podzial.wz_klienta.przed_zaladunkiem", extra={"order_id": order_id, "wz_id": wid})
    return {"id": wid, "number": number, "kg": _kg_z_linii(lines)}


def wystaw_przed_zaladunkiem(order_id: str, forma_cmr: Dict[str, Any],
                             hdi_fv: bool = False, z_cmr: bool = True) -> Dict[str, Any]:
    """Komplet papierów z zapisanego podziału, zanim magazyn zeskanuje: WZ
    klienta, HDI (całość, do faktury, usługa) i CMR-y. BEZ WM — stan magazynu
    i status zamówienia zostają; magazyn skanuje normalnie, a Papiery kursu
    przejmują te same numery i przeliczają je ze skanów."""
    order = _zamowienie(order_id)
    if (order.get("status") or "") in ("done", "cancelled"):
        raise HTTPException(409, "Zamówienie jest zamknięte — papierów przed załadunkiem nie wystawiamy")
    linie = query_all("SELECT qty, qty_invoice, usluga FROM client_order_lines WHERE order_id=%s", (order_id,))
    if not linie or any(l.get("qty_invoice") is None for l in linie if not l.get("usluga")):
        raise HTTPException(400, "Najpierw zapisz podział na fakturę i WZ")
    sprzedaz = any(not l.get("usluga") for l in linie)
    usluga = any(l.get("usluga") for l in linie)
    ma_fv = _ma_czesc_fakturowana(order_id)
    hdi_calosc = hdi_service.generate_hdi(order_id, preliminary=True) if sprzedaz else None
    hdi_usluga = (hdi_service.generate_hdi(order_id, scope=hdi_service.ZAKRES_USLUGA, preliminary=True)
                  if usluga else None)
    hdi_do_faktury = (hdi_service.generate_hdi(order_id, scope=hdi_service.ZAKRES_FV, preliminary=True)
                      if hdi_fv and ma_fv and sprzedaz else None)
    wz = _wz_klienta_przed_zaladunkiem(order_id) if _ma_czesc_niefakturowana(order_id) else None
    cmr = _listy_przewozowe(order_id, forma_cmr, ma_fv, preliminary=True) if z_cmr else []
    logger.info("podzial.przed_zaladunkiem", extra={"order_id": order_id, "z_hdi_fv": bool(hdi_fv)})
    return {"order_id": order_id, "przedZaladunkiem": True, "wm": None, "wz": wz, "cmr": cmr,
            "hdi_calosc": hdi_calosc, "hdi_fv": hdi_do_faktury, "hdi_usluga": hdi_usluga,
            "pokrycie": None, "invoice_data": None}


def wystaw_komplet_z_podzialu(order_id: str, forma_cmr: Dict[str, Any],
                              hdi_fv: bool = False) -> Dict[str, Any]:
    """Przycisk „Wystaw komplet dokumentów”: bez załadunku — papiery przed
    załadunkiem; gdy auto jest ładowane albo kurs zakończony — jak dotąd."""
    if _bez_zaladunku(order_id):
        from app.services import faktury_subiekt_service as faktury
        cel = query_one("SELECT invoice_kg_target FROM client_orders WHERE id=%s", (order_id,)) or {}
        linie = query_all("SELECT id, qty_invoice FROM client_order_lines WHERE order_id=%s AND NOT usluga AND qty>0", (order_id,))
        szt = {l["id"]: int(l["qty_invoice"]) for l in linie} if all(l["qty_invoice"] is not None for l in linie) else None
        faktury.sprawdz_decyzje(faktury.klucz_przed(order_id), [
            {"order_id": order_id, "cel_kg": cel.get("invoice_kg_target"), "invoice_no": forma_cmr.get("invoice_no"), "szt_fv": szt}])
        return wystaw_przed_zaladunkiem(order_id, forma_cmr, hdi_fv)
    return wystaw_komplet(order_id, forma_cmr, hdi_fv)
