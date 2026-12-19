"""Palety zwrotne wydane z kursem (spec 2026-12-19-saldo-palet-zwrotnych).

Każdy wydany karton stoi na palecie. Gdy przy ważeniu paleta była zwrotna,
klient jest nam ją winny. Po zakończeniu załadunku powstaje JEDEN druk
„WZ na PALETY” na klienta na kurs (container_docs, kind='palety_kursu'),
a wydanie księguje się w księdze nośników ze znakiem minus pod źródłem
`kurs_palety` / `{loading_id}:{partner_id}`. Ponowne zakończenie tego samego
kursu poprawia ten sam dokument i księguje tylko różnicę (book_assets jest
różnicowe). Zwrot pustych wpisuje się przez settle_doc (+N).
"""
from __future__ import annotations

import json
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, transaction
from app.logging_config import get_logger
from app.services.container_ledger_service import book_assets, partner_balance_cx
from app.utils.containers import ASSET_TYPES, format_container_doc_number
from app.utils.ids import cuid, now_iso
from app.utils.paleta_z_towarem import sql_paleta_z_towarem

logger = get_logger(__name__)

KIND = "palety_kursu"
SOURCE = "kurs_palety"


def _czyste_liczby(liczby: Dict[str, Any]) -> Dict[str, int]:
    out: Dict[str, int] = {}
    for asset, n in (liczby or {}).items():
        if asset not in ASSET_TYPES:
            raise HTTPException(400, f"Nieznany rodzaj palety: {asset}")
        try:
            v = int(n or 0)
        except (TypeError, ValueError):
            raise HTTPException(400, "Liczba palet musi być liczbą całkowitą")
        if v < 0:
            raise HTTPException(400, "Liczba palet nie może być ujemna")
        if v:
            out[asset] = v
    return out


def _uwagi(bez_wazenia: int) -> str:
    if bez_wazenia > 0:
        return f"{bez_wazenia} kart. bez ważenia — nie policzone"
    return ""


def _ksieguj_i_zamroz(conn, doc_id: str, partner_id: str, source_key: str,
                      liczby: Dict[str, int], dzien: str, kto: str) -> None:
    book_assets(conn, partner_id=partner_id, source_type=SOURCE, source_id=source_key,
                targets={a: -n for a, n in liczby.items()}, movement_date=dzien,
                doc_id=doc_id, note="Wydanie palet z kursu", confirmed=True,
                created_by=kto or None)
    bal = partner_balance_cx(conn, partner_id)
    cx_execute(conn, "UPDATE container_docs SET balance_after=%s WHERE id=%s",
               (json.dumps(bal), doc_id))


def _linie(liczby: Dict[str, int], stare: Any = None) -> list:
    """Linie dokumentu: wydano = in_qty (kolumna „Wydanie”), zwrot = out_qty.
    Zwrot już wpisany zostaje."""
    if not isinstance(stare, list):
        stare = json.loads(stare or "[]")
    zwrot = {l["asset_type"]: int(l.get("out_qty") or 0) for l in stare}
    assets = [a for a in ASSET_TYPES if liczby.get(a) or zwrot.get(a)]
    return [{"asset_type": a, "in_qty": int(liczby.get(a) or 0), "out_qty": zwrot.get(a, 0)}
            for a in assets]


def _odbiorca_z_kartoteki(conn, partner_id: str, client_id: Optional[str]) -> Optional[Dict[str, Any]]:
    """Odbiorca na druku: OFICJALNA pełna nazwa, adres i NIP z kartoteki klienta
    (nie nazwa skrócona partnera pojemnikowego) + język druku (właściciel 19.12)."""
    if not client_id:
        return None
    c = cx_query_one(conn, "SELECT name, display_name, nip, address, postal_code, city, country, language "
                           "FROM clients WHERE id=%s", (client_id,))
    if not c:
        return None
    miasto = " ".join(x for x in [(c.get("postal_code") or "").strip(), (c.get("city") or "").strip()] if x)
    adres = ", ".join(x for x in [(c.get("address") or "").strip(), miasto, (c.get("country") or "").strip()] if x)
    return {"id": partner_id, "name": (c.get("name") or c.get("display_name") or "").strip(),
            "nip": (c.get("nip") or "").strip(), "address": adres, "jezyk": (c.get("language") or "").strip()}


def wystaw_palety_kursu(conn, *, loading_id: str, partner_id: str, liczby: Dict[str, int],
                        bez_wazenia: int = 0, vehicle: str = "", data: str = "",
                        kto: str = "", client_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Utwórz albo popraw druk palet klienta dla kursu (w transakcji wołającego)."""
    czyste = _czyste_liczby(liczby)
    source_key = f"{loading_id}:{partner_id}"
    dzien = (data or date.today().isoformat())[:10]
    row = cx_query_one(conn, "SELECT id, lines, doc_date FROM container_docs "
                             "WHERE kind=%s AND source_key=%s AND status<>'anulowany' FOR UPDATE",
                       (KIND, source_key))
    if not row and not czyste:
        return None
    odbiorca = _odbiorca_z_kartoteki(conn, partner_id, client_id)
    if row:
        did = row["id"]
        if odbiorca:
            cx_execute(conn, "UPDATE container_docs SET partner_snapshot=%s WHERE id=%s", (json.dumps(odbiorca), did))
        cx_execute(conn, "UPDATE container_docs SET lines=%s, notes=%s, vehicle=COALESCE(NULLIF(%s,''), vehicle) "
                         "WHERE id=%s",
                   (json.dumps(_linie(czyste, row["lines"])), _uwagi(bez_wazenia), vehicle or "", did))
        dzien = str(row["doc_date"])[:10]
    else:
        partner = cx_query_one(conn, "SELECT * FROM container_partners WHERE id=%s", (partner_id,))
        if not partner:
            raise HTTPException(404, "Kontrahent pojemnikowy nie istnieje")
        from app.services.container_docs_service import _seller_block
        ym = f"{dzien[2:4]}{dzien[5:7]}"
        seq = int(cx_query_one(conn, "SELECT COALESCE(MAX(seq),0)+1 AS n FROM container_docs "
                                     "WHERE year_month=%s AND kind=%s", (ym, KIND))["n"])
        did = cuid()
        snapshot = odbiorca or {"id": partner_id, "name": partner["name"], "nip": partner["nip"] or "",
                                "address": partner["address"] or ""}
        cx_execute(
            conn,
            "INSERT INTO container_docs (id, number, seq, year_month, partner_id, partner_snapshot, "
            " seller, doc_date, driver, vehicle, lines, balance_after, status, notes, kind, source_key, "
            " linked_sources, created_by, created_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'',%s,%s,'{}','oczekuje',%s,%s,%s,'[]',%s,%s)",
            (did, format_container_doc_number(seq, ym, 'PAL'), seq, ym, partner_id, json.dumps(snapshot),
             json.dumps(_seller_block()), dzien, vehicle or "", json.dumps(_linie(czyste)),
             _uwagi(bez_wazenia), KIND, source_key, kto or None, now_iso()))
    _ksieguj_i_zamroz(conn, did, partner_id, source_key, czyste, dzien, kto)
    logger.info("containers.palety_kursu", extra={"doc_id": did, "loading_id": loading_id,
                                                  "partner_id": partner_id, "liczby": czyste})
    return {"id": did}


def popraw_wydane(doc_id: str, liczby: Dict[str, int], kto: str = "") -> Dict[str, Any]:
    """Biuro poprawia liczbę wydanych palet, dopóki zwrot nie jest wpisany."""
    from app.services.container_docs_service import get_doc
    czyste = _czyste_liczby(liczby)
    with transaction() as conn:
        row = cx_query_one(conn, "SELECT id, partner_id, status, kind, source_key, lines, doc_date "
                                 "FROM container_docs WHERE id=%s FOR UPDATE", (doc_id,))
        if not row:
            raise HTTPException(404, "Dokument nie istnieje")
        if row["kind"] != KIND:
            raise HTTPException(409, "To nie jest druk palet z kursu")
        if row["status"] != "oczekuje":
            raise HTTPException(409, "Dokument rozliczony — popraw saldo wpisem ręcznym")
        cx_execute(conn, "UPDATE container_docs SET lines=%s WHERE id=%s",
                   (json.dumps(_linie(czyste, row["lines"])), doc_id))
        _ksieguj_i_zamroz(conn, doc_id, row["partner_id"], row["source_key"], czyste,
                          str(row["doc_date"])[:10], kto)
    return get_doc(doc_id)


def policz_palety_zwrotne_cx(conn, container_ids: List[str]) -> Tuple[Dict[str, int], int]:
    """Ile palet zwrotnych (per rodzaj w saldzie) stoi pod tymi kontenerami.

    Liczy ostatnie WAŻNE ważenie kontenera. Paleta zamówienia bez towaru
    (widmo po przeniesieniu zawartości) się nie liczy. Drugi wynik: ile
    kontenerów z towarem nie ma ważnego ważenia (nie wiemy, na czym stały)."""
    if not container_ids:
        return {}, 0
    puste = {r["id"] for r in cx_query_all(
        conn, f"SELECT id FROM order_pallets op WHERE id = ANY(%s) AND NOT {sql_paleta_z_towarem('op')}",
        (list(container_ids),))}
    ids = [c for c in container_ids if c not in puste]
    if not ids:
        return {}, 0
    ostatnie = {r["container_id"]: r for r in cx_query_all(
        conn,
        """SELECT DISTINCT ON (container_id) container_id, pallet_returnable, pallet_asset_type
             FROM cold_storage_weighings
            WHERE container_id = ANY(%s) AND invalid_at IS NULL
            ORDER BY container_id, weighed_at DESC""", (ids,))}
    liczby: Dict[str, int] = {}
    bez = 0
    for c in ids:
        w = ostatnie.get(c)
        if not w:
            bez += 1
        elif w["pallet_returnable"] and w["pallet_asset_type"]:
            liczby[w["pallet_asset_type"]] = liczby.get(w["pallet_asset_type"], 0) + 1
    return liczby, bez


NIE_ZAKSIEGOWANO = "Palety zwrotne nie zaksięgowane — wystaw druk palet ręcznie"
BEZ_KONTRAHENTA = "Palety zwrotne: zamówienie bez kontrahenta — saldo palet nie zaksięgowane"


def ksieguj_palety_kursu_cx(conn, loading_id: str, plate: str, operator: str,
                            zamowienia: List[Tuple[str, Optional[str], List[str]]]) -> Dict[str, Dict[str, Any]]:
    """Po zapisie kursu: jeden druk palet na KONTRAHENTA POJEMNIKOWEGO. Nigdy nie rzuca —
    błąd wraca do punktu zapisu i zostaje uwagą na zamówieniach, których dotyczy.

    Grupujemy po partnerze, nie po kliencie: dwa rekordy klienta z tym samym NIP-em
    (np. punkty dostaw jednej firmy) to jeden partner i jeden klucz druku
    `{kurs}:{partner}` — osobne wywołania nadpisałyby sobie palety (przegląd 19.12).
    Partnera zakładamy tylko, gdy jest co księgować albo zgłosić.
    Wynik: order_id → {"palety": {doc_id, number} | None, "paletyUwaga": str | None}."""
    from app.services.container_partners_service import resolve_partner
    from app.services.dostawy_service import dopisz_uwage_cx

    wynik: Dict[str, Dict[str, Any]] = {oid: {"palety": None, "paletyUwaga": None} for oid, _, _ in zamowienia}

    def uwaga(oids: List[str], tekst: str) -> None:
        for oid in oids:
            dopisz_uwage_cx(conn, oid, tekst)
            wynik[oid]["paletyUwaga"] = tekst

    # 1) Kontrahent dla każdego klienta, który ma coś do policzenia.
    grupy: Dict[str, Dict[str, Any]] = {}
    for oid, client_id, ids in zamowienia:
        cx_execute(conn, "SAVEPOINT palety_kursu")
        try:
            liczby, bez = policz_palety_zwrotne_cx(conn, ids)
            pid = resolve_partner(conn, "client", client_id) if client_id and (liczby or bez) else None
            cx_execute(conn, "RELEASE SAVEPOINT palety_kursu")
        except Exception as exc:  # noqa: BLE001 — palety nigdy nie zatrzymują auta
            cx_execute(conn, "ROLLBACK TO SAVEPOINT palety_kursu")
            logger.warning("loading.palety_nieudane", extra={"loading_id": loading_id, "order_id": oid,
                                                             "error": str(getattr(exc, "detail", exc))})
            uwaga([oid], NIE_ZAKSIEGOWANO)
            continue
        if not client_id:
            if liczby:
                uwaga([oid], BEZ_KONTRAHENTA)
            continue
        if pid:
            g = grupy.setdefault(pid, {"oids": [], "ids": [], "client_id": client_id})
            g["oids"].append(oid)
            g["ids"].extend(ids)

    # 2) Jeden druk na partnera, z sumą jego kartonów w kursie.
    dzien = date.today().isoformat()
    for pid, g in grupy.items():
        cx_execute(conn, "SAVEPOINT palety_kursu")
        try:
            liczby, bez = policz_palety_zwrotne_cx(conn, g["ids"])
            doc = wystaw_palety_kursu_ref(conn, loading_id=loading_id, partner_id=pid, liczby=liczby,
                                          bez_wazenia=bez, vehicle=plate, data=dzien, kto=operator,
                                          client_id=g["client_id"])
            cx_execute(conn, "RELEASE SAVEPOINT palety_kursu")
        except Exception as exc:  # noqa: BLE001
            cx_execute(conn, "ROLLBACK TO SAVEPOINT palety_kursu")
            logger.warning("loading.palety_nieudane", extra={"loading_id": loading_id, "partner_id": pid,
                                                             "error": str(getattr(exc, "detail", exc))})
            uwaga(g["oids"], NIE_ZAKSIEGOWANO)
            continue
        if doc:
            numer = cx_query_one(conn, "SELECT number FROM container_docs WHERE id=%s", (doc["id"],))["number"]
            for oid in g["oids"]:
                wynik[oid]["palety"] = {"doc_id": doc["id"], "number": numer}
    return wynik


def wystaw_palety_kursu_ref(conn, **kw):
    """Wywołanie przez atrybut modułu — test podmienia `wystaw_palety_kursu`."""
    import app.services.palety_kursu_service as m
    return m.wystaw_palety_kursu(conn, **kw)


def _druk_dto(r: Dict[str, Any]) -> Dict[str, Any]:
    lines = r["lines"] if isinstance(r["lines"], list) else json.loads(r["lines"] or "[]")
    bal = r["balance_after"] if isinstance(r["balance_after"], dict) else json.loads(r["balance_after"] or "{}")
    return {"id": r["id"], "number": r["number"], "date": str(r["doc_date"])[:10], "status": r["status"],
            "kind": r["kind"], "lines": [{"asset_type": l["asset_type"], "in_qty": int(l["in_qty"]),
                                          "out_qty": int(l["out_qty"])} for l in lines],
            "balance_after": {a: int(bal.get(a) or 0) for a in ASSET_TYPES}}


_DRUKI_SQL = """SELECT DISTINCT d.id, d.number, d.doc_date, d.status, d.kind, d.lines, d.balance_after, d.created_at
                  FROM container_docs d
                  JOIN loading_orders lo ON d.source_key = lo.loading_id || ':' || d.partner_id
                  JOIN client_orders o ON o.id = lo.order_id
                  JOIN container_partner_links pl ON pl.partner_id = d.partner_id
                       AND pl.ref_type = 'client' AND pl.ref_id = o.client_id
                 WHERE d.kind = 'palety_kursu' AND d.status <> 'anulowany' AND lo.order_id = %s"""


def druki_palet(order_id: str, loading_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Druki palet zamówienia (jego klienta, z jego kursów); z `loading_id` — tylko tego kursu."""
    from app.db import query_all
    if loading_id:
        rows = query_all(_DRUKI_SQL + " AND lo.loading_id = %s ORDER BY d.created_at", (order_id, loading_id))
    else:
        rows = query_all(_DRUKI_SQL + " ORDER BY d.created_at", (order_id,))
    return [_druk_dto(r) for r in rows]
