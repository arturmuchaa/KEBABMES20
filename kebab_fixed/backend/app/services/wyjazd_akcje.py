"""Akcje biura przy wyjeździe w planerze: zmniejsz zamówienie o brakujące sztuki
albo przełóż dzień wyjazdu (właściciel 31.12.2026)."""
from __future__ import annotations

import logging
from datetime import date, timedelta
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import atomic_operation, cx_execute, cx_query_all, cx_query_one, query_all, transaction

logger = logging.getLogger(__name__)


def _zamowienie(order_id: str) -> Dict[str, Any]:
    from app.services.orders_service import get_order
    o = get_order(order_id)
    if not o:
        raise HTTPException(404, "Zamówienie nie znalezione")
    return o


def _pilnuj_edycji(o: Dict[str, Any]) -> None:
    from app.services import order_split_service
    if (o.get('status') or '') not in ('draft', 'confirmed'):
        raise HTTPException(409, "Zmienić można tylko zamówienie niezrealizowane")
    order_split_service.odmow_edycji_gdy_dokumenty_wystawione(o['id'])


def _brak(l: Dict[str, Any]) -> int:
    na_szt = float(l.get('kg_per_unit') or 0)
    return round(float((l.get('fulfillment') or {}).get('remaining_kg') or 0) / na_szt) if na_szt else 0


def _najwczesniej() -> Optional[str]:
    """Pierwszy wyjazd, na który brakujące sztuki zdążą z masowaniem, produkcją i mrożeniem."""
    from app.services import planowanie_service as plan
    from app.services.planowanie.terminy import termin
    dzis = plan._dzis()
    kal = plan.wczytaj_kalendarz(dzis, dzis + timedelta(days=40))
    for i in range(1, 31):
        d = dzis + timedelta(days=i)
        if termin(d, kal, dzis).masowanie is not None:
            return d.isoformat()
    return None


def braki(order_id: str) -> Dict[str, Any]:
    o = _zamowienie(order_id)
    w_planie = {r['id']: int(r['n']) for r in query_all(
        """SELECT pl.client_order_line_id AS id, SUM(GREATEST(0, pl.qty - COALESCE(pl.qty_done, 0))) AS n
           FROM production_plan_lines pl JOIN production_plans p ON p.id = pl.plan_id
           WHERE pl.client_order_id = %s AND p.status IN ('draft', 'active') AND pl.client_order_line_id IS NOT NULL
           GROUP BY 1""", (order_id,))}
    blokada = None
    try:
        _pilnuj_edycji(o)
    except HTTPException as e:
        blokada = str(e.detail)
    return {
        'orderId': o['id'], 'orderNo': o.get('order_no') or '', 'klient': o.get('client_name') or '',
        'wyjazd': str(o.get('delivery_date') or '')[:10], 'blokada': blokada, 'najwczesniej': _najwczesniej(),
        'linie': [{'lineId': l['id'], 'nazwa': ' '.join(x for x in (l.get('product_type_name'), l.get('recipe_name')) if x),
                   'kgPerUnit': float(l.get('kg_per_unit') or 0), 'zamowiono': int(l.get('qty') or 0),
                   'brak': _brak(l), 'wPlanie': w_planie.get(l['id'], 0)} for l in o['lines'] if _brak(l) > 0],
    }


def _zdejmij_z_kartonow(order_id: str, ile: Dict[str, int], linie: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Najpierw sztuki bez kartonu; potem karton z dokładnie tą ilością, potem od
    najnowszego. Tylko kartony nietknięte — z mroźni i z auta nic nie znika."""
    from app.models.orders import PalletDto, PalletItemDto
    from app.services import pallets_service
    with transaction() as conn:
        rows = cx_query_all(conn, """SELECT p.id, p.pallet_no, p.carton_no, p.notes, p.status, i.order_line_id, i.qty,
                   EXISTS (SELECT 1 FROM finished_units u WHERE u.pallet_id = p.id) AS sztuki
            FROM order_pallets p LEFT JOIN order_pallet_items i ON i.pallet_id = p.id
            WHERE p.order_id = %s ORDER BY p.pallet_no DESC FOR UPDATE OF p""", (order_id,))
    karty: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        k = karty.setdefault(r['id'], {**r, 'items': {}})
        if r['order_line_id']:
            k['items'][r['order_line_id']] = k['items'].get(r['order_line_id'], 0) + int(r['qty'])
    zmienione: Dict[str, int] = {}
    for lid, n in ile.items():
        zostalo = n - max(0, int(linie[lid]['qty']) - sum(k['items'].get(lid, 0) for k in karty.values()))
        wolne = [k for k in karty.values() if k['items'].get(lid) and (k['status'] or 'created') == 'created' and not k['sztuki']]
        for k in sorted(wolne, key=lambda k: k['items'][lid] != zostalo):
            if zostalo <= 0:
                break
            z = min(zostalo, k['items'][lid])
            k['items'][lid] -= z
            zostalo -= z
            zmienione[k['id']] = zmienione.get(k['id'], 0) + z
        if zostalo > 0:
            raise HTTPException(409, f"Z pozycji {float(linie[lid]['kg_per_unit']):g} kg {linie[lid].get('recipe_name') or ''} "
                                     f"{zostalo} szt. jest rozpisane na kartony w mroźni albo już pakowane. Popraw najpierw te kartony.")
    if not zmienione:
        return []
    pallets_service.save_pallets(order_id, [
        PalletDto(id=k['id'], pallet_no=k['pallet_no'], notes=k['notes'] or '',
                  items=[PalletItemDto(order_line_id=lid, qty=q) for lid, q in k['items'].items() if q > 0])
        for k in karty.values()])
    with transaction() as conn:        # wydrukowana kartka ma starą ilość → „nowa kartka” w biurze
        cx_execute(conn, "UPDATE order_pallets SET wspolny_at = clock_timestamp() WHERE id = ANY(%s)", (list(zmienione),))
    return [{'kartonNo': karty[i]['carton_no'], 'zabrano': n, 'zostalo': sum(karty[i]['items'].values())}
            for i, n in zmienione.items()]


@atomic_operation
def zmniejsz(order_id: str, ile: Dict[str, int]) -> Dict[str, Any]:
    """Zdejmij z zamówienia brakujące sztuki: z pozycji i z rozpisu kartonów, razem albo wcale."""
    from app.models.orders import ClientOrderCreate, OrderLineCreate
    from app.services import orders_service
    with transaction() as conn:
        cx_query_one(conn, "SELECT id FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
    o = _zamowienie(order_id)
    _pilnuj_edycji(o)
    linie = {l['id']: l for l in o['lines']}
    ile = {k: int(v) for k, v in ile.items() if int(v) != 0}
    if not ile:
        raise HTTPException(400, "Wybierz, ile sztuk zdjąć")
    for lid, n in ile.items():
        if lid not in linie or n < 0 or n > _brak(linie[lid]):
            raise HTTPException(409, "Braki w tym zamówieniu się zmieniły. Otwórz okno jeszcze raz.")
    if all(int(l['qty']) - ile.get(l['id'], 0) <= 0 for l in o['lines']):
        raise HTTPException(409, "W zamówieniu nic by nie zostało. Przełóż wyjazd albo usuń zamówienie.")
    kartony = _zdejmij_z_kartonow(order_id, ile, linie)
    orders_service.update_order(order_id, ClientOrderCreate(
        client_id=o['client_id'], order_date=str(o.get('order_date') or '')[:10],
        delivery_date=str(o.get('delivery_date') or '')[:10], notes=o.get('notes') or '',
        lines=[OrderLineCreate(id=l['id'], qty=int(l['qty']) - ile.get(l['id'], 0), kg_per_unit=float(l['kg_per_unit']),
                               product_type_id=l.get('product_type_id') or '', product_type_name=l.get('product_type_name') or '',
                               recipe_id=l.get('recipe_id') or '', recipe_name=l.get('recipe_name') or '',
                               packaging_id=l.get('packaging_id') or '', packaging_name=l.get('packaging_name') or '')
               for l in o['lines'] if int(l['qty']) - ile.get(l['id'], 0) > 0]))
    logger.info("order.reduced_by_missing", extra={"order_id": order_id, "ile": ile, "kartony": kartony})
    return {'ok': True, 'kartony': kartony}


def przeloz(order_id: str, data: str) -> Dict[str, Any]:
    from app.services.planowanie_service import _dzis
    try:
        d = date.fromisoformat(data or '')
    except ValueError:
        raise HTTPException(400, "Podaj datę wyjazdu")
    if d < _dzis():
        raise HTTPException(400, "Data wyjazdu już minęła")
    _pilnuj_edycji(_zamowienie(order_id))
    with transaction() as conn:
        cx_execute(conn, "UPDATE client_orders SET delivery_date=%s WHERE id=%s AND status IN ('draft','confirmed')",
                   (d.isoformat(), order_id))
    logger.info("order.delivery_moved", extra={"order_id": order_id, "wyjazd": d.isoformat()})
    return {'ok': True, 'wyjazd': d.isoformat()}
