from datetime import date

from app.services.planowanie.wskazniki import ocena_tempa, podpowiedzi_zamiany, wspolczynnik


def test_wspolczynnik():
    dni = [{'plan_kg': 8000, 'wykonane_kg': 7600}, {'plan_kg': 0, 'wykonane_kg': 0},
           {'plan_kg': 7000, 'wykonane_kg': 7700}]
    assert wspolczynnik(dni) == round((7600 + 7000) / 15000, 4)
    assert wspolczynnik([{'plan_kg': 0, 'wykonane_kg': 5}]) is None


def test_ocena_tempa():
    assert ocena_tempa(8000, 2000, 240, 480) == 'zagrożone'
    assert ocena_tempa(8000, 4200, 240, 480) == 'zdąży'
    assert ocena_tempa(8000, 0, 10, 480) == 'zdąży'          # za wcześnie na ocenę
    assert ocena_tempa(0, 0, 100, 480) is None


def test_zamiana_tylko_nierozpoczetych():
    zlecenia = [
        {'id': 'm1', 'order_no': 'MAS/1', 'recipe_id': 'rb', 'recipe_name': 'BEYAZ', 'meat_kg': 1000,
         'kg_done': 0, 'rozpoczete': False, 'plan_date': '2026-12-16'},
        {'id': 'm2', 'order_no': 'MAS/2', 'recipe_id': 'rb', 'recipe_name': 'BEYAZ', 'meat_kg': 800,
         'kg_done': 800, 'rozpoczete': True, 'plan_date': '2026-12-15'},
    ]
    nadwyzka = {'rb': 1000.0}         # kg mięsa ponad potrzebę
    brak = {'rk': 700.0}
    nazwy = {'rb': 'BEYAZ', 'rk': 'KIRMIZI'}
    p = podpowiedzi_zamiany(zlecenia, nadwyzka, brak, nazwy)
    assert [(x['typ'], x['mixingOrderId'], x['zRecepturyNa']) for x in p] == [('zamiana', 'm1', ['BEYAZ', 'KIRMIZI'])]
    assert 'jeszcze nie rozpoczęte' in p[0]['tekst']
    # nic nierozpoczętego → nadwyżka półproduktu
    p2 = podpowiedzi_zamiany(zlecenia[1:], nadwyzka, brak, nazwy)
    assert [x['typ'] for x in p2] == ['nadwyzka']
