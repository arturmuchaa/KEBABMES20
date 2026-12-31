"""Co zostało do zrobienia przed wyjazdem zamówienia: brak towaru, kartony do
spakowania, sztuki bez rozpisu (kalendarz planera, właściciel 31.12.2026)."""
from __future__ import annotations

from collections import defaultdict
from typing import Any, Dict, List

from app.db import query_all

GOTOWE = ('cold_storage', 'loaded', 'shipped')


def stan_wyjazdow(zamowienia: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """`zamowienia` z `orders_service.list_orders` (linie z `fulfillment`)."""
    ids = [o['id'] for o in zamowienia]
    if not ids:
        return {}
    kartony: Dict[str, Dict[str, dict]] = defaultdict(dict)     # zamówienie → karton → stan
    linie: Dict[str, List[dict]] = defaultdict(list)
    for r in query_all(
            """SELECT p.id, p.order_id, p.status, COALESCE(p.wspolny_id, p.id) AS pudlo, i.order_line_id, i.qty,
                      EXISTS (SELECT 1 FROM carton_ujecia u WHERE u.pallet_id = p.id AND u.settled_at IS NULL) AS ujecie
               FROM order_pallets p JOIN order_pallet_items i ON i.pallet_id = p.id
               WHERE p.order_id = ANY(%s) AND i.qty > 0""", (ids,)):
        kartony[r['order_id']][r['id']] = r
        linie[r['order_line_id']].append(r)
    zeskanowane = {r['pallet_id']: float(r['kg']) for r in query_all(
        """SELECT u.pallet_id, SUM(u.weight_kg) AS kg FROM finished_units u JOIN order_pallets p ON p.id = u.pallet_id
           WHERE p.order_id = ANY(%s) GROUP BY u.pallet_id""", (ids,))}
    dopiete: Dict[str, List[dict]] = defaultdict(list)          # kartony magazynowe przypisane do zamówienia
    for r in query_all(
            """SELECT c.id, c.linked_order_id, c.status,
                      (c.cold_storage_at IS NOT NULL OR c.loaded_vehicle_id IS NOT NULL OR c.shipped_at IS NOT NULL) AS gotowy,
                      SUM(l.target_qty * l.kg_per_unit) AS kg,
                      SUM(GREATEST(0, l.target_qty - l.packed_qty) * l.kg_per_unit) AS zostalo
               FROM stock_cartons c JOIN stock_carton_lines l ON l.carton_id = c.id
               WHERE c.linked_order_id = ANY(%s) GROUP BY c.id""", (ids,)):
        dopiete[r['linked_order_id']].append(r)

    out: Dict[str, Dict[str, Any]] = {}
    for o in zamowienia:
        brak = otwarte_kg = bez = 0.0
        for l in o.get('lines') or []:
            na_szt = float(l.get('kg_per_unit') or 0)
            b = max(0.0, float((l.get('fulfillment') or {}).get('remaining_kg') or 0))
            rozpis = sum(int(r['qty']) for r in linie[l['id']]) * na_szt
            otw = sum(int(r['qty']) for r in linie[l['id']] if r['status'] not in (*GOTOWE, 'packed')) * na_szt
            wolne = max(0.0, int(l.get('qty') or 0) * na_szt - rozpis)
            brak += b
            # Brakuje najpierw tego, co jeszcze bez kartonu, potem z kartonów otwartych.
            bez += max(0.0, wolne - b)
            otwarte_kg += max(0.0, otw - max(0.0, b - wolne))
        k = list(kartony[o['id']].values())
        otwarte = {x['pudlo'] for x in k if x['status'] not in (*GOTOWE, 'packed')}
        otwarte_kg -= sum(zeskanowane.get(x['id'], 0.0) for x in k if x['pudlo'] in otwarte)
        mag = dopiete[o['id']]
        bez -= sum(float(m['kg'] or 0) for m in mag)
        mag_otwarte = [m for m in mag if not m['gotowy'] and m['status'] != 'packed']
        do_spak = round(max(0.0, otwarte_kg) + sum(float(m['zostalo'] or 0) for m in mag_otwarte), 1)
        out[o['id']] = {
            'brakKg': round(brak, 1),
            'doSpakowaniaKg': do_spak,
            'doSpakowaniaKartonow': len(otwarte) + len(mag_otwarte) if do_spak > 0 else 0,
            'bezRozpisuKg': round(max(0.0, bez), 1),
            'doMrozniKartonow': len({x['pudlo'] for x in k if x['status'] == 'packed'})
            + sum(1 for m in mag if not m['gotowy'] and m['status'] == 'packed'),
            'doPoprawyKartonow': len({x['pudlo'] for x in k if x['ujecie'] and x['pudlo'] not in otwarte}),
            'naAucie': bool(k) and not mag and brak <= 0 and bez <= 0 and all(x['status'] in ('loaded', 'shipped') for x in k),
        }
    return out
