// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import React from 'react'
import { mapClientOrder } from '@/lib/api'
import { mapujZamowienie } from '../data/mapuj'

const st = vi.hoisted(() => ({ orders: [] as unknown[], stock: [] as unknown[] }))
vi.mock('../data/store', () => ({ OrdersProvider: ({ children }: { children: React.ReactNode }) => children,
  useOrders: () => ({ orders: st.orders, stock: st.stock, loading: false, error: null, stamp: new Date(), byId: (id: string) => (st.orders as Array<{ id: string }>).find(o => o.id === id) }) }))
const auth = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: auth.user, loading: false, loginOffice: vi.fn(), logout: vi.fn() }) }))
import { czytajAdres, Telefon } from './Telefon'
import { zbierzWyrob } from './Magazyn'

const zam = (id: string, klient: string, status = 'confirmed') => mapujZamowienie(mapClientOrder({ id, order_no: `T/Z/${id}`, client_name: klient, status, lines: ['a', 'b'].map(l => ({
  id: id + l, qty: 45, kg_per_unit: 10, recipe_id: 'k', recipe_name: 'KIRMIZI', product_type_name: 'KEBAB UDO 100%', packaging_name: 'KARTON 50CM', usluga: l === 'b' })) }),
{ clients: [], pallets: { [id]: [{ id: 'p', palletNo: 19, cartonNo: '001292', notes: '', status: 'created', items: [{ orderLineId: id + 'a', qty: 45 }, { orderLineId: id + 'b', qty: 45 }] }] as never }, wz: [], planByLine: {} })
const tekst = (e: Element) => (e.textContent ?? '').replace(/\u00a0/g, ' ')

beforeEach(() => { st.orders = [zam('1', 'ŁOŚ TEST'), zam('2', 'INNY TEST')]; st.stock = []; auth.user = { kind: 'office' } })
afterEach(() => { cleanup(); location.hash = '' })

describe('PROTRIMA na telefon', () => {
  it('adres → ekran; nieznany adres otwiera „Dziś”', () => {
    expect(czytajAdres('#/zamowienie/a%2Fb')).toEqual({ ekran: 'zamowienie', id: 'a/b' })
    expect(czytajAdres('#/magazyn')).toEqual({ ekran: 'magazyn' })
    expect(czytajAdres('#/cos')).toEqual({ ekran: 'dzis' }); expect(czytajAdres('')).toEqual({ ekran: 'dzis' })
  })
  it('bez logowania i kontem hali: tylko ekran logowania', () => {
    auth.user = null; render(<Telefon />); expect(screen.getByLabelText('Hasło')).toBeTruthy(); cleanup()
    auth.user = { kind: 'operator' }; render(<Telefon />); expect(screen.getByRole('alert').textContent).toContain('konto hali'); expect(screen.queryByRole('navigation')).toBeNull()
  })
  it('lista zamówień: szukanie bez polskich znaków', () => {
    location.hash = '#/zamowienia'; render(<Telefon />)
    expect(screen.getAllByText(/TEST$/)).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Szukaj zamówienia'), { target: { value: 'los' } })
    expect(screen.getAllByText(/TEST$/).map(tekst)).toEqual(['ŁOŚ TEST'])
  })
  it('zamówienie: pozycje osobno, na palecie razem 90 × 10 kg', () => {
    location.hash = '#/zamowienie/1'; render(<Telefon />)
    expect(tekst(screen.getByRole('region', { name: 'Pozycje' })).match(/45 × 10 kg/g)).toHaveLength(2)
    expect(tekst(screen.getByRole('region', { name: 'Palety' }))).toContain('90 × 10 kg KIRMIZI')
  })
  it('wyrób gotowy zebrany po rodzaju, wolne sztuki osobno', () => {
    const p = { product: 'UDO', recipe: 'R', kgPerUnit: 10, packaging: 'K', status: 'stock' }
    expect(zbierzWyrob([{ ...p, id: '1', qty: 5 }, { ...p, id: '2', qty: 3, orderNo: 'Z/1' }, { ...p, id: '3', qty: 2, status: 'blocked' }] as never).map(x => [x.szt, x.wolne, x.kg])).toEqual([[10, 5, 100]])
  })
})
