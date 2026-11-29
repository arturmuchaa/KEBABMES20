// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, waitFor, act } from '@testing-library/react'
import React from 'react'

/** Wspólny stan PROTRIMA (zamówienia, wyrób, dokumenty) odświeża się na sygnał „na żywo” (spec 2026-11-29, etap 2). */
const api = vi.hoisted(() => ({
  orders: { list: vi.fn() }, clients: { list: vi.fn() }, wz: { list: vi.fn() }, plans: { list: vi.fn() },
  fg: { list: vi.fn() }, pallets: { list: vi.fn() }, kursy: { doWydruku: vi.fn(), get: vi.fn() },
}))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object),
  clientOrdersApi: api.orders, clientsApi: api.clients, wzApi: api.wz, productionPlansApi: api.plans,
  finishedGoodsApi: api.fg, orderPalletsApi: api.pallets, zaladunkiApi: api.kursy }))
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { OrdersProvider } from './store'

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  Object.values(api).forEach(o => Object.values(o).forEach(f => (f as ReturnType<typeof vi.fn>).mockReset()))
  api.orders.list.mockResolvedValue([]); api.clients.list.mockResolvedValue([]); api.wz.list.mockResolvedValue([])
  api.plans.list.mockResolvedValue([]); api.fg.list.mockResolvedValue([]); api.kursy.doWydruku.mockResolvedValue([])
  kanal.l?.reset()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('stan PROTRIMA — na żywo', () => {
  it('słucha zamówień, załadunku, wyrobu i planów; sygnał → pobranie od razu, najwyżej raz na 3 s', async () => {
    render(<OrdersProvider><div /></OrdersProvider>)
    await waitFor(() => expect(api.orders.list).toHaveBeenCalledTimes(1))
    for (const t of ['zamowienia', 'zaladunek', 'wyrob', 'plan']) expect(kanal.l.ile(t)).toBe(1)
    act(() => kanal.l.emit('wyrob'))
    await waitFor(() => expect(api.orders.list).toHaveBeenCalledTimes(2))
    act(() => kanal.l.emit('zamowienia'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(api.orders.list).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    await waitFor(() => expect(api.orders.list).toHaveBeenCalledTimes(3))
  })

  it('okno zminimalizowane: nie słucha; po powrocie pobiera od razu', async () => {
    render(<OrdersProvider><div /></OrdersProvider>)
    await waitFor(() => expect(api.orders.list).toHaveBeenCalledTimes(1))
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(kanal.l.ile('zamowienia')).toBe(0)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(api.orders.list).toHaveBeenCalledTimes(2))
  })
})
