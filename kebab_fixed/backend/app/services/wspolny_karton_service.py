"""Wspólny karton — jedno pudło ze sztukami kilku klientów (właściciel 30.12.2026).

„Zawsze tam jedzie łączony karton": kierowca zdejmuje z jednego kartonu 11 szt. u jednego
klienta i 9 szt. u drugiego. Zamówienia i dokumenty zostają osobne, więc każdy klient ma
SWÓJ wiersz `order_pallets`; wiersze spina `wspolny_id` i ten sam `carton_no`. Skan, ważenie,
mroźnia i załadunek działają zawsze na wszystkich naraz — tu mieszka jedyna definicja „wszystkich".

„Główna” część = najstarsza: na niej stoi miejsce w mroźni i paleta zwrotna, ona trzyma numer
przy rozdzieleniu. Grupa z jednym członkiem (drugą część usunięto z rozpisu) to zwykły karton.
Projekt: docs/superpowers/specs/2026-12-30-wspolny-karton-design.md
"""
from __future__ import annotations

from typing import Any, Dict, Iterable, List

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, transaction
from app.logging_config import get_logger
from app.utils.ids import cuid, format_carton_no, next_seq
from app.utils.paleta_z_towarem import sql_paleta_z_towarem

logger = get_logger(__name__)


def grupy(pallet_ids: Iterable[str], conn=None) -> Dict[str, List[Dict[str, Any]]]:
    """paleta → części wspólnego kartonu (najstarsza pierwsza). Zwykłych kartonów nie ma w wyniku."""
    ids = [i for i in pallet_ids if i]
    if not ids:
        return {}
    q = (lambda sql, p: cx_query_all(conn, sql, p)) if conn is not None else query_all
    rows = q(f"""SELECT p.id, p.wspolny_id, p.order_id, p.pallet_no, p.carton_no, p.status, p.loaded_vehicle_id,
                        o.order_no, o.client_id, o.client_name
                   FROM order_pallets p JOIN client_orders o ON o.id = p.order_id
                  WHERE p.wspolny_id IN (SELECT wspolny_id FROM order_pallets
                                          WHERE id = ANY(%s) AND wspolny_id IS NOT NULL)
                    AND {sql_paleta_z_towarem('p')}
                  ORDER BY p.created_at, p.id""", (ids,))
    wg: Dict[str, List[Dict[str, Any]]] = {}
    for r in rows:
        wg.setdefault(r["wspolny_id"], []).append(r)
    wg = {k: v for k, v in wg.items() if len(v) > 1}
    if not wg:
        return {}
    linie: Dict[str, List[Dict[str, Any]]] = {}
    for r in q("""SELECT i.pallet_id, SUM(i.qty)::int AS qty, l.kg_per_unit::float AS kg, l.recipe_id, l.recipe_name,
                         l.product_type_id, l.product_type_name, l.packaging_name
                    FROM order_pallet_items i JOIN client_order_lines l ON l.id = i.order_line_id
                   WHERE i.pallet_id = ANY(%s)
                   GROUP BY i.pallet_id, l.kg_per_unit, l.recipe_id, l.recipe_name, l.product_type_id,
                            l.product_type_name, l.packaging_name
                   ORDER BY i.pallet_id, MIN(l.position), l.kg_per_unit DESC""",
               ([m["id"] for v in wg.values() for m in v],)):
        linie.setdefault(r["pallet_id"], []).append({
            "qty": r["qty"], "kgPerUnit": r["kg"], "recipeId": r["recipe_id"] or "", "recipeName": r["recipe_name"] or "",
            "productTypeId": r["product_type_id"] or "", "productTypeName": r["product_type_name"] or "",
            "packagingName": r["packaging_name"] or ""})
    wynik: Dict[str, List[Dict[str, Any]]] = {}
    for czesci in wg.values():
        opis = [{"palletId": m["id"], "orderId": m["order_id"], "orderNo": m["order_no"] or "",
                 "clientId": m["client_id"] or "", "clientName": m["client_name"] or "", "palletNo": int(m["pallet_no"]),
                 "cartonNo": format_carton_no(m["carton_no"]) if m["carton_no"] else "", "status": m["status"] or "created",
                 "vehicleId": m["loaded_vehicle_id"],
                 "qty": sum(l["qty"] for l in linie.get(m["id"], [])),
                 "kg": round(sum(l["qty"] * l["kgPerUnit"] for l in linie.get(m["id"], [])), 3),
                 "lines": linie.get(m["id"], [])} for m in czesci]
        for m in czesci:
            wynik[m["id"]] = opis
    return wynik


def nazwy(czesci: List[Dict[str, Any]], pole: str = "clientName") -> str:
    """„ALFA + BETA” — bez powtórzeń (dwa zamówienia jednego klienta)."""
    return " + ".join(dict.fromkeys(c[pole] for c in czesci if c[pole]))


def glowna(pallet_id: str, conn=None) -> str:
    czesci = grupy([pallet_id], conn).get(pallet_id)
    return czesci[0]["palletId"] if czesci else pallet_id


def czesci_do_zmiany_cx(conn, order_id: str, pallet_no: int) -> List[Dict[str, Any]]:
    """Wiersze całego kartonu pod blokadą, zeskanowany pierwszy. Jedno zapytanie w stałej
    kolejności (po id): dwa skanery z dwiema kartkami tego samego kartonu się nie zakleszczą."""
    rows = cx_query_all(conn,
        """SELECT p.* FROM order_pallets p
            WHERE (p.order_id=%s AND p.pallet_no=%s)
               OR p.wspolny_id IN (SELECT s.wspolny_id FROM order_pallets s
                                    WHERE s.order_id=%s AND s.pallet_no=%s AND s.wspolny_id IS NOT NULL)
            ORDER BY p.id FOR UPDATE""", (order_id, pallet_no, order_id, pallet_no))
    ten = [r for r in rows if r["order_id"] == order_id and r["pallet_no"] == pallet_no]
    return ten + [r for r in rows if r not in ten and cx_query_one(
        conn, f"SELECT 1 AS x FROM order_pallets p WHERE p.id=%s AND {sql_paleta_z_towarem('p')}", (r["id"],))] if ten else []


def odmow_wspolny(pallet_ids: Iterable[str], conn=None) -> None:
    """Działania na części kartonu rozjechałyby pudło z zapisem — najpierw rozdzielenie."""
    for czesci in grupy(pallet_ids, conn).values():
        raise HTTPException(409, f"Karton {czesci[0]['cartonNo']} jest wspólny ({nazwy(czesci)}) — "
                                 "najpierw wybierz „Rozdziel karton”")


def odmow_bez_kompletu_cx(conn, vehicle_id: str, order_ids: List[str]) -> None:
    """Kurs zamyka się dla wszystkich klientów wspólnego kartonu, który stoi na aucie."""
    r = cx_query_one(conn,
        """SELECT p.carton_no, o.order_no, o.client_name FROM order_pallets p JOIN client_orders o ON o.id=p.order_id
            WHERE p.status='loaded' AND p.loaded_vehicle_id=%s AND NOT p.order_id = ANY(%s)
              AND EXISTS (SELECT 1 FROM order_pallets q WHERE q.wspolny_id=p.wspolny_id AND q.status='loaded'
                             AND q.order_id = ANY(%s))
            ORDER BY o.order_no LIMIT 1""", (vehicle_id, list(order_ids), list(order_ids)))
    if r:
        raise HTTPException(409, f"Karton {format_carton_no(r['carton_no'])} jest wspólny — zakończ załadunek razem "
                                 f"z zamówieniem {r['order_no']} ({r['client_name']})")


def uniewaznij_wazenie_cx(conn, pallet_ids: List[str]) -> None:
    cx_execute(conn, "UPDATE cold_storage_weighings SET invalid_at=now() "
                     "WHERE container_id = ANY(%s) AND invalid_at IS NULL", (pallet_ids,))


def spnij_cx(conn, pallet_id: str, nowa_id: str) -> None:
    """Obie części w jednej grupie; naklejona kartka przestaje być aktualna."""
    r = cx_query_one(conn, "SELECT wspolny_id FROM order_pallets WHERE id=%s", (pallet_id,)) or {}
    wid = r.get("wspolny_id") or cuid()
    cx_execute(conn, "UPDATE order_pallets SET wspolny_id=%s WHERE id = ANY(%s)", (wid, [pallet_id, nowa_id]))
    cx_execute(conn, "UPDATE order_pallets SET wspolny_at=clock_timestamp() WHERE wspolny_id=%s", (wid,))


def przepisz_wazenie_cx(conn, pallet_id: str, nowa_id: str) -> None:
    """Zawartość pudła się nie zmieniła — waga obowiązuje też nową część. Paleta zwrotna
    pod kartonem jest jedna i zostaje przy części, która już ją ma."""
    czesci = grupy([pallet_id], conn).get(pallet_id) or []
    if not cx_query_one(conn, "SELECT 1 AS x FROM cold_storage_weighings WHERE container_id=%s AND invalid_at IS NULL "
                              "LIMIT 1", (nowa_id,)):
        cx_execute(conn,
            """INSERT INTO cold_storage_weighings
                 (id, container_kind, container_id, carton_no, client_name, order_no, lines, batches, pallet_type_id,
                  pallet_type_name, tare_min_kg, tare_max_kg, margin_pct, gross_kg, net_kg, diff_kg, ok, weigh_mode,
                  operator, pallet_returnable, pallet_asset_type, weighed_at)
               SELECT %s, container_kind, %s, carton_no, client_name, order_no, lines, batches, pallet_type_id,
                      pallet_type_name, tare_min_kg, tare_max_kg, margin_pct, gross_kg, net_kg, diff_kg, ok, weigh_mode,
                      operator, false, '', weighed_at
                 FROM cold_storage_weighings WHERE container_id=%s AND invalid_at IS NULL
                ORDER BY weighed_at DESC LIMIT 1""", (cuid(), nowa_id, pallet_id))
    cx_execute(conn, "UPDATE cold_storage_weighings SET client_name=%s, order_no=%s "
                     "WHERE container_id = ANY(%s) AND invalid_at IS NULL",
               (nazwy(czesci), nazwy(czesci, "orderNo"), [c["palletId"] for c in czesci]))


def _wycofaj_cx(conn, wiersze: List[Dict[str, Any]], operator: str) -> bool:
    """Skład pudła się zmienia: wyjazd z mroźni i ważenie od nowa."""
    wycofany = False
    for w in wiersze:
        if w.get("status") in ("cold_storage", "packed") or w.get("cold_storage_at"):
            sztuki = cx_query_one(conn, "SELECT 1 AS x FROM finished_units WHERE pallet_id=%s LIMIT 1", (w["id"],))
            cx_execute(conn, "UPDATE order_pallets SET status=%s, cold_storage_at=NULL WHERE id=%s",
                       ("packed" if sztuki else "created", w["id"]))
        if w.get("cold_storage_at"):
            wycofany = True
            cx_execute(conn, "INSERT INTO pallet_scans (id, pallet_id, action, operator, vehicle_id) "
                             "VALUES (%s,%s,'undo',%s,NULL)", (cuid(), w["id"], operator))
    uniewaznij_wazenie_cx(conn, [w["id"] for w in wiersze])
    return wycofany


def _caly_karton_cx(conn, pallet_id: str) -> List[Dict[str, Any]]:
    p = cx_query_one(conn, "SELECT order_id, pallet_no FROM order_pallets WHERE id=%s", (pallet_id,))
    if not p:
        raise HTTPException(404, "Karton nie istnieje")
    wiersze = czesci_do_zmiany_cx(conn, p["order_id"], p["pallet_no"])
    nr = format_carton_no(wiersze[0].get("carton_no"))
    if any((w.get("status") or "") in ("loaded", "shipped") or w.get("loaded_vehicle_id") for w in wiersze):
        raise HTTPException(409, f"Karton {nr} jest na aucie albo wydany — najpierw zdejmij go z auta")
    return wiersze


def _wynik(pallet_id: str, wycofany: bool) -> Dict[str, Any]:
    czesci = grupy([pallet_id])[pallet_id]
    return {"ok": True, "cartonNo": czesci[0]["cartonNo"], "wspolny": czesci, "withdrawnFromColdStorage": wycofany}


def dolacz(pallet_id: str, target_order_id: str, items: List[Dict[str, Any]], sposob: str,
           zrodlo: str = "zmniejsz", operator: str = "") -> Dict[str, Any]:
    """Dopisz do kartonu sztuki innego zamówienia.

    `z_kartonu` — te sztuki JUŻ leżą w pudle, tylko zapisane na jednego klienta: `items` jak w
    „Przenieś sztuki" (pozycje kartonu). Pudło się nie zmienia, więc numer, mroźnia i waga zostają.
    `dokladam` — sztuki dochodzą: `items` to wolne sztuki pozycji zamówienia docelowego."""
    operator = operator or "biuro"
    if sposob == "z_kartonu":
        from app.services.biuro_zamowienia_service import przenies_sztuki
        przenies_sztuki(pallet_id, target_order_id, items, zrodlo, operator, wspolny=True)
        return _wynik(pallet_id, False)
    if sposob != "dokladam":
        raise HTTPException(400, "Wybierz, czy sztuki już są w kartonie, czy je dokładasz")

    from app.services import rozpis_palet_limit
    from app.services.biuro_zamowienia_service import ZAMKNIETE
    from app.services.stock_carton_link_service import check_order_reservations_cx
    from app.utils.pallet_numbers import reserve_pallet_numbers_cx
    ile: Dict[str, int] = {}
    for it in items or []:
        if int(it.get("qty") or 0) > 0:
            ile[it["line_id"]] = ile.get(it["line_id"], 0) + int(it["qty"])
    if not ile:
        raise HTTPException(400, "Wpisz, ile sztuk dołożyć")
    with transaction() as conn:
        dst = cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (target_order_id,))
        if not dst:
            raise HTTPException(404, "Zamówienie nie istnieje")
        if (dst.get("status") or "") in ZAMKNIETE:
            raise HTTPException(409, f"Zamówienie {dst['order_no']} jest zakończone lub anulowane")
        wiersze = _caly_karton_cx(conn, pallet_id)
        nr = format_carton_no(wiersze[0].get("carton_no"))
        if pallet_id not in {w["id"] for w in wiersze} or wiersze[0]["order_id"] == target_order_id:
            raise HTTPException(400, "Wybierz zamówienie inne niż to, do którego należy karton")
        _bez_ujec_cx(conn, [w["id"] for w in wiersze], nr)
        linie = {r["id"]: r for r in cx_query_all(
            conn, """SELECT l.*, COALESCE((SELECT SUM(i.qty) FROM order_pallet_items i WHERE i.order_line_id=l.id),0)::int
                              AS na_paletach FROM client_order_lines l WHERE l.order_id=%s FOR UPDATE""", (target_order_id,))}
        for lid, n in ile.items():
            l = linie.get(lid)
            if not l:
                raise HTTPException(400, "Pozycja nie należy do wybranego zamówienia — odśwież okno")
            wolne = max(0, int(l["qty"] or 0) - int(l["na_paletach"]))
            if n > wolne:
                raise HTTPException(409, f"{l.get('recipe_name') or 'Pozycja'} {float(l['kg_per_unit'] or 0):g} kg: w "
                                         f"zamówieniu {dst['order_no']} nierozpisanych jest {wolne} szt. — resztę "
                                         "usuń najpierw z innego kartonu")
        przed = (rozpis_palet_limit.nadmiar_cx(conn, target_order_id), check_order_reservations_cx(conn, target_order_id))
        wycofany = _wycofaj_cx(conn, wiersze, operator)
        czesc = next((w["id"] for w in wiersze if w["order_id"] == target_order_id), None) or nowa_czesc_cx(
            conn, wiersze[0], target_order_id, reserve_pallet_numbers_cx(conn, target_order_id, allocate=True))
        for lid, n in ile.items():
            dopisz_pozycje_cx(conn, czesc, lid, n)
        spnij_cx(conn, pallet_id, czesc)
        rozpis_palet_limit.pilnuj_cx(conn, target_order_id, przed[0], "Nie można dołożyć sztuk")
        check_order_reservations_cx(conn, target_order_id, przed[1])
    logger.info("karton.wspolny.dolozone", extra={"karton": nr, "zamowienie": dst["order_no"],
                                                  "sztuk": sum(ile.values()), "operator": operator})
    return _wynik(pallet_id, wycofany)


def _bez_ujec_cx(conn, ids: List[str], nr: str) -> None:
    if cx_query_one(conn, "SELECT 1 AS x FROM carton_ujecia WHERE pallet_id = ANY(%s) AND settled_at IS NULL LIMIT 1",
                    (ids,)):
        raise HTTPException(409, f"Z kartonu {nr} ujęto sztuki i czeka on na dołożenie albo ważenie — "
                                 "najpierw to dokończ")


def nowa_czesc_cx(conn, karton: Dict[str, Any], order_id: str, pallet_no: int,
                  status: str = "created", cold_storage_at: Any = None) -> str:
    """Część innego klienta w TYM SAMYM pudle — ten sam numer kartonu."""
    nid = cuid()
    cx_execute(conn, "INSERT INTO order_pallets (id, order_id, pallet_no, notes, carton_no, status, cold_storage_at, "
                     "created_at) VALUES (%s,%s,%s,'',%s,%s,%s,clock_timestamp())",
               (nid, order_id, pallet_no, karton.get("carton_no"), status, cold_storage_at))
    return nid


def dopisz_pozycje_cx(conn, pallet_id: str, line_id: str, qty: int) -> None:
    jest = cx_query_one(conn, "SELECT id FROM order_pallet_items WHERE pallet_id=%s AND order_line_id=%s LIMIT 1",
                        (pallet_id, line_id))
    if jest:
        cx_execute(conn, "UPDATE order_pallet_items SET qty=qty+%s WHERE id=%s", (qty, jest["id"]))
    else:
        cx_execute(conn, "INSERT INTO order_pallet_items (id, pallet_id, order_line_id, qty) VALUES (%s,%s,%s,%s)",
                   (cuid(), pallet_id, line_id, qty))


def rozdziel(pallet_id: str, operator: str = "") -> Dict[str, Any]:
    """Z jednego pudła robią się osobne: najstarsza część trzyma numer, reszta dostaje nowe.

    To jedyne miejsce, gdzie część zmienia numer — bo fizycznie powstaje nowe pudło
    (jak przy „Przenieś sztuki” dla części kartonu)."""
    operator = operator or "biuro"
    with transaction() as conn:
        wiersze = _caly_karton_cx(conn, pallet_id)
        czesci = grupy([pallet_id], conn).get(pallet_id)
        if not czesci:
            raise HTTPException(409, "Ten karton nie jest wspólny — odśwież okno")
        nr = czesci[0]["cartonNo"]
        wycofany = _wycofaj_cx(conn, wiersze, operator)
        nowe = []
        for c in czesci[1:]:
            karton = next_seq("carton_seq")
            cx_execute(conn, "UPDATE order_pallets SET carton_no=%s, notes=%s WHERE id=%s",
                       (karton, f"z kartonu {nr} ({czesci[0]['orderNo']})", c["palletId"]))
            nowe.append({**{k: c[k] for k in ("palletId", "palletNo", "orderId", "orderNo", "clientName")},
                         "cartonNo": format_carton_no(karton)})
        cx_execute(conn, "UPDATE order_pallets SET wspolny_id=NULL, wspolny_at=clock_timestamp() WHERE id = ANY(%s)",
                   ([w["id"] for w in wiersze],))
    logger.info("karton.wspolny.rozdzielony", extra={"karton": nr, "nowe": [n["cartonNo"] for n in nowe],
                                                     "operator": operator})
    return {"ok": True, "cartonNo": nr, "orderId": czesci[0]["orderId"], "palletNo": czesci[0]["palletNo"],
            "nowe": nowe, "withdrawnFromColdStorage": wycofany}


def przepnij_sztuki_cx(conn, z_palety: str, do_palety: str, dst: Dict[str, Any], linia: Dict[str, Any], ile: int) -> None:
    """Zeskanowane sztuki tej specyfikacji idą za klientem (są jednakowe, więc które — obojętne)."""
    cx_execute(conn,
        """UPDATE finished_units SET pallet_id=%s, order_id=%s, client_name=%s WHERE id IN (
             SELECT id FROM finished_units WHERE pallet_id=%s AND recipe_id=%s AND weight_kg=%s
                AND (%s='' OR COALESCE(product_type_id,'')='' OR product_type_id=%s)
              ORDER BY produced_date, id LIMIT %s)""",
        (do_palety, dst["id"], dst.get("client_name") or "", z_palety, linia.get("recipe_id"), linia["kg_per_unit"],
         linia.get("product_type_id") or "", linia.get("product_type_id") or "", ile))


def scal_linie(linie: Iterable[Dict[str, Any]], ilosc: str = "qty") -> List[Dict[str, Any]]:
    """Te same sztuki dwóch klientów = jeden wiersz „20 × 40 kg”, kolejność pierwszego wystąpienia."""
    out: Dict[tuple, Dict[str, Any]] = {}
    for l in linie:
        k = tuple(sorted((x, str(v)) for x, v in l.items() if x != ilosc))
        if k in out:
            out[k][ilosc] += l[ilosc]
        else:
            out[k] = dict(l)
    return list(out.values())
