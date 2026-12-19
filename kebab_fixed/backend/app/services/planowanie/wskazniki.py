"""Wskaźniki wykonania planu, ocena tempa, podpowiedzi zamiany receptury (spec pkt 11, 13)."""
from __future__ import annotations

from typing import Dict, List, Optional


def wspolczynnik(dni: List[dict]) -> Optional[float]:
    """Σ min(wykonane, plan) ÷ Σ plan; dni bez planu pomijane."""
    plan = sum(float(d['plan_kg']) for d in dni if float(d['plan_kg']) > 0)
    if plan <= 0:
        return None
    wyk = sum(min(float(d['wykonane_kg']), float(d['plan_kg'])) for d in dni if float(d['plan_kg']) > 0)
    return round(wyk / plan, 4)


def ocena_tempa(plan_kg: float, wykonane_kg: float, minuty_od_startu: float, minuty_dnia: float) -> Optional[str]:
    """Liniowa prognoza: przy obecnym tempie czy dzień się zamknie (z 5% zapasem)."""
    if plan_kg <= 0:
        return None
    if wykonane_kg >= plan_kg or minuty_od_startu < 60:
        return 'zdąży'
    prognoza = wykonane_kg / max(minuty_od_startu, 1) * minuty_dnia
    return 'zdąży' if prognoza >= plan_kg * 0.95 else 'zagrożone'


def _kg(n: float) -> str:
    return f'{round(n):,}'.replace(',', ' ') + ' kg'


def podpowiedzi_zamiany(zlecenia: List[dict], nadwyzka: Dict[str, float], brak: Dict[str, float],
                        nazwy: Dict[str, str]) -> List[dict]:
    """Receptura z zaplanowanym masowaniem ponad potrzebę + inna z brakiem →
    zamiana NIEROZPOCZĘTEGO zlecenia; już zamasowane → nadwyżka półproduktu."""
    out: List[dict] = []
    braki = sorted(((rid, kg) for rid, kg in brak.items() if kg > 0), key=lambda x: -x[1])
    for rid, nadw in sorted(nadwyzka.items(), key=lambda x: -x[1]):
        if nadw <= 0:
            continue
        wolne = [z for z in zlecenia if z['recipe_id'] == rid and not z.get('rozpoczete') and float(z.get('kg_done') or 0) == 0]
        wolne.sort(key=lambda z: (str(z.get('plan_date') or ''), -float(z['meat_kg'])), reverse=True)
        uzyte = False
        for z in wolne:
            if not braki:
                break
            cel, kg_braku = braki[0]
            if float(z['meat_kg']) > nadw + 1:
                continue      # zamiana całego zlecenia zabrałaby mięso potrzebne tej recepturze
            out.append({
                'typ': 'zamiana', 'waga': 2, 'mixingOrderId': z['id'], 'orderNo': z['order_no'],
                'zRecepturyNa': [nazwy.get(rid, rid), nazwy.get(cel, cel)], 'kg': round(float(z['meat_kg'])),
                'tekst': f"Zmień {z['order_no']} ({_kg(float(z['meat_kg']))}) z {nazwy.get(rid, rid)} na "
                         f"{nazwy.get(cel, cel)} — jeszcze nie rozpoczęte",
            })
            nadw -= float(z['meat_kg'])
            kg_braku -= float(z['meat_kg'])
            braki = ([(cel, kg_braku)] if kg_braku > 1 else []) + braki[1:]
            uzyte = True
        if not uzyte and not wolne:
            out.append({'typ': 'nadwyzka', 'waga': 1, 'recipeId': rid, 'kg': round(nadw),
                        'tekst': f'Nadwyżka półproduktu {nazwy.get(rid, rid)} ok. {_kg(nadw)} mięsa bez zamówienia '
                                 f'(już zamasowane — zostaje na następne zamówienia)'})
    return out
