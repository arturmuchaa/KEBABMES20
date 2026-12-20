// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import type { PrzegladDnia, PartiaDnia } from '@/lib/api'

const api = vi.hoisted(() => ({
  przeglad: vi.fn(), zapiszReszte: vi.fn(), zamknij: vi.fn(), przeniesWszystkie: vi.fn(),
  przeniesPlan: vi.fn(), zamknijPlan: vi.fn(), usunPlan: vi.fn(), przeniesMasowanie: vi.fn(), anulujMasowanie: vi.fn(),
}))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), zamkniecieDniaApi: api }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: vi.fn() }))
import { ZamkniecieDniaModule } from './ZamkniecieDniaModule'
import { ubytekTekst, parseKg } from './model'

const PUSTY: PrzegladDnia = {
  dzien: '2026-12-20', zamkniety: null, przyprawione: [], plany: [], masowanie: [], rozbior: [], zaladunki: [], ostrzezenia: [], doZrobienia: 0,
}
const P778: PartiaDnia = {
  seasonedId: 'sm1', partia: '778', receptura: 'KIRMIZI', zeszloKg: 70, zeszloSzt: 2, stanKg: 430, zarezerwowaneKg: 70, brakKg: 0,
  wpis: null, ostrzezenia: [],
}
const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'bok', openModule: vi.fn() } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><ZamkniecieDniaModule active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)

afterEach(cleanup)
beforeEach(() => { vi.clearAllMocks() })

describe('model', () => {
  it('ubytekTekst', () => {
    expect(ubytekTekst(12.4, 2.1)).toBe('ubytek 12,4 kg (2,1%)')
    expect(ubytekTekst(-3, -0.5)).toBe('nadwyżka 3 kg')
    expect(ubytekTekst(0, 0)).toBe('bez ubytku')
  })
  it('parseKg', () => {
    expect(parseKg('12,5')).toBe(12.5)
    expect(parseKg('')).toBeNull()
    expect(Number.isNaN(parseKg('-2') as number)).toBe(true)
  })
})

describe('ZamkniecieDniaModule', () => {
  it('pusty dzień: każda sekcja „nic otwartego”, Dzień zamknięty aktywny', async () => {
    api.przeglad.mockResolvedValue(PUSTY)
    api.zamknij.mockResolvedValue({ dzien: '2026-12-20', kto: 'biuro', kiedy: '2026-12-20T17:40:00Z', otwarte: 0 })
    mount()
    expect((await screen.findAllByText(/nic otwartego/)).length).toBe(5)
    const btn = screen.getByRole('button', { name: /Dzień zamknięty/ })
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(btn)
    await waitFor(() => expect(api.zamknij).toHaveBeenCalledWith('2026-12-20'))
  })

  it('„Skończona” wysyła wpis i pokazuje ubytek', async () => {
    const po = { ...P778, stanKg: 0, wpis: { kgWpisane: 0, ubytekKg: 430, ubytekProc: 86, skonczona: true, kto: 'biuro', kiedy: '' } }
    api.przeglad.mockResolvedValueOnce({ ...PUSTY, przyprawione: [P778], doZrobienia: 1 })
      .mockResolvedValue({ ...PUSTY, przyprawione: [po], doZrobienia: 0 })
    api.zapiszReszte.mockResolvedValue(po)
    mount()
    const wiersz = (await screen.findByText('778')).closest('tr')!
    fireEvent.click(within(wiersz).getByRole('button', { name: 'Skończona' }))
    await waitFor(() => expect(api.zapiszReszte).toHaveBeenCalledWith('2026-12-20', 'sm1', true, null))
    expect(await screen.findByText('ubytek 430 kg (86%)')).toBeTruthy()
  })

  it('„Zostało” z pustym polem nie wysyła; 400 → wpis', async () => {
    const po = { ...P778, stanKg: 400, wpis: { kgWpisane: 400, ubytekKg: 30, ubytekProc: 30, skonczona: false, kto: 'biuro', kiedy: 'k1' } }
    api.przeglad.mockResolvedValueOnce({ ...PUSTY, przyprawione: [P778], doZrobienia: 1 }).mockResolvedValue({ ...PUSTY, przyprawione: [po] })
    api.zapiszReszte.mockResolvedValue(po)
    mount()
    const wiersz = (await screen.findByText('778')).closest('tr')!
    const zostalo = within(wiersz).getByRole('button', { name: 'Zostało' })
    expect((zostalo as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(within(wiersz).getByLabelText('Zostało kg partii 778'), { target: { value: '400' } })
    fireEvent.click(zostalo)
    await waitFor(() => expect(api.zapiszReszte).toHaveBeenCalledWith('2026-12-20', 'sm1', false, 400))
    await waitFor(() => expect((within(screen.getByText('778').closest('tr')!).getByLabelText('Zostało kg partii 778') as HTMLInputElement).value).toBe(''))
  })

  it('ostrzeżenia partii widoczne', async () => {
    api.przeglad.mockResolvedValue({ ...PUSTY, przyprawione: [{ ...P778, ostrzezenia: ['PP/2 ma 2 szt. z partii 778 — po zamknięciu te etykiety nie mają mięsa'] }] })
    mount()
    expect(await screen.findByText(/PP\/2 ma 2 szt\./)).toBeTruthy()
  })

  it('plany: przenieś wszystkie i Usuń tylko gdy można', async () => {
    api.przeglad.mockResolvedValue({ ...PUSTY, doZrobienia: 2, plany: [
      { planId: 'p1', planNo: 'PP/1', dzien: '2026-12-20', receptury: 'KIRMIZI', zrobione: 25, razem: 30, moznaUsunac: false },
      { planId: 'p2', planNo: 'PP/2', dzien: '2026-12-20', receptury: 'KIRMIZI', zrobione: 0, razem: 10, moznaUsunac: true },
    ] })
    api.przeniesWszystkie.mockResolvedValue({ przeniesiono: 2, bledy: [] })
    mount()
    expect(await screen.findByText('25 z 30 szt.')).toBeTruthy()
    const w1 = screen.getByText('PP/1').closest('tr')!
    const w2 = screen.getByText('PP/2').closest('tr')!
    expect(within(w1).queryByRole('button', { name: 'Usuń' })).toBeNull()
    expect(within(w2).getByRole('button', { name: 'Usuń' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Przenieś wszystkie na jutro/ }))
    await waitFor(() => expect(api.przeniesWszystkie).toHaveBeenCalledWith('2026-12-20'))
  })

  it('nagłówek po zamknięciu dnia', async () => {
    api.przeglad.mockResolvedValue({ ...PUSTY, zamkniety: { kto: 'biuro', kiedy: '2026-12-20T17:40:00Z', otwarte: 2 } })
    mount()
    expect(await screen.findByText(/Zamknięty przez biuro o \d\d:\d\d · 2 otwarte/)).toBeTruthy()
  })
})
