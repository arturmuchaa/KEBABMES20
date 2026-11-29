// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import type { SledzenieWynik } from '@/lib/api'

const sl = vi.hoisted(() => ({ szukaj: vi.fn(), wynik: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), sledzenieApi: sl }))
vi.mock('../../zaklad/firma', () => ({ useFirma: () => ({ name: 'Zakład Testowy', vetNumber: '12345678' }) }))
import { SledzenieModule } from './SledzenieModule'

export const WYNIK: SledzenieWynik = {
  start: { typ: 'partia_wyrobu', klucz: '051126 683', opis: 'Partia wyrobu · KIRMIZI · 05.11.2026 · 160 szt' },
  czasMs: 72,
  wstecz: {
    surowiec: [{ wsad: '683', znaleziona: true, material: 'Mięso z/s', receptionNo: '12/11', receivedDate: '2026-11-04', supplier: 'Hurtownia Testowa',
      documentNo: 'WZ 5', supplierBatches: [{ no: 'P-77', slaughterDate: '2026-11-03', kg: 2000 }], rozbior: { dni: [{ date: '2026-11-04', kg: 1500 }], kgMiesa: 1500 } }],
    karty: [{ cardId: 'c1', cardNo: 'PK/3/11/26', date: '2026-11-05', recipe: 'KIRMIZI', recipeId: 'r1', status: 'zatwierdzona',
      dostawy: [{ name: 'Pieprz', unit: 'kg', dfNo: 'DF/3/11', qty: 3.1 }] }],
  },
  doPrzodu: {
    partie: [{ batchNo: '051126 683', recipe: 'KIRMIZI', producedDate: '2026-11-05', szt: 160, kg: 4605, wMrozniSzt: 0, wyslanoSzt: 160,
      hdi: [{ number: '15/11/26', client: 'Klient A', clientId: 'k1', dateIso: '2026-11-07', szt: 13, kg: 485, wariant: false, powod: null },
        { number: '19/11/26/1', client: 'Klient A', clientId: 'k1', dateIso: '2026-11-09', szt: 5, kg: 100, wariant: true, powod: 'wariant do faktury' }],
      wydania: [{ number: 'WM/17/11/26', date: '2026-11-09', szt: 120 }] }],
    klienci: [
      { clientId: 'k1', name: 'Klient A', address: 'ul. Próbna 1, 00-001 Testowo', phone: '+48 600 000 000', email: 'a@example.com', contact: 'Jan', szt: 13, kg: 485, dokumenty: ['15/11/26'], bezHdi: false },
      { clientId: 'k2', name: 'Odbiorca B', address: null, phone: null, email: null, contact: null, szt: 147, kg: 4120, dokumenty: ['WM/17/11/26'], bezHdi: true },
    ],
    bilans: { wyprodukowanoSzt: 160, wyprodukowanoKg: 4605, wyslanoSzt: 160, wMrozniSzt: 0, naHdiSzt: 13, naHdiKg: 485, roznicaSzt: 0, hdiMinusWyslaneSzt: -147, wydanoBezHdiSzt: 147 },
  },
}

const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'dol', appRef: { current: null }, scale: 1 } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><div className="app"><SledzenieModule active setCtx={vi.fn()} setCmds={vi.fn()} /></div></AppCtx.Provider>)
const wpisz = (t: string) => { const p = screen.getByLabelText('Szukaj partii lub dokumentu'); fireEvent.change(p, { target: { value: t } }); fireEvent.keyDown(p, { key: 'Enter' }) }

describe('Śledzenie partii — ekran', () => {
  afterEach(cleanup)
  beforeEach(() => { sl.szukaj.mockReset(); sl.wynik.mockReset() })

  it('jedno trafienie otwiera wynik od razu', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('051126 683')
    await waitFor(() => expect(sl.wynik).toHaveBeenCalledWith('partia_wyrobu', '051126 683'))
    const w = await screen.findByLabelText('Wynik śledzenia')
    expect(within(w).getByText('12/11')).toBeTruthy()
    expect(within(w).getByText('Hurtownia Testowa')).toBeTruthy()
    expect(within(w).getAllByText('15/11/26').length).toBeGreaterThan(0)
    expect(within(w).getByText('DF/3/11')).toBeTruthy()
    expect(within(w).getByText(/odpowiedź w 0,07 s/)).toBeTruthy()
  })

  it('kilka trafień daje listę wyboru', async () => {
    sl.szukaj.mockResolvedValue([{ typ: 'wsad', klucz: '743', opis: 'Partia surowca 743' }, { typ: 'partia_dostawcy', klucz: '743', opis: 'Partia dostawcy 743' }])
    sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('743')
    fireEvent.click(await screen.findByRole('button', { name: /Partia dostawcy 743/ }))
    await waitFor(() => expect(sl.wynik).toHaveBeenCalledWith('partia_dostawcy', '743'))
  })

  it('brak trafień — komunikat', async () => {
    sl.szukaj.mockResolvedValue([])
    mount(); wpisz('999')
    expect(await screen.findByText(/Nic nie znaleziono dla „999”/)).toBeTruthy()
  })

  it('bilans pokazuje wydania bez HDI na żółto, odbiorcy bez HDI oznaczeni', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('051126 683')
    const bilans = await screen.findByLabelText('Bilans ilości')
    expect(within(bilans).getByText(/147 szt wydano bez HDI/).closest('.sl-uwaga')!.className).toMatch(/warn/)
    const kl = screen.getByLabelText('Odbiorcy')
    expect(within(kl).getByText('Odbiorca B').closest('tr')!.textContent).toMatch(/bez HDI/)
    expect(within(kl).getByText('+48 600 000 000')).toBeTruthy()
  })

  it('wariant HDI jest pokazany, ale przekreślony z powodem', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('051126 683')
    const el = await screen.findByText('19/11/26/1')
    expect(el.closest('li')!.className).toMatch(/sl-pominiete/)
    expect(el.closest('li')!.textContent).toMatch(/wariant do faktury/)
  })

  it('Ctrl+F ustawia fokus w polu', async () => {
    mount()
    fireEvent.keyDown(screen.getByLabelText('Wynik śledzenia albo pusty stan').parentElement!, { key: 'f', ctrlKey: true })
    expect(document.activeElement).toBe(screen.getByLabelText('Szukaj partii lub dokumentu'))
  })
})
