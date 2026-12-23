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
  kursy: { doWydruku: vi.fn() }, deb: { stats: vi.fn(), historia: vi.fn() }, wz: { stanSurowca: vi.fn() },
  biuro: { zaladunekNaZywo: vi.fn(), kursyOtwarte: vi.fn(), statusyDnia: vi.fn() },
}))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object),
  productionPlansApi: api.plans, seasonedMeatApi: api.seasoned, productionSessionsApi: api.sessions, receptionChecksApi: api.checks,
  zaladunkiApi: api.kursy, deboningApi: api.deb, wzApi: api.wz, biuroApi: api.biuro }))
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { Dashboard } from './Dashboard'
import { STATS, HISTORIA, HISTORIA_PUSTA, PUSTE } from '../rozbior/statystyki/fixture'

const poz = (o: object) => ({ id: 'x', ids: ['x'], typ: 'meat', towar: 'Mięso z/s', partia: '1', dostawca: 'DOSTAWCA A', przyjeto: '2026-11-25', termin: '2026-12-02', poTerminie: false, mrozone: false,
  przychodKg: 1000, stanKg: 400, zarezerwowanoKg: 0, pojemniki: null, cena: 7.5, cenaZRozbioru: true, ...o })
const STAN = { dzis: '2026-11-28', zuzyteDni: 60, pozycje: [poz({ termin: '2026-11-29' }), poz({ id: 'y' }), poz({ id: 'z', termin: '2026-10-01', poTerminie: true, stanKg: 9000 })] }
const tekst = (e: Element) => (e.textContent ?? '').replace(/\u00a0/g, ' ')

const app = { toast: vi.fn(), openModule: vi.fn(), openOrder: vi.fn(), appRef: { current: null }, scale: 1 } as unknown as AppApi
beforeEach(() => {
  kanal.l?.reset()
  for (const o of Object.values(api)) for (const f of Object.values(o)) (f as ReturnType<typeof vi.fn>).mockReset().mockImplementation(pusto)
  api.deb.stats.mockResolvedValue(STATS); api.deb.historia.mockResolvedValue(HISTORIA); api.wz.stanSurowca.mockResolvedValue(STAN); api.biuro.statusyDnia.mockResolvedValue(null)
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
  it('cena 1 kg mięsa dziś z porównaniem i to, co leży w magazynie w terminie', async () => {
    render(<AppCtx.Provider value={app}><Dashboard active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)
    expect((await screen.findByTestId('cena-miesa-dzis')).textContent).toBe('7,10')
    const r = tekst(screen.getByRole('region', { name: 'Rozbiór dziś' }))
    expect(r).toContain('1 kg mięsa7,106,656,806,756,50')
    expect(r).toContain('Mięso4 00063,5%')
    const nazwy = ['Ćwiartka pobrana', 'Mięso4 000 kg', 'Mięso z ćwiartki', '1 kg mięsa7,10 zł45 gr drożej niż ', 'Cena w zł', 'Grzbiety'].map(t => r.indexOf(t))
    expect(nazwy).toEqual([...nazwy].sort((a, b) => a - b)); expect(nazwy[0]).toBeGreaterThan(0)
    await waitFor(() => expect(tekst(screen.getByRole('region', { name: 'Surowiec na magazynie' }))).toContain('Mięso z/s *800229.11jutro'))
    screen.getByRole('button', { name: 'Stan surowca' }).click()
    expect(app.openModule).toHaveBeenCalledWith('surowce')
  })
  it('rano przed pierwszym ważeniem: ceny z historii są, zamiast bilansu komunikat', async () => {
    api.deb.stats.mockResolvedValue(PUSTE); api.deb.historia.mockResolvedValue(HISTORIA_PUSTA)
    render(<AppCtx.Provider value={app}><Dashboard active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)
    expect(await screen.findByText('Dziś jeszcze nic nie zważono')).toBeTruthy()
    expect(tekst(screen.getByRole('region', { name: 'Rozbiór dziś' }))).toContain('1 kg mięsa–6,65')
  })
  it('kropki działów: w trakcie, przerwa, zakończone, nie rozpoczęte', async () => {
    const t = (h: number, m: number) => new Date(2026, 11, 22, h, m).toISOString()
    api.biuro.statusyDnia.mockResolvedValue({
      przyjecia: { stan: 'koniec', od: t(6, 0), ostatnio: t(8, 40), dostaw: 2 },
      rozbior: { stan: 'trwa', od: t(6, 5), ostatnio: t(12, 0), cwiartkaKg: 7905, miesoKg: 5237 },
      masowanie: { stan: 'przerwa', od: t(6, 0), ostatnio: t(11, 10) },
      realizacja: { stan: 'koniec', od: t(6, 0), ostatnio: t(13, 5), zrodlo: 'mroznia' },
      wysylki: { stan: 'czeka', od: null, ostatnio: null, zaladowaneKg: 0, autaDoZaladunku: 1 },
    })
    render(<AppCtx.Provider value={app}><Dashboard active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)
    const p = await screen.findByRole('region', { name: 'Przebieg dnia' })
    await waitFor(() => expect(tekst(p)).toContain('Rozbiórw trakcie od 06:05'))
    for (const x of ['Przyjęcie surowcaostatnia dostawa 08:40', 'Masowanieprzerwa od 11:10', 'Produkcjazakończone 13:05', 'Wysyłkanie rozpoczęte', '1 auto do załadunku', '2dostawy dziś']) expect(tekst(p)).toContain(x)
    expect([...p.querySelectorAll('.pstage .stan-k')].map(e => e.className.split(' ')[1])).toEqual(['koniec', 'trwa', 'przerwa', 'koniec', 'stan', 'stan', 'czeka'])
  })
})
