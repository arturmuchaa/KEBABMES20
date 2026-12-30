"""Pallets — palety wydania dla zamówień klientów.

Numeracja jest stała: id, pallet_no (adres QR) i carton_no przeżywają edycję.
Usunięcie palety nie przesuwa pozostałych ani nie zwalnia jej numeru.
"""
import re
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.models.orders import PalletDto
from app.utils.ids import cuid, format_carton_no, next_seq
from app.utils.client_aliases import nazwy_klienta
from app.utils.pallet_packing import counted_lines, line_accepts
from app.utils.pallet_numbers import reserve_pallet_numbers_cx
from app.utils.paleta_z_towarem import sql_paleta_z_towarem
from app.utils.unit_codes import (
    PACKED, pallet_line_key, parse_unit_qr, validate_pack_to_pallet,
)

logger = get_logger(__name__)

# Token QR: PAL|<order_id>|<pallet_no>
_PAL_TOKEN_RE = re.compile(r"^PAL\|([^|]+)\|(\d+)$")
_PAL_URL_RE   = re.compile(r"/m/p/([^/]+)/(\d+)\b")
# Kartka zniekształcona przez skaner (hala 29.09.2026: „skanuję kartkę na
# paletę, a pokazuje: to nie jest sztuka kebab"). Inny układ klawiatury psuje
# „/" i „|", CapsLock odwraca wielkość liter. Po KSZTAŁCIE: jeden dowolny znak
# nie-alfanumeryczny jako separator i 20 hex id (`cuid()`), id → małe litery.
# Ta sama reguła żyje we froncie (`skanKodu.luznaKartkaPalety`).
_PAL_TOKEN_LUZNY = re.compile(r"^PAL[^0-9A-Za-z]([0-9a-fA-F]{20})[^0-9A-Za-z](\d+)$", re.I)
_PAL_URL_LUZNY = re.compile(
    r"(?:^|[^0-9A-Za-z])m[^0-9A-Za-z]p[^0-9A-Za-z]([0-9a-fA-F]{20})[^0-9A-Za-z](\d+)$", re.I)
_STERUJACE = re.compile(r"[\x00-\x1f\x7f]")
_AIM = re.compile(r"^\][A-Za-z][0-9A-Za-z]")

# Definicje transition status → status. `from` = stany dopuszczalne, `field` = kolumna timestampa.
# Skąd dokąd wolno przestawić paletę skanem kartki.
#
# Biuro (2026-09-09, dzień przed załadunkiem YALCIN/Z/4): „w skanerze paleta nie
# ma statusu created i nie mogę dać na storage, czy to nie zablokuje załadunku
# samochodu, jeżeli nie jest na mroźni?". Zablokowałoby: mroźnia wymagała stanu
# `packed`, a auto — mroźni. Status `packed` powstaje WYŁĄCZNIE przy skanowaniu
# pojedynczych sztuk, czyli na ścieżce, której zakład nie używa („nie mamy
# możliwości", 2026-09-09). Wszystkie 66 palet na produkcji stało w `created`,
# więc każdy skan kończyłby się błędem 409.
#
# Paleta ROZPISANA jedzie więc dalej bez pośrednich stanów: skan kartki jest
# potwierdzeniem, że karton jest spakowany zgodnie z zamówieniem.
# MROŹNIA JEST OPCJONALNA — towar bywa ładowany prosto z hali, zwłaszcza gdy
# kierowca wyjeżdża w nocy. `packed` zostaje na liście, żeby ścieżka ze
# skanowaniem sztuk działała, gdy zakład do niej wróci.
_TRANSITIONS = {
    "cold_storage": {"from": ("created", "packed"),
                     "field": "cold_storage_at"},
    "loaded":       {"from": ("created", "packed", "cold_storage"),
                     "field": "loaded_at"},
}


def parse_code(code: str) -> tuple[str, int]:
    """Wyciągnij (order_id, pallet_no) z tokenu lub URL-a QR."""
    s = _AIM.sub("", _STERUJACE.sub("", code or "").strip()).strip()
    if not s:
        raise HTTPException(400, "Pusty kod palety")
    m = _PAL_TOKEN_RE.match(s)
    if not m:
        m = _PAL_URL_RE.search(s)
    if m:
        return m.group(1), int(m.group(2))
    m = _PAL_TOKEN_LUZNY.match(s) or _PAL_URL_LUZNY.search(s)
    if m:
        return m.group(1).lower(), int(m.group(2))
    raise HTTPException(400, f"Nieprawidłowy kod palety: {code!r}")


def resolve_code(code: str) -> tuple[str, int]:
    """`parse_code` + stara kartka palety przeniesionej do innego zamówienia
    (`pallet_transfer_service`). Paleta w poczekalni → czytelna odmowa."""
    from app.services.pallet_transfer_service import resolve_pallet_ref
    return resolve_pallet_ref(*parse_code(code))


def list_pallets(order_id: str) -> List[Dict]:
    pallets = query_all(
        "SELECT * FROM order_pallets WHERE order_id = %s ORDER BY pallet_no",
        (order_id,),
    )
    if not pallets:
        return []
    ids = [p["id"] for p in pallets]
    items = query_all(
        """
        SELECT pi.id, pi.pallet_id, pi.order_line_id, pi.qty,
               l.qty AS line_qty, l.kg_per_unit, l.total_kg,
               l.product_type_name, l.recipe_name, l.packaging_name
        FROM order_pallet_items pi
        LEFT JOIN client_order_lines l ON l.id = pi.order_line_id
        WHERE pi.pallet_id = ANY(%s)
        """,
        (ids,),
    )
    by_pallet: Dict[str, List[Dict]] = {}
    for it in items:
        by_pallet.setdefault(it["pallet_id"], []).append(it)
    from app.services.druk_rejestr_service import ostatnie_wydruki_palet
    wydruki = ostatnie_wydruki_palet(ids)
    # Ostatnie WAŻNE ważenie z hali — historia palet przy reklamacji (właściciel 18.12.2026).
    wazenia = {w["container_id"]: w for w in query_all(
        """SELECT DISTINCT ON (container_id) container_id, gross_kg, net_kg, diff_kg, ok,
                  pallet_type_name, operator, weighed_at
           FROM cold_storage_weighings
           WHERE container_id = ANY(%s) AND invalid_at IS NULL
           ORDER BY container_id, weighed_at DESC NULLS LAST""", (ids,))}
    from app.services.ujecie_kartonu_service import nowe_kartki, otwarte
    from app.services.wspolny_karton_service import grupy
    ujecia, stare_kartki, wspolne = otwarte(ids), nowe_kartki(ids), grupy(ids)
    for p in pallets:
        p["items"] = by_pallet.get(p["id"], [])
        p["ujecia"] = ujecia.get(p["id"], [])
        p["nowa_kartka"] = p["id"] in stare_kartki
        p["wspolny"] = wspolne.get(p["id"], [])
        w = wazenia.get(p["id"])
        p["wazenie"] = {k: v for k, v in w.items() if k != "container_id"} if w else None
        w = wydruki.get(p["id"])
        p["ostatni_wydruk_at"] = w["at"] if w else None
        p["ostatni_wydruk_kto"] = w["kto"] if w else None
        p["liczba_wydrukow"] = w["n"] if w else 0
    return pallets


def save_pallets(order_id: str, pallets: List[PalletDto]) -> List[Dict]:
    """Uzgodnij zestaw po tożsamości, NIGDY po indeksie na liście.

    Incydent YALCIN 09.10.2026: replace kasował rekordy i przydzielał
    zawartości numery od 1. Po usunięciu P9 kartka P10 wskazywała inny towar.
    Starszy klient może podać sam pallet_no, ale brak id/numeru oznacza
    wyłącznie nową paletę — nie zgadujemy, którą kartkę miał na myśli.
    Cała walidacja pod blokadą: skan równoległy nie może zostać skasowany.
    """
    corrections = []
    with transaction() as conn:
        from app.services.stock_carton_link_service import check_order_reservations_cx
        if not cx_query_one(conn, "SELECT id FROM client_orders WHERE id=%s FOR UPDATE", (order_id,)):
            raise HTTPException(404, "Zamówienie nie istnieje")
        existing = cx_query_all(conn,
            "SELECT * FROM order_pallets WHERE order_id=%s ORDER BY pallet_no FOR UPDATE", (order_id,))
        by_id = {r["id"]: r for r in existing}
        by_no = {int(r["pallet_no"]): r for r in existing}
        old_items: Dict[str, List[tuple]] = {}
        for it in cx_query_all(conn,
                "SELECT pallet_id, order_line_id, qty FROM order_pallet_items WHERE pallet_id=ANY(%s)",
                (list(by_id),)):
            old_items.setdefault(it["pallet_id"], []).append((it["order_line_id"], int(it["qty"])))

        incoming = {}
        empty = {}
        seen = set()
        new = []
        for p in pallets:
            pn = int(p.pallet_no or 0)
            current = by_id.get(p.id) if p.id else by_no.get(pn)
            if (p.id or pn) and not current:
                raise HTTPException(409, "Paleta została usunięta lub przeniesiona — odśwież rozpis")
            if current:
                if pn and pn != current["pallet_no"]:
                    raise HTTPException(409, "Identyfikator i numer palety nie zgadzają się — odśwież rozpis")
                if current["id"] in seen:
                    raise HTTPException(400, "Ta sama paleta występuje w rozpisie więcej niż raz")
                seen.add(current["id"])
                # Moving all contents to another order leaves the source pallet empty.
                # Delete the empty record so it cannot inflate the loading count;
                # its number remains reserved by reserve_pallet_numbers_cx above.
                if any(int(it.qty or 0) > 0 for it in p.items):
                    incoming[current["id"]] = p
                else:
                    empty[current["id"]] = p
            else:
                new.append(p)

        # History forbids deleting the identity, not correcting its contents
        # after undo back to the hall. Never detach tracked QR units implicitly.
        scanned = {r["pallet_id"] for r in cx_query_all(conn,
            "SELECT DISTINCT pallet_id FROM pallet_scans WHERE pallet_id=ANY(%s)", (list(by_id),))}
        with_units = {r["pallet_id"] for r in cx_query_all(conn,
            "SELECT DISTINCT pallet_id FROM finished_units WHERE pallet_id=ANY(%s)", (list(by_id),))}
        # Keep empty historical identities with audit/QR links. Loading counts
        # ignore them, but removing the row would cascade-delete scan history.
        incoming.update({pid: p for pid, p in empty.items() if pid in scanned or pid in with_units})
        for r in existing:
            p = incoming.get(r["id"])
            before = sorted(old_items.get(r["id"], []))
            after = sorted((it.order_line_id, int(it.qty)) for it in p.items) if p else None
            if before == after:
                continue
            if ((r.get("status") or "created") != "created" or r.get("loaded_vehicle_id")
                    or r.get("loaded_at") or r.get("cold_storage_at")):
                raise HTTPException(409,
                    f"Paleta P{r['pallet_no']} jest w obiegu — przed korektą cofnij ją z auta i mroźni na halę. "
                    "Palety już wydanej nie można zmienić.")
            if p is None and r["id"] in scanned:
                raise HTTPException(409,
                    f"Paleta P{r['pallet_no']} ma historię skanów — nie można jej usunąć. "
                    "Po cofnięciu na halę można poprawić zawartość, zachowując numer kartki.")
            if r["id"] in with_units:
                raise HTTPException(409,
                    f"Paleta P{r['pallet_no']} ma przypisane sztuki QR — najpierw skoryguj ich pakowanie. "
                    "Zmiana rozpisu nie może usuwać powiązań ani historii sztuk.")
            if p is not None and r["id"] in scanned:
                corrections.append({"pallet_id": r["id"], "pallet_no": r["pallet_no"],
                                    "before": before, "after": after})

        line_ids = {it.order_line_id for p in pallets for it in p.items}
        if line_ids:
            valid = {r["id"] for r in cx_query_all(conn,
                "SELECT id FROM client_order_lines WHERE order_id=%s AND id=ANY(%s)",
                (order_id, list(line_ids)))}
            if line_ids - valid:
                raise HTTPException(400, f"Pozycje nie należą do zamówienia: {sorted(line_ids - valid)}")

        overflow_before = check_order_reservations_cx(conn, order_id)
        from app.services import rozpis_palet_limit
        nadmiar_palet_przed = rozpis_palet_limit.nadmiar_cx(conn, order_id)
        reserve_pallet_numbers_cx(conn, order_id)  # PRZED usunięciem, także ostatniej palety
        removed = [r["id"] for r in existing if r["id"] not in incoming]
        if removed and new:
            # Stary desktop przy edycji wysyłał pallet_no=0. Nie traktuj
            # takiego zapisu jako usunięcia wydrukowanej kartki i nowej palety.
            raise HTTPException(409,
                "Brak tożsamości edytowanej palety — odśwież lub zaktualizuj aplikację. "
                "Usuwanie i dodawanie palet wykonuj osobno.")
        zmienione = removed + [pid for pid, p in incoming.items()
                               if sorted((it.order_line_id, int(it.qty)) for it in p.items if it.qty > 0)
                               != sorted(old_items.get(pid, []))]
        if zmienione:
            # Wspólny karton ma jedną kartkę — zmiana u jednego klienta dotyczy całego pudła.
            cx_execute(conn, "UPDATE order_pallets SET wspolny_at=clock_timestamp() WHERE wspolny_id IN "
                             "(SELECT wspolny_id FROM order_pallets WHERE id=ANY(%s) AND wspolny_id IS NOT NULL)",
                       (zmienione,))
        if removed:
            cx_execute(conn, "DELETE FROM order_pallets WHERE id=ANY(%s)", (removed,))

        for pid, p in incoming.items():
            cx_execute(conn, "UPDATE order_pallets SET notes=%s WHERE id=%s", (p.notes or "", pid))
            items = sorted((it.order_line_id, int(it.qty)) for it in p.items if it.qty > 0)
            if items == sorted(old_items.get(pid, [])):
                continue
            cx_execute(conn, "DELETE FROM order_pallet_items WHERE pallet_id=%s", (pid,))
            for lid, qty in items:
                cx_execute(conn,
                    "INSERT INTO order_pallet_items (id, pallet_id, order_line_id, qty) VALUES (%s,%s,%s,%s)",
                    (cuid(), pid, lid, qty))

        for p in new:
            if not p.items:
                continue
            pallet_id = cuid()
            pallet_no = reserve_pallet_numbers_cx(conn, order_id, allocate=True)
            carton_no = next_seq("carton_seq")
            cx_execute(
                conn,
                "INSERT INTO order_pallets (id, order_id, pallet_no, notes, carton_no) "
                "VALUES (%s,%s,%s,%s,%s)",
                (pallet_id, order_id, pallet_no, p.notes or "", carton_no),
            )
            for it in p.items:
                if it.qty <= 0:
                    continue
                cx_execute(
                    conn,
                    "INSERT INTO order_pallet_items (id, pallet_id, order_line_id, qty) VALUES (%s,%s,%s,%s)",
                    (cuid(), pallet_id, it.order_line_id, it.qty),
                )
        check_order_reservations_cx(conn, order_id, overflow_before)
        # Limit „Pozostało" był tylko na ekranie biura — serwer pilnuje go zawsze.
        rozpis_palet_limit.pilnuj_cx(conn, order_id, nadmiar_palet_przed,
                                     "Nie można zapisać rozpisu palet")

    logger.info(
        "pallets.saved",
        extra={"order_id": order_id, "kept": len(incoming), "inserted": len(new),
               "removed_ids": removed, "content_corrections": corrections},
    )
    return list_pallets(order_id)


# ── Skanowanie palet (mroźnia / załadunek) ────────────────────────

def slad_skanowania(order_id: str) -> List[Dict]:
    """Etapy skanowania każdej palety zamówienia — „czy sztuka nie zginęła".

    Zgłoszenie właściciela 22.09.2026: „chciałbym prześledzić etapy skanowania,
    czy gdzieś sztuka nie zginęła".

    `pallet_scans` zapisuje KAŻDY skan od zawsze (mroźnia, załadunek,
    cofnięcie), a do tej pory NIKT tej tabeli nie czytał — w całym backendzie
    nie było ani jednego SELECT-a. Historia jest więc kompletna wstecz i nie
    trzeba żadnej migracji, żeby ją pokazać.

    PALETY BEZ SKANÓW ZOSTAJĄ NA LIŚCIE i to jest sedno tej funkcji: paleta,
    której nikt nie tknął, to dokładnie ta, której ktoś szuka. Gdyby wypadała
    z wyniku, narzędzie odpowiadałoby wyłącznie na pytania, na które i tak
    znamy odpowiedź.

    Ślad jest per PALETA, nie per sztuka — skan w hali jest skanem palety
    (sztuk przy załadunku nikt nie skanuje), więc ślad per sztuka udawałby
    dokładność, której w danych nie ma.

    Nazwa auta dociągana z `vehicles`: sam identyfikator nic biuru nie mówi.
    """
    palety = query_all(
        "SELECT id, pallet_no, status FROM order_pallets "
        "WHERE order_id=%s ORDER BY pallet_no", (order_id,))
    if not palety:
        return []

    zdarzenia = query_all(
        """SELECT ps.pallet_id, ps.action, ps.scanned_at, ps.operator,
                  v.name AS vehicle_name, v.plate AS vehicle_plate
             FROM pallet_scans ps
             LEFT JOIN vehicles v ON v.id = ps.vehicle_id
            WHERE ps.pallet_id = ANY(%s)
            ORDER BY ps.scanned_at, ps.id""",
        ([p["id"] for p in palety],))

    wg_palety: Dict[str, List[Dict]] = {}
    for z in zdarzenia:
        wg_palety.setdefault(z["pallet_id"], []).append({
            "action": z["action"],
            "scanned_at": z["scanned_at"],
            "operator": z.get("operator") or "",
            "vehicle": " ".join(
                x for x in (z.get("vehicle_name"), z.get("vehicle_plate")) if x),
        })

    ids = [p["id"] for p in palety]

    # SKŁAD palety wg rozpisu biura. To jedyne źródło, jakie dziś jest:
    # `order_pallet_items` mówi, ILE sztuk której linii zamówienia miało
    # leżeć na palecie. Sortowanie po `position` linii, a nie po wadze —
    # biuro układa rozpis w swojej kolejności i ma ją rozpoznać.
    pozycje = query_all(
        """SELECT i.pallet_id, SUM(i.qty)::int AS qty, l.kg_per_unit,
                  COALESCE(pt.name, '') AS rodzaj,
                  COALESCE(r.name, '')  AS receptura
             FROM order_pallet_items i
             JOIN client_order_lines l ON l.id = i.order_line_id
             LEFT JOIN recipes r       ON r.id = l.recipe_id
             LEFT JOIN product_types pt ON pt.id = l.product_type_id
            WHERE i.pallet_id = ANY(%s)
            GROUP BY i.pallet_id, l.kg_per_unit, pt.name, r.name
            ORDER BY i.pallet_id, MIN(COALESCE(l.position, 0)), l.kg_per_unit DESC""",
        (ids,))
    sklad_wg_palety: Dict[str, List[Dict]] = {}
    for poz in pozycje:
        sklad_wg_palety.setdefault(poz["pallet_id"], []).append({
            "qty": int(poz["qty"] or 0),
            "kg_per_unit": float(poz["kg_per_unit"] or 0),
            "rodzaj": poz["rodzaj"],
            "receptura": poz["receptura"],
        })

    # Sztuki z WŁASNYM numerem, faktycznie przypisane do palety.
    # 24.09.2026 na produkcji jest ich ZERO: `finished_units` ma 89 wierszy,
    # z tego jeden 'produced' i żadnego z `pallet_id`. Liczymy to mimo
    # wszystko i pokazujemy obok liczby zadeklarowanej, bo różnica między
    # „25 sztuk wg rozpisu" a „0 sztuk z numerem" to jedyna uczciwa odpowiedź
    # na pytanie „która sztuka zaginęła" — dopóki hala nie skanuje.
    sledzone = {
        r["pallet_id"]: int(r["n"])
        for r in query_all(
            "SELECT pallet_id, COUNT(*) AS n FROM finished_units "
            "WHERE pallet_id = ANY(%s) GROUP BY pallet_id", (ids,))
    }

    out = []
    for p in palety:
        sklad = sklad_wg_palety.get(p["id"], [])
        out.append({
            "pallet_id": p["id"],
            "pallet_no": p["pallet_no"],
            "status": p.get("status"),
            "zdarzenia": wg_palety.get(p["id"], []),
            "sklad": sklad,
            "sztuki": {
                "zadeklarowane": sum(x["qty"] for x in sklad),
                "sledzone": sledzone.get(p["id"], 0),
            },
        })
    return out


def _poza_kolejnoscia(vehicle_id: str, order_id: str) -> Optional[Dict]:
    """Czy ta paleta weszła POZA ustawioną kolejnością załadunku?

    Biuro/hala (21.09.2026): „ustawiam kolejność POLAT → POTRM → NAZAR — czy
    system blokuje pomyłkowe załadowanie NAZARA między POLAT-em?". Nie blokował:
    `position` w `vehicle_loading_orders` sortowała wyłącznie listę na skanerze,
    a skan sprawdzał tylko, czy zamówienie W OGÓLE jest na tym aucie.

    ŚWIADOMIE OSTRZEŻENIE, NIE BLOKADA. Kolejność bywa ustawiona błędnie,
    a paleta bywa akurat pod ręką — twarda odmowa zatrzymywałaby magazyniera
    przy aucie i kazała wołać biuro. Skan przechodzi, operator widzi pomyłkę
    natychmiast i ma czas ją cofnąć (przycisk cofnięcia przy palecie).

    Zwraca `None`, gdy wszystko wcześniejsze w kolejce jest już na aucie —
    a także dla zamówienia spoza listy auta (tam decyduje `WRONG_ORDER`, ta
    funkcja nie ma o czym mówić).

    Palety `shipped` odpadają: pojechały wcześniejszym kursem i nie są ani
    celem, ani brakiem tego załadunku (ta sama reguła co w `vehicle_state`).
    """
    moja = query_one(
        "SELECT position FROM vehicle_loading_orders WHERE vehicle_id=%s AND order_id=%s",
        (vehicle_id, order_id))
    if not moja:
        return None
    wczesniejsze = query_all(
        """SELECT vlo.position, o.order_no, o.client_name,
                  COUNT(p.id)::int AS total,
                  COALESCE(SUM(CASE WHEN p.status='loaded' AND p.loaded_vehicle_id=%s
                                    THEN 1 ELSE 0 END), 0)::int AS loaded
             FROM vehicle_loading_orders vlo
             JOIN client_orders o ON o.id = vlo.order_id
             LEFT JOIN (
                 SELECT id, order_id, status, loaded_vehicle_id FROM order_pallets
                 UNION ALL
                 SELECT id, linked_order_id AS order_id,
                        CASE WHEN shipped_at IS NOT NULL THEN 'shipped'
                             WHEN loaded_vehicle_id IS NOT NULL THEN 'loaded'
                             ELSE 'created' END AS status, loaded_vehicle_id
                 FROM stock_cartons WHERE linked_order_id IS NOT NULL
             ) p
                    ON p.order_id = vlo.order_id AND p.status <> 'shipped'
            WHERE vlo.vehicle_id = %s AND vlo.position < %s
            GROUP BY vlo.position, o.order_no, o.client_name
            ORDER BY vlo.position""",
        (vehicle_id, vehicle_id, moja["position"]))
    for z in wczesniejsze:
        # Zamówienie bez ani jednej palety nie jest „niedokończone" — biuro go
        # jeszcze nie rozpisało i nie ma czego ładować.
        if int(z["total"]) > 0 and int(z["loaded"]) < int(z["total"]):
            return {
                "pozycja": int(moja["position"]) + 1,
                "czeka": {"order_no": z["order_no"] or "",
                          "client_name": z["client_name"] or "",
                          "pozycja": int(z["position"]) + 1,
                          "loaded": int(z["loaded"]), "total": int(z["total"])},
            }
    return None


def _pallet_with_items(order_id: str, pallet_no: int) -> Dict:
    """Zwróć rekord palety wzbogacony o pozycje + nagłówek zamówienia."""
    pallet = query_one(
        "SELECT * FROM order_pallets WHERE order_id=%s AND pallet_no=%s",
        (order_id, pallet_no),
    )
    if not pallet:
        raise HTTPException(404, f"Paleta P{pallet_no} nie istnieje dla tego zamówienia")
    items = query_all(
        """SELECT SUM(pi.qty)::int AS qty, l.kg_per_unit, l.recipe_name, l.product_type_name, l.packaging_name
           FROM order_pallet_items pi
           LEFT JOIN client_order_lines l ON l.id = pi.order_line_id
           WHERE pi.pallet_id = %s
           GROUP BY l.kg_per_unit, l.recipe_name, l.product_type_name, l.packaging_name
           ORDER BY MIN(l.position), l.kg_per_unit DESC""",
        (pallet["id"],),
    )
    order = query_one(
        "SELECT id, order_no, client_name, delivery_date, status FROM client_orders WHERE id=%s",
        (order_id,),
    )
    total_qty = sum((it.get("qty") or 0) for it in items)
    total_kg  = sum(float(it.get("kg_per_unit") or 0) * (it.get("qty") or 0) for it in items)
    pallet["items"] = items
    pallet["order"] = order
    pallet["total_qty"] = total_qty
    pallet["total_kg"]  = total_kg
    from app.services.wspolny_karton_service import grupy
    pallet["wspolny"] = grupy([pallet["id"]]).get(pallet["id"], [])
    return pallet


def lookup(code: str) -> Dict:
    order_id, pallet_no = resolve_code(code)
    return _pallet_with_items(order_id, pallet_no)


def _cofnij_skan(code: str, operator: str = "", vehicle_id: str = None) -> Dict[str, Any]:
    """Cofnij OSTATNI skan palety — „wróć paletę".

    Biuro (2026-09-09): „zeskanowałem palety na samochód przez przypadek,
    a chciałem na mroźnię (…) w razie pomyłki dać też »wróć paletę«, jeżeli
    źle załadowana". Pomyłka przy skanowaniu jest normalna — magazynier trzyma
    telefon w jednej ręce, a paletę w drugiej.

    Cofamy o JEDEN krok, do stanu sprzed ostatniego skanu:
      * z auta wraca do mroźni, jeśli przez nią przechodziła, inaczej do hali;
      * z mroźni wraca do hali.

    Palety WYSŁANEJ nie cofamy: po wystawieniu dokumentu towar zszedł ze stanu
    i cofnięcie skanem rozjechałoby magazyn z papierem. To robota dla biura.

    Cofnięcie też idzie `FOR UPDATE` w jednej transakcji z zapisem — inaczej
    cofnięcie na jednym stanowisku i skan na drugim mogły się rozminąć:
    oba czytały „loaded", oba pisały, a wynik zależał od kolejności zapisu.
    """
    from app.services.wspolny_karton_service import czesci_do_zmiany_cx
    order_id, pallet_no = resolve_code(code)

    with transaction() as conn:
        before = cx_query_one(conn, "SELECT loaded_vehicle_id FROM order_pallets WHERE order_id=%s AND pallet_no=%s",
                              (order_id, pallet_no)) or {}
        vid = vehicle_id or before.get("loaded_vehicle_id")
        if vid:
            cx_query_one(conn, "SELECT id FROM vehicles WHERE id=%s FOR UPDATE", (vid,))
        # Wspólny karton schodzi z auta cały — z częściami wszystkich klientów.
        czesci = czesci_do_zmiany_cx(conn, order_id, pallet_no)
        paleta = czesci[0] if czesci else None
        if not paleta:
            _odmow("INVALID", f"Paleta P{pallet_no} nie istnieje dla tego zamówienia", 404)

        stan = paleta.get("status") or "created"
        if stan == "loaded" and paleta.get("loaded_vehicle_id") != vid:
            _odmow("ON_OTHER_VEHICLE", "Paleta jest już na innym aucie — odśwież listę", 409)
        if stan == "shipped":
            _odmow(
                "ALREADY_COMPLETED",
                f"Paleta P{pallet_no} jest już WYSŁANA — dokument został wystawiony. "
                "Cofnięcie zrobi biuro, korygując dokument.", 409)
        if stan not in ("cold_storage", "loaded"):
            _odmow("ERROR", f"Paleta P{pallet_no} ma status '{stan}' — nie ma czego cofać", 409)

        for cz in czesci:
            if (cz.get("status") or "created") != stan:
                continue
            if stan == "loaded":
                # Wracamy tam, skąd przyszła: do mroźni, jeśli w niej była.
                docelowy = "cold_storage" if cz.get("cold_storage_at") else "created"
                cx_execute(
                    conn,
                    "UPDATE order_pallets SET status=%s, loaded_at=NULL, "
                    "loaded_vehicle_id=NULL WHERE id=%s", (docelowy, cz["id"]))
            else:
                cx_execute(
                    conn,
                    "UPDATE order_pallets SET status='created', cold_storage_at=NULL "
                    "WHERE id=%s", (cz["id"],))
            cx_execute(
                conn,
                "INSERT INTO pallet_scans (id, pallet_id, action, operator, vehicle_id) "
                "VALUES (%s,%s,'undo',%s,NULL)", (cuid(), cz["id"], operator or ""))

    logger.info("pallet.scan.undo", extra={
        "order_id": order_id, "pallet_no": pallet_no,
        "z_stanu": stan, "operator": operator or "-"})
    wynik = _pallet_with_items(order_id, pallet_no)
    wynik["result"] = "SUCCESS"
    return wynik


def _wspolny_tylko_z_kompletem_cx(conn, vehicle_id: str, czesci: List[Dict]) -> None:
    """Wspólny karton jedzie tylko autem, na którym są zamówienia wszystkich jego klientów.

    Kod ERROR celowo — starszy kiosk i telefon pokazują wtedy treść odmowy."""
    na_aucie = {r["order_id"] for r in cx_query_all(
        conn, "SELECT order_id FROM vehicle_loading_orders WHERE vehicle_id=%s", (vehicle_id,))}
    zam = {r["id"]: r for r in cx_query_all(
        conn, "SELECT id, order_no, client_name FROM client_orders WHERE id = ANY(%s)", ([c["order_id"] for c in czesci],))}
    brak = [zam[c["order_id"]] for c in czesci if c["order_id"] not in na_aucie]
    if brak:
        nr = format_carton_no(czesci[0].get("carton_no"))
        _odmow("ERROR",
               f"Karton {nr} jest wspólny. Na aucie brakuje: "
               + ", ".join(f"{b['client_name']} ({b['order_no']})" for b in brak)
               + ". Dodaj to zamówienie do auta i zeskanuj karton jeszcze raz.", 409)


def _odmow(result_code: str, message: str, status: int = 409) -> None:
    """Odmowa skanu z KODEM, nie samym zdaniem.

    Operator musi natychmiast wiedzieć, co się stało, a front nie może tego
    zgadywać z treści komunikatu (tłumaczenie, literówka, zmiana słowa = cicho
    zepsuta obsługa błędu). `detail` jest słownikiem `{code, message}`.
    """
    # Odmowa trafia do logu: bez tego journal widział tylko „409" i nie dało
    # się ustalić, którą kartkę operator skanował ani dlaczego nie przeszła.
    logger.info("pallet.scan.refused", extra={"kod_wyniku": result_code, "powod": message})
    raise HTTPException(status, {"code": result_code, "message": message})


def gdzie_sa_sztuki_cx(conn, carton_no: int) -> Optional[Dict[str, str]]:
    """Karton z towarem, do którego biuro przeniosło sztuki pustego kartonu.

    „Przenieś sztuki" zapisywało w nowym kartonie notatkę `z kartonu 001014 (…)`.
    Idzie po łańcuchu (000995 → 001069 → 001070), max 10 kroków; zwraca pierwszy
    karton ze sztukami albo None, gdy śladu nie ma."""
    nr = carton_no
    for _ in range(10):
        nast = cx_query_one(conn,
            f"""SELECT p.id, p.carton_no, o.order_no, {sql_paleta_z_towarem('p')} AS pelny
                  FROM order_pallets p JOIN client_orders o ON o.id = p.order_id
                 WHERE p.notes LIKE %s ORDER BY p.created_at DESC LIMIT 1""",
            (f"z kartonu {format_carton_no(nr)} (%",))
        if not nast or nast.get("carton_no") is None:
            return None
        if nast["pelny"]:
            return {"cartonNo": format_carton_no(nast["carton_no"]), "orderNo": nast["order_no"] or ""}
        nr = nast["carton_no"]
    return None


def _komunikat_pustego_kartonu_cx(conn, pallet: Dict[str, Any], pallet_no: int) -> str:
    nr = pallet.get("carton_no")
    kto = f"Karton {format_carton_no(nr)}" if nr is not None else f"Paleta P{pallet_no}"
    cel = gdzie_sa_sztuki_cx(conn, nr) if nr is not None else None
    if cel:
        return (f"{kto} jest pusty — jego sztuki są w kartonie {cel['cartonNo']} ({cel['orderNo']}). "
                "Zeskanuj właściwą kartkę albo wydrukuj nową.")
    return f"{kto} jest pusty. Zeskanuj właściwą kartkę albo wydrukuj nową."


def scan(code: str, action: str, operator: str = "", vehicle_id: str | None = None,
         ujecie: str | None = None) -> Dict:
    """Skan kartki palety. Wynik jest ZAWSZE jednoznaczny.

    Sukces zwraca `result`: SUCCESS albo ALREADY_SCANNED.
    Odmowa leci wyjątkiem z `detail={"code": …}`: INVALID, WRONG_ORDER,
    ON_OTHER_VEHICLE, ALREADY_COMPLETED, ERROR.

    ATOMOWOŚĆ (20.09.2026). Do tej pory status palety był czytany POZA
    transakcją, a dopiero potem zapisywany. Dwa skanery trafiające w tę samą
    paletę równocześnie przechodziły walidację OBA — wygrywał ten, kto zapisał
    drugi (paleta lądowała na jego aucie), a `pallet_scans` dostawał dwa
    wiersze zaliczenia. Na produkcji to jeszcze nie wystrzeliło (par skanów
    poniżej 5 s: 0), ale przy dwóch stanowiskach jest kwestią czasu.

    Teraz odczyt idzie `FOR UPDATE` w TEJ SAMEJ transakcji co zapis: drugi
    skaner czeka na wierszu, a po wejściu widzi już stan po pierwszym i dostaje
    uczciwe ALREADY_SCANNED zamiast cichego nadpisania.
    """
    from app.services.dispatches_service import _parse_stock_carton
    carton_id = _parse_stock_carton(code)
    if carton_id:
        from app.services.stock_loading_service import scan_carton
        result = scan_carton(carton_id, action, vehicle_id, operator)
        if action == 'loaded' and result['result'] == 'SUCCESS':
            result['out_of_sequence'] = _poza_kolejnoscia(vehicle_id, result['order']['id'])
        return result
    if action == "undo":
        return _cofnij_skan(code, operator=operator, vehicle_id=vehicle_id)
    if action not in _TRANSITIONS:
        _odmow("ERROR", f"Nieznana akcja skanu: {action}", 400)

    from app.services.wspolny_karton_service import czesci_do_zmiany_cx
    order_id, pallet_no = resolve_code(code)
    rule = _TRANSITIONS[action]
    veh_id = (vehicle_id or "").strip() or None

    if action == "loaded" and veh_id:
        existing = query_one("SELECT id FROM vehicles WHERE id=%s AND active=true", (veh_id,))
        if not existing:
            _odmow("ERROR", "Wybrany samochód nie istnieje lub jest nieaktywny", 400)

    juz_bylo = False
    with transaction() as conn:
        if veh_id:
            cx_query_one(conn, "SELECT id FROM vehicles WHERE id=%s FOR UPDATE", (veh_id,))
        # Wspólny karton: jeden skan liczy sztuki wszystkich klientów z pudła.
        czesci = czesci_do_zmiany_cx(conn, order_id, pallet_no)
        pallet = czesci[0] if czesci else None
        if not pallet:
            _odmow("INVALID", f"Paleta P{pallet_no} nie istnieje dla tego zamówienia", 404)

        # Pusty karton (zawartość przeniesiona w biurze) nie jedzie ani do mroźni,
        # ani na auto — prod 4.12.2026: widmo na aucie blokowało zakończenie kursu.
        # Kod ERROR celowo: kiosk 1.0.30 pokazuje wtedy treść odmowy.
        if not cx_query_one(conn, f"SELECT 1 AS x FROM order_pallets p WHERE p.id=%s AND {sql_paleta_z_towarem('p')}",
                            (pallet["id"],)):
            _odmow("ERROR", _komunikat_pustego_kartonu_cx(conn, pallet, pallet_no), 409)

        current = pallet.get("status") or "created"

        # Czy ta paleta w ogóle należy do zamówienia stojącego na tym aucie?
        #
        # Pilnował tego WYŁĄCZNIE front (`selectedIds.includes(...)`), a lista
        # `selectedIds` pochodziła z localStorage TEGO telefonu — drugi skaner,
        # z inną listą u siebie, przepuszczał paletę obcego zamówienia.
        # Decyzja należy do backendu, bo tylko on zna prawdę o aucie.
        if action == "loaded" and veh_id and len(czesci) > 1:
            _wspolny_tylko_z_kompletem_cx(conn, veh_id, czesci)
        elif action == "loaded" and veh_id:
            na_aucie = cx_query_one(
                conn,
                "SELECT 1 AS x FROM vehicle_loading_orders WHERE vehicle_id=%s AND order_id=%s",
                (veh_id, order_id))
            if not na_aucie:
                zam = cx_query_one(
                    conn, "SELECT order_no, client_name FROM client_orders WHERE id=%s",
                    (order_id,)) or {}
                _odmow(
                    "WRONG_ORDER",
                    f"Paleta P{pallet_no} należy do zamówienia {zam.get('order_no', '?')} "
                    f"({zam.get('client_name', '?')}) — nie ma go na tym samochodzie",
                    409)

        if current == "shipped":
            _odmow(
                "ALREADY_COMPLETED",
                f"Paleta P{pallet_no} została już wydana — załadunek jest zamknięty",
                409)

        # Paleta stoi już na INNYM aucie. Bez tego rozróżnienia operator
        # drugiego samochodu dostawał „już zeskanowana" i szedł dalej
        # przekonany, że mu się zaliczyła — a paleta jechała gdzie indziej
        # i u niego nigdy się nie pokazała. Zamówienie bywa dzielone na dwa
        # auta, więc to nie jest przypadek teoretyczny.
        if (action == "loaded" and veh_id and current == "loaded"
                and pallet.get("loaded_vehicle_id")
                and pallet["loaded_vehicle_id"] != veh_id):
            inne = cx_query_one(
                conn, "SELECT name, plate FROM vehicles WHERE id=%s",
                (pallet["loaded_vehicle_id"],)) or {}
            opis = " ".join(x for x in (inne.get("name"), inne.get("plate")) if x) or "inny samochód"
            _odmow(
                "ON_OTHER_VEHICLE",
                f"Paleta P{pallet_no} stoi już na aucie {opis} — zdejmij ją tam "
                "albo weź inną paletę", 409)

        if current == action:
            # Idempotencja: drugi skan tej samej akcji to nie błąd, ale i nie
            # sukces — operator ma zobaczyć, że ta paleta już jest zaliczona.
            juz_bylo = True
        elif current not in rule["from"]:
            allowed = " / ".join(rule["from"])
            _odmow(
                "ERROR",
                f"Paleta P{pallet_no} ma status '{current}' — "
                f"akcja '{action}' wymaga stanu '{allowed}'",
                409)
        else:
            if action == "loaded":
                from app.services.ujecie_kartonu_service import sprawdz_przy_zaladunku_cx
                sprawdz_przy_zaladunku_cx(conn, pallet, ujecie, operator or "")
            for cz in czesci:
                stan_czesci = cz.get("status") or "created"
                if stan_czesci == action:
                    continue
                if stan_czesci not in rule["from"]:
                    _odmow("ERROR", f"Karton {format_carton_no(cz.get('carton_no'))} jest wspólny, a część jednego "
                                    f"z klientów ma status '{stan_czesci}' — dokończ jej pakowanie", 409)
                if action == "loaded":
                    cx_execute(
                        conn,
                        f"UPDATE order_pallets SET status=%s, {rule['field']}=now(), "
                        "loaded_vehicle_id=%s WHERE id=%s",
                        (action, veh_id, cz["id"]),
                    )
                else:
                    cx_execute(
                        conn,
                        f"UPDATE order_pallets SET status=%s, {rule['field']}=now() WHERE id=%s",
                        (action, cz["id"]),
                    )
                cx_execute(
                    conn,
                    "INSERT INTO pallet_scans (id, pallet_id, action, operator, vehicle_id) "
                    "VALUES (%s,%s,%s,%s,%s)",
                    (cuid(), cz["id"], action, operator or "", veh_id),
                )

    logger.info(
        "pallet.scan.idempotent" if juz_bylo else "pallet.scan",
        extra={
            "order_id": order_id,
            "pallet_no": pallet_no,
            "action": action,
            "operator": operator or "-",
            "vehicle_id": veh_id or "-",
        },
    )
    wynik = _pallet_with_items(order_id, pallet_no)
    wynik["result"] = "ALREADY_SCANNED" if juz_bylo else "SUCCESS"
    # Podpowiedź, nie odmowa — skan jest już zapisany. Ekran hali pokazuje ją
    # na żółto obok potwierdzenia palety (patrz `_poza_kolejnoscia`).
    if action == "loaded" and veh_id:
        poza = _poza_kolejnoscia(veh_id, order_id)
        if poza:
            wynik["out_of_sequence"] = poza
            logger.info("pallet.scan.out_of_sequence", extra={
                "order_id": order_id, "pallet_no": pallet_no,
                "vehicle_id": veh_id, "czeka": poza["czeka"]["order_no"]})
    return wynik


def _pallet_has_contents(pallet: Dict) -> bool:
    """A pallet without positive-quantity lines is historical, not loadable."""
    return any(int(item.get("qty") or 0) > 0 for item in pallet.get("items", []))


def loading_status(order_id: str) -> Dict:
    """Status załadunku dla danego zamówienia — palety z flagami + agregaty."""
    order = query_one(
        "SELECT id, order_no, client_name, delivery_date, status FROM client_orders WHERE id=%s",
        (order_id,),
    )
    if not order:
        raise HTTPException(404, "Zamówienie nie istnieje")
    pallets = list_pallets(order_id)

    loadable = [p for p in pallets if _pallet_has_contents(p)]
    total_pallets   = len(loadable)
    loaded_pallets  = sum(1 for p in loadable if p.get("status") == "loaded")
    cold_pallets    = sum(1 for p in loadable if p.get("status") == "cold_storage")
    created_pallets = sum(1 for p in loadable if (p.get("status") or "created") == "created")
    total_kg  = 0.0
    loaded_kg = 0.0
    for p in pallets:
        kg  = sum(float(it.get("kg_per_unit") or 0) * (it.get("qty") or 0) for it in p.get("items", []))
        qty = sum((it.get("qty") or 0) for it in p.get("items", []))
        p["total_kg"]  = kg
        p["total_qty"] = qty
        total_kg += kg
        if p.get("status") == "loaded":
            loaded_kg += kg

    return {
        "order": order,
        "pallets": pallets,
        "totals": {
            "total_pallets":   total_pallets,
            "loaded_pallets":  loaded_pallets,
            "cold_pallets":    cold_pallets,
            "created_pallets": created_pallets,
            "total_kg":  total_kg,
            "loaded_kg": loaded_kg,
        },
    }


def pallets_in_cold_storage() -> List[Dict]:
    """Wszystkie palety aktualnie w mroźni (status = cold_storage).

    Każda paleta dostaje też rozbicie `parts` — sumy szt pogrupowane po
    kg/sztuka, np. [{qty: 15, kg_per_unit: 50}].
    """
    rows = query_all(
        """
        SELECT
            o.id   AS order_id,
            o.order_no,
            o.client_name,
            o.delivery_date,
            p.id   AS pallet_id,
            p.pallet_no, p.carton_no,
            p.cold_storage_at,
            p.notes,
            COALESCE(SUM(pi.qty * COALESCE(l.kg_per_unit,0)), 0)::float AS total_kg,
            COALESCE(SUM(pi.qty), 0)::int                                AS total_qty,
            -- Ile sztuk naprawdę zeskanowano na paletę: pełna = scanned ≥ rozpis.
            -- Rozpisana bez skanu (decyzja 09.09) ma 0 — kiosk pokazuje „bez skanu".
            (SELECT COUNT(*) FROM finished_units fu WHERE fu.pallet_id = p.id)::int AS scanned_qty
        FROM order_pallets p
        JOIN client_orders o          ON o.id = p.order_id
        LEFT JOIN order_pallet_items pi ON pi.pallet_id = p.id
        LEFT JOIN client_order_lines l  ON l.id = pi.order_line_id
        WHERE p.status = 'cold_storage'
        GROUP BY o.id, o.order_no, o.client_name, o.delivery_date,
                 p.id, p.pallet_no, p.cold_storage_at, p.notes
        ORDER BY p.cold_storage_at DESC NULLS LAST, p.pallet_no
        """
    )
    if not rows:
        return []
    ids = [r["pallet_id"] for r in rows]
    parts_rows = query_all(
        """
        SELECT pi.pallet_id,
               COALESCE(l.kg_per_unit, 0)::float AS kg_per_unit,
               SUM(pi.qty)::int                  AS qty
        FROM order_pallet_items pi
        LEFT JOIN client_order_lines l ON l.id = pi.order_line_id
        WHERE pi.pallet_id = ANY(%s)
        GROUP BY pi.pallet_id, l.kg_per_unit
        ORDER BY pi.pallet_id, l.kg_per_unit DESC
        """,
        (ids,),
    )
    by_pallet: Dict[str, List[Dict]] = {}
    for pr in parts_rows:
        by_pallet.setdefault(pr["pallet_id"], []).append(
            {"qty": pr["qty"], "kg_per_unit": pr["kg_per_unit"]}
        )
    from app.services.wspolny_karton_service import grupy, nazwy, scal_linie
    wspolne = grupy(ids)
    out = []
    for r in rows:
        r["parts"] = by_pallet.get(r["pallet_id"], [])
        czesci = r["wspolny"] = wspolne.get(r["pallet_id"], [])
        if czesci:
            if czesci[0]["palletId"] != r["pallet_id"]:
                continue   # wspólny karton stoi w mroźni raz — pod najstarszą częścią
            r["client_name"], r["order_no"] = nazwy(czesci), nazwy(czesci, "orderNo")
            r["total_qty"], r["total_kg"] = sum(c["qty"] for c in czesci), sum(c["kg"] for c in czesci)
            r["scanned_qty"] = sum(x["scanned_qty"] for x in rows if x["pallet_id"] in {c["palletId"] for c in czesci})
            r["parts"] = sorted(scal_linie([p for c in czesci for p in by_pallet.get(c["palletId"], [])]),
                                key=lambda p: -p["kg_per_unit"])
        out.append(r)
    return out


def active_orders_for_loading(include_done: bool = False) -> List[Dict]:
    """Zamówienia, które mają jakiekolwiek palety jeszcze nie załadowane.

    GŁÓWNY EKRAN ODPOWIADA NA JEDNO PYTANIE: „co mam teraz załadować?".

    Dlatego domyślnie WYPADAJĄ zamówienia `done` i `cancelled`. To była
    jedyna lista w całym MES bez tego filtra — `orders_service`,
    `order_stock_service` i `finished_goods_service` mają go od dawna.
    Pomiar na produkcji 20.09.2026: lista zwracała 24 zamówienia, z czego
    17 miało status `done`. Operator przewijał ekran w poszukiwaniu siedmiu,
    które go naprawdę dotyczyły.

    `include_done=True` obsługuje osobny widok „Historia" — istnieje, ale nie
    zaśmieca panelu.
    """
    filtr = "" if include_done else "WHERE o.status NOT IN ('done', 'cancelled')"
    return query_all(
        f"""SELECT o.id, o.order_no, o.client_name, o.delivery_date, o.status AS order_status,
                  COUNT(p.id)::int AS total_pallets,
                  SUM(CASE WHEN p.status = 'loaded'       THEN 1 ELSE 0 END)::int AS loaded_pallets,
                  SUM(CASE WHEN p.status = 'cold_storage' THEN 1 ELSE 0 END)::int AS cold_pallets,
                  SUM(CASE WHEN p.status = 'created'      THEN 1 ELSE 0 END)::int AS created_pallets
           FROM client_orders o
           JOIN (
               SELECT p.id, p.order_id, p.status FROM order_pallets p
                WHERE EXISTS (SELECT 1 FROM order_pallet_items pi
                               WHERE pi.pallet_id=p.id AND pi.qty>0)
               UNION ALL
               SELECT id, linked_order_id AS order_id,
                      CASE WHEN shipped_at IS NOT NULL THEN 'shipped'
                           WHEN loaded_vehicle_id IS NOT NULL THEN 'loaded'
                           WHEN cold_storage_at IS NOT NULL THEN 'cold_storage'
                           ELSE status END AS status
                 FROM stock_cartons WHERE linked_order_id IS NOT NULL
           ) p ON p.order_id = o.id
           {filtr}
           GROUP BY o.id
           HAVING SUM(CASE WHEN p.status NOT IN ('loaded','shipped') THEN 1 ELSE 0 END) > 0
              AND SUM(CASE WHEN p.status <> 'shipped' THEN 1 ELSE 0 END) > 0
           ORDER BY o.delivery_date NULLS LAST, o.order_no"""
    )


def orders_on_vehicle(vehicle_id: str) -> List[Dict]:
    """Zamówienia, których palety STOJĄ na wskazanym aucie.

    Wspólna prawda dla wszystkich skanerów. Do 12.09.2026 lista zamówień
    pojazdu żyła w `localStorage` telefonu, więc każdy skaner miał własną:
    magazynier B skanował paletę, a magazynier C widział u siebie „brak
    wybranych zamówień" — choć serwer od początku wiedział swoje, bo sam
    skan zawsze do niego szedł. Brakowało tylko pytania o ten stan.

    Bierzemy WYŁĄCZNIE `status='loaded'` z tym `loaded_vehicle_id`: paleta
    w mroźni ani paleta z innego auta nie są „na tym aucie". Cofnięcie skanu
    czyści `loaded_vehicle_id`, więc zamówienie znika z listy u wszystkich
    naraz — to jest sens synchronizacji.

    Palety WYSŁANE (`shipped`) już pojechały i dokument został wystawiony —
    na ekranie załadunku nie mają czego robić.
    """
    if not vehicle_id:
        return []
    return query_all(
        """SELECT o.id, o.order_no, o.client_name, o.delivery_date,
                  o.status AS order_status,
                  COUNT(p.id)::int AS loaded_pallets
           FROM client_orders o
           JOIN (
               SELECT id, order_id, status, loaded_vehicle_id FROM order_pallets
               UNION ALL
               SELECT id, linked_order_id AS order_id, 'loaded' AS status, loaded_vehicle_id
               FROM stock_cartons WHERE shipped_at IS NULL AND loaded_vehicle_id IS NOT NULL
           ) p ON p.order_id = o.id
           WHERE p.status = 'loaded' AND p.loaded_vehicle_id = %s
           GROUP BY o.id
           ORDER BY o.delivery_date NULLS LAST, o.order_no""",
        (vehicle_id,),
    )


def reset_pallet(order_id: str, pallet_no: int) -> Dict:
    """Cofnij wszystkie skany palety (status → created, czyść timestampy)."""
    pallet = query_one(
        "SELECT id FROM order_pallets WHERE order_id=%s AND pallet_no=%s",
        (order_id, pallet_no),
    )
    if not pallet:
        raise HTTPException(404, f"Paleta P{pallet_no} nie istnieje")
    from app.services.wspolny_karton_service import czesci_do_zmiany_cx
    with transaction() as conn:
        czesci = czesci_do_zmiany_cx(conn, order_id, pallet_no)
        cx_execute(
            conn,
            "UPDATE order_pallets SET status='created', cold_storage_at=NULL, loaded_at=NULL WHERE id = ANY(%s)",
            ([c["id"] for c in czesci],),
        )
        for c in czesci:
            cx_execute(
                conn,
                "INSERT INTO pallet_scans (id, pallet_id, action, operator) VALUES (%s,%s,'reset','')",
                (cuid(), c["id"]),
            )
    logger.info("pallet.reset", extra={"order_id": order_id, "pallet_no": pallet_no})
    return _pallet_with_items(order_id, pallet_no)


# ── Pakowanie sztuk do palety ─────────────────────────────────────

def _pallet_pack_state(conn, pallet_id):
    """Zwróć (pallet_row, order_id, pallet_client, planned_by_key, packed_by_key, nazwy_klienta)."""
    pallet = cx_query_one(
        conn, "SELECT * FROM order_pallets WHERE id=%s FOR UPDATE", (pallet_id,))
    if not pallet:
        raise HTTPException(404, "Paleta nie znaleziona")
    order_id = pallet["order_id"]
    order = cx_query_one(
        conn, "SELECT client_id, client_name FROM client_orders WHERE id=%s", (order_id,))
    pallet_client = (order or {}).get("client_name") or ""
    # Wszystkie nazwy klienta z kartoteki (pełna + skrót) — patrz client_aliases.
    pallet_client_nazwy = nazwy_klienta((order or {}).get("client_id"), pallet_client)

    lines = cx_query_all(
        conn,
        """SELECT pi.qty, l.product_type_id, l.recipe_id, l.kg_per_unit, l.packaging_name
           FROM order_pallet_items pi
           JOIN client_order_lines l ON l.id = pi.order_line_id
           WHERE pi.pallet_id = %s""",
        (pallet_id,),
    )
    planned_by_key: Dict[tuple, int] = {}
    for ln in lines:
        k = pallet_line_key(ln["product_type_id"], ln["recipe_id"], ln["kg_per_unit"])
        planned_by_key[k] = planned_by_key.get(k, 0) + int(ln["qty"] or 0)

    packed_rows = cx_query_all(
        conn,
        """SELECT product_type_id, recipe_id, weight_kg, tuleja
           FROM finished_units WHERE pallet_id = %s""",
        (pallet_id,),
    )
    packed_by_key: Dict[tuple, int] = {}
    for u in packed_rows:
        k = pallet_line_key(u["product_type_id"], u["recipe_id"], u["weight_kg"])
        packed_by_key[k] = packed_by_key.get(k, 0) + 1

    pallet["_pack_lines"] = counted_lines(lines, packed_rows)
    return pallet, order_id, pallet_client, planned_by_key, packed_by_key, pallet_client_nazwy


def pack_unit_into_pallet(pallet_id: str, code: str) -> Dict:
    """Skan sztuki do palety: walidacja + zapis pallet_id na sztuce, aktualizacja statusu."""
    unit_id = parse_unit_qr(code)
    if not unit_id:
        raise HTTPException(400, "Nieprawidłowy kod QR sztuki")

    with transaction() as conn:
        (pallet, order_id, pallet_client, planned_by_key, packed_by_key,
         pallet_client_nazwy) = _pallet_pack_state(conn, pallet_id)
        unit = cx_query_one(
            conn, "SELECT * FROM finished_units WHERE id=%s FOR UPDATE", (unit_id,))
        if not unit:
            raise HTTPException(404, "Sztuka nie znaleziona")

        ok, reason, _key = validate_pack_to_pallet(
            unit, pallet_client_nazwy or pallet_client, planned_by_key, packed_by_key)
        if pallet.get("status") not in ("created", "packing"):
            ok, reason = False, "Karton opuścił pakowanie albo jest pełny"
        if unit.get("carton_id") or unit.get("pallet_id") or unit.get("dispatch_id"):
            ok, reason = False, "Sztuka jest już przypisana"
        if ok and not any(line_accepts(unit, l) and l["packed_qty"] < l["target_qty"]
                          for l in pallet["_pack_lines"]):
            ok, reason = False, "Brak wolnej pozycji dla tej tulei"

        planned_total = sum(planned_by_key.values())
        packed_total = sum(packed_by_key.values())
        if not ok:
            return {"ok": False, "reason": reason,
                    "packedQty": packed_total, "targetQty": planned_total,
                    "palletStatus": pallet.get("status") or "created"}

        cx_execute(
            conn,
            "UPDATE finished_units SET packing_previous=jsonb_build_object('order_id',order_id,'client_name',client_name), "
            "status=%s, pallet_id=%s, order_id=%s, client_name=%s WHERE id=%s",
            (PACKED, pallet_id, order_id, pallet_client, unit_id),
        )
        packed_total += 1
        new_status = "packed" if packed_total >= planned_total else "packing"
        cx_execute(
            conn, "UPDATE order_pallets SET status=%s WHERE id=%s",
            (new_status, pallet_id),
        )
        return {"ok": True, "reason": "",
                "packedQty": packed_total, "targetQty": planned_total,
                "palletStatus": new_status}


def batch_breakdown(pallet_id: str) -> List[Dict]:
    """Skład partii palety — dane do HDI."""
    rows = query_all(
        """SELECT batch_no, COUNT(*) AS qty, SUM(weight_kg) AS kg
           FROM finished_units WHERE pallet_id=%s
           GROUP BY batch_no ORDER BY batch_no""",
        (pallet_id,),
    )
    return [{"batchNo": r["batch_no"] or "", "qty": int(r["qty"]),
             "weightKg": float(r["kg"] or 0)} for r in rows]


def pallet_detail_by_id(pallet_id: str) -> Dict:
    """Szczegóły palety dla mobile: nagłówek + postęp + skład partii."""
    pallet = query_one("SELECT * FROM order_pallets WHERE id=%s", (pallet_id,))
    if not pallet:
        raise HTTPException(404, "Paleta nie znaleziona")
    detail = _pallet_with_items(pallet["order_id"], pallet["pallet_no"])
    packed = query_one(
        "SELECT COUNT(*) AS c FROM finished_units WHERE pallet_id=%s", (pallet_id,))
    detail["id"] = pallet_id
    detail["packed_qty"] = int(packed["c"] if packed else 0)
    detail["batch_breakdown"] = batch_breakdown(pallet_id)
    return detail


def pallets_to_pack() -> List[Dict]:
    """Palety w trakcie/do pakowania (status created lub packing) — dla mobile."""
    return query_all(
        """SELECT p.id, p.order_id, p.pallet_no, p.carton_no, p.status,
                  o.order_no, o.client_name,
                  (SELECT COUNT(*) FROM finished_units fu WHERE fu.pallet_id=p.id) AS packed_qty,
                  (SELECT COALESCE(SUM(pi.qty),0) FROM order_pallet_items pi WHERE pi.pallet_id=p.id) AS target_qty
           FROM order_pallets p
           LEFT JOIN client_orders o ON o.id = p.order_id
           WHERE p.status IN ('created','packing')
           ORDER BY o.client_name, p.pallet_no""",
    )
