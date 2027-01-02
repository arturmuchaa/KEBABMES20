"""Zamknięcie załadunku pojazdu (B2) — rozchód, dokumenty, weryfikacja rozjazdu.

Dwa tryby pracy biura:
* „przygotuj wcześniej": WZ z zamówienia istnieje (kierowca dostał wydruki) —
  zamknięcie załadunku NIE robi drugiego rozchodu (zrobił go WZ), tylko
  WERYFIKUJE dokument vs faktycznie załadowane sztuki: zgodne →
  loading_status='potwierdzony'; różnice → 'rozjazd' + loading_diff
  (biuro musi skorygować dokument przed fakturą).
* dokumenty przy załadunku: WZ nie istnieje → powstaje z faktycznej
  zawartości auta (twardy link sztuka→wyrób) + rozchód + 'potwierdzony'.

HDI: istniejący dostaje nr rejestracyjny pojazdu; brakujący jest
dogenerowany (best-effort — błąd HDI nie blokuje rozchodu).
"""
import json
import hashlib
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.db import (atomic_operation, cx_execute, cx_query_all, cx_query_one, execute, query_all,
                    query_one, transaction)
from app.utils.ids import cuid
from app.utils.paleta_z_towarem import sql_paleta_z_towarem
from app.utils.product_key import klucz_wyrobu
from app.logging_config import get_logger
from app.services.wspolny_karton_service import odmow_bez_kompletu_cx
from app.services import palety_kursu_service, vehicle_loading_service
from app.services.dispatch_completeness import dispatch_contents_cx
from app.services.dostawy_service import NIE_WYDZIELONO, POMINIETA, dopisz_uwage_cx, reszta_po_kursie_cx
from app.services.order_stock_service import picks_for_pallets, picks_z_dokumentu
from app.services.settings_service import get_company
from app.services.wz_service import (_insert_wz, _seller_block, build_goods_wz_lines, linie_wyrobu,
                                     naming_context)
from app.utils.stock import create_stock_movement
from app.utils.unit_codes import SHIPPED, group_units_by_goods

logger = get_logger(__name__)


def _line_key(recipe_id: Any, kg_per_unit: Any, batch_no: Any) -> Tuple[str, float, str]:
    return (str(recipe_id or ""), round(float(kg_per_unit or 0), 3), str(batch_no or "").strip())


def aggregate_loaded_units(units: List[Dict[str, Any]]) -> Dict[Tuple, Dict[str, Any]]:
    """Agregat załadowanych sztuk per (receptura, waga, partia MIĘSA) → qty.
    Klucz zgodny z liniami WZ z zamówienia (też nosi partię mięsa)."""
    agg: Dict[Tuple, Dict[str, Any]] = {}
    for u in units:
        k = _line_key(u.get("recipe_id"), u.get("weight_kg"), u.get("batch_no"))
        g = agg.setdefault(k, {"qty": 0, "kg": 0.0})
        g["qty"] += 1
        g["kg"] += float(u.get("weight_kg") or 0)
    return agg


def aggregate_picks(picks: List[Dict[str, Any]]) -> Dict[Tuple, Dict[str, Any]]:
    """Agregat z ROZPISU PALET — ten sam kształt co `aggregate_loaded_units`.

    Bez sztuk QR partię wyrobu znamy z dobranego wiersza magazynu
    (`finished_goods.batch_no`, np. „080926 500"), a nie ze sztuki. Klucz musi
    zostać ten sam, bo porównuje się go z liniami WZ.
    """
    agg: Dict[Tuple, Dict[str, Any]] = {}
    for poz in picks:
        fg = poz.get("fg") or {}
        take = int(poz.get("take") or 0)
        if take <= 0:
            continue
        kg = float(fg.get("kg_per_unit") or 0)
        k = _line_key(fg.get("recipe_id"), kg, fg.get("batch_no"))
        g = agg.setdefault(k, {"qty": 0, "kg": 0.0})
        g["qty"] += take
        g["kg"] += take * kg
    return agg

def verify_wz_against_loaded(
    wz_lines: List[Dict[str, Any]], loaded: Dict[Tuple, Dict[str, Any]]
) -> Tuple[str, List[Dict[str, Any]]]:
    """Porównaj pozycje dokumentu WZ z faktycznym załadunkiem.

    Zwraca (status, diff): status 'potwierdzony' gdy wszystkie ilości
    się zgadzają, inaczej 'rozjazd'; diff = pełna lista pozycji
    {name, batch_no, doc_qty, loaded_qty, diff} (diff = loaded - doc).
    """
    doc: Dict[Tuple, Dict[str, Any]] = {}
    for ln in linie_wyrobu(wz_lines):
        k = _line_key(ln.get("recipe_id"), ln.get("kg_per_unit"), ln.get("batch_no"))
        d = doc.setdefault(k, {"qty": 0, "name": ln.get("name") or ""})
        d["qty"] += int(ln.get("qty") or 0)

    diff: List[Dict[str, Any]] = []
    ok = True
    for k in sorted(set(doc) | set(loaded)):
        doc_qty = int(doc.get(k, {}).get("qty") or 0)
        loaded_qty = int(loaded.get(k, {}).get("qty") or 0)
        name = doc.get(k, {}).get("name") or f"receptura {k[0]} {k[1]}kg".strip()
        delta = loaded_qty - doc_qty
        if delta != 0:
            ok = False
        diff.append({"name": name, "batch_no": k[2] or None,
                     "doc_qty": doc_qty, "loaded_qty": loaded_qty, "diff": delta})
    return ("potwierdzony" if ok else "rozjazd"), diff


def _loaded_pallets(conn, vehicle_id: str, order_id: str) -> List[Dict[str, Any]]:
    pallets = cx_query_all(
        conn,
        """SELECT id, pallet_no, 'order' AS kind FROM order_pallets
           WHERE order_id=%s AND status='loaded' AND loaded_vehicle_id=%s
           ORDER BY pallet_no FOR UPDATE""",
        (order_id, vehicle_id))
    cartons = cx_query_all(conn,
        """SELECT id, 0 AS pallet_no, 'stock' AS kind FROM stock_cartons
           WHERE linked_order_id=%s AND loaded_vehicle_id=%s AND shipped_at IS NULL
           ORDER BY id FOR UPDATE""", (order_id, vehicle_id))
    return pallets + cartons


def _units_on_pallets(conn, pallet_ids: List[str]) -> List[Dict[str, Any]]:
    if not pallet_ids:
        return []
    return cx_query_all(
        conn,
        """SELECT fu.id, fu.recipe_id, fu.weight_kg, fu.batch_no, fu.status,
                  COALESCE(fu.pallet_id,fu.carton_id) AS container_id,
                  fu.source_finished_goods_id, r.name AS recipe_name
           FROM finished_units fu
           LEFT JOIN recipes r ON r.id = fu.recipe_id
           WHERE fu.pallet_id = ANY(%s) OR fu.carton_id = ANY(%s)
           FOR UPDATE OF fu""",
        (pallet_ids, pallet_ids))


def _linie_dokumentu(doc: Dict[str, Any]) -> List[Dict[str, Any]]:
    """`lines` z `wz_documents` — psycopg2 zwykle rozpakowuje JSONB samo, ale
    niektóre ścieżki bazy oddają go jako surowy string."""
    lines = (doc or {}).get("lines") or []
    if isinstance(lines, str):
        lines = json.loads(lines or "[]")
    return lines


def _order_buyer(conn, order: Dict[str, Any]) -> Dict[str, Any]:
    client = None
    if order.get("client_id"):
        client = cx_query_one(conn, "SELECT name, address, city, nip FROM clients WHERE id=%s",
                              (order.get("client_id"),))
    if not client:
        client = cx_query_one(conn, "SELECT name, address, city, nip FROM clients WHERE name=%s",
                              (order.get("client_name"),))
    client = client or {}
    return {"name": client.get("name") or order.get("client_name") or "",
            "address": f"{client.get('address') or ''} {client.get('city') or ''}".strip(),
            "nip": client.get("nip") or ""}


def _ensure_hdi(order_id: str, plate: str, loading_id: Optional[str] = None) -> Dict[str, Any]:
    """HDI dla zamówienia: dogeneruj gdy brak, wpisz nr rejestracyjny.
    Best-effort — błąd nie blokuje zamknięcia załadunku."""
    from app.services.hdi_service import ZAKRES_USLUGA, generate_hdi
    try:
        # Zamówienie z pozycjami usługowymi jedzie z DWOMA HDI (nasz towar +
        # towar usługobiorcy) — oba powstają tu, żeby oba dostały numer auta.
        # Zamówienie samej usługi nie ma HDI własnego.
        rodzaje = query_one(
            "SELECT bool_or(usluga) AS usluga, bool_or(NOT usluga) AS sprzedaz "
            "FROM client_order_lines WHERE order_id=%s AND qty > 0", (order_id,)) or {}
        doc = None
        if rodzaje.get("sprzedaz") is not False:
            doc = generate_hdi(order_id, loading_id=loading_id)
        if rodzaje.get("usluga"):
            usluga = generate_hdi(order_id, scope=ZAKRES_USLUGA, loading_id=loading_id)
            doc = doc or usluga
        if plate:
            with transaction() as conn:
                # Stempel na WSZYSTKICH dokumentach tego zamówienia, nie tylko
                # na wariancie `calosc`. Po podziale wysyłki zamówienie ma dwa
                # HDI — oba jadą tym samym autem, więc oba muszą mieć jego
                # numer. Stemplowanie po `doc["id"]` zostawiało drugi dokument
                # z PUSTYM `reg_number` na już wydrukowanym papierze.
                cx_execute(
                    conn,
                    """UPDATE hdi_documents
                       SET header = jsonb_set(COALESCE(header,'{}'::jsonb),
                                              '{reg_number}', to_jsonb(%s::text))
                        WHERE order_id=%s AND loading_id IS NOT DISTINCT FROM
                            (SELECT loading_id FROM hdi_documents WHERE id=%s)""",
                    (plate, order_id, doc.get("id")))
        return {"hdi_number": doc.get("number"), "hdi_id": doc.get("id"), "hdi_error": None}
    except Exception as exc:  # noqa: BLE001 — dokument pomocniczy, raportujemy zamiast blokować
        logger.warning("loading.hdi_failed", extra={"order_id": order_id, "error": str(exc)})
        return {"hdi_number": None, "hdi_id": None, "hdi_error": str(exc)}


def _etykieta_pozycji(poz: Dict[str, Any]) -> str:
    """„KEBAB UDO 100% BEYAZ AFIYET 40 kg" — jak na kartce palety.

    `:g` zamiast surowego float: magazynier ma zobaczyć „40 kg", nie „40.0 kg".
    Wiersze bez rodzaju i receptury (starsze dane) oddają samą gramaturę —
    lepiej mniej informacji niż wywrócony załadunek na formatowaniu nazwy.
    """
    kg = float(poz.get("kg_per_unit") or 0)
    czlony = [str(poz.get(x) or "").strip() for x in ("rodzaj", "receptura")]
    return " ".join([c for c in czlony if c] + [f"{kg:g} kg"])


def _braki_pokrycia(rozpis: List[Dict[str, Any]],
                    picks: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Czego i ile brakuje — per POZYCJA, nie w sumie.

    Incydent 24.09.2026: przy 506 sztukach na 17 paletach komunikat „na
    paletach 506, na stanie 505" nie pozwala ruszyć z miejsca. Brakowała
    jedna sztuka 40 kg BEYAZ AFIYET, bo 29 sztuk tej pozycji trzymał stempel
    zamówienia jadącego pięć dni później.
    """
    pokryte: Dict[Any, int] = {}
    for p in picks or []:
        fg = p.get("fg") or {}
        k = klucz_wyrobu(fg.get("recipe_id"), fg.get("kg_per_unit"),
                         fg.get("product_type_id"), fg.get("packaging_id"))
        pokryte[k] = pokryte.get(k, 0) + int(p.get("take") or 0)

    braki = []
    for poz in rozpis or []:
        k = klucz_wyrobu(poz.get("recipe_id"), poz.get("kg_per_unit"),
                         poz.get("product_type_id"), poz.get("packaging_id"))
        trzeba = int(poz.get("qty") or 0)
        mam = int(pokryte.get(k, 0))
        if mam < trzeba:
            braki.append({"etykieta": _etykieta_pozycji(poz), "brak": trzeba - mam,
                          "rozpis": trzeba, "stan": mam})
    return braki


# Ekran skanera pokazuje zdanie backendu tylko do 220 znaków
# (`scanMessages.komunikatOdmowy`); dłuższe zamienia na ogólnik — czyli
# dokładnie na to, co właściciel zgłosił jako bezużyteczne.
_LIMIT_EKRANU = 220


def _komunikat_braku(order_no: str, braki: List[Dict[str, Any]]) -> str:
    """Zdanie dla magazyniera: czego brakuje i o ile."""
    prefiks = f"{order_no}: brakuje na stanie — "
    czesci = [f"{b['etykieta']}: {b['brak']} szt (rozpis {b['rozpis']}, stan {b['stan']})"
              for b in braki]
    zmieszczone: List[str] = []
    for i, cz in enumerate(czesci):
        reszta = len(czesci) - (i + 1)
        ogon = f" (+{reszta} więcej)" if reszta else ""
        kandydat = prefiks + "; ".join(zmieszczone + [cz]) + ogon
        if len(kandydat) > _LIMIT_EKRANU:
            break
        zmieszczone.append(cz)
    pominiete = len(czesci) - len(zmieszczone)
    ogon = f" (+{pominiete} więcej)" if pominiete else ""
    return prefiks + "; ".join(zmieszczone) + ogon


def _sprawdz_pokrycie_rozpisu(conn, order, pallet_ids, picks) -> None:
    """Czy magazyn pokrywa całą zawartość zeskanowanych palet.

    Bez tej kontroli `picks_for_pallets` oddaje tyle, ile leży, i załadunek
    wystawia dokument na MNIEJ, niż fizycznie pojechało — cicho, bez błędu.

    ODMOWĄ RZĄDZI NADAL SUMA, nie rozbicie na pozycje. Rozbicie służy wyłącznie
    TREŚCI komunikatu — gdyby decydowało, różnica w kluczu wyrobu (starsze
    wiersze bez rodzaju) mogłaby odmówić poprawnemu załadunkowi. Gdy rozbicie
    nic nie znajdzie, zostaje zdanie o sumach.
    """
    rozpisano = cx_query_one(
        conn,
        "SELECT (SELECT COALESCE(SUM(qty), 0) FROM order_pallet_items WHERE pallet_id = ANY(%s))"
        "     + (SELECT COALESCE(SUM(target_qty), 0) FROM stock_carton_lines WHERE carton_id = ANY(%s)) AS n",
        (pallet_ids, pallet_ids))
    trzeba = int((rozpisano or {}).get("n") or 0)
    dobrano = sum(int(p.get("take") or 0) for p in picks)
    if dobrano < trzeba:
        # Nazwy wyrobów dociągamy DOPIERO tutaj — w ścieżce, która i tak
        # kończy się odmową. Zapytanie z JOIN-ami nie ma po co chodzić przy
        # każdym poprawnym załadunku.
        rozpis = cx_query_all(
            conn,
            """SELECT l.recipe_id, l.kg_per_unit, l.product_type_id, l.packaging_id,
                      SUM(i.qty) AS qty,
                      COALESCE(pt.name, '') AS rodzaj,
                      COALESCE(r.name, '')  AS receptura
                 FROM order_pallet_items i
                 JOIN client_order_lines l ON l.id = i.order_line_id
                 LEFT JOIN recipes r        ON r.id = l.recipe_id
                 LEFT JOIN product_types pt ON pt.id = l.product_type_id
                WHERE i.pallet_id = ANY(%s)
                GROUP BY 1, 2, 3, 4, 6, 7""",
            (pallet_ids,))
        braki = _braki_pokrycia(rozpis, picks)
        if braki:
            raise HTTPException(400, _komunikat_braku(order.get("order_no") or "", braki))
        raise HTTPException(
            400,
            f"{order.get('order_no')}: magazyn nie pokrywa zeskanowanych palet — "
            f"na paletach {trzeba} szt, na stanie {dobrano} szt. "
            "Sprawdź stan wyrobu gotowego albo rozpis palet.")

def finalize_loading(
    vehicle_id: str,
    order_ids: List[str],
    operator: str = "",
    plate: str = "",
    request_id: Optional[str] = None,
    expected_ids: Optional[List[str]] = None,
    partial_confirmation: Optional[str] = None,
) -> Dict[str, Any]:
    """Zamknij załadunek pojazdu dla wskazanych zamówień (atomowo per całość):
    sztuki z załadowanych palet → shipped; WZ: weryfikacja istniejącego
    (bez drugiego rozchodu) albo utworzenie z zawartości auta + rozchód."""
    if not vehicle_id or not order_ids:
        raise HTTPException(400, "vehicle_id i order_ids wymagane")
    vehicle = query_one("SELECT id, name, plate FROM vehicles WHERE id=%s", (vehicle_id,))
    if not vehicle:
        raise HTTPException(404, "Pojazd nie znaleziony")
    effective_plate = (plate or "").strip().upper() or (vehicle.get("plate") or "")

    results: List[Dict[str, Any]] = []
    do_palet: List[Tuple[str, Optional[str], List[str]]] = []
    with transaction() as conn:
        cx_query_one(conn, "SELECT id FROM vehicles WHERE id=%s FOR UPDATE", (vehicle_id,))
        if request_id:
            previous = cx_query_one(conn, "SELECT vehicle_id, response FROM loadings WHERE request_id=%s", (request_id,))
            if previous:
                if previous["vehicle_id"] != vehicle_id:
                    raise HTTPException(409, "Identyfikator zapisu należy do innego auta")
                recorded = {r["order_id"] for r in (previous.get("response") or {}).get("orders", [])}
                if recorded != set(order_ids):
                    raise HTTPException(409, "Identyfikator zapisu należy do innego zestawu zamówień")
                return previous["response"]
        if expected_ids is not None:
            # Tylko zamówienia TEGO kursu. Kiosk potwierdza to, co widzi na
            # liście auta; paleta obcego zamówienia wisząca jako `loaded`
            # (prod 12.11.2026: 29 palet z września na trzech autach) nie jest
            # zmianą zawartości i nie może blokować każdego kursu tym autem.
            zamowienia_kursu = sorted(set(order_ids))
            # Pusta paleta (zawartość przeniesiona w biurze) nie liczy się — ten sam
            # filtr co lista auta w kiosku (`vehicle_state`, poprawka 30.11). Bez tego
            # widmo na aucie dawało kioskowi 409 przy każdej próbie (prod 4.12.2026).
            actual = cx_query_all(conn,
                f"""SELECT id FROM order_pallets
                    WHERE loaded_vehicle_id=%s AND status='loaded' AND order_id = ANY(%s)
                      AND {sql_paleta_z_towarem('order_pallets')}
                   UNION ALL
                   SELECT id FROM stock_cartons
                    WHERE loaded_vehicle_id=%s AND shipped_at IS NULL AND linked_order_id = ANY(%s)""",
                (vehicle_id, zamowienia_kursu, vehicle_id, zamowienia_kursu))
            if set(expected_ids) != {p["id"] for p in actual}:
                raise HTTPException(409, "Zawartość auta zmieniła się. Sprawdź odświeżoną listę i potwierdź ponownie")
        odmow_bez_kompletu_cx(conn, vehicle_id, sorted(set(order_ids)))
        # Check all orders BEFORE writing any shipment. A confirmation is bound
        # to these exact contents/shortages, not a reusable 'yes' boolean.
        checks = []
        for oid in sorted(set(order_ids)):
            contents, coverage = dispatch_contents_cx(conn, oid, vehicle_id=vehicle_id, include_shipped=True)
            if coverage["extra_qty"]:
                raise HTTPException(409, "Na aucie jest nadmiar lub produkt niezgodny z zamówieniem. Wyjaśnij zawartość przed wyjazdem.")
            order_no = cx_query_one(conn, "SELECT order_no,client_name FROM client_orders WHERE id=%s", (oid,))
            checks.append({"order_id": oid, **order_no, "coverage": coverage,
                           "container_ids": sorted(p["id"] for p in _loaded_pallets(conn, vehicle_id, oid)),
                           "contents": sorted(contents, key=lambda x: json.dumps(x, sort_keys=True, default=str))})
        digest = hashlib.sha256(json.dumps({"vehicle_id": vehicle_id, "orders": checks}, sort_keys=True, default=str).encode()).hexdigest()
        partial = any(not x["coverage"]["complete"] for x in checks)
        if partial and partial_confirmation != digest:
            raise HTTPException(409, {"code": "PARTIAL_LOADING_CONFIRMATION_REQUIRED",
                "message": "Wydanie częściowe — sprawdź braki i potwierdź wyjazd tylko zeskanowanego towaru.",
                "confirmation_token": digest,
                "orders": [{k: v for k, v in x.items() if k != "contents"} for x in checks]})
        for order_id in sorted(set(order_ids)):
            order = cx_query_one(
                conn, "SELECT id, order_no, client_name, client_id FROM client_orders WHERE id=%s",
                (order_id,))
            if not order:
                raise HTTPException(404, f"Zamówienie {order_id} nie znalezione")

            _, coverage = dispatch_contents_cx(conn, order_id, vehicle_id=vehicle_id, include_shipped=True)
            pallets = _loaded_pallets(conn, vehicle_id, order_id)
            pallet_ids = [p["id"] for p in pallets]
            # Palety zwrotne liczymy po zapisie kursu — tu tylko zapamiętujemy, co jechało.
            do_palet.append((order_id, order.get("client_id"), list(pallet_ids)))
            units_all = _units_on_pallets(conn, pallet_ids)
            units = [u for u in units_all if u.get("status") != SHIPPED]  # idempotencja

            # Który dokument potwierdza ten załadunek?
            #
            # Zamówienie Z PODZIAŁEM na fakturę ma DWA dokumenty: WM na całość
            # (jedyny, który zdjął stan) i WZ klienta na część niefakturowaną.
            # Auto wiezie CAŁOŚĆ, więc porównywać zawartość można wyłącznie z WM
            # — porównanie z częściowym WZ klienta pokazywałoby niezgodność przy
            # każdym poprawnym załadunku. WZ klienta dostaje sam numer auta
            # i godzinę (jedzie z kierowcą, ma je mieć na wydruku), bez diffu.
            #
            # Bez tego rozróżnienia `ORDER BY created_at LIMIT 1` brał dokument,
            # który powstał pierwszy — czyli WM — i podpinał pod niego status,
            # a WZ klienta nie dostawał potwierdzenia nigdy
            # (re-review Task 4, fix round 3, 2026-09-10).
            #
            # Odczyt jest TUTAJ, przed ustaleniem zawartości auta: to od tego,
            # czy dokument już istnieje, zależy SKĄD tę zawartość bierzemy.
            #
            # `FOR UPDATE`, bo między tym odczytem a zapisem `loaded_at` niżej
            # mieści się CAŁE anulowanie kompletu — a ono bierze ten sam wiersz
            # pod `FOR UPDATE` i odmawia, gdy załadunek już się zapisał
            # (`anuluj_dokumenty_podzialu`). Bez blokady po TEJ stronie ochrona
            # działała tylko w jedną stronę: anulowanie wchodziło w szczelinę,
            # oddawało towar na stan i commitowało, po czym `UPDATE ... WHERE
            # id=%s` i tak stawiał `loaded_at` na ANULOWANYM dokumencie, a
            # palety szły na `shipped`. Papier mówił wtedy, że nic nie wydał,
            # magazyn — że wydał. Teraz kolejność rozstrzyga się na wierszu WM:
            # kto pierwszy go weźmie, ten kończy, drugi dostaje odmowę.
            wm = cx_query_one(
                conn,
                "SELECT id, number, lines FROM wz_documents "
                "WHERE source_type='order' AND source_id=%s AND split_scope='calosc' "
                "AND loading_id IS NULL "
                "AND NOT EXISTS (SELECT 1 FROM loading_orders lo WHERE lo.wz_id=wz_documents.id) "
                "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at LIMIT 1 "
                "FOR UPDATE",
                (order_id,))
            wz_klienta = cx_query_one(
                conn,
                "SELECT id FROM wz_documents WHERE source_type='order' AND source_id=%s "
                "AND split_scope='wz_klienta' AND COALESCE(status,'')<>'anulowany' "
                "AND loading_id IS NULL "
                "ORDER BY created_at LIMIT 1 FOR UPDATE",
                (order_id,)) if wm else None
            # Zamówienie bez podziału — zwykły WZ, jak dotąd. ANULOWANY nie
            # jest kandydatem: anulowanie zwróciło towar na stan, więc ten
            # załadunek musi wystawić dokument na nowo (inaczej podpiąłby
            # załadunek pod papier, który już nic nie wydaje).
            existing = wm or cx_query_one(
                conn,
                "SELECT id, number, lines FROM wz_documents "
                "WHERE source_type='order' AND source_id=%s "
                "AND COALESCE(doc_series,'WZ')='WZ' AND split_scope IS NULL "
                "AND loading_id IS NULL "
                "AND NOT EXISTS (SELECT 1 FROM loading_orders lo WHERE lo.wz_id=wz_documents.id) "
                "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at LIMIT 1 "
                "FOR UPDATE",
                (order_id,))

            # Zakład NIE skanuje pojedynczych sztuk (biuro, 2026-09-09: „nie mamy
            # możliwości — system musi wierzyć, że zeskanowany karton jest
            # spakowany zgodnie z zamówieniem"). Gdy na paletach nie ma sztuk QR,
            # zawartością auta jest ROZPIS PALET, a skan kartki jest jego
            # potwierdzeniem. Sztuki QR mają pierwszeństwo — gdy są, rozpis
            # milczy, inaczej ten sam towar zszedłby ze stanu dwa razy.
            #
            # Z JAKICH PARTII jedzie ten towar, wie ten, kto go wydał:
            #
            # * jest WM (podział wysyłki) — wydał go WM i tylko on. Rozpis palet
            #   rozkładamy na JEGO linie (`picks_z_dokumentu`). Wyprowadzanie
            #   tego drugi raz z bieżącego stanu pytało magazyn o towar, który
            #   ten dokument już z niego zdjął: przy wierszach opróżnionych co do
            #   sztuki (tak wygląda ten magazyn) trafiało w resztki z INNYCH
            #   partii (fałszywy rozjazd), w nic („brak załadowanych sztuk",
            #   WM bez `loaded_at`) albo w za mało (400 blokujące CAŁE auto)
            #   — review końcowy, blokujące 1, 2026-09-11;
            # * nie ma dokumentu — nikt jeszcze nic nie wydał, więc partie
            #   dobiera magazyn tą samą regułą co „Wystaw WZ" z zamówienia:
            #   stempel tego zamówienia, potem NAJSTARSZE.
            # Decyzja QR/rozpis jest per karton, nie per całe zamówienie:
            # karton magazynowy z QR może jechać razem z paletą bez sztuk QR.
            with_units = {u["container_id"] for u in units_all}
            # Karton magazynowy bez sztuk (tryb bez skanera) jedzie jak paleta bez
            # sztuk QR: zawartość z jego pozycji, partie z magazynu.
            # Pusta paleta (widmo po „Przenieś sztuki" sprzed 18.12) nic nie wiezie —
            # nie wchodzi do rozpisu, inaczej psuje pokrycie reszty auta.
            puste = {r["id"] for r in cx_query_all(conn,
                f"SELECT p.id FROM order_pallets p WHERE p.id = ANY(%s) AND NOT {sql_paleta_z_towarem('p')}",
                ([p["id"] for p in pallets if p["kind"] == "order"] or [""],))}
            without_units = [p["id"] for p in pallets if p["id"] not in with_units and p["id"] not in puste]
            if not without_units:
                z_rozpisu = []
            elif wm:
                document_lines = linie_wyrobu(_linie_dokumentu(wm))
                # Odejmij sztuki QR od dokumentu zanim przypiszesz jego partie
                # do pozostałych palet, aby ta sama porcja nie pokryła obu.
                remaining_qr = aggregate_loaded_units(units_all)
                document_lines = [dict(l) for l in document_lines]
                for line in document_lines:
                    key = _line_key(line.get('recipe_id'), line.get('kg_per_unit'), line.get('batch_no'))
                    qr = remaining_qr.get(key)
                    if qr:
                        take = min(int(line.get('qty') or 0), qr['qty'])
                        line['qty'] = int(line.get('qty') or 0) - take
                        qr['qty'] -= take
                z_rozpisu = picks_z_dokumentu(without_units, document_lines)
            else:
                z_rozpisu = picks_for_pallets(order_id, without_units)
                # Magazyn musi pokryć CAŁY rozpis zeskanowanych palet.
                # `picks_for_pallets` dobiera tylko to, co leży, więc przy
                # niedoborze dokument wyszedłby po cichu zaniżony — magazynier
                # zeskanował 16 palet, a WZ pokazałby mniej i nikt by tego nie
                # zauważył. Lepiej zatrzymać i wyjaśnić.
                #
                # Przy WM ta kontrola nie ma czego pilnować: `picks_z_dokumentu`
                # oddaje CAŁY rozpis (nadwyżkę ponad dokument jako porcję bez
                # partii), a niezgodność wychodzi rozjazdem — czyli sygnałem,
                # który opisuje ją celniej i nie zatrzymuje reszty pojazdu.
                if z_rozpisu:
                    _sprawdz_pokrycie_rozpisu(conn, order, without_units, z_rozpisu)
                elif units_all:
                    raise HTTPException(409, "Brak pokrycia części załadunku bez skanów sztuk — sprawdź stan w biurze")

            if not units_all and not z_rozpisu:
                results.append({"order_id": order_id, "order_no": order.get("order_no"),
                                "client_name": order.get("client_name"),
                                "pallets": len(pallets), "skipped": "brak załadowanych sztuk"})
                continue

            loaded_agg = aggregate_loaded_units(units_all)
            for key, value in aggregate_picks(z_rozpisu).items():
                target = loaded_agg.setdefault(key, {"qty": 0, "kg": 0.0})
                target["qty"] += value["qty"]
                target["kg"] += value["kg"]

            pozycje_kursu: List[Dict[str, Any]] = []
            if existing:
                # Tryb „przygotuj wcześniej": rozchód zrobił WZ przy wystawieniu —
                # tu tylko weryfikacja dokumentu z faktycznym załadunkiem.
                status, diff = verify_wz_against_loaded(
                    _linie_dokumentu(existing), loaded_agg)
                cx_execute(
                    conn,
                    """UPDATE wz_documents
                       SET loading_status=%s, loading_diff=%s::jsonb,
                           loaded_at=now(), vehicle_plate=%s
                       WHERE id=%s""",
                    (status, json.dumps(diff), effective_plate, existing["id"]))
                if wz_klienta:
                    # Papier, który jedzie z kierowcą — sam numer auta i godzina.
                    cx_execute(
                        conn,
                        "UPDATE wz_documents SET loaded_at=now(), vehicle_plate=%s "
                        "WHERE id=%s",
                        (effective_plate, wz_klienta["id"]))
                wz_number, wz_id = existing["number"], existing["id"]
                if status == "potwierdzony":
                    for line in _linie_dokumentu(existing):
                        fg = cx_query_one(conn, "SELECT * FROM finished_goods WHERE id=%s", (line.get("stock_id"),))
                        if fg:
                            pozycje_kursu.append({"stock_id": fg["id"], "szt": int(line.get("qty") or 0),
                                                 "batch_no": line.get("batch_no"), "kg_per_unit": line.get("kg_per_unit"),
                                                 "goods": fg})
            else:
                # Dokumenty przy załadunku: WZ z faktycznej zawartości + rozchód.
                if units_all:
                    groups, unlinked = group_units_by_goods(units)
                    if unlinked:
                        raise HTTPException(
                            400,
                            f"{order.get('order_no')}: {len(unlinked)} szt na paletach nie ma "
                            "powiązania z wyrobem gotowym (dzień produkcji niezamknięty?). "
                            "Zatwierdź produkcję w biurze i spróbuj ponownie.")
                else:
                    groups = {}
                for picked in z_rozpisu:
                    if picked.get("fg") and int(picked.get("take") or 0) > 0:
                        group = groups.setdefault(picked["fg"]["id"], {"count": 0})
                        group["count"] += int(picked["take"])
                goods_with_counts = []
                for gid in sorted(groups):
                    fg = cx_query_one(
                        conn,
                        # `product_type_id`/`packaging_name` — patrz ten sam
                        # SELECT w `split_documents_service`: karmią nazwę
                        # pozycji (rodzaj z kartoteki odbiorcy + dopisek
                        # tulei) w `build_goods_wz_lines`.
                        """SELECT id, batch_no, recipe_id, recipe_name, product_type_id,
                                  product_type_name, packaging_name, qty_available,
                                  kg_per_unit, packaging_id, produced_date, seasoned_batch_nos
                           FROM finished_goods WHERE id=%s FOR UPDATE""",
                        (gid,))
                    if not fg:
                        raise HTTPException(400, f"Wyrób gotowy {gid} nie istnieje")
                    need = int(groups[gid]["count"])
                    avail = int(fg.get("qty_available") or 0)
                    if avail < need:
                        raise HTTPException(
                            400,
                            f"{order.get('order_no')}: za mało na stanie (partia "
                            f"{fg.get('batch_no')}): jest {avail} szt, załadowano {need}")
                    goods_with_counts.append({"goods": fg, "count": need})

                # ── Papiery wystawia BIURO, nie skan ────────────────────
                #
                # Właściciel (12.09.2026): „magazynier potwierdza załadunek,
                # a biuro dostaje informację i drukuje dokument — magazynier
                # nie ma drukarki ani uprawnień". Do tej pory skan sam
                # wystawiał zwykły WZ i od razu zdejmował stan, przez co biuro
                # nie miało już czego dzielić na fakturę i WZ: `wystaw_komplet`
                # odmawia, gdy na zamówieniu leży gotowy dokument.
                #
                # Skan zapisuje więc TYLKO to, co wyjechało; stan schodzi
                # dopiero przy wystawieniu kompletu przez biuro (decyzja
                # właściciela — świadomie przyjęte okno, w którym magazyn
                # pokazuje towar, którego fizycznie nie ma; karta na pulpicie
                # jest po to, żeby było krótkie i widoczne).
                #
                # Kontrola pokrycia ZOSTAJE mimo braku rozchodu: jeśli auto
                # wywiozło więcej, niż leży na stanie, biuro ma się o tym
                # dowiedzieć teraz, a nie przy wystawianiu.
                wz_id, wz_number = None, None
                status, diff = "do_wystawienia", []
                pozycje_kursu = [
                    {"stock_id": g["goods"]["id"],
                      "batch_no": g["goods"].get("batch_no"),
                      "szt": int(g["count"]),
                      "kg_per_unit": float(g["goods"].get("kg_per_unit") or 0),
                      "goods": g["goods"]}
                    for g in goods_with_counts
                ]

            if units:
                cx_execute(
                    conn,
                    "UPDATE finished_units SET status=%s WHERE id = ANY(%s)",
                    (SHIPPED, [u["id"] for u in units]))
            if pallets:
                cx_execute(
                    conn,
                    "UPDATE order_pallets SET status='shipped' WHERE id = ANY(%s)",
                    ([p["id"] for p in pallets],))
                cx_execute(conn, "UPDATE stock_cartons SET shipped_at=now() WHERE id=ANY(%s)",
                           ([p["id"] for p in pallets],))

            # Zdejmij zamówienie ze WSPÓLNEJ listy pojazdu — w TEJ SAMEJ
            # transakcji, co wydanie towaru.
            #
            # To jest domknięcie zgłoszenia z 20.09.2026: dotąd listę czyściło
            # u siebie wyłącznie urządzenie, które kliknęło „Zakończ" (usuwało
            # swój klucz w localStorage). Każdy inny skaner trzymał zamówienie
            # na ekranie w nieskończoność i pozwalał je „realizować" dalej,
            # choć dokument był już wystawiony, a towar zszedł ze stanu.
            vehicle_loading_service.release_orders(conn, vehicle_id, [order_id])

            # Część D (19.12.2026): potwierdzony niepełny kurs — reszta idzie do
            # szkicu następnej dostawy, w tej samej transakcji co wydanie towaru.
            # Gdy dokument był wystawiony wcześniej na całość (albo zapisany
            # podział WZ/faktura), automatu nie ma: drugi WZ na resztę zdjąłby
            # ten sam towar drugi raz (właściciel: „a”).
            reszta, reszta_pominieta = None, None
            if partial and not coverage["complete"]:
                podzial = cx_query_one(conn, "SELECT 1 AS x FROM client_order_lines "
                                             "WHERE order_id=%s AND qty_invoice IS NOT NULL LIMIT 1", (order_id,))
                if existing or podzial:
                    reszta_pominieta = POMINIETA
                    dopisz_uwage_cx(conn, order_id, POMINIETA)
                else:
                    # Reszta nigdy nie zatrzymuje auta: odmowa wewnątrz wraca do
                    # punktu zapisu, kurs commituje, biuro dostaje polecenie.
                    wydane: Dict[str, int] = {}
                    for poz in pozycje_kursu:
                        wydane[poz["stock_id"]] = wydane.get(poz["stock_id"], 0) + int(poz["szt"] or 0)
                    cx_execute(conn, "SAVEPOINT reszta_dostawy")
                    try:
                        reszta = reszta_po_kursie_cx(conn, order_id, effective_plate, wydane)
                        cx_execute(conn, "RELEASE SAVEPOINT reszta_dostawy")
                    except HTTPException as exc:
                        cx_execute(conn, "ROLLBACK TO SAVEPOINT reszta_dostawy")
                        logger.warning("loading.reszta_nieudana", extra={"order_id": order_id, "detail": str(exc.detail)})
                        reszta_pominieta = NIE_WYDZIELONO
                        dopisz_uwage_cx(conn, order_id, NIE_WYDZIELONO)

            results.append({
                "reszta": reszta,
                "resztaPominieta": reszta_pominieta,
                "order_id": order_id,
                "order_no": order.get("order_no"),
                "client_name": order.get("client_name"),
                "pallets": len(pallets),
                "units": len(units_all),
                "wz_id": wz_id,
                "wz_number": wz_number,
                "wz_status": status,
                "diff": [d for d in diff if d.get("diff")],
                "pozycje": pozycje_kursu,
                "coverage": coverage,
            })

        # Towar, zwolnienie auta i kurs commitują razem.
        kurs = _zapisz_kurs(conn, vehicle_id, effective_plate, operator, results, request_id)
        # Palety zwrotne: jeden druk na klienta na kurs, saldo w księdze nośników.
        # Własne punkty zapisu — błąd palet nie cofa wydania towaru (spec 2026-12-19).
        palety = {}
        if kurs:
            wziete = {r["order_id"] for r in results if not r.get("skipped")}
            palety = palety_kursu_service.ksieguj_palety_kursu_cx(
                conn, kurs, effective_plate, operator, [z for z in do_palet if z[0] in wziete])
        for r in results:
            p = palety.get(r.get("order_id")) or {}
            r["palety"] = p.get("palety")
            r["paletyUwaga"] = p.get("paletyUwaga")
        # Rich stock identity belongs to the persisted course snapshot, not the
        # public response. Preserve the original JSON-only API contract.
        for r in results:
            for position in r.get("pozycje", []):
                position.pop("goods", None)
        response = {"ok": bool(kurs), "vehicle_id": vehicle_id, "plate": effective_plate,
                    "loading_id": kurs, "orders": results,
                    "partial_confirmation": digest if partial else None}
        if kurs:
            cx_execute(conn, "UPDATE loadings SET response=%s::jsonb WHERE id=%s", (json.dumps(response, default=str), kurs))

    # HDI poza transakcją rozchodu (best-effort, własne transakcje).
    for r in results:
        if r.get("skipped"):
            continue
        if r.get("wz_status") == "rozjazd":
            r["hdi_error"] = "Istniejący dokument nie zgadza się z załadunkiem — wymaga korekty."
            continue
        r.update(_ensure_hdi(r["order_id"], effective_plate, kurs))

    logger.info("loading.finalized", extra={
        "vehicle_id": vehicle_id, "orders": len(results),
        "rozjazd": sum(1 for r in results if r.get("wz_status") == "rozjazd")})
    return response


def _zapisz_kurs(conn, vehicle_id: str, plate: str, operator: str,
                 results: List[Dict[str, Any]], request_id: Optional[str] = None) -> Optional[str]:
    """Zapisz KURS — ślad po załadunku jako zdarzeniu, dla powiadomienia biura.

    Magazynier nie ma drukarki ani uprawnień, więc papiery drukuje biuro —
    a żeby mogło, musi się najpierw dowiedzieć, że auto zakończyło załadunek
    (biuro, 12.09.2026). Dokumenty same tego nie powiedzą: mają własne
    `loaded_at`, nic ich nie łączy w jeden kurs i nic nie pamięta, czy ktoś
    je już wydrukował.

    Zamówienia POMINIĘTE (bez palet, bez sztuk) nie wchodzą — nie ma z nich
    czego drukować. Gdy nie zostało nic, kursu nie zapisujemy: pusta karta na
    pulpicie to szum, a biuro przestaje czytać powiadomienia, które nic nie
    znaczą.
    """
    wzięte = [r for r in results if not r.get("skipped")]
    if not wzięte:
        return None
    kurs_id = cuid()
    cx_execute(conn,
        "INSERT INTO loadings (id, vehicle_id, plate, finished_by, request_id) "
        "VALUES (%s,%s,%s,%s,%s)", (kurs_id, vehicle_id, plate, operator or "", request_id))
    for r in wzięte:
        cx_execute(conn,
            "INSERT INTO loading_orders (loading_id, order_id, wz_id, wz_status, "
            " pozycje) VALUES (%s,%s,%s,%s,%s::jsonb)",
            (kurs_id, r.get("order_id"), r.get("wz_id"), r.get("wz_status"),
              json.dumps(r.get("pozycje") or [], default=str)))
    from app.services.faktury_subiekt_service import przejmij_do_kursu_cx
    order_ids = [r["order_id"] for r in wzięte if r.get("order_id")]
    przejmij_do_kursu_cx(conn, kurs_id, order_ids)
    from app.services import towary_service
    towary_service.przejmij_do_kursu_cx(conn, kurs_id, order_ids)
    return kurs_id


def zaladunki_do_wydruku() -> List[Dict[str, Any]]:
    """Kursy zakończone, których papierów biuro jeszcze nie wydrukowało."""
    return query_all(
        """SELECT l.id, l.plate, l.finished_at,
                  ARRAY_REMOVE(ARRAY_AGG(DISTINCT o.client_name), NULL) AS klienci,
                  COUNT(DISTINCT lo.wz_id) FILTER (WHERE lo.wz_id IS NOT NULL)::int
                      AS dokumentow,
                  BOOL_OR(lo.wz_status = 'rozjazd') AS rozjazd,
                  BOOL_OR(lo.wz_status = 'do_wystawienia') AS do_wystawienia
             FROM loadings l
             JOIN loading_orders lo ON lo.loading_id = l.id
             LEFT JOIN client_orders o ON o.id = lo.order_id
            WHERE l.printed_at IS NULL
            GROUP BY l.id
            ORDER BY l.finished_at DESC""")


def _kg_fv_podzialu(order_id: str) -> Optional[float]:
    r = query_one("SELECT invoice_kg_target FROM client_orders WHERE id=%s", (order_id,))
    v = (r or {}).get("invoice_kg_target")
    return float(v) if v is not None else None


#: Rozliczenia „otwarte” (biuro wprowadziło saldo otwarcia) — dopiero wtedy zestawienie
#: należności może iść do klienta w papierach. Klient wyłączony z rozrachunków nigdy go nie
#: dostaje; zaległe dokumenty sprzed startu też „otwierają” rozliczenia. Alias zamówienia: `o`.
POLA_KLIENTA = (
    "(EXISTS (SELECT 1 FROM clients rc WHERE rc.id = o.client_id AND NOT rc.rozl_wylaczony) "
    " AND (EXISTS (SELECT 1 FROM rozl_otwarcia ro WHERE ro.client_id = o.client_id) "
    "      OR EXISTS (SELECT 1 FROM rozl_dokumenty rd WHERE rd.client_id = o.client_id "
    "                 AND rd.zrodlo='otwarcie' AND rd.usuniety_at IS NULL))) AS rozliczenia_otwarte, "
    "COALESCE((SELECT rc.rozl_saldo_na_wz FROM clients rc WHERE rc.id = o.client_id), true) AS saldo_na_wz, "
    "COALESCE((SELECT CASE WHEN rc.rozl_saldo_na_wz THEN rc.rozl_saldo_zakres ELSE 'brak' END "
    "          FROM clients rc WHERE rc.id = o.client_id), 'wszystko') AS saldo_zakres")


def wstepne_dane_cmr(order_id: str) -> Dict[str, Any]:
    """Przewoźnik i numer faktury wpisane przed załadunkiem — kurs je podpowiada, zamiast pytać drugi raz."""
    r = query_one("SELECT carrier_id, payload FROM cmr_documents WHERE order_id=%s AND przed_zaladunkiem "
                  "AND loading_id IS NULL ORDER BY COALESCE(scope,'calosc')<>'calosc', created_at LIMIT 1", (order_id,))
    p = (r or {}).get("payload") or {}
    # Zapis okna sprzed załadunku: jedyny ślad, gdy komplet poszedł bez CMR.
    okno = (query_one("SELECT papiery_przed FROM client_orders WHERE id=%s", (order_id,)) or {}).get("papiery_przed") or {}
    transport = {"carrier_id": r["carrier_id"] or "", "plate": (p.get("carrier") or {}).get("plate") or "",
                 "instructions": p.get("instructions") or ""} if r else None
    if okno.get("plate") and not (transport or {}).get("plate"):
        transport = {**(transport or {"carrier_id": okno.get("carrier_id") or "", "instructions": okno.get("instructions") or ""}),
                     "plate": okno["plate"]}
    return {"transport": transport,
            "faktura_nr": (p.get("attachments") or {}).get("invoice_no") or okno.get("faktura_nr") or ""}


def pytania_papierow(order_id: str, client_id: Optional[str]) -> Dict[str, Any]:
    """Podpowiedzi okna wystawiania: czy pytać o CMR i czy HDI do faktury ma już numer sprzed załadunku."""
    from app.services.cmr_service import pytanie_o_cmr
    ma_cmr = query_one("SELECT 1 AS x FROM cmr_documents WHERE order_id=%s AND przed_zaladunkiem AND loading_id IS NULL LIMIT 1", (order_id,))
    hdi = query_one("SELECT 1 AS x FROM hdi_documents WHERE order_id=%s AND scope='fv' AND loading_id IS NULL "
                    "AND header->>'preliminary'='true' AND COALESCE(status,'')<>'anulowany' LIMIT 1", (order_id,))
    return {"cmr_pytanie": None if ma_cmr else pytanie_o_cmr(client_id), "hdi_fv": bool(hdi)}


def _numer_na_papierach(loading_id: str) -> None:
    """Numer auta kursu na WM/WZ i na WSZYSTKICH HDI, także do faktury — to powstaje
    po załadunku i do 30.12.2026 zostawało bez numeru."""
    plate = (query_one("SELECT plate FROM loadings WHERE id=%s", (loading_id,)) or {}).get("plate") or ""
    if not plate:
        return
    execute("UPDATE wz_documents SET vehicle_plate=%s WHERE loading_id=%s AND vehicle_plate IS DISTINCT FROM %s",
            (plate, loading_id, plate))
    execute("UPDATE hdi_documents SET header=jsonb_set(COALESCE(header,'{}'::jsonb),'{reg_number}',to_jsonb(%s::text)) "
            "WHERE loading_id=%s AND header->>'reg_number' IS DISTINCT FROM %s", (plate, loading_id, plate))


@atomic_operation
def ustaw_numer_auta(loading_id: str, plate: str) -> Dict[str, Any]:
    """Biuro wpisuje albo poprawia numer auta po załadunku: kurs, WM/WZ, HDI i CMR z przewoźnikiem."""
    plate = (plate or "").strip().upper()
    if not plate:
        raise HTTPException(400, "Wpisz numer rejestracyjny")
    if not query_one("SELECT id FROM loadings WHERE id=%s FOR UPDATE", (loading_id,)):
        raise HTTPException(404, "Kurs nie znaleziony")
    execute("UPDATE loadings SET plate=%s WHERE id=%s", (plate, loading_id))
    _numer_na_papierach(loading_id)
    execute("UPDATE cmr_documents SET payload=jsonb_set(payload,'{carrier,plate}',to_jsonb(%s::text)) "
            "WHERE loading_id=%s AND COALESCE(carrier_id,'')<>''", (plate, loading_id))
    logger.info("loading.numer_auta", extra={"loading_id": loading_id})
    return {"ok": True, "plate": plate}


def zaladunek(loading_id: str) -> Dict[str, Any]:
    """Kurs z papierami do wydruku — per odbiorca.

    Oddajemy WSZYSTKIE dokumenty zamówienia: WZ (także WM i WZ klienta przy
    podziale wysyłki), HDI i CMR. Biuro drukuje komplet, a nie sam WZ —
    kierowca bez CMR nie ruszy, a odbiorca bez HDI nie przyjmie towaru.
    """
    from app.services import ceny_wz_service, faktury_subiekt_service, towary_service, ujecie_kartonu_service
    kurs = query_one(
        "SELECT id, plate, finished_at, printed_at, response FROM loadings WHERE id=%s",
        (loading_id,))
    if not kurs:
        raise HTTPException(404, "Kurs nie znaleziony")
    pozycje = []
    transport = None
    for r in query_all(
            "SELECT lo.order_id, lo.wz_id, lo.wz_status, lo.pozycje, lo.document_snapshot, o.order_no, o.client_name, o.client_id, "
            f"{POLA_KLIENTA} "
            "FROM loading_orders lo LEFT JOIN client_orders o ON o.id = lo.order_id "
            "WHERE lo.loading_id=%s ORDER BY o.client_name", (loading_id,)):
        oid = r["order_id"]
        # Co FAKTYCZNIE wyjechało — z tego biuro widzi, ile jest „całością",
        # gdy wybiera „wszystko na fakturę", i z czym rozliczyć papier.
        zapisane = r.get("pozycje") or []
        if isinstance(zapisane, str):
            zapisane = json.loads(zapisane)
        kg_kursu = round(sum(
            int(x.get("szt") or 0) * float(x.get("kg_per_unit") or 0) for x in zapisane), 3)
        legacy_scope = bool(r.get("wz_id") and query_one(
            "SELECT id FROM wz_documents WHERE id=%s AND loading_id IS NULL", (r["wz_id"],)))
        if legacy_scope:
            # NULL does not mean 'every course'. With multiple unscoped legacy
            # courses only their explicitly linked WM can be identified safely.
            legacy_scope = not bool(query_one("""SELECT lo.loading_id FROM loading_orders lo
                LEFT JOIN wz_documents w ON w.id=lo.wz_id
                WHERE lo.order_id=%s AND lo.loading_id<>%s
                  AND lo.wz_id IS NOT NULL AND w.loading_id IS NULL LIMIT 1""", (oid, loading_id)))
        wstepne = wstepne_dane_cmr(oid) if r.get("wz_status") == "do_wystawienia" else {}
        transport = transport or wstepne.get("transport")
        pozycje.append({
            "faktura_nr": wstepne.get("faktura_nr") or "",
            **(pytania_papierow(oid, r.get("client_id")) if wstepne else {}),
            "order_id": oid,
            "order_no": r.get("order_no"),
            "client_name": r.get("client_name"),
            "client_id": r.get("client_id"),
            "rozliczenia_otwarte": bool(r.get("rozliczenia_otwarte")),
            "saldo_na_wz": bool(r.get("saldo_na_wz", True)),
            "saldo_zakres": r.get("saldo_zakres") or "wszystko",
            "wz_status": r.get("wz_status"),
            "zaladowano": zapisane,
            "kg_zaladowane": kg_kursu,
            # Zapisany w biurze podział (kg na fakturę) — Papiery kursu go podpowiadają,
            # także po papierach wystawionych przed załadunkiem (21.12.2026).
            "kg_fv_podzial": _kg_fv_podzialu(oid),
            "linie": faktury_subiekt_service.widok_linii(r, oid) if r.get("wz_status") == "do_wystawienia" else [],
            # Inne towary tego auta; przed decyzją biura zakładamy fakturę, ostatecznie liczy je WZ i faktura.
            "cennik": ceny_wz_service.do_papierow(r.get("client_id")) if r.get("wz_status") == "do_wystawienia" else None,
            "towary": towary_service.do_papierow(oid, loading_id, r.get("client_id")),
            # Ile z tego to towar usługobiorcy (pozycje usługowe) — biuro dzieli
            # na fakturę/WZ tylko resztę, usługa idzie na WM i HDI „usługa".
            # Kartony z ujętymi sztukami: dołożone albo zmniejszone przy załadunku (22.12.2026).
            "ujecia": ujecie_kartonu_service.dla_papierow(oid),
            "kg_usluga": _kg_uslugi_w_kursie(oid, zapisane, r.get("document_snapshot")),
            "coverage": next((x.get("coverage") for x in (kurs.get("response") or {}).get("orders", []) if x.get("order_id") == oid), None),
            "invoice_data": _invoice_data(r.get("document_snapshot")),
            "wz": query_all(
                "SELECT id, number, doc_series, split_scope, valued FROM wz_documents "
                "WHERE source_type='order' AND source_id=%s "
                "AND COALESCE(status,'')<>'anulowany' AND (loading_id=%s OR id=%s OR (loading_id IS NULL AND %s)) ORDER BY created_at", (oid, loading_id, r.get("wz_id"), legacy_scope)),
            "hdi": query_all(
                "SELECT id, number, scope FROM hdi_documents WHERE order_id=%s "
                "AND COALESCE(status,'')<>'anulowany' AND (loading_id=%s OR (loading_id IS NULL AND %s)) ORDER BY created_at", (oid, loading_id, legacy_scope)),
            "cmr": query_all(
                "SELECT id, number, scope FROM cmr_documents WHERE order_id=%s "
                "AND (loading_id=%s OR (loading_id IS NULL AND %s)) ORDER BY created_at", (oid, loading_id, legacy_scope)),
            "palety": palety_kursu_service.druki_palet(oid, loading_id),
            # Faktura z Subiekta do druku razem z kompletem (22.12.2026).
            **faktury_subiekt_service.do_druku(loading_id, oid),
        })
    return {**kurs, "transport": transport, "pozycje": pozycje}


def _kg_uslugi_w_kursie(order_id: str, zapisane: List[Dict[str, Any]], snapshot: Any) -> float:
    """Kilogramy pozycji usługowych w tym, co wyjechało kursem.

    Po wystawieniu dokumentów liczba siedzi w zapisie wysyłki (linie z
    faktyczną ilością). Wcześniej rozkładamy zapis kursu na pozycje zamówienia
    tą samą funkcją, co dokumenty (`_allocate`) — inaczej okno decyzji
    pokazywałoby inną usługę niż potem papiery.
    """
    from app.services.shipment_documents import _allocate
    if isinstance(snapshot, str):
        snapshot = json.loads(snapshot or "null")
    if snapshot and snapshot.get("lines") is not None:
        lines = snapshot["lines"]
    else:
        linie = query_all("SELECT * FROM client_order_lines WHERE order_id=%s", (order_id,))
        if not any(l.get("usluga") for l in linie):
            return 0.0
        portions = [{"fg": {**(p.get("goods") or {}), "kg_per_unit": p.get("kg_per_unit")},
                     "take": int(p.get("szt") or 0)}
                    for p in zapisane or [] if p.get("goods") and int(p.get("szt") or 0) > 0]
        try:
            lines = _allocate(linie, portions)
        except HTTPException:
            return 0.0
    return round(sum(int(l.get("qty") or 0) * float(l.get("kg_per_unit") or 0)
                     for l in lines if l.get("usluga")), 3)


def _invoice_data(snapshot):
    from app.services.shipment_documents import invoice_data
    return invoice_data(json.loads(snapshot) if isinstance(snapshot, str) else snapshot)


def _agregat_z_zapisu_kursu(loading_id: str, order_id: str) -> Dict[Tuple, Dict[str, Any]]:
    """Recorded contents; current stock identity is a legacy-only fallback."""
    row = query_one(
        "SELECT pozycje FROM loading_orders WHERE loading_id=%s AND order_id=%s",
        (loading_id, order_id))
    pozycje = (row or {}).get("pozycje") or []
    if isinstance(pozycje, str):
        pozycje = json.loads(pozycje or "[]")
    if not pozycje:
        return {}

    ids = [p.get("stock_id") for p in pozycje if p.get("stock_id")]
    receptury: Dict[str, Any] = {}
    if ids:
        for g in query_all(
                "SELECT id, recipe_id FROM finished_goods WHERE id = ANY(%s)", (ids,)):
            receptury[g["id"]] = g.get("recipe_id")

    agg: Dict[Tuple, Dict[str, Any]] = {}
    for poz in pozycje:
        szt = int(poz.get("szt") or 0)
        if szt <= 0:
            continue
        kg = float(poz.get("kg_per_unit") or 0)
        recipe = (poz.get("goods") or {}).get("recipe_id") or receptury.get(poz.get("stock_id"))
        k = _line_key(recipe, kg, poz.get("batch_no"))
        g = agg.setdefault(k, {"qty": 0, "kg": 0.0})
        g["qty"] += szt
        g["kg"] += szt * kg
    return agg


def _potwierdz_zaladunek_na_dokumencie(loading_id: str, order_id: str,
                                       wm_id: Optional[str]) -> None:
    """Postaw na WM znacznik zgodności papieru z tym, co wyjechało.

    REGRESJA, którą to naprawia (zgłoszenie właściciela 21.09.2026 — „kiedyś
    była informacja przy WZ, czy potwierdzony, a teraz zniknęła"):
    `loading_status` stemplowała WYŁĄCZNIE gałąź `if existing:` w
    `finalize_loading`, czyli tryb „dokument przygotowany wcześniej". Po
    odwróceniu kolejności (12.09.2026: skan zapisuje kurs, papiery wystawia
    biuro) produkcyjna ścieżka tej gałęzi nie dotyka — w chwili skanu nie ma
    jeszcze czego stemplować, a gdy dokument w końcu powstaje, nikt do tego
    nie wracał. Kolumna zostawała NULL na zawsze i znacznik zniknął z listy,
    mimo że kod go wyświetlający cały czas żył.

    Stemplujemy TĄ SAMĄ funkcją (`verify_wz_against_loaded`), której używa
    stara gałąź — dwie reguły „co znaczy potwierdzony" rozjechałyby się przy
    pierwszej poprawce.

    Cicho odpuszczamy, gdy kurs nic nie zapisał: dokument wystawiony poza
    kursem nie ma się z czym porównać i NULL jest wtedy uczciwą odpowiedzią.
    """
    if not wm_id:
        return
    agg = _agregat_z_zapisu_kursu(loading_id, order_id)
    if not agg:
        return
    doc = query_one("SELECT lines FROM wz_documents WHERE id=%s", (wm_id,))
    if not doc:
        return
    status, diff = verify_wz_against_loaded(_linie_dokumentu(doc), agg)
    plate = (query_one("SELECT plate FROM loadings WHERE id=%s",
                       (loading_id,)) or {}).get("plate") or ""
    execute(
        """UPDATE wz_documents
           SET loading_status=%s, loading_diff=%s::jsonb,
               loaded_at=COALESCE(loaded_at,(SELECT finished_at FROM loadings WHERE id=%s)),
                vehicle_plate=%s
            WHERE id=%s""",
        (status, json.dumps(diff), loading_id, plate, wm_id))
    if status != "potwierdzony":
        logger.warning("loading.documents.rozjazd", extra={
            "loading_id": loading_id, "order_id": order_id, "wm_id": wm_id})


def wystaw_z_kursu(loading_id: str, decyzje: List[Dict[str, Any]],
                   forma_cmr: Dict[str, Any],
                   hdi_fv: bool = False, operator: str = "") -> Dict[str, Any]:
    """Kontrola VAT UE odbiorców (27.11.2026), potem komplet dokumentów.

    Sprawdzenie VIES idzie PRZED transakcją dokumentów i na własnych
    połączeniach: nie trzyma transakcji otwartej na czas zapytań do VIES,
    a odmowa wystawienia nie cofa dowodu sprawdzenia. Tylko zapis i
    ostrzeżenie — nigdy blokada.
    """
    from app.services.vat_ue_service import dopelnij_kurs
    from app.services import ceny_wz_service, faktury_subiekt_service
    decyzje = [{**d, "ceny_wz": ceny_wz_service.sprawdz(d.get("ceny_wz"))} for d in decyzje or []]
    faktury_subiekt_service.sprawdz_decyzje(loading_id, decyzje)
    dopelnij_kurs(loading_id, operator)
    wynik = _wystaw_z_kursu_atomowo(loading_id, decyzje, forma_cmr, hdi_fv, operator)
    faktury_subiekt_service.dopisz_kwoty(loading_id)
    return wynik


@atomic_operation
def _wystaw_z_kursu_atomowo(loading_id: str, decyzje: List[Dict[str, Any]],
                            forma_cmr: Dict[str, Any],
                            hdi_fv: bool = False, operator: str = "") -> Dict[str, Any]:
    """Biuro wystawia komplet dokumentów dla kursu — decyzja PER ODBIORCA.

    Druga połowa odwróconej kolejności (właściciel, 12.09.2026): magazynier
    potwierdza załadunek i skan tylko ZAPISUJE, co wyjechało; papiery wystawia
    biuro, bo magazynier nie ma ani drukarki, ani uprawnień. Dopiero to
    zdejmuje stan magazynu.

    `decyzje`: `[{"order_id": ..., "cel_kg": ..., "invoice_no": ...}]`, gdzie
    `cel_kg` to kilogramy NA FAKTURĘ. „Całość na fakturę" (odbiorca pokroju
    NAZARA) to po prostu `cel_kg` równe całemu zamówieniu — powstaje wtedy WM
    na całość i HDI z CMR, bez WZ dla klienta.

    `invoice_no` jest PER ODBIORCA i nadpisuje numer z `forma_cmr`. Faktura
    jest wystawiana każdemu klientowi osobno, a przewoźnik i auto są wspólne
    dla kursu — dlatego numer faktury wchodzi tędy, a nie formularzem
    transportu. Do 21.09.2026 `forma_cmr` szła do wszystkich odbiorców bez
    zmian i kurs na czterech klientów dawał cztery CMR-y z jednym, tym samym
    numerem faktury (biuro, 21.09.2026). Pusty `invoice_no` zostawia numer
    z `forma_cmr`, więc kurs na jednego odbiorcę zachowuje się jak dotąd.

    Dokumenty buduje ISTNIEJĄCY potok (`zapisz_podzial` → `wystaw_komplet`),
    a nie druga, równoległa ścieżka. Dwa potoki na te same papiery rozjechałyby
    się prędzej czy później — tak jak rozjechały się nazwy pozycji na WZ i HDI.
    Zapis kursu (`loading_orders.pozycje`) służy do ROZLICZENIA papieru z tym,
    co naprawdę wyjechało; `wystaw_komplet` oddaje na to `pokrycie`.

    Idempotentne: każdy krok składowy jest idempotentny per zamówienie, więc
    powtórne kliknięcie oddaje TE SAME dokumenty i nie zdejmuje stanu drugi raz.
    """
    from app.services import faktury_subiekt_service
    from app.services.shipment_documents import shipment_context

    kurs = query_one("SELECT id FROM loadings WHERE id=%s", (loading_id,))
    if not kurs:
        raise HTTPException(404, "Kurs nie znaleziony")

    w_kursie = {r["order_id"] for r in query_all(
        "SELECT order_id FROM loading_orders WHERE loading_id=%s", (loading_id,))}

    # Numer wpisany w oknie jest numerem auta tego kursu, a nie tylko polem 16 CMR (SOFMON/MEPA 30.12.2026).
    # Powtórne wystawienie gotowego kursu nie zmienia papierów — od poprawki jest `ustaw_numer_auta`.
    czeka = query_one("SELECT 1 AS x FROM loading_orders WHERE loading_id=%s AND wz_status='do_wystawienia' LIMIT 1", (loading_id,))
    wpisany = str((forma_cmr or {}).get("plate") or "").strip().upper()
    if wpisany and czeka:
        execute("UPDATE loadings SET plate=%s WHERE id=%s AND plate<>%s", (wpisany, loading_id, wpisany))
    wyniki: List[Dict[str, Any]] = []
    faktury: List[Dict[str, Any]] = []
    for d in sorted(decyzje or [], key=lambda d: str(d.get("order_id") or "")):
        oid = str(d.get("order_id") or "")
        # Zamówienie spoza kursu odrzucamy — inaczej zapis kursu nie znaczyłby
        # nic, a biuro mogłoby wystawić papier na towar, który nie wyjechał.
        if oid not in w_kursie:
            raise HTTPException(
                400, f"Zamówienie {oid} nie jechało tym kursem — nie ma z czego wystawić")

        with shipment_context(oid, loading_id):
            wyniki.append(_wystaw_odbiorce_z_kursu(loading_id, oid, d, forma_cmr, hdi_fv, operator))
            fv = _faktura_do_rozrachunkow(oid, d, forma_cmr)
            czesci = faktury_subiekt_service.do_salda(loading_id, oid, fv["invoice_no"])
            faktury += [{**fv, **c, "czesc": i} for i, c in enumerate(czesci, 1)] if czesci else [fv]

    if czeka:
        _numer_na_papierach(loading_id)
    _dopisz_fv_do_rozrachunkow(loading_id, faktury)
    logger.info("loading.documents.issued", extra={
        "loading_id": loading_id, "orders": len(wyniki)})
    return {"ok": True, "loading_id": loading_id, "orders": wyniki}


def _wystaw_odbiorce_z_kursu(loading_id, oid, d, forma_cmr, hdi_fv, operator=""):
    from app.services import ceny_wz_service
    from app.services.order_split_service import zapisz_podzial
    from app.services.split_documents_service import wystaw_komplet
    from app.services.shipment_documents import scope_id

    # Retries reuse the frozen split of THIS shipment.
    juz_wystawiony = query_one(
        "SELECT id FROM wz_documents WHERE source_type='order' AND source_id=%s "
        "AND doc_series='WM' AND COALESCE(status,'')<>'anulowany' "
        "AND loading_id IS NOT DISTINCT FROM %s", (oid, scope_id()))
    if not juz_wystawiony:
        zapisz_podzial(oid, float(d.get("cel_kg") or 0), szt_fv=d.get("szt_fv"))
    # Never mutate the shared form: each customer has a separate invoice.
    forma = dict(forma_cmr)
    faktura = str(d.get("invoice_no") or "").strip()
    if faktura:
        forma["invoice_no"] = faktura
    komplet = wystaw_komplet(oid, forma, bool(d.get("hdi_fv", hdi_fv)), z_cmr=d.get("cmr") is not False)
    if komplet.get("wz"):
        o = query_one("SELECT client_id FROM client_orders WHERE id=%s", (oid,)) or {}
        ceny_wz_service.nadaj(komplet["wz"]["id"], o.get("client_id"), d.get("ceny_wz"), operator)
    wm = komplet.get("wm") or {}
    _potwierdz_zaladunek_na_dokumencie(loading_id, oid, wm.get("id"))
    execute(
        "UPDATE loading_orders SET wz_id=%s, wz_status='wystawiony', "
        "faktura_nr=COALESCE(NULLIF(faktura_nr,''),%s) WHERE loading_id=%s AND order_id=%s",
        (wm.get("id"), str(forma.get("invoice_no") or "").strip(), loading_id, oid))
    return {"order_id": oid, **komplet}


def _faktura_do_rozrachunkow(oid: str, d: Dict[str, Any],
                             forma_cmr: Dict[str, Any]) -> Dict[str, Any]:
    """Numer faktury odbiorcy (ten, który poszedł na CMR — własny albo z
    formularza kursu) i kg części fakturowanej (Σ qty_invoice × kg_per_unit
    z podziału tej wysyłki). Nigdy nie rzuca — rozrachunki nie mogą zatrzymać
    papierów kursu."""
    from app.services.shipment_documents import current
    numer = str(d.get("invoice_no") or "").strip() or str(
        (forma_cmr or {}).get("invoice_no") or "").strip()
    kg = 0.0
    try:
        linie = (current(oid) or {}).get("lines") or []
        kg = round(sum(int(l.get("qty_invoice") or 0) * float(l.get("kg_per_unit") or 0)
                       for l in linie), 3)
    except Exception:
        logger.exception("loading.rozliczenia.kg_faktury", extra={"order_id": oid})
    return {"order_id": oid, "invoice_no": numer, "kg": kg}


def _dopisz_fv_do_rozrachunkow(loading_id: str, faktury: List[Dict[str, Any]]) -> None:
    """D4 (12.11.2026): faktury z papierów kursu trafiają do rozrachunków bez
    kwoty. Błąd zostaje w punkcie zapisu (savepoint) i w logu — wystawienie
    papierów idzie dalej."""
    from app.services import rozliczenia_service
    try:
        with transaction():
            rozliczenia_service.zapisz_fv_z_kursu(loading_id, faktury)
    except Exception:
        logger.exception("loading.rozliczenia.fv_z_kursu_failed",
                         extra={"loading_id": loading_id})


def oznacz_wydrukowany(loading_id: str, operator: str = "") -> Dict[str, Any]:
    """Kurs wydrukowany — karta znika z pulpitu.

    Ponowny wydruk zawsze jest z listy „Dokumenty WZ": dokumenty się nie
    zmieniają, więc nic nie ginie.
    """
    row = query_one("SELECT id FROM loadings WHERE id=%s", (loading_id,))
    if not row:
        raise HTTPException(404, "Kurs nie znaleziony")
    execute(
        "UPDATE loadings SET printed_at=now(), printed_by=%s "
        "WHERE id=%s AND printed_at IS NULL", (operator or "", loading_id))
    logger.info("loading.printed", extra={"loading_id": loading_id,
                                          "operator": operator or "-"})
    return {"ok": True, "loading_id": loading_id}


def loading_document(vehicle_id: str, order_ids: List[str]) -> Dict[str, Any]:
    """Dokument wydania dla kierowcy (render po stronie mobile):
    pojazd + per zamówienie palety i pozycje (produkt, szt, kg)."""
    vehicle = query_one("SELECT id, name, plate FROM vehicles WHERE id=%s", (vehicle_id,))
    if not vehicle:
        raise HTTPException(404, "Pojazd nie znaleziony")

    orders_out: List[Dict[str, Any]] = []
    for order_id in order_ids or []:
        order = query_one(
            "SELECT id, order_no, client_name, delivery_date FROM client_orders WHERE id=%s",
            (order_id,))
        if not order:
            continue
        pallets = query_all(
            """SELECT id, pallet_no FROM order_pallets
               WHERE order_id=%s AND status IN ('loaded','shipped') AND loaded_vehicle_id=%s
               ORDER BY pallet_no""",
            (order_id, vehicle_id))
        units = query_all(
            """SELECT fu.recipe_id, fu.weight_kg, r.name AS recipe_name
               FROM finished_units fu LEFT JOIN recipes r ON r.id=fu.recipe_id
               WHERE fu.pallet_id = ANY(%s)""",
            ([p["id"] for p in pallets],)) if pallets else []
        items_agg: Dict[Tuple, Dict[str, Any]] = {}
        for u in units:
            kg = round(float(u.get("weight_kg") or 0), 3)
            k = (u.get("recipe_id") or "", kg)
            it = items_agg.setdefault(k, {
                "recipe_name": f"{u.get('recipe_name') or 'Kebab'} {int(kg) if kg.is_integer() else kg}kg",
                "qty": 0, "total_kg": 0.0})
            it["qty"] += 1
            it["total_kg"] = round(it["total_kg"] + kg, 3)
        items = sorted(items_agg.values(), key=lambda x: x["recipe_name"])
        orders_out.append({
            "order_no": order.get("order_no"),
            "client_name": order.get("client_name"),
            "delivery_date": str(order.get("delivery_date") or ""),
            "pallets": [{"pallet_no": p["pallet_no"]} for p in pallets],
            "items": items,
            "total_units": sum(i["qty"] for i in items),
            "total_kg": round(sum(i["total_kg"] for i in items), 3),
        })

    return {"vehicle": {"name": vehicle.get("name") or "", "plate": vehicle.get("plate") or ""},
            "orders": orders_out}
