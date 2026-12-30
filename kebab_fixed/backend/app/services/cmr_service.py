"""CMR — międzynarodowy list przewozowy generowany z zamówienia."""
import json
import re
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import atomic_operation, cx_execute, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.utils.ids import cuid, now_iso
from app.services.order_stock_service import (
    produced_by_key_from_plan_lines,
    stock_portions_for_order,
)
from app.services import towary_service
from app.services.settings_service import get_company
from app.utils.zakres import ZAKRES_CALOSC, ZAKRES_FV, sprawdz_zakres, ZAKRES_USLUGA

logger = get_logger(__name__)


def aggregate_kebab_line(plan_lines: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Zbiorcza pozycja 'KEBAB MROŻONY' z linii planu (qty_done>0)."""
    qty = 0
    kg = 0.0
    for ln in plan_lines:
        q = int(ln.get("qty_done") or 0)
        if q <= 0:
            continue
        qty += q
        kg += q * float(ln.get("kg_per_unit") or 0)
    if qty <= 0:
        return None
    return {"name": "KEBAB MROŻONY", "qty": qty, "kg": round(kg, 3), "auto": True}


def build_goods(plan_lines: List[Dict[str, Any]],
                manual: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Towar = zbiorczy kebab (jeśli jest produkcja) + ręczne pozycje."""
    goods: List[Dict[str, Any]] = []
    kebab = aggregate_kebab_line(plan_lines)
    if kebab:
        goods.append(kebab)
    for m in manual or []:
        goods.append({"name": (m.get("name") or "").strip(),
                      "qty": int(m.get("qty") or 0),
                      "kg": round(float(m.get("kg") or 0), 3)})
    return goods


def cmr_totals(goods: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {"qty": sum(int(g.get("qty") or 0) for g in goods),
            "kg": round(sum(float(g.get("kg") or 0) for g in goods), 3)}


# Nazwa kraju na CMR (jak na wzorze: pełna nazwa) wg prefiksu NIP/VAT.
_CC_NAME = {"PL": "Poland", "SI": "Slovenia", "DE": "Germany", "AT": "Austria",
            "SK": "Slovakia", "CZ": "Czechia", "IT": "Italy", "FR": "France",
            "HU": "Hungary", "HR": "Croatia", "RO": "Romania", "NL": "Netherlands"}


def country_from_nip(nip: str, default: str = "Poland") -> str:
    s = (nip or "").strip().upper()
    cc = s[:2] if len(s) >= 2 and s[:2].isalpha() else ""
    return _CC_NAME.get(cc, default if not cc else cc)


def _carrier_snapshot(carrier_id: str, plate: str) -> Dict[str, Any]:
    """Pole 16 CMR. Numer rejestracyjny idzie TYLKO z wybranym przewoźnikiem.

    Biuro (30.10.2026): przy własnym aucie (np. KOL47267 z załadunku) bez
    przewoźnika numer nie ma się drukować — wcześniej wchodził z kursu.
    """
    c = query_one("SELECT * FROM carriers WHERE id=%s", (carrier_id,)) if carrier_id else None
    if not c:
        plate = ""
    c = c or {}
    return {
        "name": c.get("name", ""), "address": c.get("address", ""),
        "postal_code": c.get("postal_code", ""), "city": c.get("city", ""),
        "country": c.get("country", ""), "nip": c.get("nip", ""),
        "vat_eu": c.get("vat_eu", ""),
        "plate": (plate or c.get("default_plate") or ""),
    }


def _client_snapshot(order: Dict[str, Any]) -> Dict[str, Any]:
    """Dane kontrahenta z ŻYWEJ kartoteki klientów: consignee + miejsce dostawy.

    Wołane przy generowaniu ORAZ przy każdym zapisie edycji CMR — zmiana
    danych klienta w kartotece ma wchodzić na dokument (prod 2026-07-16:
    poprawiony adres BULLI nie trafiał na CMR, bo payload był snapshotem
    z chwili utworzenia i nic go nie odświeżało).
    """
    cols = "name, address, postal_code, city, nip, dest_name, dest_address, dest_city, dest_for_cmr"
    client = None
    if order.get("client_id"):
        client = query_one(f"SELECT {cols} FROM clients WHERE id=%s", (order.get("client_id"),))
    if not client:
        client = query_one(f"SELECT {cols} FROM clients WHERE name=%s", (order.get("client_name"),))
    client = client or {}
    client_name = client.get("name") or order.get("client_name", "")
    client_addr = ", ".join(x for x in [client.get("address", ""), client.get("city", "")] if x)
    # Ptaszek „stosuj na CMR" w kartotece: wyłączony → pole 3 = adres odbiorcy.
    use_dest = client.get("dest_for_cmr")
    dest = "" if use_dest is False else " ".join(
        x for x in [client.get("dest_name", ""), client.get("dest_address", ""),
                    client.get("dest_city", "")] if x).strip()
    # Pole 3 STRUKTURALNIE (3 linie: nazwa / adres / „kod miasto") — płaski
    # string łamał się w środku linii i kod pocztowy lądował za adresem
    # (feedback 2026-07-17: „97-200 w jednej linii jak 32-064 Rudawa").
    if dest:
        delivery = {"name": (client.get("dest_name") or "").strip(),
                    "address": (client.get("dest_address") or "").strip(),
                    "city": (client.get("dest_city") or "").strip()}
    else:
        delivery = {"name": client_name, "address": client.get("address", ""),
                    "city": " ".join(x for x in [client.get("postal_code", "") or "",
                                                 client.get("city", "")] if x)}
    return {
        # postal_code osobno — blok adresowy na druku (AddrBlock) renderuje
        # "kod, miasto, kraj" w linii POD adresem, jak u przewoźnika.
        "consignee": {"name": client_name, "address": client.get("address", ""),
                      "postal_code": client.get("postal_code", "") or "",
                      "city": client.get("city", ""),
                      "country": country_from_nip(client.get("nip", ""), ""),
                      "nip": client.get("nip", "")},
        "delivery": delivery,
        # Płaski string zostaje dla starych dokumentów/HDI na WZ (fallback).
        "delivery_place": dest or ", ".join(x for x in [client_name, client_addr] if x),
    }


# Warianty CMR-a (`ZAKRES_CALOSC` / `ZAKRES_FV` — `app/utils/zakres.py`):
# `calosc` — list NA DROGĘ, na całą wysyłkę; `fv` — list pod fakturę, tylko na
# część fakturowaną. Klient bierze część dostawy na fakturę (wystawianą
# w Subiekcie), resztę na WZ — oba listy powstają dla tego samego zamówienia
# i muszą móc istnieć obok siebie.
def _sprawdz_zakres(scope: str) -> str:
    return sprawdz_zakres(scope, "CMR")


def _pozycje_fakturowane(order_id: str) -> List[Dict[str, Any]]:
    """Sztuki idące na fakturę — WPROST z podziału zapisanego na pozycjach
    zamówienia (`qty_invoice`), nie z produkcji ani z magazynu.

    Świadomie inne źródło niż wariant `calosc`: CMR pod fakturę ma zgadzać się
    z FAKTURĄ, a faktura powstaje z tego samego podziału co WZ dla klienta
    (`split_documents_service._pozycje_niefakturowane` liczy dopełnienie:
    `qty - qty_invoice`). Liczenie strony fakturowanej z pokrycia
    magazynowego rozjeżdżałoby oba dokumenty przy każdej niedowiezionej
    sztuce.
    """
    linie = query_all(
        "SELECT qty, qty_invoice, kg_per_unit FROM client_order_lines "
        "WHERE order_id=%s ORDER BY position", (order_id,))
    linie = shipment.lines_for(order_id, linie)
    if not linie:
        raise HTTPException(404, "Zamówienie nie ma pozycji")
    if any(l.get("qty_invoice") is None for l in linie):
        raise HTTPException(400, "Zamówienie nie ma podziału na fakturę i WZ")
    return [{"qty_done": int(l.get("qty_invoice") or 0), "kg_per_unit": l.get("kg_per_unit")}
            for l in linie]


def build_cmr(order_id: str, form: Dict[str, Any],
              scope: str = ZAKRES_CALOSC) -> Dict[str, Any]:
    scope = _sprawdz_zakres(scope)
    order = query_one("SELECT * FROM client_orders WHERE id=%s", (order_id,))
    if not order:
        raise HTTPException(404, "Zamówienie nie znalezione")

    if scope == ZAKRES_FV:
        plan_lines = _pozycje_fakturowane(order_id)
    else:
        plan_lines = query_all(
            """SELECT qty_done, recipe_id, kg_per_unit FROM production_plan_lines
               WHERE client_order_id=%s AND COALESCE(qty_done,0) > 0""",
            (order_id,),
        )
        # Braki względem zamówienia pokryj zapasem magazynowym (produkcja "na
        # magazyn" sprzed zamówienia nie ma linku w liniach planu) — porcje
        # wchodzą do zbiorczej pozycji kebaba jak linie planu.
        order_lines = query_all(
            "SELECT recipe_id, kg_per_unit, product_type_id, packaging_id, qty "
            "FROM client_order_lines WHERE order_id=%s",
            (order_id,))
        portions = stock_portions_for_order(
            order_id, order.get("order_no") or "", order_lines,
            produced_by_key_from_plan_lines(plan_lines))
        plan_lines = plan_lines + [
            {"qty_done": p["take"], "kg_per_unit": (p.get("fg") or {}).get("kg_per_unit")}
            for p in portions]
    actual = shipment.current(order_id)
    if actual and scope == ZAKRES_CALOSC:
        plan_lines = [{"qty_done": p["take"], "kg_per_unit": p["fg"]["kg_per_unit"]} for p in actual["portions"]]
    if actual and form.get("goods_manual"):
        raise HTTPException(409, "Dokument z załadunku nie może zawierać dopisanego, niezeskanowanego towaru.")
    goods = build_goods(plan_lines, form.get("goods_manual") or [])
    # Inne towary jadą tym samym autem; list pod fakturę wymienia tylko te z faktury.
    ma_fakture = scope == ZAKRES_FV or any(
        int(l["qty_invoice"] or 0) > 0 for l in shipment.lines_for(order_id, query_all(
            "SELECT qty, qty_invoice FROM client_order_lines WHERE order_id=%s", (order_id,))))
    towary = towary_service.wysylki(order_id, (actual or {}).get("loading_id"), ma_fakture)
    goods += towary_service.na_cmr([t for t in towary if scope == ZAKRES_CALOSC or t["strona"] == "fv"])
    if not goods:
        raise HTTPException(400, "Brak towaru do umieszczenia na CMR")
    totals = cmr_totals(goods)

    consignee_part = _client_snapshot(order)

    # Numer HDI w załącznikach musi być z TEGO SAMEGO wariantu: CMR „na drogę"
    # jedzie z kierowcą i powołuje się na HDI na całość, CMR pod fakturę — na
    # HDI do faktury. Zapytanie po samym `order_id` (ORDER BY created_at DESC)
    # brało dokument wystawiony PÓŹNIEJ, czyli zwykle ten do faktury: papier
    # jadący z pełnym towarem powoływałby się na dokument na inną ilość.
    # Gdy HDI danego wariantu jeszcze nie ma, załącznik zostaje PUSTY —
    # podstawienie numeru drugiego wariantu byłoby cichym błędem na papierze.
    # Numer HDI na CMR TYLKO wtedy, gdy zamówienie nie jest dzielone.
    #
    # Decyzja właściciela 24.09.2026: „HDI wstawiaj tylko jeżeli nie ma WZ
    # i wszystko jedzie na całość; jeżeli dzielimy — pole puste". Powód jest
    # praktyczny: CMR-y wychodzą parami, a HDI wystawiamy jedno (na całość),
    # więc jeden papier z pary dostawał numer, a drugi nigdy — i na wydruku
    # wyglądało to jak pomyłka biura.
    #
    # Kryterium „dzielimy" to ISTNIENIE WZ DLA KLIENTA: dokładnie to znaczy,
    # że część poszła osobnym dokumentem. ANULOWANY się nie liczy — nic już
    # nie wydaje, więc zamówienie znów jest na całość.
    dzielone = query_one(
        "SELECT 1 FROM wz_documents WHERE source_type='order' AND source_id=%s "
        "AND split_scope='wz_klienta' AND COALESCE(status,'')<>'anulowany' AND loading_id IS NOT DISTINCT FROM %s LIMIT 1",
        (order_id, shipment.scope_id()))
    hdi = None if dzielone else query_one(
        "SELECT number FROM hdi_documents WHERE order_id=%s "
        "AND COALESCE(scope,%s)=%s AND COALESCE(status,'')<>'anulowany' "
        "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at DESC LIMIT 1",
        (order_id, ZAKRES_CALOSC, scope, shipment.scope_id()))
    numer_hdi = (hdi or {}).get("number", "")
    # Zamówienie z usługą (VATAN, 13.11.2026): CMR jest JEDEN na całe auto,
    # a towar opisują dwa HDI — własne i „usługa". CMR na całość powołuje się
    # na oba (zamówienie samej usługi ma tylko HDI usługa).
    if not dzielone and scope == ZAKRES_CALOSC:
        usluga = query_one(
            "SELECT number FROM hdi_documents WHERE order_id=%s AND scope=%s "
            "AND COALESCE(status,'')<>'anulowany' "
            "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at DESC LIMIT 1",
            (order_id, ZAKRES_USLUGA, shipment.scope_id()))
        if usluga:
            numer_hdi = ", ".join(n for n in (numer_hdi, usluga["number"]) if n)
    payload = _zloz_payload(consignee_part, goods, totals, numer_hdi, form)
    return {"order_id": order_id, "client_name": order.get("client_name", ""),
            "carrier_id": form.get("carrier_id") or None, "payload": payload,
            "totals": totals, "scope": scope}



def _zloz_payload(consignee_part: Dict[str, Any], goods: List[Dict[str, Any]],
                  totals: Dict[str, Any], hdi_number: str, form: Dict[str, Any]) -> Dict[str, Any]:
    """Treść listu CMR — wspólna dla zamówienia i wydania sztuk z kiosku."""
    co = get_company()
    company_addr = f"{co.get('address','')}".strip()
    load_city = co.get("city", "")
    today = datetime.now().strftime("%Y-%m-%d")
    return {
        "sender": {"name": co.get("name", ""), "address": company_addr,
                   "postal_code": co.get("postal_code", ""), "city": load_city,
                   "country": country_from_nip(co.get("nip", ""), "Poland"),
                   "nip": co.get("nip", "")},
        "consignee": consignee_part["consignee"],
        "delivery": consignee_part["delivery"],
        "delivery_place": consignee_part["delivery_place"],
        "load_place": co.get("load_place") or f"{company_addr}, {load_city}".strip(", "),
        "load_date": today,
        "attachments": {"hdi_number": hdi_number or "",
                        "invoice_no": form.get("invoice_no", "")},
        "goods": goods,
        "gross_kg": totals["kg"],
        "instructions": form.get("instructions") or "TRANSPORT MROŻNICZY -22",
        "carrier": _carrier_snapshot(form.get("carrier_id", ""), form.get("plate", "")),
        "established_place": load_city,
        "established_date": today,
    }


def generate_cmr_for_dispatch(dispatch_id: str, form: Dict[str, Any]) -> Dict[str, Any]:
    """CMR dla wydania pojedynczych sztuk z kiosku (30.09.2026).

    Towar = sztuki wydania (kg/szt), odbiorca = klient wydania, HDI w
    załączniku = HDI wystawione z WZ tego wydania. Dokument trzymamy w
    `cmr_documents.order_id` = id wydania (kolumna tekstowa, bez klucza obcego)
    — jeden CMR na wydanie, powtórne wywołanie odświeża ten sam numer.
    """
    disp = query_one("SELECT * FROM dispatches WHERE id=%s", (dispatch_id,))
    if not disp:
        raise HTTPException(404, "Wydanie nie znalezione")
    rows = query_all(
        "SELECT weight_kg AS kg_per_unit, COUNT(*) AS qty_done FROM finished_units "
        "WHERE dispatch_id=%s GROUP BY weight_kg", (dispatch_id,))
    goods = build_goods([dict(r) for r in rows], form.get("goods_manual") or [])
    if not goods:
        raise HTTPException(400, "Brak towaru do umieszczenia na CMR")
    totals = cmr_totals(goods)
    consignee_part = _client_snapshot({"client_id": disp.get("client_id"),
                                       "client_name": disp.get("client_name") or ""})
    hdi = query_one(
        """SELECT h.number FROM hdi_documents h JOIN wz_documents w ON w.id = h.wz_id
           WHERE w.source_type='dispatch' AND w.source_id=%s
             AND COALESCE(h.status,'')<>'anulowany' ORDER BY h.created_at DESC LIMIT 1""",
        (dispatch_id,))
    payload = _zloz_payload(consignee_part, goods, totals, (hdi or {}).get("number", ""), form)
    client_name = disp.get("client_name") or ""
    carrier_id = form.get("carrier_id") or None
    today = datetime.now()
    with transaction() as conn:
        ym = today.strftime("%y%m")
        seq = _next_cmr_seq_cx(conn, ym)
        existing = cx_query_one(conn, "SELECT id, number FROM cmr_documents WHERE order_id=%s "
                                      "ORDER BY created_at LIMIT 1 FOR UPDATE", (dispatch_id,))
        if existing:
            cx_execute(conn, "UPDATE cmr_documents SET client_name=%s, carrier_id=%s, payload=%s::jsonb WHERE id=%s",
                       (client_name, carrier_id, json.dumps(payload), existing["id"]))
            return {"id": existing["id"], "number": existing["number"], "status": "wystawiony",
                    "scope": ZAKRES_CALOSC, "payload": payload}
        number = format_cmr_number(seq, ym)
        cid = cuid()
        cx_execute(conn,
            """INSERT INTO cmr_documents
               (id, number, seq, year_month, order_id, client_name, carrier_id, status, payload,
                issue_date, created_at, scope)
               VALUES (%s,%s,%s,%s,%s,%s,%s,'wystawiony',%s::jsonb,%s,%s,%s)""",
            (cid, number, seq, ym, dispatch_id, client_name, carrier_id,
             json.dumps(payload), today.strftime("%d.%m.%Y"), now_iso(), ZAKRES_CALOSC))
    logger.info("cmr.dispatch.generated", extra={"cmr_id": cid, "number": number, "dispatch_id": dispatch_id})
    return {"id": cid, "number": number, "status": "wystawiony", "scope": ZAKRES_CALOSC, "payload": payload}

def format_cmr_number(seq: int, year_month: str) -> str:
    # year_month = "RRMM" (np. "2607"); numer = NN/MM/RR — jak HDI,
    # numeracja od 1 w każdym nowym miesiącu (feedback 2026-07-17).
    yy, mm = year_month[:2], year_month[2:]
    return f"{seq}/{mm}/{yy}"


def _next_cmr_seq_cx(conn, year_month: str) -> int:
    # Order locks only serialize one customer's requests. The monthly series
    # is shared by ALL orders and kiosk dispatches, so MAX+1 needs its own lock.
    cx_execute(conn, "SELECT pg_advisory_xact_lock(hashtext(%s))", (f"cmr-number:{year_month}",))
    return int(cx_query_one(conn, "SELECT COALESCE(MAX(seq),0)+1 AS n FROM cmr_documents "
                                 "WHERE year_month=%s", (year_month,))["n"])


def _numer_cmr_cx(conn, order_id: str, scope: str, ym: str):
    """(numer, seq, seria) nowego listu zamówienia (właściciel 30.12.2026).

    Oficjalna seria NN/MM/RR ma iść po kolei z fakturami, więc biorą ją tylko CMR
    do faktury i jedyny CMR wysyłki bez podziału (także sama usługa). List na drogę
    nosi numer listu do faktury z „/1”, a gdy całość idzie na WZ — osobną serię D.
    """
    if scope == ZAKRES_CALOSC:
        fv = cx_query_one(conn, "SELECT number, seq, year_month FROM cmr_documents WHERE order_id=%s AND scope=%s "
                                "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1",
                          (order_id, ZAKRES_FV, shipment.scope_id()))
        if fv:
            return f"{fv['number']}/1", int(fv["seq"]), f"{fv['year_month']}/1"
        from app.services.split_documents_service import _ma_czesc_fakturowana, _ma_czesc_niefakturowana
        if _ma_czesc_niefakturowana(order_id) or _ma_czesc_fakturowana(order_id):
            seria = f"{ym}D"
            seq = _next_cmr_seq_cx(conn, seria)
            return f"D{format_cmr_number(seq, ym)}", seq, seria
    seq = _next_cmr_seq_cx(conn, ym)
    return format_cmr_number(seq, ym), seq, ym


from app.services import shipment_documents as shipment


@shipment.shipment_operation
def generate_cmr(order_id: str, form: Dict[str, Any],
                 scope: str = ZAKRES_CALOSC, *, preliminary: bool = False) -> Dict[str, Any]:
    """CMR dla zamówienia w podanym wariancie. Idempotentny per
    (`order_id`, `scope`): powtórne wywołanie odświeża TEN SAM dokument, ale
    drugi wariant dostaje własny numer i istnieje obok pierwszego.

    Zawężenie wyszukiwania o `scope` jest tu obowiązkowe — zapytanie po samym
    `order_id` znalazłoby dowolny z dwóch listów i biuro dostałoby dokument
    na złą ilość (ta klasa błędu kosztowała już trzy rundy poprawek przy WZ).
    """
    scope = _sprawdz_zakres(scope)
    # COALESCE, nie gołe porównanie: dokument sprzed migracji mógłby mieć
    # `scope IS NULL`, a `scope = NULL` nigdy nie pasuje — stary CMR na całość
    # byłby niewidzialny i powstałby jego duplikat.
    existing = query_one(
        "SELECT id, number, payload, przed_zaladunkiem FROM cmr_documents WHERE order_id=%s "
        "AND COALESCE(scope, %s)=%s AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1",
        (order_id, ZAKRES_CALOSC, scope, shipment.scope_id()))
    actual = shipment.current(order_id)
    if actual and form.get("goods_manual"):
        raise HTTPException(409, "Dokument z załadunku nie może zawierać dopisanego, niezeskanowanego towaru.")
    # Papiery przed załadunkiem (21.12.2026): CMR z rozpisu, bez kursu. Pierwszy
    # zakończony kurs przejmuje jego numer i przelicza treść ze skanów.
    wstepny = existing if (existing and existing.get("przed_zaladunkiem")) else None
    if preliminary:
        if actual:
            raise HTTPException(409, "Załadunek już trwa — wystaw CMR z Papierów kursu")
    elif actual and actual.get("loading_id") and not existing:
        wstepny = existing = query_one(
            "SELECT id, number, payload, przed_zaladunkiem FROM cmr_documents WHERE order_id=%s "
            "AND COALESCE(scope, %s)=%s AND loading_id IS NULL AND przed_zaladunkiem "
            "AND NOT EXISTS (SELECT 1 FROM loading_orders WHERE order_id=%s AND loading_id<>%s) "
            "ORDER BY created_at LIMIT 1",
            (order_id, ZAKRES_CALOSC, scope, order_id, actual["loading_id"]))
    if existing and not wstepny and (not actual or actual.get("loading_id")):
        # Reprinting/retrying a departed course must not refresh addresses,
        # dates, attachments or the truck from today's form/master data.
        return {**existing, "status": "wystawiony", "scope": scope, "frozen": True}
    if not preliminary:
        shipment.require_current(order_id)
    data = build_cmr(order_id, form, scope)
    today = datetime.now()
    if existing:
        with transaction() as conn:
            cx_execute(conn,
                """UPDATE cmr_documents SET client_name=%s, carrier_id=%s, payload=%s::jsonb,
                          scope=%s, loading_id=%s, przed_zaladunkiem=%s
                   WHERE id=%s""",
                (data["client_name"], data["carrier_id"], json.dumps(data["payload"]),
                 scope, shipment.scope_id(), bool(preliminary), existing["id"]))
        logger.info("cmr.reused", extra={"cmr_id": existing["id"], "number": existing["number"],
                                         "scope": scope})
        return {"id": existing["id"], "number": existing["number"], "status": "wystawiony",
                "scope": scope, "payload": data["payload"]}

    cid = cuid()
    ym = today.strftime("%y%m")  # RRMM
    with transaction() as conn:
        number, seq, ym = _numer_cmr_cx(conn, order_id, scope, ym)
        # Powtórny odczyt TUŻ PRZED INSERT-em. Odczyt `existing` wyżej poszedł
        # POZA transakcją, a między nim a tym miejscem `build_cmr` robi
        # kilkanaście zapytań — komplet dokumentów kliknięty dwa razy zdąży
        # w tym oknie zatwierdzić swój list i biuro dostałoby DWA CMR-y tego
        # samego wariantu, każdy z własnym numerem. Wzorzec gałęzi `raced`
        # z `split_documents_service`.
        raced = cx_query_one(conn,
            "SELECT id, number FROM cmr_documents WHERE order_id=%s "
            "AND COALESCE(scope, %s)=%s AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1",
            (order_id, ZAKRES_CALOSC, scope, shipment.scope_id()))
        if raced:
            logger.info("cmr.raced", extra={"cmr_id": raced["id"], "number": raced["number"],
                                            "scope": scope})
            return {"id": raced["id"], "number": raced["number"], "status": "wystawiony",
                    "scope": scope, "payload": data["payload"]}
        cx_execute(conn,
            """INSERT INTO cmr_documents
               (id, number, seq, year_month, order_id, client_name, carrier_id, status, payload,
                issue_date, created_at, scope)
               VALUES (%s,%s,%s,%s,%s,%s,%s,'wystawiony',%s::jsonb,%s,%s,%s)""",
            (cid, number, seq, ym, order_id, data["client_name"], data["carrier_id"],
              json.dumps(data["payload"]), today.strftime("%d.%m.%Y"), now_iso(), scope))
        cx_execute(conn, "UPDATE cmr_documents SET loading_id=%s, przed_zaladunkiem=%s WHERE id=%s",
                   (shipment.scope_id(), bool(preliminary), cid))
    logger.info("cmr.generated", extra={"cmr_id": cid, "number": number, "scope": scope})
    return {"id": cid, "number": number, "status": "wystawiony", "scope": scope,
            "payload": data["payload"]}


@atomic_operation
def update_cmr(cmr_id: str, form: Dict[str, Any]) -> Dict[str, Any]:
    row = query_one("SELECT * FROM cmr_documents WHERE id=%s FOR UPDATE", (cmr_id,))
    if not row:
        raise HTTPException(404, "CMR nie znaleziony")
    payload = row.get("payload") or {}
    # Odśwież kontrahenta z żywej kartoteki przy KAŻDYM zapisie — payload to
    # snapshot z chwili utworzenia i zmiana danych klienta nie wchodziła na
    # dokument (prod 2026-07-16, BULLI). Formularz edycji CMR nie pozwala
    # ręcznie zmieniać consignee/delivery, więc nadpisanie nic nie gubi.
    if row.get("order_id"):
        order = query_one("SELECT * FROM client_orders WHERE id=%s", (row.get("order_id"),))
        if order:
            snap = _client_snapshot(order)
            payload["consignee"] = snap["consignee"]
            payload["delivery"] = snap["delivery"]
            payload["delivery_place"] = snap["delivery_place"]
    carrier_id = form.get("carrier_id") or row.get("carrier_id") or ""
    carrier = _carrier_snapshot(carrier_id, form.get("plate") or payload.get("carrier", {}).get("plate", ""))
    payload["carrier"] = carrier
    if "invoice_no" in form:
        att = payload.get("attachments") or {}
        att["invoice_no"] = form["invoice_no"]
        payload["attachments"] = att
    if "instructions" in form:
        payload["instructions"] = form["instructions"]
    if "goods_manual" in form:
        plan_goods = [g for g in (payload.get("goods") or []) if g.get("auto")]
        manual = [{"name": g.get("name", ""), "qty": int(g.get("qty") or 0),
                   "kg": round(float(g.get("kg") or 0), 3)}
                  for g in form["goods_manual"] if (g.get("name") or "").strip()]
        if row.get("order_id"):
            previous = [{"name": g.get("name", ""), "qty": int(g.get("qty") or 0),
                         "kg": round(float(g.get("kg") or 0), 3)}
                        for g in payload.get("goods") or [] if not g.get("auto")]
            if manual != previous:
                raise HTTPException(409, "CMR wydania ma zapisane ilości — nie można dopisywać ani usuwać towaru w edycji dokumentu.")
            # Preserve even legacy totals exactly; a transport-field correction
            # is not authorization to silently repair an old inconsistent CMR.
        else:
            payload["goods"] = plan_goods + manual
            payload["gross_kg"] = round(sum(float(g.get("kg") or 0) for g in payload["goods"]), 3)
    with transaction() as conn:
        cx_execute(conn,
            "UPDATE cmr_documents SET carrier_id=%s, payload=%s::jsonb WHERE id=%s",
            (carrier_id or None, json.dumps(payload), cmr_id))
    return {"id": cmr_id, "status": "ok"}


def get_cmr(cmr_id: str) -> Dict[str, Any]:
    row = query_one("SELECT * FROM cmr_documents WHERE id=%s", (cmr_id,))
    if not row:
        raise HTTPException(404, "CMR nie znaleziony")
    return row


def list_cmr() -> List[Dict[str, Any]]:
    return query_all(
        "SELECT c.id, c.number, c.client_name, c.carrier_id, c.status, c.issue_date, c.created_at, "
        "c.order_id, o.order_no, c.scope, c.loading_id, ca.name AS carrier_name "
        "FROM cmr_documents c "
        "LEFT JOIN client_orders o ON o.id = c.order_id "
        "LEFT JOIN carriers ca ON ca.id = c.carrier_id "
        "ORDER BY c.created_at DESC, c.seq DESC")


# ── Układ druku CMR (pozycje pól ustawiane w konfiguratorze) ──
def get_cmr_layout() -> Dict[str, Any]:
    row = query_one("SELECT positions FROM cmr_layout WHERE id='default'")
    return (row or {}).get("positions") or {}


def save_cmr_layout(positions: Dict[str, Any]) -> Dict[str, Any]:
    with transaction() as conn:
        cx_execute(conn,
            """INSERT INTO cmr_layout (id, positions, updated_at)
               VALUES ('default', %s::jsonb, now())
               ON CONFLICT (id) DO UPDATE SET positions=EXCLUDED.positions, updated_at=now()""",
            (json.dumps(positions),))
    return positions


def pytanie_o_cmr(client_id: Optional[str]) -> Optional[str]:
    """Czy zapytać biuro o CMR i jaką odpowiedź podpowiedzieć (właściciel 30.12.2026:
    polskim klientom prawie nigdy nie wystawiamy, a list niepotrzebnie zabiera numer).

    `nie` — polski NIP; `tak` — klient bez NIP-u z krajem PL (tak wpisuje się też
    zagranicznych, zanim ktoś uzupełni dane); None — klient zagraniczny, bez pytania.
    """
    k = query_one("SELECT nip, country FROM clients WHERE id=%s", (client_id,)) if client_id else None
    if not k:
        return None
    nip = re.sub(r"[^0-9A-Z]", "", (k.get("nip") or "").upper())
    if re.fullmatch(r"(PL)?\d{10}", nip):
        return "nie"
    return "tak" if not nip and (k.get("country") or "PL").upper() == "PL" else None
