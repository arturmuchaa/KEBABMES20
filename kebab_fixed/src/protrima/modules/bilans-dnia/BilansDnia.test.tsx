// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import type { BilansDnia, EtapBilansu } from '@/lib/api'

const api = vi.hoisted(() => ({ pobierz: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), bilansDniaApi: api }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: vi.fn() }))
import { BilansDniaModule } from './BilansDniaModule'
import { kgPelne } from './model'

const etap = (klucz: EtapBilansu['klucz'], o: Partial<EtapBilansu> = {}): EtapBilansu => ({
  klucz, wejscieKg: 0, wyjscieKg: 0, ubytekKg: 0, ubytekProc: null, czerwony: false, brakDanych: true, staraDroga: false,
  partie: [], ...o,
})
const DZIEN: BilansDnia = {
  dzien: '2026-12-21',
  etapy: [
    etap('rozbior', { wejscieKg: 1500, wyjscieKg: 1475, ubytekKg: 25, ubytekProc: 1.67, brakDanych: false,
      partie: [{ batchNo: '901', wejscieKg: 1000, wyjscieKg: 980, ubytekKg: 20, ubytekProc: 2 }] }),
    etap('masowanie', { wejscieKg: 400, wyjscieKg: 490, ubytekKg: 10, ubytekProc: 2, brakDanych: false,
      partie: [{ batchNo: '778', wejscieKg: 400, wyjscieKg: 490, ubytekKg: 10, ubytekProc: 2 }] }),
    etap('produkcja', { wejscieKg: 100, wyjscieKg: 96, ubytekKg: 3.5, ubytekProc: 3.5, czerwony: true, brakDanych: false }),
  ],
  stany: { doMagazynuZs: 300, przyprawioneZostalo: 390 },
  stratyReceptur: [
    { recipeId: 'r1', recipeName: 'KIRMIZI', dni: 12, ubytekKg: 24, zuzycieKg: 1176, proc: 2, zaMaloDanych: false },
    { recipeId: 'r2', recipeName: 'DROBIOWY', dni: 4, ubytekKg: 4, zuzycieKg: 396, proc: 1, zaMaloDanych: true },
  ],
}
const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'bok', openModule: vi.fn() } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><BilansDniaModule active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)

afterEach(cleanup)
beforeEach(() => { vi.clearAllMocks() })

describe('BilansDniaModule', () => {
  it('kgPelne z odstępem tysięcy', () => {
    expect(kgPelne(1500)).toBe('1 500 kg')
    expect(kgPelne(12.5)).toBe('12,5 kg')
  })

  it('pokazuje trzy etapy z ubytkiem i procentem', async () => {
    api.pobierz.mockResolvedValue(DZIEN)
    mount()
    const r = await screen.findByTestId('etap-rozbior')
    expect(r.textContent).toContain('Rozbiór')
    expect(r.textContent).toContain('1 500 kg')
    expect(r.textContent).toContain('ubytek 25 kg (1,7%)')
    expect(screen.getByTestId('etap-masowanie').textContent).toContain('Masowanie')
    expect(screen.getByTestId('etap-produkcja').textContent).toContain('Produkcja')
    expect(screen.getByText(/do magazynu \+300 kg/)).toBeTruthy()
  })

  it('etap bez danych mówi „brak danych z hali”', async () => {
    api.pobierz.mockResolvedValue({ ...DZIEN, etapy: [DZIEN.etapy[0], etap('masowanie'), DZIEN.etapy[2]] })
    mount()
    expect((await screen.findByTestId('etap-masowanie')).textContent).toContain('brak danych z hali')
  })

  it('stara droga ma dopisek', async () => {
    api.pobierz.mockResolvedValue({ ...DZIEN, etapy: [DZIEN.etapy[0], DZIEN.etapy[1],
      etap('produkcja', { brakDanych: false, staraDroga: true, wyjscieKg: 238 })] })
    mount()
    expect((await screen.findByTestId('etap-produkcja')).textContent).toContain('stara droga, bez skanów: bez bilansu')
  })

  it('czerwony etap ma data-czerwony="true"', async () => {
    api.pobierz.mockResolvedValue(DZIEN)
    mount()
    expect((await screen.findByTestId('etap-produkcja')).dataset.czerwony).toBe('true')
    expect(screen.getByTestId('etap-rozbior').dataset.czerwony).toBe('false')
  })

  it('kliknięcie etapu rozwija partie', async () => {
    api.pobierz.mockResolvedValue(DZIEN)
    mount()
    fireEvent.click(await screen.findByRole('button', { name: /Rozbiór/ }))
    expect(screen.getByTestId('partie-rozbior').textContent).toContain('901')
  })

  it('strata receptur: za mało danych (4 dni)', async () => {
    api.pobierz.mockResolvedValue(DZIEN)
    mount()
    expect(await screen.findByText(/za mało danych \(4 dni\)/)).toBeTruthy()
    expect(screen.getByTestId('strata-r1').textContent).toContain('2%')
  })

  it('strzałka ← pobiera poprzedni dzień', async () => {
    api.pobierz.mockResolvedValue(DZIEN)
    mount()
    await screen.findByTestId('etap-rozbior')
    fireEvent.click(screen.getByRole('button', { name: 'Poprzedni dzień' }))
    await waitFor(() => expect(api.pobierz).toHaveBeenLastCalledWith('2026-12-20'))
  })
})
