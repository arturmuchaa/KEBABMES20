// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

/** Pulpit renderuje się w całości i odświeża na sygnał „na żywo” (etap 2). Dane z serwera: puste. */
vi.mock('../../data/store', () => ({ useOrders: () => ({ orders: [], stock: [], stamp: new Date(), refresh: vi.fn(), loading: false, error: null, byId: () => undefined }) }))
const pusto = vi.hoisted(() => () => Promise.resolve([]))
const api = vi.hoisted(() => ({
  plans: { list: vi.fn() }, seasoned: { list: vi.fn() }, sessions: { pending: vi.fn() }, checks: { pending: vi.fn() },
  kursy: { doWydruku: vi.fn() }, raw: { list: vi.fn(), materialTypes: vi.fn() }, deb: { list: vi.fn() }, meat: { list: vi.fn() },
  biuro: { zaladunekNaZywo: vi.fn(), kursyOtwarte: vi.fn() },
}))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object),
  productionPlansApi: api.plans, seasonedMeatApi: api.seasoned, productionSessionsApi: api.sessions, receptionChecksApi: api.checks,
  zaladunkiApi: api.kursy, rawBatchesApi: api.raw, deboningApi: api.deb, meatStockApi: api.meat, biuroApi: api.biuro }))
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { Dashboard } from './Dashboard'

const app = { toast: vi.fn(), openModule: vi.fn(), openOrder: vi.fn(), appRef: { current: null }, scale: 1 } as unknown as AppApi
beforeEach(() => {
  kanal.l?.reset()
  for (const o of Object.values(api)) for (const f of Object.values(o)) (f as ReturnType<typeof vi.fn>).mockReset().mockImplementation(pusto)
  api.raw.list.mockResolvedValue({ data: [] }); api.deb.list.mockResolvedValue({ data: [] }); api.meat.list.mockResolvedValue({ data: [] })
})
afterEach(cleanup)

describe('Pulpit', () => {
  it('renderuje się i odświeża kafle na sygnał zmiany', async () => {
    render(<AppCtx.Provider value={app}><Dashboard active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)
    expect(await screen.findByText('Przebieg dnia')).toBeTruthy()
    await waitFor(() => expect(api.plans.list).toHaveBeenCalledTimes(1))
    for (const t of ['plan', 'przyjecia', 'rozbior', 'zamowienia', 'zaladunek']) expect(kanal.l.ile(t)).toBeGreaterThan(0)
    act(() => kanal.l.emit('plan'))
    await waitFor(() => expect(api.plans.list).toHaveBeenCalledTimes(2))
    expect(api.kursy.doWydruku).toHaveBeenCalledTimes(2)
  })
})
