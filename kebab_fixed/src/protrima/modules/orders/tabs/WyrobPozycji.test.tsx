// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'
import { mapClientOrder } from '@/lib/api'
import { mapujZamowienie } from '../../../data/mapuj'

vi.mock('../../../data/store', () => ({ useOrders: () => ({ stock: [], orders: [], refresh: vi.fn() }) }))
vi.mock('./Kartony', () => ({ KartonyZMagazynu: () => null }))
import { LinesTab } from './Lines'
import { CoverageTab } from './Coverage'

const order = mapujZamowienie(mapClientOrder({ id: 'o1', order_no: 'T/Z/1', client_name: 'T', status: 'confirmed', lines: [
  { id: 'a', qty: 45, kg_per_unit: 20, recipe_id: 'k', recipe_name: 'KIRMIZI', product_type_name: 'KEBAB UDO 100%', packaging_name: 'KARTON 50CM' },
  { id: 'b', qty: 4, kg_per_unit: 7.5, recipe_id: 'k', recipe_name: 'KIRMIZI', product_type_name: 'KEBAB MIX 70/30', packaging_name: 'METAL 65CM' },
] }), { clients: [], pallets: {}, wz: [], planByLine: {} })
afterEach(cleanup)

describe.each([['Pozycje', LinesTab], ['Pokrycie', CoverageTab]] as const)('zakładka %s', (_n, Tab) => {
  it('rodzaj, sztuki, waga i tuleja w tych samych kolumnach, waga bez „×”', () => {
    const { container } = render(<AppCtx.Provider value={{} as AppApi}><Tab order={order} /></AppCtx.Provider>)
    const t = container.querySelector('table')!
    const tx = (e: Element) => (e.textContent ?? '').replace(/\u00a0/g, ' ')
    expect([...t.querySelectorAll('thead th')].slice(0, 5).map(tx)).toEqual(['Lp.', 'Wyrób', 'Sztuk', 'Waga sztuki', 'Tuleja'])
    const w = [...t.querySelectorAll('tbody tr')].map(r => [...r.children].slice(1, 5).map(tx))
    expect(w[0][0]).toContain('UDO 100%KIRMIZI'); expect(w[0].slice(1)).toEqual(['45', '20 kg', 'KARTON 50CM'])
    expect(w[1][0]).toContain('MIX 70/30KIRMIZI'); expect(w[1].slice(1)).toEqual(['4', '7,5 kg', 'METAL 65CM'])
    expect(tx(t)).not.toContain('×')
    // Stopka i wiersze mają tyle samo kolumn co nagłówek — suma stoi pod swoją liczbą.
    const n = t.querySelectorAll('thead th').length
    for (const r of t.querySelectorAll('tbody tr, tfoot tr')) expect(r.children.length).toBe(n)
  })
})
