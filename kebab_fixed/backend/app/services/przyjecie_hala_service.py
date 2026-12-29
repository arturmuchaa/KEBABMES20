"""Przyjęcie dostawy na magazynie (HMI) — właściciel 25.12.2026.

Biuro wpisuje dostawę z dokumentów kierowcy, magazyn dostaje sygnał, widzi co
przyjechało, mierzy temperatury, przyjmuje towar i podpisuje kartę 1.1.1
(„Wykonał”). Podpis „Sprawdził” składa biuro.

Zasady:
  * temperatury i ocena trafiają do `reception_checks` — ta sama karta 1.1.1,
    którą dotąd uzupełniało biuro; drugi zapis tych samych liczb by się rozjechał;
  * hala NICZEGO nie zmienia w dokumencie, stanie surowca ani saldzie nośników;
  * brak przyjęcia na hali nie blokuje rozbioru (dostawa o 6 rano nie czeka).
"""
from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import cx_execute_returning, query_all, query_one, transaction
from app.logging_config import get_logger
from app.models.reception_checks import PrzyjecieHalaIn
from app.services import reception_checks_service as kontrola
from app.services import signatures_service as podpisy
from app.utils.ids import now_iso

logger = get_logger(__name__)

PROG_KEY = "przyjecie_hala_od"

#: Tyle dni wstecz dostawa może jeszcze wołać magazyn. Starsza, wpisana przez
#: biuro z datą wsteczną, dawno stoi w chłodni — mruganie byłoby szumem.
OKNO_DNI = 2

_CZEKA = """
      h.reception_id IS NULL
  AND r.received_date BETWEEN CURRENT_DATE - %s::int AND CURRENT_DATE + 1
  AND (%s::timestamptz IS NULL OR r.created_at::timestamptz >= %s::timestamptz)
  AND EXISTS (SELECT 1 FROM raw_batches b WHERE b.reception_id = r.id
                 AND COALESCE(b.status,'') <> 'cancelled')
  -- Biuro wpisało całą kontrolę samo (panel nie działał) — nie ma czego robić.
  AND (c.visual IS NULL OR c.temp_chamber IS NULL OR c.temp_meat IS NULL
       OR c.kg_match IS NULL OR c.verdict IS NULL)
"""


def _prog():
    row = query_one("SELECT value FROM app_settings WHERE key=%s", (PROG_KEY,))
    return (row or {}).get("value") or None


def _czekajace() -> List[Dict[str, Any]]:
    prog = _prog()
    return query_all(
        f"""SELECT r.* FROM receptions r
              LEFT JOIN reception_hall h ON h.reception_id = r.id
              LEFT JOIN reception_checks c ON c.reception_id = r.id
             WHERE {_CZEKA} ORDER BY r.created_at::timestamptz""",
        (OKNO_DNI, prog, prog))


def _hala_dto(h: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "acceptedAt": h["accepted_at"].isoformat(), "acceptedBy": h["accepted_by"],
        "verdict": h["verdict"], "retE2": int(h["ret_e2"]), "retH1": int(h["ret_h1"]),
        "checked": h["checked"],
    }


def _numery(reception_id: str) -> List[Dict[str, Any]]:
    numery = query_all(
        """SELECT b.*, t.name AS material, t.category
             FROM raw_batches b LEFT JOIN raw_material_types t ON t.id = b.material_type_id
            WHERE b.reception_id=%s AND COALESCE(b.status,'') <> 'cancelled'
            ORDER BY b.internal_batch_seq""", (reception_id,))
    partie: Dict[str, list] = {}
    for p in query_all("SELECT * FROM reception_supplier_batches WHERE reception_id=%s ORDER BY seq",
                       (reception_id,)):
        partie.setdefault(p["raw_batch_id"] or "", []).append({
            "no": p["supplier_batch_no"], "kg": float(p["kg"]) if p["kg"] else None,
            "expiryDate": str(p["expiry_date"] or "")[:10]})
    return [{
        "id": b["id"], "no": b["internal_batch_no"], "material": b["material"] or "",
        "category": b["category"], "storageState": b["storage_state"],
        "kg": float(b["kg_received"] or 0), "containers": int(b["containers_count"] or 0),
        "palletsH1": int(b["pallets_h1"] or 0), "palletsOther": int(b["pallets_other"] or 0),
        "otherKind": b["pallets_other_kind"], "expiryDate": str(b["expiry_date"] or "")[:10],
        "supplierBatches": partie.get(b["id"], []),
    } for b in numery]


def _dostawa(r: Dict[str, Any]) -> Dict[str, Any]:
    numery = _numery(r["id"])
    return {
        "id": r["id"], "no": r["reception_no"], "supplier": r["supplier_name"] or "",
        "hdiNo": r["hdi_no"] or "", "documentNo": r["document_no"] or "", "notes": r["notes"] or "",
        "receivedDate": str(r["received_date"])[:10], "createdAt": r["created_at"],
        "kg": sum(n["kg"] for n in numery), "containers": sum(n["containers"] for n in numery),
        "palletsH1": sum(n["palletsH1"] for n in numery),
        "palletsOther": sum(n["palletsOther"] for n in numery),
        "otherKind": next((n["otherKind"] for n in numery if n["otherKind"]), None),
        "batches": numery,
    }


def lista() -> Dict[str, Any]:
    przyjete = query_all(
        """SELECT r.*, h.reception_id AS hala FROM reception_hall h JOIN receptions r ON r.id = h.reception_id
            WHERE (h.accepted_at AT TIME ZONE 'Europe/Warsaw')::date = (now() AT TIME ZONE 'Europe/Warsaw')::date
            ORDER BY h.accepted_at DESC""")
    out = [_dostawa(r) for r in przyjete]
    return {"czekaja": [_dostawa(r) for r in _czekajace()], "przyjete": dolacz_hale(out, czeka=False)}


#: Ile dni wstecz magazyn widzi zapisane przyjęcia; starsze są w biurze.
HISTORIA_DNI = 14


def historia() -> List[Dict[str, Any]]:
    """Zapisane przyjęcia do podglądu na panelu: dostawa, partie i wynik kontroli. Bez czekających."""
    czekaja = [r["id"] for r in _czekajace()]
    wiersze = query_all(
        """SELECT r.*, c.temp_meat, c.temp_chamber, c.visual, c.kg_match, c.verdict,
                  c.nc_description, c.nc_action
             FROM receptions r
             LEFT JOIN reception_checks c ON c.reception_id = r.id
             LEFT JOIN reception_hall h ON h.reception_id = r.id
            WHERE r.received_date BETWEEN CURRENT_DATE - %s::int AND CURRENT_DATE + 1
              AND r.id <> ALL(%s)
              AND EXISTS (SELECT 1 FROM raw_batches b WHERE b.reception_id = r.id
                             AND COALESCE(b.status,'') <> 'cancelled')
            ORDER BY r.received_date DESC, COALESCE(h.accepted_at, r.created_at::timestamptz) DESC""",
        (HISTORIA_DNI, czekaja))
    out = []
    for r in wiersze:
        d = _dostawa(r)
        d["check"] = {
            "tempMeat": None if r["temp_meat"] is None else float(r["temp_meat"]),
            "tempChamber": None if r["temp_chamber"] is None else float(r["temp_chamber"]),
            "visual": r["visual"], "kgMatch": r["kg_match"], "verdict": r["verdict"],
            "ncDescription": r["nc_description"] or "", "ncAction": r["nc_action"] or "",
        }
        out.append(d)
    return dolacz_hale(out, czeka=False)


def dolacz_hale(dostawy: List[Dict[str, Any]], czeka: bool = True) -> List[Dict[str, Any]]:
    """Dokłada wynik przyjęcia na magazynie — jednym zapytaniem na całą listę."""
    if not dostawy:
        return dostawy
    hala = {h["reception_id"]: _hala_dto(h) for h in query_all(
        """SELECT h.*, EXISTS (SELECT 1 FROM document_signatures s WHERE s.doc_type='reception_check'
                                  AND s.doc_id = h.reception_id AND s.role='sprawdzil'
                                  AND s.superseded_at IS NULL) AS checked
             FROM reception_hall h WHERE h.reception_id = ANY(%s)""", ([d["id"] for d in dostawy],))}
    czekaja = {r["id"] for r in _czekajace()} if czeka else set()
    for d in dostawy:
        d["hall"] = hala.get(d["id"])
        d["hallPending"] = d["id"] in czekaja
    return dostawy


def osoby() -> List[Dict[str, Any]]:
    """Kto może podpisać przyjęcie: ta sama lista co „Wykonał” w biurze."""
    return [{"id": o["id"], "name": o["documentName"]} for o in podpisy.eligible("wykonal")]


def przyjmij(reception_id: str, dto: PrzyjecieHalaIn) -> Dict[str, Any]:
    if "N" in (dto.visual, dto.kg_match, dto.verdict) and not dto.nc_action.strip():
        raise HTTPException(422, "Opisz, co jest nie tak i co zrobiono z towarem")
    rec = query_one("SELECT * FROM receptions WHERE id=%s", (reception_id,))
    if not rec:
        raise HTTPException(404, "Nie ma takiego przyjęcia")
    d = _dostawa(rec)
    if not d["batches"]:
        raise HTTPException(409, "Biuro anulowało tę dostawę")
    if query_one("SELECT 1 AS x FROM reception_hall WHERE reception_id=%s", (reception_id,)):
        raise HTTPException(409, "Ta dostawa jest już przyjęta")
    # PIN przed zapisem: pomyłka nie może zostawić dostawy przyjętej bez podpisu.
    osoba, wzor = podpisy.podpisujacy("wykonal", dto.worker_id, dto.pin)
    with transaction() as conn:
        # Najpierw wiersz hali: drugi panel przegrywa na kluczu głównym i nie
        # nadpisuje temperatur, które ktoś już zmierzył.
        nowy = cx_execute_returning(
            conn,
            """INSERT INTO reception_hall
                 (reception_id, accepted_at, accepted_by, verdict, ret_e2, ret_h1)
               VALUES (%s,%s,%s,%s,%s,%s)
               ON CONFLICT (reception_id) DO NOTHING RETURNING reception_id""",
            (reception_id, now_iso(), podpisy.nazwa_na_dokument(osoba), dto.verdict, dto.ret_e2, dto.ret_h1))
        if not nowy:
            raise HTTPException(409, "Ta dostawa jest już przyjęta")
        kontrola.zapisz_cx(conn, reception_id, dto)
    kontrola.po_zapisie(reception_id)
    podpisy.zloz("reception_check", reception_id, "wykonal", osoba, wzor)
    logger.info("reception.hall_accepted", extra={"reception_no": d["no"], "verdict": dto.verdict})
    return dolacz_hale([d], czeka=False)[0]
