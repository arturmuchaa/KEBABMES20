"""Ujęcie sztuk ze spakowanego kartonu dla innego zamówienia.

Właściciel 22.12.2026: „jeżeli karton spakowany, a muszę przenieść, to trzeba
ująć z kartonu i albo dorobić, albo ponownie zważyć i wydrukować kartkę,
i magazyn po skanie musi mieć informację, że brakuje". Na ujęte sztuki NIE
powstaje nowy karton — zmienia się tylko przydział wyrobu gotowego.

Karton trzyma numer i miejsce w mroźni; traci ważność ważenia. Dwa tryby:
  * dorob    — rozpis kartonu i zamówienie zostają pełne, w kartonie BRAKUJE;
  * mniejszy — rozpis i zamówienie źródłowe maleją, karton czeka na nową kartkę.
Wpis otwarty (`settled_at IS NULL`) = magazyn widzi ostrzeżenie przy skanie.

Załadunek (właściciel 22.12.2026): ostrzeżenie i wybór — „albo dokładamy, albo
nie ma z czego i zmniejszamy karton, i informacja do biura podczas wystawiania
papierów". „Dołożone" zapisuje się w TEJ SAMEJ transakcji co skan. Zmniejszony
karton na auto NIE wjeżdża: „jak nie dokładamy, biuro musi wydrukować kartkę
z nową ilością i karton musi zostać zważony ponownie".
"""
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, transaction
from app.logging_config import get_logger
from app.utils.ids import cuid, format_carton_no
from app.utils.product_key import kandydaci, klucz_wyrobu

logger = get_logger(__name__)

TRYBY = ("dorob", "mniejszy")
DECYZJE = ("dolozone", "zmniejsz")


def _klucz(r: Dict[str, Any]):
    return klucz_wyrobu(r.get("recipe_id"), r.get("kg_per_unit"), r.get("product_type_id"), r.get("packaging_id"))


def _suma(rows: List[Dict[str, Any]]) -> Dict[Any, int]:
    out: Dict[Any, int] = {}
    for r in rows:
        out[_klucz(r)] = out.get(_klucz(r), 0) + int(r["n"] or 0)
    return out


def _publiczne(r: Dict[str, Any]) -> Dict[str, Any]:
    iso = lambda v: v.isoformat() if hasattr(v, "isoformat") else v
    return {
        "id": r["id"], "palletId": r["pallet_id"], "cartonNo": r.get("carton_no") or "", "tryb": r["tryb"],
        "qty": int(r["qty"]), "kgPerUnit": float(r["kg_per_unit"] or 0), "recipeName": r.get("recipe_name") or "",
        "productTypeName": r.get("product_type_name") or "", "packagingName": r.get("packaging_name") or "",
        "dlaKlienta": r.get("target_client_name") or "", "dlaZamowienia": r.get("target_order_no") or "",
        "kto": r.get("operator") or "", "kiedy": iso(r.get("created_at")),
        "decyzja": r.get("settled_how") or "", "rozliczyl": r.get("settled_by") or "",
        "rozliczone": iso(r.get("settled_at")), "gdzie": r.get("settled_where") or "",
    }


def otwarte(pallet_ids: List[str]) -> Dict[str, List[Dict[str, Any]]]:
    out: Dict[str, List[Dict[str, Any]]] = {}
    for r in query_all("SELECT * FROM carton_ujecia WHERE pallet_id = ANY(%s) AND settled_at IS NULL "
                       "ORDER BY created_at, id", (pallet_ids,)) if pallet_ids else []:
        out.setdefault(r["pallet_id"], []).append(_publiczne(r))
    return out


def dla_papierow(order_id: str) -> List[Dict[str, Any]]:
    """Co biuro ma wiedzieć przy papierach: kartony jeszcze niepełne i te
    rozstrzygnięte na załadunku (dołożone albo zmniejszone)."""
    return [_publiczne(r) for r in query_all(
        """SELECT u.*, COALESCE(w.name, u.settled_by) AS settled_by
             FROM carton_ujecia u JOIN order_pallets p ON p.id = u.pallet_id
             LEFT JOIN workers w ON w.id = u.settled_by
            WHERE p.order_id = %s AND (u.settled_at IS NULL OR u.settled_where = 'zaladunek')
            ORDER BY u.created_at, u.id""", (order_id,))]


def nowe_kartki(pallet_ids: List[str]) -> set:
    """Kartony zmniejszone po ostatnim wydruku kartki — na naklejonej jest stara ilość.
    Tak samo karton, któremu po wydruku dopisano albo odłączono drugiego klienta."""
    if not pallet_ids:
        return set()
    wspolne = {r["id"] for r in query_all(
        """SELECT p.id FROM order_pallets p WHERE p.id = ANY(%s)
              AND p.wspolny_at > (SELECT MAX(l.at) FROM print_log l WHERE l.pallet_ids @> ARRAY[p.id])""", (pallet_ids,))}
    return wspolne | {r["pallet_id"] for r in query_all(
        """SELECT u.pallet_id FROM carton_ujecia u
            WHERE u.pallet_id = ANY(%s) AND u.reduced_at IS NOT NULL
            GROUP BY u.pallet_id
           HAVING MAX(u.reduced_at) > COALESCE((SELECT MAX(l.at) FROM print_log l
                    WHERE l.pallet_ids @> ARRAY[u.pallet_id]), '-infinity')""", (pallet_ids,))}


def opis(u: Dict[str, Any]) -> str:
    return f"{int(u['qty'])} × {float(u['kg_per_unit'] or 0):g} kg {u.get('recipe_name') or ''}".strip()


def opcje(pallet_id: str) -> Dict[str, Any]:
    """Zawartość kartonu i zamówienia, którym brakuje takiego wyrobu."""
    from app.services.biuro_zamowienia_service import cele_przeniesienia
    from app.services.order_stock_service import compute_shortfalls
    o = cele_przeniesienia(pallet_id)
    wg: Dict[str, List[Dict[str, Any]]] = {}
    for r in query_all("SELECT client_order_no, recipe_id, kg_per_unit, product_type_id, packaging_id, SUM(qty) AS n "
                       "FROM finished_goods WHERE client_order_no = ANY(%s) GROUP BY 1,2,3,4,5",
                       ([z["orderNo"] for z in o["orders"]] or [""],)):
        wg.setdefault(r["client_order_no"], []).append(r)
    k = lambda l: klucz_wyrobu(l["recipeId"], l["kgPerUnit"], l["productTypeId"], l["packagingId"])
    zamowienia = []
    for z in o["orders"]:
        linie = [{"recipe_id": l["recipeId"], "kg_per_unit": l["kgPerUnit"], "product_type_id": l["productTypeId"],
                  "packaging_id": l["packagingId"], "qty": l["qty"]} for l in z["lines"]]
        braki = compute_shortfalls(linie, _suma(wg.get(z["orderNo"], [])))
        brakuje = {it["lineId"]: sum(braki[x] for x in kandydaci(braki, k(it))) for it in o["items"]}
        if any(brakuje.values()):
            zamowienia.append({**{x: z[x] for x in ("orderId", "orderNo", "clientName", "delivery")},
                               "brakuje": brakuje})
    return {**{x: o[x] for x in ("palletId", "palletNo", "cartonNo", "status", "orderId", "orderNo", "clientName",
                                 "items")}, "orders": zamowienia}


def _sprawdz_papiery_cx(conn, zam: Dict[str, Any]) -> None:
    from app.services.biuro_zamowienia_service import _dokumenty
    from app.services.faktury_subiekt_service import faktura_przed
    docs = _dokumenty(conn, zam["id"]) + [f for f in [faktura_przed(zam["id"])] if f]
    if docs:
        raise HTTPException(409, f"Zamówienie {zam['order_no']} ma wystawione dokumenty ({', '.join(docs)}) — "
                                 "najpierw biuro musi je anulować")
    if cx_query_one(conn, "SELECT 1 AS x FROM client_order_lines WHERE order_id=%s AND qty_invoice IS NOT NULL LIMIT 1",
                    (zam["id"],)):
        raise HTTPException(409, f"Zamówienie {zam['order_no']} ma zapisany podział WZ/faktura — "
                                 "biuro musi usunąć podział, potem ponów")


def _zmniejsz_cx(conn, pallet_id: str, order_id: str, spec: Dict[str, Any], ile: int) -> None:
    """Rozpis kartonu i pozycja zamówienia w dół. Pozycja szukana po wyrobie, nie po
    id — paleta mogła w międzyczasie przejść do innego zamówienia."""
    from app.services.biuro_zamowienia_service import _przelicz_sumy
    zostalo = ile
    for it in cx_query_all(conn,
            """SELECT i.id AS item_id, i.qty AS na_palecie, l.* FROM order_pallet_items i
                 JOIN client_order_lines l ON l.id = i.order_line_id
                WHERE i.pallet_id = %s ORDER BY (l.id = %s) DESC, l.position, l.id FOR UPDATE""",
            (pallet_id, spec.get("order_line_id") or "")):
        if zostalo <= 0 or _klucz(it) != _klucz(spec):
            continue
        n = min(zostalo, int(it["na_palecie"]))
        if n == int(it["na_palecie"]):
            cx_execute(conn, "DELETE FROM order_pallet_items WHERE id=%s", (it["item_id"],))
        else:
            cx_execute(conn, "UPDATE order_pallet_items SET qty=qty-%s WHERE id=%s", (n, it["item_id"]))
        q = max(0, int(it["qty"]) - n)
        cx_execute(conn, "UPDATE client_order_lines SET qty=%s, total_kg=%s WHERE id=%s",
                   (q, round(q * float(it["kg_per_unit"] or 0), 3), it["id"]))
        zostalo -= n
    if zostalo:
        raise HTTPException(409, "Rozpis kartonu się zmienił — biuro musi poprawić zawartość palety")
    _przelicz_sumy(conn, order_id)


def ujmij(pallet_id: str, target_order_id: str, items: List[Dict[str, Any]], tryb: str,
          operator: str = "") -> Dict[str, Any]:
    """Ujmij `items` ([{line_id, qty}]) z kartonu dla zamówienia `target_order_id`."""
    from app.services.biuro_zamowienia_service import ZAMKNIETE, przestempluj_wyrob_cx
    from app.services.order_stock_service import compute_shortfalls
    if tryb not in TRYBY:
        raise HTTPException(400, "Wybierz, co dalej z kartonem: dorobić sztuki czy zostawić mniejszy")
    ile_wg: Dict[str, int] = {}
    for it in items or []:
        if int(it.get("qty") or 0) > 0:
            ile_wg[it["line_id"]] = ile_wg.get(it["line_id"], 0) + int(it["qty"])
    if not ile_wg:
        raise HTTPException(400, "Wpisz, ile sztuk wyjąć")
    operator = operator or "biuro"

    with transaction() as conn:
        p = cx_query_one(conn, "SELECT * FROM order_pallets WHERE id=%s FOR UPDATE", (pallet_id,))
        if not p:
            raise HTTPException(404, "Karton nie istnieje")
        nr = format_carton_no(p.get("carton_no")) or f"P{p['pallet_no']}"
        zam = {z["id"]: z for z in cx_query_all(
            conn, "SELECT * FROM client_orders WHERE id = ANY(%s) ORDER BY id FOR UPDATE",
            ([p["order_id"], target_order_id],))}
        src, dst = zam[p["order_id"]], zam.get(target_order_id)
        if not dst:
            raise HTTPException(404, "Zamówienie docelowe nie istnieje")
        if src["id"] == dst["id"]:
            raise HTTPException(400, "Wybierz inne zamówienie niż to, z którego bierzesz sztuki")
        if (dst.get("status") or "") in ZAMKNIETE:
            raise HTTPException(409, f"Zamówienie {dst['order_no']} jest zakończone lub anulowane")
        if (p.get("status") or "") in ("loaded", "shipped") or p.get("loaded_vehicle_id"):
            raise HTTPException(409, f"Karton {nr} jest na aucie albo wydany — najpierw zdejmij go z auta")
        from app.services.wspolny_karton_service import odmow_wspolny
        odmow_wspolny([pallet_id], conn)
        _sprawdz_papiery_cx(conn, src)
        _sprawdz_papiery_cx(conn, dst)
        if cx_query_one(conn, "SELECT 1 AS x FROM finished_units WHERE pallet_id=%s LIMIT 1", (pallet_id,)):
            raise HTTPException(409, f"Karton {nr} ma zeskanowane pojedyncze sztuki — wyjmij je skanerem na pakowaniu")

        na = {r["id"]: r for r in cx_query_all(
            conn, "SELECT l.*, i.qty AS na_palecie FROM order_pallet_items i "
                  "JOIN client_order_lines l ON l.id = i.order_line_id WHERE i.pallet_id=%s FOR UPDATE", (pallet_id,))}
        juz = _suma(cx_query_all(conn,
            "SELECT recipe_id, kg_per_unit, product_type_id, packaging_id, SUM(qty) AS n FROM carton_ujecia "
            "WHERE pallet_id=%s AND settled_at IS NULL AND tryb='dorob' GROUP BY 1,2,3,4", (pallet_id,)))
        jest = sum(int(r["na_palecie"]) for r in na.values()) - sum(juz.values())
        if sum(ile_wg.values()) >= jest:
            raise HTTPException(409, "Zabierasz całą zawartość — użyj „Przenieś sztuki…”, wtedy przejdzie cały karton")
        linie_dst = cx_query_all(conn, "SELECT * FROM client_order_lines WHERE order_id=%s", (dst["id"],))
        stempel = lambda: _suma(cx_query_all(conn,
            "SELECT recipe_id, kg_per_unit, product_type_id, packaging_id, SUM(qty) AS n FROM finished_goods "
            "WHERE client_order_no=%s GROUP BY 1,2,3,4", (dst["order_no"],)))
        przed = stempel()
        braki = compute_shortfalls(linie_dst, przed)

        for lid, ile in sorted(ile_wg.items()):
            l = na.get(lid)
            if not l:
                raise HTTPException(409, "Zawartość kartonu się zmieniła — odśwież okno")
            nazwa = f"{l.get('recipe_name') or 'Wyrób'} {float(l['kg_per_unit'] or 0):g} kg"
            wolne = int(l["na_palecie"]) - juz.get(_klucz(l), 0)
            if ile > wolne:
                raise HTTPException(409, f"{nazwa}: w kartonie {nr} jest {max(0, wolne)} szt.")
            pasuje = kandydaci(braki, _klucz(l))
            potrzeba = sum(braki[x] for x in pasuje)
            if ile > potrzeba:
                raise HTTPException(409, f"{nazwa}: zamówienie {dst['order_no']} potrzebuje jeszcze {potrzeba} szt. "
                                         "takiego wyrobu z tą samą tuleją")
            zostalo = ile
            for x in pasuje:
                b = min(zostalo, braki[x])
                braki[x] -= b
                zostalo -= b
            przestempluj_wyrob_cx(conn, src["order_no"], dst["order_no"], l, ile)
            po = stempel()
            if sum(po.values()) - sum(przed.values()) != ile:
                raise HTTPException(409, f"{nazwa}: na stanie zamówienia {src['order_no']} nie ma {ile} wolnych szt. — "
                                         "sprawdź, czy produkcja jest zatwierdzona")
            przed = po
            cx_execute(conn,
                """INSERT INTO carton_ujecia (id, pallet_id, carton_no, order_line_id, recipe_id, recipe_name,
                       product_type_id, product_type_name, packaging_id, packaging_name, kg_per_unit, qty, tryb,
                       target_order_id, target_order_no, target_client_name, operator, reduced_at)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,CASE WHEN %s THEN now() END)""",
                (cuid(), pallet_id, nr, lid, l.get("recipe_id"), l.get("recipe_name"), l.get("product_type_id"),
                 l.get("product_type_name"), l.get("packaging_id"), l.get("packaging_name"), l["kg_per_unit"], ile,
                 tryb, dst["id"], dst["order_no"], dst.get("client_name"), operator, tryb == "mniejszy"))
            if tryb == "mniejszy":
                _zmniejsz_cx(conn, pallet_id, src["id"], {**l, "order_line_id": lid}, ile)
        cx_execute(conn, "UPDATE finished_goods SET client_id=%s, client_name=%s WHERE client_order_no=%s "
                         "AND client_id IS DISTINCT FROM %s",
                   (dst.get("client_id"), dst.get("client_name"), dst["order_no"], dst.get("client_id")))
        cx_execute(conn, "UPDATE cold_storage_weighings SET invalid_at=now() WHERE container_id=%s AND invalid_at IS NULL",
                   (pallet_id,))

    logger.info("biuro.ujecie_z_kartonu", extra={
        "karton": nr, "z_zamowienia": src["order_no"], "do_zamowienia": dst["order_no"],
        "sztuki": sum(ile_wg.values()), "tryb": tryb, "operator": operator})
    return {"ok": True, "cartonNo": nr, "qty": sum(ile_wg.values()), "targetOrderNo": dst["order_no"], "tryb": tryb}


def rozstrzygnij_cx(conn, pallet: Dict[str, Any], decyzja: str, operator: str, gdzie: str) -> None:
    """„dolozone" zamyka ujęcia kartonu. „zmniejsz" zmniejsza karton i zamówienie, ale
    wpis zostaje OTWARTY: karton czeka na nową kartkę z biura i ponowne ważenie."""
    if decyzja not in DECYZJE:
        raise HTTPException(400, "Nieznana decyzja o kartonie")
    dorob = cx_query_all(conn, "SELECT * FROM carton_ujecia WHERE pallet_id=%s AND settled_at IS NULL "
                               "AND tryb='dorob' ORDER BY created_at, id FOR UPDATE", (pallet["id"],))
    if not dorob:
        raise HTTPException(409, "Ten karton nie czeka już na decyzję — odśwież ekran")
    ids = [w["id"] for w in dorob]
    if decyzja == "zmniejsz":
        zam = cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (pallet["order_id"],))
        _sprawdz_papiery_cx(conn, zam)
        for w in dorob:
            _zmniejsz_cx(conn, pallet["id"], pallet["order_id"], w, int(w["qty"]))
        # Kto i gdzie zmniejszył — zostaje po ważeniu, biuro czyta to przy papierach.
        cx_execute(conn, "UPDATE carton_ujecia SET tryb='mniejszy', reduced_at=now(), settled_how='zmniejszony', "
                         "settled_by=%s, settled_where=%s WHERE id = ANY(%s)", (operator, gdzie, ids))
    else:
        cx_execute(conn, "UPDATE carton_ujecia SET settled_at=now(), settled_by=%s, settled_how='dolozone', "
                         "settled_where=%s WHERE id = ANY(%s)", (operator, gdzie, ids))
    logger.info("karton.ujecie.rozstrzygniete", extra={"pallet_id": pallet["id"], "decyzja": decyzja,
                                                       "gdzie": gdzie, "operator": operator})


def rozstrzygnij(pallet_id: str, decyzja: str, operator: str = "", gdzie: str = "biuro") -> Dict[str, Any]:
    """Decyzja poza skanem: z biura albo „nie ma z czego" przy załadunku."""
    with transaction() as conn:
        p = cx_query_one(conn, "SELECT * FROM order_pallets WHERE id=%s FOR UPDATE", (pallet_id,))
        if not p:
            raise HTTPException(404, "Karton nie istnieje")
        if (p.get("status") or "") in ("loaded", "shipped"):
            raise HTTPException(409, "Karton jest już na aucie albo wydany")
        rozstrzygnij_cx(conn, p, decyzja, operator or "biuro", gdzie)
    return {"ok": True}


def zmniejsz_przy_zaladunku(code: str, operator: str = "") -> Dict[str, Any]:
    """Magazyn przy aucie: nie ma z czego dołożyć. Karton maleje i wraca na wagę."""
    from app.services.mroznia_wazenie_service import sprawdz
    k = sprawdz(code)
    if k.get("result") != "OK" or k.get("kind") != "order":
        raise HTTPException(404, "Nieznany karton — zeskanuj kartkę jeszcze raz")
    rozstrzygnij(k["id"], "zmniejsz", operator, "zaladunek")
    return sprawdz(code)


def _nie_na_stanie(order_id: str, pallet_id: str, brak: int) -> int:
    """Ile dołożonych sztuk system jeszcze nie widzi na stanie (produkcja ich nie
    zgłosiła). Ta sama reguła co zakończenie załadunku, które bez nich odmówi."""
    from app.services.order_stock_service import picks_for_pallets
    ids = [r["id"] for r in query_all(
        "SELECT id FROM order_pallets WHERE order_id=%s AND (id=%s OR status IN ('packed','cold_storage','loaded'))",
        (order_id, pallet_id))]
    rozpis = query_all("SELECT COALESCE(SUM(qty), 0) AS n FROM order_pallet_items WHERE pallet_id = ANY(%s)", (ids,))
    jest = sum(int(p.get("take") or 0) for p in picks_for_pallets(order_id, ids))
    return max(0, min(brak, int(rozpis[0]["n"]) - jest))


def sprawdz_przy_zaladunku_cx(conn, pallet: Dict[str, Any], decyzja: Optional[str], operator: str) -> None:
    """Skan na auto: karton z otwartym ujęciem wchodzi dopiero po decyzji magazynu.

    Kod ERROR celowo — starszy kiosk i telefon pokazują wtedy treść; nowy kiosk
    czyta `ujecia` i otwiera okno wyboru."""
    wpisy = cx_query_all(conn, "SELECT * FROM carton_ujecia WHERE pallet_id=%s AND settled_at IS NULL "
                               "ORDER BY created_at, id", (pallet["id"],))
    if not wpisy:
        return
    czeka_na_wage = any(w["tryb"] == "mniejszy" for w in wpisy)
    if decyzja == "dolozone" and not czeka_na_wage:
        return rozstrzygnij_cx(conn, pallet, decyzja, operator, "zaladunek")
    nr = format_carton_no(pallet.get("carton_no")) or f"P{pallet['pallet_no']}"
    dorob = [w for w in wpisy if w["tryb"] == "dorob"]
    if dorob:
        tekst = (f"W kartonie {nr} brakuje: {', '.join(opis(w) for w in dorob)}. Dołóż i zważ karton w mroźni "
                 "albo biuro zmniejszy go w PROTRIMIE.")
    else:
        tekst = f"Karton {nr} zmniejszono o: {', '.join(opis(w) for w in wpisy)}. Naklej nową kartkę z biura i zważ go, wtedy wjedzie na auto."
    zam = cx_query_one(conn, "SELECT client_name, order_no FROM client_orders WHERE id=%s", (pallet["order_id"],)) or {}
    sklad = cx_query_all(conn,
        "SELECT i.qty, l.kg_per_unit, l.recipe_name, l.packaging_name, l.recipe_id, l.product_type_id, l.packaging_id "
        "FROM order_pallet_items i JOIN client_order_lines l ON l.id=i.order_line_id "
        "WHERE i.pallet_id=%s ORDER BY l.position, i.id", (pallet["id"],))
    raise HTTPException(409, {
        "code": "ERROR", "message": tekst, "ujecia": [_publiczne(w) for w in wpisy],
        "nowaKartka": bool(nowe_kartki([pallet["id"]])), "doWagi": czeka_na_wage, "cartonNo": nr,
        "nieNaStanie": _nie_na_stanie(pallet["order_id"], pallet["id"], sum(int(w["qty"]) for w in dorob)) if dorob else 0,
        "clientName": zam.get("client_name") or "", "orderNo": zam.get("order_no") or "",
        "qty": sum(int(x["qty"]) for x in sklad),
        "kg": round(sum(int(x["qty"]) * float(x["kg_per_unit"] or 0) for x in sklad), 3)})
