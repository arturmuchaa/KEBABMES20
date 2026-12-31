"""„Wystaw dokumenty przed załadunkiem” (właściciel 22.12.2026).

To samo okno co Papiery kursu, tylko zanim magazyn zeskanuje: odpowiedź ma kształt
kursu z jednym odbiorcą, a kilogramy idą z zamówienia. Stanu magazynu nic tu nie
rusza; numery i fakturę przejmuje potem pierwszy zakończony kurs.
"""
import json
from typing import Any, Dict, Optional, Tuple

from fastapi import HTTPException

from app.db import atomic_operation, execute, query_all, query_one
from app.logging_config import get_logger
from app.services import ceny_wz_service, faktury_subiekt_service, order_split_service, towary_service
from app.services import split_documents_service as dokumenty

logger = get_logger(__name__)


def przeszkoda(order_id: str) -> Tuple[Optional[str], Optional[str]]:
    """(dlaczego nie można wystawić przed załadunkiem, kurs do otwarcia)."""
    o = query_one("SELECT status FROM client_orders WHERE id=%s", (order_id,))
    if not o:
        raise HTTPException(404, "Zamówienie nie znalezione")
    kurs = query_one("SELECT lo.loading_id FROM loading_orders lo JOIN loadings l ON l.id=lo.loading_id "
                     "WHERE lo.order_id=%s ORDER BY l.finished_at DESC, l.id LIMIT 1", (order_id,))
    if kurs:
        return "Auto jest już załadowane. Dokumenty wystaw z papierów kursu.", kurs["loading_id"]
    if o["status"] in ("done", "cancelled"):
        return "Zamówienie jest zamknięte.", None
    if o["status"] == "draft":
        return "Zamówienie jest szkicem. Najpierw je potwierdź.", None
    if dokumenty._bez_zaladunku(order_id):
        return None, None
    wz = query_one("SELECT number FROM wz_documents WHERE source_type='order' AND source_id=%s "
                   "AND COALESCE(status,'')<>'anulowany' AND NOT przed_zaladunkiem ORDER BY created_at LIMIT 1", (order_id,))
    if wz:
        return f"Zamówienie ma już dokument wydania {wz['number']}.", None
    return "Magazyn właśnie ładuje to zamówienie. Dokumenty wystawisz z papierów kursu, gdy skończy.", None


def widok(order_id: str) -> Dict[str, Any]:
    from app.services import ujecie_kartonu_service
    from app.services.loading_service import POLA_KLIENTA, pytania_papierow, wstepne_dane_cmr
    powod, kurs_id = przeszkoda(order_id)
    o = query_one("SELECT o.id AS order_id, o.order_no, o.client_name, o.client_id, o.invoice_kg_target, o.papiery_przed, "
                  f"{POLA_KLIENTA} FROM client_orders o WHERE o.id=%s", (order_id,))
    linie = query_all("SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY position, id", (order_id,))
    kg = lambda warunek: round(sum(int(l["qty"] or 0) * float(l["kg_per_unit"] or 0) for l in linie if warunek(l)), 3)
    podzielone = all(l["qty_invoice"] is not None for l in linie if not l["usluga"])
    ma_fv = any(int(l["qty_invoice"] or 0) > 0 for l in linie if not l["usluga"])
    ma_wz = any(int(l["qty"] or 0) > int(l["qty_invoice"] or 0) for l in linie if not l["usluga"])
    towary = towary_service.wysylki(order_id, None, ma_fv)
    ma_wz = ma_wz or any(t["strona"] == "wz" for t in towary)
    # Papiery „do faktury” z poprzedniej wersji podziału nie są już częścią kompletu.
    zakres = "" if ma_fv else "AND COALESCE(scope,'calosc')<>'fv'"
    wz = query_all("SELECT id, number, doc_series, split_scope, valued FROM wz_documents WHERE source_type='order' AND source_id=%s "
                   "AND przed_zaladunkiem AND loading_id IS NULL AND COALESCE(status,'')<>'anulowany' ORDER BY created_at", (order_id,))
    hdi = query_all("SELECT id, number, scope FROM hdi_documents WHERE order_id=%s AND loading_id IS NULL "
                    f"AND header->>'preliminary'='true' AND COALESCE(status,'')<>'anulowany' {zakres} ORDER BY created_at", (order_id,))
    cmr = query_all("SELECT id, number, scope FROM cmr_documents WHERE order_id=%s AND loading_id IS NULL "
                    f"AND przed_zaladunkiem {zakres} ORDER BY created_at", (order_id,))
    klucz = faktury_subiekt_service.klucz_przed(order_id)
    wstepne = wstepne_dane_cmr(order_id)
    gotowe = (bool(cmr) or (o["papiery_przed"] or {}).get("cmr") is False) and podzielone and (bool(wz) or not ma_wz)
    return {
        "id": klucz, "plate": "", "finished_at": None, "printed_at": None,
        "przeszkoda": powod, "kurs_id": kurs_id, "transport": wstepne["transport"],
        "pozycje": [{
            **{k: o[k] for k in ("order_id", "order_no", "client_name", "client_id")},
            "rozliczenia_otwarte": bool(o["rozliczenia_otwarte"]), "saldo_na_wz": bool(o["saldo_na_wz"]), "saldo_zakres": o["saldo_zakres"],
            "wz_status": "wystawiony" if gotowe else "do_wystawienia",
            "kg_zaladowane": kg(lambda l: True), "kg_usluga": kg(lambda l: l["usluga"]),
            "zaladowano": [{"stock_id": "", "batch_no": None, "szt": int(l["qty"] or 0)} for l in linie],
            "kg_fv_podzial": float(o["invoice_kg_target"]) if o["invoice_kg_target"] is not None else None,
            "linie": faktury_subiekt_service.widok_linii({"document_snapshot": {"lines": linie}}, order_id),
            # Do wyboru w oknie: zanim biuro podzieli, towar podpowiadamy na fakturę.
            "towary": towary_service.do_papierow(order_id, None, o["client_id"]),
            "cennik": ceny_wz_service.do_papierow(o["client_id"]),
            **pytania_papierow(order_id, o["client_id"]),
            "faktura_nr": wstepne["faktura_nr"], "wz": wz, "hdi": hdi, "cmr": cmr, "palety": [],
            "ujecia": ujecie_kartonu_service.dla_papierow(order_id),
            "faktura": faktury_subiekt_service.do_druku(klucz, order_id),
        }],
    }


def wystaw(order_id: str, cel_kg: float, invoice_no: str, hdi_fv: bool, forma_cmr: Dict[str, Any],
            szt_fv: Optional[Dict[str, int]] = None, ceny_wz: Optional[Dict[str, Any]] = None, operator: str = "", z_cmr: bool = True) -> Dict[str, Any]:
    d = {"order_id": order_id, "cel_kg": cel_kg, "invoice_no": invoice_no, "szt_fv": szt_fv}
    faktury_subiekt_service.sprawdz_decyzje(faktury_subiekt_service.klucz_przed(order_id), [d])
    return _wystaw(order_id, cel_kg, invoice_no, hdi_fv, forma_cmr, d["szt_fv"], ceny_wz_service.sprawdz(ceny_wz), operator, z_cmr)


@atomic_operation
def _wystaw(order_id: str, cel_kg: float, invoice_no: str, hdi_fv: bool, forma_cmr: Dict[str, Any],
            szt_fv: Optional[Dict[str, int]] = None, ceny: Optional[Dict[str, Any]] = None, operator: str = "", z_cmr: bool = True) -> Dict[str, Any]:
    query_one("SELECT id FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
    powod, _ = przeszkoda(order_id)
    if powod:
        raise HTTPException(409, powod)
    order_split_service.zapisz_podzial(order_id, float(cel_kg or 0), przed_zaladunkiem=True, szt_fv=szt_fv)
    if not dokumenty._ma_czesc_niefakturowana(order_id) and query_one(
            "SELECT 1 AS x FROM wz_documents WHERE source_type='order' AND source_id=%s AND split_scope IS NOT NULL "
            "AND COALESCE(status,'')<>'anulowany' LIMIT 1", (order_id,)):
        dokumenty.anuluj_dokumenty_podzialu(order_id)       # poprawka na „całość na fakturę”: WZ przestaje istnieć
    logger.info("dokumenty_przed_zaladunkiem.wystaw", extra={"order_id": order_id, "cel_kg": float(cel_kg or 0)})
    nr_faktury = (invoice_no or "").strip() or forma_cmr.get("invoice_no") or ""
    plate = str(forma_cmr.get("plate") or "").strip().upper()
    execute("UPDATE client_orders SET papiery_przed=%s::jsonb WHERE id=%s", (json.dumps({
        "cmr": z_cmr, "faktura_nr": nr_faktury, "plate": plate, "carrier_id": forma_cmr.get("carrier_id") or "",
        "instructions": forma_cmr.get("instructions") or ""}), order_id))
    wynik = dokumenty.wystaw_przed_zaladunkiem(order_id, {**forma_cmr, "invoice_no": nr_faktury}, hdi_fv, z_cmr)
    if plate:
        execute("UPDATE hdi_documents SET header=jsonb_set(header,'{reg_number}',to_jsonb(%s::text)) WHERE order_id=%s "
                "AND loading_id IS NULL AND header->>'preliminary'='true'", (plate, order_id))
    if wynik["wz"]:
        o = query_one("SELECT client_id FROM client_orders WHERE id=%s", (order_id,))
        ceny_wz_service.nadaj(wynik["wz"]["id"], o["client_id"], ceny, operator)
    return wynik
