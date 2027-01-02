"""Zmiana podziału na fakturę i WZ PO wystawieniu papierów (właściciel 28.12.2026).

Klient zmienił zdanie, gdy towar już pojechał, a faktura jest w KSeF. Zmienia się
tylko część na fakturę i część na WZ: WM, HDI i CMR na całość, stan magazynu i zapis
załadunku zostają nietknięte. WZ klienta oraz HDI i CMR do faktury dostają nową treść
pod TYMI SAMYMI numerami. Starą fakturę biuro koryguje do zera w Subiekcie; tu dostaje
status `korygowana` i zwalnia miejsce na nową. Dopóki nowa nie powstanie, stara zostaje
w rozrachunkach, bo do tej chwili to ona obowiązuje.
"""
import json
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import atomic_operation, cx_execute, execute, query_all, query_one, transaction
from app.logging_config import get_logger
from app.services import cmr_service, hdi_service, towary_service
from app.services import faktury_subiekt_service as faktury
from app.services import shipment_documents as shipment
from app.services import split_documents_service as papiery
from app.utils.ids import cuid

logger = get_logger(__name__)
POWOD = "Zmiana podziału na fakturę i WZ, faktura skorygowana do zera"
_CMR = ("SELECT id, number, scope, payload, carrier_id FROM cmr_documents WHERE order_id=%s AND loading_id=%s "
        "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at")


def _json(v: Any) -> Any:
    return json.loads(v) if isinstance(v, str) else v


def _aktywna_faktura(loading_id: str, order_id: str) -> Optional[Dict[str, Any]]:
    """Faktura tej wysyłki; przy kilku razem: wszystkie numery, a stan tej, która jeszcze powstaje."""
    f = query_all("SELECT id, status, invoice_no FROM faktury_subiekt WHERE loading_id=%s AND order_id=%s AND status = ANY(%s) "
                  "ORDER BY czesc, created_at DESC", (loading_id, order_id, ["czeka", "w_toku", "wystawiona", "do_sprawdzenia"]))
    if not f:
        return None
    return {"ids": [x["id"] for x in f], "status": next((x["status"] for x in f if x["status"] != "wystawiona"), "wystawiona"),
            "invoice_no": ", ".join(x["invoice_no"] for x in f if x["invoice_no"])}


def _numer_na_cmr(order_id: str, loading_id: str) -> str:
    """Numer faktury z listów przewozowych, także wpisany ręcznie (faktura spoza PROTRIMY)."""
    for c in query_all(_CMR, (order_id, loading_id)):
        nr = str((((_json(c["payload"]) or {}).get("attachments") or {}).get("invoice_no")) or "").strip()
        if nr:
            return nr
    # Komplet bez CMR (klient z Polski): numer trzyma zapis kursu.
    r = query_one("SELECT faktura_nr FROM loading_orders WHERE loading_id=%s AND order_id=%s", (loading_id, order_id))
    return (r or {}).get("faktura_nr") or ""


def stan(loading_id: str, order_id: str) -> Dict[str, Any]:
    """Okno „Zmień podział”: co jest teraz na papierach i ceny, od których zaczyna biuro. Nic nie zapisuje."""
    from app.services import ceny_wz_service
    poz = faktury._pozycja_kursu(loading_id, order_id)
    zam = papiery._zamowienie(order_id)
    linie = faktury.widok_linii(poz, order_id)
    f = _aktywna_faktura(loading_id, order_id)
    wz = query_one("SELECT number, valued, currency, total_value, lines FROM wz_documents WHERE source_id=%s AND loading_id=%s "
                   "AND split_scope='wz_klienta' AND COALESCE(status,'')<>'anulowany' LIMIT 1", (order_id, loading_id))
    cennik = ceny_wz_service.do_papierow(zam["client_id"])
    if wz and wz["valued"]:                                     # na tym WZ mogły być inne ceny niż w cenniku
        cennik["waluta"] = wz["currency"]
        cennik["ceny"].setdefault(wz["currency"], {}).update(
            {l["rodzaj"]: float(l["price"]) for l in _json(wz["lines"]) if l.get("rodzaj") and l.get("price") is not None})
    return {"linie": linie, "cennik": cennik, "kg": round(sum(l["qty"] * l["kg_per_unit"] for l in linie), 3),
            "kg_fv": round(sum((l["qty_invoice"] or 0) * l["kg_per_unit"] for l in linie), 3),
            "faktura": (f or {}).get("invoice_no") or _numer_na_cmr(order_id, loading_id),
            "wz": {k: wz[k] for k in ("number", "valued", "currency", "total_value")} if wz else None,
            "przeszkoda": "Faktura jest w trakcie wystawiania. Poczekaj na numer albo ją wycofaj" if f and f["status"] != "wystawiona" else None}


def _poprzednie(order_id: str, loading_id: str, szt: Dict[str, int], numer: str) -> Dict[str, Any]:
    return {"szt": szt, "faktura": numer,
            "wz": query_all("SELECT id, number, lines, total_value, valued, currency FROM wz_documents WHERE source_id=%s AND loading_id=%s "
                            "AND split_scope='wz_klienta' AND COALESCE(status,'')<>'anulowany'", (order_id, loading_id)),
            "hdi": query_all("SELECT id, number, header, items, totals FROM hdi_documents WHERE order_id=%s AND loading_id=%s "
                             "AND scope='fv' AND COALESCE(status,'')<>'anulowany'", (order_id, loading_id)),
            "cmr": query_all(_CMR, (order_id, loading_id))}


@atomic_operation
def zmien(loading_id: str, order_id: str, cel_kg: float, szt_fv: Optional[Dict[str, int]] = None,
          operator: str = "", korekta: bool = False, ceny_wz: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """`korekta` = biuro potwierdziło, że wystawioną fakturę koryguje do zera."""
    poz = query_one("SELECT wz_status, document_snapshot FROM loading_orders WHERE loading_id=%s AND order_id=%s FOR UPDATE",
                    (loading_id, order_id))
    if not poz:
        raise HTTPException(404, "Zamówienie nie należy do tego kursu")
    if poz["wz_status"] != "wystawiony" or not poz["document_snapshot"]:
        raise HTTPException(409, "Papiery tego odbiorcy nie są jeszcze wystawione. Podział wybierz w Papierach kursu")
    from app.services.faktury_zbiorcze_service import na_fakturach
    zbiorcza = na_fakturach(loading_id, order_id)
    if zbiorcza:
        raise HTTPException(409, f"Ta dostawa jest na fakturze {zbiorcza} z działu Faktury, więc podziału nie można już zmienić")
    f = _aktywna_faktura(loading_id, order_id)
    if f and f["status"] != "wystawiona":
        raise HTTPException(409, "Faktura jest w trakcie wystawiania. Poczekaj na numer albo ją wycofaj")
    # Na papierach może być jeszcze numer faktury wystawionej ręcznie obok naszej.
    numer = max((f or {}).get("invoice_no") or "", _numer_na_cmr(order_id, loading_id), key=lambda n: (bool(n), n.count(",")))
    if numer and not korekta:
        raise HTTPException(409, f"Faktura {numer} jest już wystawiona. Potwierdź, że korygujesz ją do zera w Subiekcie")
    with shipment.shipment_context(order_id, loading_id) as wysylka:
        linie = [l for l in wysylka["lines"] if not l.get("usluga") and int(l["qty"] or 0) > 0]
        szt = faktury._sztuki(linie, cel_kg, szt_fv)
        if all(int(l.get("qty_invoice") or 0) == szt[l["id"]] for l in linie):
            raise HTTPException(409, "Podział jest taki sam jak na wystawionych papierach")
        przed = {l["id"]: int(l.get("qty_invoice") or 0) for l in linie}
        execute("INSERT INTO zmiany_podzialu (id, loading_id, order_id, przed, kto) VALUES (%s,%s,%s,%s::jsonb,%s)",
                (cuid(), loading_id, order_id, json.dumps(_poprzednie(order_id, loading_id, przed, numer), default=str), operator))
        for l in linie:
            l["qty_invoice"] = szt[l["id"]]
        if f:
            execute("UPDATE faktury_subiekt SET status='korygowana' WHERE id = ANY(%s)", (f["ids"],))
        wz = _wz(order_id, ceny_wz, operator)
        hdi = _hdi(order_id, loading_id)
        cmr = _cmr(order_id, loading_id)
        execute("UPDATE loading_orders SET faktura_nr='' WHERE loading_id=%s AND order_id=%s", (loading_id, order_id))
        if not any(szt.values()):
            _usun_stare(loading_id, order_id)                   # nowej faktury nie będzie, więc nic starej nie zastąpi
        kg_fv = round(sum(szt[l["id"]] * float(l["kg_per_unit"] or 0) for l in linie), 3)
    logger.info("podzial.zmieniony_po_wystawieniu", extra={
        "loading_id": loading_id, "order_id": order_id, "kto": operator, "przed": przed, "po": szt,
        "faktura": numer})
    return {"kg_fv": kg_fv, "szt": szt, "wz": wz, "hdi": hdi, "cmr": cmr, "do_korekty": numer or None}


def _wz(order_id: str, ceny_wz: Optional[Dict[str, Any]], operator: str) -> Optional[Dict[str, Any]]:
    jest = papiery._istniejacy("WZ", order_id, papiery._SCOPE_WZ_KLIENTA)
    if not papiery._ma_czesc_niefakturowana(order_id):
        if jest:
            with transaction() as conn:
                cx_execute(conn, "UPDATE wz_documents SET status='anulowany' WHERE id=%s", (jest["id"],))
                papiery.wyprowadz_wz_poza_serie_cx(conn, jest["id"])
        return None
    if jest:
        order = papiery._zamowienie(order_id)
        items = papiery._scal_pozycje_cennikowe(papiery._pozycje_niefakturowane(order, shipment.require_current(order_id)["lines"]))
        nowe, _ = papiery.build_wz_lines(items, valued=False)
        nowe += towary_service.linie_wz(order, papiery._towary_na_wz(order_id))
        lines, total = papiery._zachowaj_wpisane(jest["lines"], nowe)
        # Pozycja bez ceny (np. indyk, który dotąd był na fakturze) = WZ niewyceniony, nie zaniżona kwota.
        execute("UPDATE wz_documents SET lines=%s::jsonb, total_value=%s, valued = valued AND %s WHERE id=%s",
                (json.dumps(lines), total, all(l.get("price") is not None for l in lines), jest["id"]))
        wynik = {"id": jest["id"], "number": jest["number"]}
    else:
        wynik = papiery.wystaw_wz_klienta(order_id)
    if ceny_wz:
        from app.services import ceny_wz_service
        ceny_wz_service.nadaj(wynik["id"], papiery._zamowienie(order_id)["client_id"], ceny_wz, operator)
    return query_one("SELECT id, number, valued, total_value, currency FROM wz_documents WHERE id=%s", (wynik["id"],))


def _hdi(order_id: str, loading_id: str) -> Optional[Dict[str, Any]]:
    """HDI do faktury powstaje na życzenie: istniejące przeliczamy, nowego nie dokładamy."""
    h = query_one("SELECT id, number, header FROM hdi_documents WHERE order_id=%s AND loading_id=%s AND scope=%s "
                  "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at LIMIT 1", (order_id, loading_id, hdi_service.ZAKRES_FV))
    if not h:
        return None
    if not papiery._ma_czesc_fakturowana(order_id):
        hdi_service.anuluj_hdi(h["id"])
        return None
    d = hdi_service.build_hdi(order_id, hdi_service.ZAKRES_FV)
    stary = _json(h["header"]) or {}
    naglowek = {**hdi_service._zachowaj_numer_auta(d["header"], stary),
                **{k: stary[k] for k in ("shipment_date",) if stary.get(k)}}
    execute("UPDATE hdi_documents SET header=%s::jsonb, items=%s::jsonb, totals=%s::jsonb, incomplete=%s WHERE id=%s",
            (json.dumps(naglowek), json.dumps(d["items"]), json.dumps(d["totals"]), d["incomplete"], h["id"]))
    return {"id": h["id"], "number": h["number"], "totals": d["totals"]}


def _cmr(order_id: str, loading_id: str) -> List[Dict[str, Any]]:
    """Adresy, przewoźnik i daty zostają z wystawionego listu; zmienia się towar do faktury i załączniki."""
    ma_fv = papiery._ma_czesc_fakturowana(order_id)
    # Razem z anulowanymi: część do faktury może wrócić i wtedy list dostaje swój dawny numer.
    listy = query_all("SELECT id, number, scope, payload, carrier_id FROM cmr_documents WHERE order_id=%s AND loading_id=%s ORDER BY created_at",
                      (order_id, loading_id))
    wynik = []
    for c in listy:
        if c["scope"] == cmr_service.ZAKRES_FV and not ma_fv:
            execute("UPDATE cmr_documents SET status='anulowany' WHERE id=%s", (c["id"],))
            continue
        nowy = cmr_service.build_cmr(order_id, {}, c["scope"])["payload"]
        p = _json(c["payload"])
        p.update(goods=nowy["goods"], gross_kg=nowy["gross_kg"],
                 attachments={**(p.get("attachments") or {}), "hdi_number": nowy["attachments"]["hdi_number"], "invoice_no": ""})
        execute("UPDATE cmr_documents SET payload=%s::jsonb, status='wystawiony' WHERE id=%s", (json.dumps(p), c["id"]))
        wynik.append({"id": c["id"], "number": c["number"], "scope": c["scope"], "kg": p["gross_kg"]})
    if ma_fv and listy and not any(c["scope"] == cmr_service.ZAKRES_FV for c in listy):
        wzor = next((c for c in listy if c["scope"] == cmr_service.ZAKRES_CALOSC), {})
        p = _json(wzor.get("payload")) or {}
        c = cmr_service.generate_cmr(order_id, {"carrier_id": wzor.get("carrier_id"), "plate": (p.get("carrier") or {}).get("plate") or "",
                                                "instructions": p.get("instructions")}, scope=cmr_service.ZAKRES_FV)
        wynik.append({"id": c["id"], "number": c["number"], "scope": c["scope"], "kg": c["payload"]["gross_kg"]})
    return wynik


def stare_numery(loading_id: str, order_id: str) -> List[str]:
    """Faktury tej wysyłki, które po zmianach podziału biuro koryguje do zera."""
    return [r["nr"] for r in query_all("SELECT przed->>'faktura' AS nr, max(created_at) FROM zmiany_podzialu WHERE loading_id=%s AND order_id=%s "
                                       "AND COALESCE(przed->>'faktura','')<>'' GROUP BY 1 ORDER BY 2 DESC", (loading_id, order_id))]


def czeka_na_fakture(loading_id: str, order_id: str) -> bool:
    """Podział zmieniono po wystawieniu, a nowa faktura nie ma jeszcze numeru."""
    return bool(query_one("SELECT 1 AS x FROM zmiany_podzialu WHERE loading_id=%s AND order_id=%s LIMIT 1", (loading_id, order_id))) \
        and not _numer_na_cmr(order_id, loading_id)


def dla_kursu(loading_id: str) -> Dict[str, Dict[str, Any]]:
    """Zamówienia kursu po zmianie podziału: co skorygować i jaką fakturę jeszcze wystawić."""
    wynik = {}
    for r in query_all("SELECT DISTINCT order_id FROM zmiany_podzialu WHERE loading_id=%s", (loading_id,)):
        oid = r["order_id"]
        linie = faktury.widok_linii(faktury._pozycja_kursu(loading_id, oid), oid)
        szt = {l["id"]: l["qty_invoice"] or 0 for l in linie}
        wynik[oid] = {"stare": stare_numery(loading_id, oid), "szt": szt,
                      "kg": round(sum(szt[l["id"]] * l["kg_per_unit"] for l in linie), 3),
                      "czeka": any(szt.values()) and czeka_na_fakture(loading_id, oid)}
    return wynik


def _pojedyncze(numery: List[str]) -> List[str]:
    """„FS 1, FS 2” to dwie faktury; zapis z jednym wspólnym numerem też zostaje na liście."""
    return list(dict.fromkeys(n for nr in numery for n in (nr, *(x.strip() for x in nr.split(",")))))


def _usun_stare(loading_id: str, order_id: str, nowy: str = "") -> None:
    from app.services.rozliczenia_service import usun_dokument
    klient = papiery._zamowienie(order_id)["client_id"]
    for nr in _pojedyncze(stare_numery(loading_id, order_id)):
        # Tylko faktura samej tej wysyłki; wspólna z innym zamówieniem zostaje do decyzji biura.
        for d in query_all("SELECT id, kurs_zamowienia FROM rozl_dokumenty WHERE client_id=%s AND zrodlo='kurs' AND numer=%s "
                           "AND usuniety_at IS NULL", (klient, nr)):
            if nr != nowy and {k.split("#")[0] for k in _json(d["kurs_zamowienia"]) or {}} == {f"{loading_id}/{order_id}"}:
                usun_dokument(d["id"], POWOD, "MES")


@atomic_operation
def wpisz_numer(loading_id: str, order_id: str, numer: str) -> Dict[str, Any]:
    """Nowa faktura po zmianie podziału ma numer (z Subiekta albo wpisany ręcznie): na CMR i do rozrachunków w miejsce starej."""
    from app.services.rozliczenia_service import zapisz_fv_z_kursu
    numer = (numer or "").strip()
    query_one("SELECT 1 AS x FROM loading_orders WHERE loading_id=%s AND order_id=%s FOR UPDATE", (loading_id, order_id))
    if not numer:
        raise HTTPException(400, "Wpisz numer nowej faktury")
    if numer in _pojedyncze(stare_numery(loading_id, order_id)):
        raise HTTPException(409, f"{numer} to faktura do korekty. Wpisz numer nowej")
    if not czeka_na_fakture(loading_id, order_id):
        raise HTTPException(409, "Te papiery nie czekają na nową fakturę")
    kg = dla_kursu(loading_id)[order_id]["kg"]
    if kg <= 0:
        raise HTTPException(409, "Po zmianie podziału wszystko jest na WZ, więc nowej faktury nie ma")
    for c in query_all(_CMR, (order_id, loading_id)):
        p = _json(c["payload"])
        p["attachments"] = {**(p.get("attachments") or {}), "invoice_no": numer}
        execute("UPDATE cmr_documents SET payload=%s::jsonb WHERE id=%s", (json.dumps(p), c["id"]))
    execute("UPDATE loading_orders SET faktura_nr=%s WHERE loading_id=%s AND order_id=%s", (numer, loading_id, order_id))
    _usun_stare(loading_id, order_id, numer)
    zapisz_fv_z_kursu(loading_id, [{"order_id": order_id, "invoice_no": numer, "kg": kg}])
    return {"invoice_no": numer, "kg": kg}


def po_nowej_fakturze(loading_id: str, order_id: str) -> bool:
    """Subiekt oddał numer. Zwykła faktura z papierów kursu nic tu nie zmienia."""
    nowa = query_one("SELECT invoice_no FROM faktury_subiekt WHERE loading_id=%s AND order_id=%s AND status='wystawiona' "
                     "ORDER BY created_at DESC LIMIT 1", (loading_id, order_id))
    if not nowa or not czeka_na_fakture(loading_id, order_id):
        return False
    wpisz_numer(loading_id, order_id, nowa["invoice_no"])
    faktury.dopisz_kwoty(loading_id)
    return True
