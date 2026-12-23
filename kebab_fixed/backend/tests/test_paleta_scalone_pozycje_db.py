"""Nasze + usługa tego samego wyrobu: na palecie jeden wiersz 90 × 10 kg, nie 45 + 45."""
from app.db import execute
from app.services import mroznia_wazenie_service as waz
from app.services import pallets_service as pal
from app.services.mroznia_lokalizacje_service import plan


def _dane():
    execute("INSERT INTO recipes(id, name) VALUES ('r','KIRMIZI TEST') ON CONFLICT DO NOTHING")
    execute("INSERT INTO client_orders(id, order_no, client_name, status) VALUES ('o','Z/1','TEST','confirmed')")
    for i, (lid, kg, usl) in enumerate([('a', 10, False), ('b', 10, True), ('c', 20, True)]):
        execute("INSERT INTO client_order_lines(id, order_id, qty, kg_per_unit, recipe_id, recipe_name, product_type_name, packaging_name, position, usluga) "
                "VALUES (%s,'o',45,%s,'r','KIRMIZI TEST','KEBAB TEST','KARTON 50CM',%s,%s)", (lid, kg, i, usl))
    execute("INSERT INTO order_pallets(id, order_id, pallet_no, status, carton_no, cold_storage_at) VALUES ('p','o',19,'cold_storage',1292,now())")
    for lid, n in (('a', 45), ('b', 45), ('c', 5)):
        execute("INSERT INTO order_pallet_items(id, pallet_id, order_line_id, qty) VALUES (%s,'p',%s,%s)", (f'i-{lid}', lid, n))


def _pary(wiersze, kg):
    return [(int(w['qty']), float(w[kg])) for w in wiersze]


def test_mroznia_wazenie_i_skan_pokazuja_90_sztuk_razem(db):
    _dane()
    k = next(c for c in plan()['cartons'] if c['id'] == 'p')
    assert sorted(_pary(k['lines'], 'kgPerUnit')) == [(5, 20), (90, 10)]
    assert _pary(waz._rozpis_bez_skanow('order', 'p'), 'kgPerUnit') == [(90, 10), (5, 20)]
    s = pal._pallet_with_items('o', 19)
    assert sorted(_pary(s['items'], 'kg_per_unit')) == [(5, 20), (90, 10)] and s['total_qty'] == 95
