// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import type { StockPos } from '../../data/stock'
import type { Line, Order } from '../../data/model'

/** Właściciel 22.12.2026: przenieść pojedyncze sztuki z wyrobu gotowego, bez tworzenia kartonu. Dane fikcyjne. */
const api = vi.hoisted(() => ({ przeniesWyrob: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), biuroApi: api }))
const refresh = vi.fn(() => Promise.resolve())
const dane = vi.hoisted(() => ({ orders: [] as unknown[] }))
vi.mock('../../data/store', () => ({ useOrders: () => ({ refresh, orders: dane.orders }) }))
import { PrzeniesWyrobDialog } from './PrzeniesWyrob'

const toast = vi.fn()
const app = { toast } as unknown as AppApi
const poz = (id: string, kg: number, qty: number, dzien = 21, x: Partial<StockPos> = {}): StockPos => ({
  id, product: 'KEBAB UDO', recipe: 'KIRMIZI', recipeId: 'r1', productTypeId: 't1', kgPerUnit: kg, packaging: 'KARTON 60CM', batch: `P-${id}`,
  prodDate: new Date(2026, 11, dzien), location: '', qty, orderNo: 'DUZY/Z/1', orderId: 'o1', clientName: 'DUŻY KLIENT', cartons: [], status: 'stock', movements: [], seasonedBatches: [], producedBy: [], ...x })
const linia = (id: string, kg: number, qty: number, x: Partial<Line> = {}): Line => ({
  id, lp: 1, product: 'KEBAB UDO', recipe: 'KIRMIZI', recipeId: 'r1', productTypeId: 't1', kgPerUnit: kg, packaging: 'KARTON 60CM', qty,
  planned: 0, produced: 0, stock: 0, delivered: 0, unposted: 0, mixingMeatKg: null, mixingRemainingKg: null, ...x })
const zam = (id: string, no: string, nazwa: string, lines: Line[], status = 'confirmed') =>
  ({ id, no, client: { id: `k-${id}`, name: nazwa }, status, lines, pallets: [], delivery: new Date(2026, 11, 22) }) as unknown as Order

const STOCK = [poz('a', 10, 85, 20), poz('b', 10, 18), poz('c', 15, 60), poz('d', 20, 15), poz('e', 25, 90)]
const mount = (ids: string[], stock = STOCK) => { const onClose = vi.fn(); render(<AppCtx.Provider value={app}><PrzeniesWyrobDialog ids={ids} stock={stock} onClose={onClose} /></AppCtx.Provider>); return onClose }
const pole = (partia: string) => screen.getByLabelText(`Przenieś sztuk: partia ${partia}`) as HTMLInputElement
const zapisz = () => screen.getByRole('button', { name: /^Przenieś( \d+ szt\.)?$/ }) as HTMLButtonElement

afterEach(cleanup)
beforeEach(() => {
  toast.mockReset(); refresh.mockClear(); api.przeniesWyrob.mockReset()
  api.przeniesWyrob.mockResolvedValue({ ok: true, targetOrderId: 'o2', targetOrderNo: 'MALY/Z/4', qty: 5 })
  dane.orders = [
    zam('o1', 'DUZY/Z/1', 'DUŻY KLIENT', [linia('l1', 10, 360)]),
    zam('o2', 'MALY/Z/4', 'MAŁY BAR', [linia('m1', 10, 5), linia('m2', 15, 5), linia('m3', 20, 8)]),
    zam('o3', 'INNY/Z/2', 'INNY KLIENT', [linia('i1', 40, 5)]),
    zam('o4', 'STARY/Z/9', 'STARY KLIENT', [linia('s1', 10, 5)], 'done'),
  ]
})

describe('Przenieś sztuki z wyrobu gotowego', () => {
  it('wybór zamówienia wpisuje brakującą ilość, zapis wysyła partię i sztuki — bez kartonu', async () => {
    const onClose = mount(['a'])
    fireEvent.click(screen.getByRole('option', { name: /MAŁY BAR/ }))
    expect(pole('P-a').value).toBe('5')
    fireEvent.click(zapisz())
    await waitFor(() => expect(api.przeniesWyrob).toHaveBeenCalledWith('o2', [{ goodsId: 'a', qty: 5 }]))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(refresh).toHaveBeenCalled()
  })

  it('na liście są tylko otwarte zamówienia, którym brakuje tego wyrobu', () => {
    mount(['a'])
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([expect.stringContaining('MAŁY BAR')])
  })

  it('kilka zaznaczonych partii: braki rozkładają się od najstarszej', () => {
    mount(['b', 'a', 'c'])
    fireEvent.click(screen.getByRole('option', { name: /MAŁY BAR/ }))
    expect([pole('P-a').value, pole('P-b').value, pole('P-c').value]).toEqual(['5', '', '5'])
  })

  it('jednym przyciskiem dobiera resztę brakujących sztuk z tego samego zamówienia', async () => {
    mount(['a'])
    fireEvent.click(screen.getByRole('option', { name: /MAŁY BAR/ }))
    fireEvent.click(screen.getByRole('button', { name: /Dobierz resztę/ }))
    expect([pole('P-a').value, pole('P-c').value, pole('P-d').value]).toEqual(['5', '5', '8'])
    fireEvent.click(zapisz())
    await waitFor(() => expect(api.przeniesWyrob).toHaveBeenCalledWith('o2', [{ goodsId: 'a', qty: 5 }, { goodsId: 'c', qty: 5 }, { goodsId: 'd', qty: 8 }]))
  })

  it('za dużo sztuk blokuje zapis i mówi dlaczego', () => {
    mount(['a'])
    fireEvent.click(screen.getByRole('option', { name: /MAŁY BAR/ }))
    fireEvent.change(pole('P-a'), { target: { value: '6' } })
    expect(screen.getByText(/brakuje tylko 5 szt/)).toBeTruthy()
    expect(zapisz().disabled).toBe(true)
    fireEvent.change(pole('P-a'), { target: { value: '99' } })
    expect(screen.getByText(/jest 85 szt/)).toBeTruthy()
  })

  it('odmowa serwera zostaje w oknie jego słowami', async () => {
    api.przeniesWyrob.mockRejectedValue(new Error('poza spakowanymi kartonami jest 2 szt.'))
    const onClose = mount(['a'])
    fireEvent.click(screen.getByRole('option', { name: /MAŁY BAR/ }))
    fireEvent.click(zapisz())
    expect(await screen.findByText(/poza spakowanymi kartonami jest 2 szt/)).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('żadne zamówienie nie czeka: mówi o innej tulei', () => {
    dane.orders = [zam('o2', 'MALY/Z/4', 'MAŁY BAR', [linia('m1', 10, 5, { packaging: 'METAL 60CM' })])]
    mount(['a'])
    expect(screen.getByText(/Żadne otwarte zamówienie nie czeka/)).toBeTruthy()
    expect(screen.getByText(/METAL 60CM/)).toBeTruthy()
  })
})
