"""„Powiadom magazyn” (właściciel 31.12.2026): podjechał TIR, biuro wybiera zamówienia i kolejność załadunku.

Zamówienia i kolejność mieszkają tam, gdzie zawsze (`vehicle_loading_orders`); tu jest tylko dzwonek:
kto wezwał, uwagi i czy magazyn odebrał."""
from __future__ import annotations

from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import atomic_operation, execute, query_all, query_one
from app.logging_config import get_logger
from app.services import vehicle_loading_service as auta
from app.utils.ids import cuid

logger = get_logger(__name__)

_SQL = """SELECT w.vehicle_id, w.id, w.uwagi, w.wezwal, w.wezwano_at, w.odebral, w.odebrano_at, v.name AS auto, v.plate
            FROM wezwania_zaladunku w JOIN vehicles v ON v.id=w.vehicle_id
           WHERE EXISTS (SELECT 1 FROM vehicle_loading_orders x WHERE x.vehicle_id=w.vehicle_id)"""


@atomic_operation
def powiadom(vehicle_id: str, order_ids: List[str], uwagi: str, kto: str) -> Dict[str, Any]:
    ids = list(dict.fromkeys(order_ids or []))
    if not ids:
        raise HTTPException(400, "Wybierz zamówienia, które mają jechać tym autem")
    query_one("SELECT id FROM vehicles WHERE id=%s FOR UPDATE", (vehicle_id,))
    byly = [r["order_id"] for r in query_all("SELECT order_id FROM vehicle_loading_orders WHERE vehicle_id=%s", (vehicle_id,))]
    for oid in byly:
        if oid not in ids:
            auta.remove_order(vehicle_id, oid, kto)
    for oid in ids:
        if oid not in byly:
            auta.add_order(vehicle_id, oid, kto)
    auta.reorder(vehicle_id, ids, kto)
    execute("""INSERT INTO wezwania_zaladunku (vehicle_id, id, uwagi, wezwal) VALUES (%s,%s,%s,%s)
               ON CONFLICT (vehicle_id) DO UPDATE SET id=EXCLUDED.id, uwagi=EXCLUDED.uwagi, wezwal=EXCLUDED.wezwal,
                   wezwano_at=now(), odebral='', odebrano_at=NULL""", (vehicle_id, cuid(), str(uwagi or "").strip()[:200], kto))
    logger.info("zaladunek.wezwanie", extra={"vehicle_id": vehicle_id, "orders": len(ids)})
    return dla_aut()[vehicle_id]


def odbierz(vehicle_id: str, kto: str) -> Dict[str, Any]:
    execute("UPDATE wezwania_zaladunku SET odebral=%s, odebrano_at=now() WHERE vehicle_id=%s AND odebrano_at IS NULL", (kto or "magazyn", vehicle_id))
    return {"ok": True}


def _pelne(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    zam: Dict[str, List[Dict[str, Any]]] = {}
    for r in query_all("""SELECT x.vehicle_id, o.id, o.order_no AS numer, o.client_name AS klient, o.total_units AS szt, o.total_kg::float AS kg
                            FROM vehicle_loading_orders x JOIN client_orders o ON o.id=x.order_id
                           WHERE x.vehicle_id = ANY(%s) ORDER BY x.position, o.order_no""", ([r["vehicle_id"] for r in rows],)) if rows else []:
        zam.setdefault(r.pop("vehicle_id"), []).append(r)
    return [{**{k: v.isoformat() if hasattr(v, "isoformat") else v for k, v in r.items()}, "zamowienia": zam.get(r["vehicle_id"], [])} for r in rows]


def oczekujace() -> List[Dict[str, Any]]:
    return _pelne(query_all(_SQL + " AND w.odebrano_at IS NULL ORDER BY w.wezwano_at"))


def dla_aut() -> Dict[str, Dict[str, Any]]:
    """Dla biura: czy magazyn odebrał powiadomienie. Zamknięty kurs zdejmuje zamówienia z auta, więc wpis znika sam."""
    return {r["vehicle_id"]: r for r in _pelne(query_all(_SQL))}
