import { describe, it, expect } from 'vitest'
import { mapClientOrder, type OrderPallet } from '@/lib/api'
import { ukladZamowienia } from './zamowienieModel'

const L = (id: string, qty: number, kg: number, p: any = {}) => ({ id, qty, kg_per_unit: kg, recipe_name: 'KIRMIZI', product_type_name: 'KEBAB UDO 100%', packaging_name: 'METAL 65CM', ...p })
const Z = (...lines: any[]) => mapClientOrder({ id: 'o', order_no: 'X/Z/1/01/27', client_id: 'c', client_name: 'X', status: 'confirmed', order_date: '2027-01-02', lines })
const P = (no: number, ...items: [string, number][]): OrderPallet => ({ id: 'p' + no, palletNo: no, notes: '', items: items.map(([orderLineId, qty]) => ({ orderLineId, qty })) })

describe('układ zamówienia dla klienta', () => {
  it('receptura raz, pod nią wagi od największej; kolejność receptur z zamówienia', () => {
    const u = ukladZamowienia(Z(L('a', 10, 20, { recipe_name: 'BEYAZ' }), L('b', 5, 30), L('c', 2, 40, { recipe_name: 'BEYAZ' }), L('d', 1, 60)))
    expect(u.grupy.map(g => [g.nazwa, g.rodzaj, g.wiersze.map(w => w.kgPerUnit)])).toEqual([['BEYAZ', 'KEBAB UDO 100%', [40, 20]], ['KIRMIZI', 'KEBAB UDO 100%', [60, 30]]])
    expect(u.grupy.map(g => [g.qty, g.kg])).toEqual([[12, 280], [6, 210]])
    expect([u.qty, u.kg]).toEqual([18, 490])
  })
  it('ta sama receptura w innym rodzaju kebabu to osobna grupa', () => {
    expect(ukladZamowienia(Z(L('a', 1, 20), L('b', 1, 20, { product_type_name: 'KEBAB SEBZELI' }))).grupy.map(g => g.rodzaj)).toEqual(['KEBAB UDO 100%', 'KEBAB SEBZELI'])
  })
  it('KEBAB YAPRAK z recepturą „YAPRAK ” — nazwa tylko raz', () => {
    const g = ukladZamowienia(Z(L('a', 1, 17, { product_type_name: 'KEBAB YAPRAK', recipe_name: 'YAPRAK ' }), L('b', 1, 15, { product_type_name: 'KEBAB YAPRAK', recipe_name: 'YAPRAK' }))).grupy
    expect(g.map(x => [x.nazwa, x.rodzaj, x.wiersze.length])).toEqual([['KEBAB YAPRAK', '', 2]])
  })
  it('nasze i usługa tego samego kebabu w jednym wierszu, inna uwaga osobno', () => {
    const z = Z(L('a', 45, 10), L('b', 45, 10, { usluga: true }), L('c', 5, 10, { notes: 'etykiety DE' }))
    expect(ukladZamowienia(z, { uwagi: true }).grupy[0].wiersze.map(w => [w.qty, w.uwaga])).toEqual([[90, ''], [5, 'etykiety DE']])
    expect(ukladZamowienia(z, { uwagi: false }).grupy[0].wiersze.map(w => w.qty)).toEqual([95])
  })
  it('ta sama waga na innej tulei to osobny wiersz', () => {
    expect(ukladZamowienia(Z(L('a', 20, 40), L('b', 10, 40, { packaging_name: 'METAL 80CM' }))).grupy[0].wiersze.map(w => w.tuleja)).toEqual(['METAL 65CM', 'METAL 80CM'])
  })
  it('bez rozpisu palet kolumna jest nieznana', () => {
    const u = ukladZamowienia(Z(L('a', 20, 40)), { palety: [] })
    expect(u.znanePalety).toBe(false)
    expect([u.palety, u.grupy[0].palety, u.grupy[0].wiersze[0].palety]).toEqual([null, null, null])
  })
  it('liczy palety pozycji, a wspólną paletę w sumie tylko raz', () => {
    const u = ukladZamowienia(Z(L('a', 50, 40), L('b', 30, 20), L('c', 5, 10, { recipe_name: 'BEYAZ' })), { palety: [P(1, ['a', 20]), P(2, ['a', 20]), P(3, ['a', 10], ['b', 10]), P(4, ['b', 20]), P(5, ['c', 5])] })
    expect(u.grupy.map(g => g.wiersze.map(w => [w.palety, w.wspolna]))).toEqual([[[3, true], [2, true]], [[1, false]]])
    expect(u.grupy.map(g => g.palety)).toEqual([4, 1])
    expect([u.palety, u.znanePalety, u.wspolne]).toEqual([5, true, true])
  })
  it('pozycja rozpisana tylko w części: liczba palet jeszcze nieznana, suma też', () => {
    const u = ukladZamowienia(Z(L('a', 20, 40), L('b', 30, 20)), { palety: [P(1, ['a', 20]), P(2, ['b', 10])] })
    expect(u.grupy[0].wiersze.map(w => w.palety)).toEqual([1, null])
    expect([u.grupy[0].palety, u.palety, u.znanePalety]).toEqual([null, null, true])
  })
  it('kilogramy bez ogonów zmiennoprzecinkowych', () => {
    expect(ukladZamowienia(Z(L('a', 100, 7), L('b', 3, 0.1))).kg).toBe(700.3)
  })
})
