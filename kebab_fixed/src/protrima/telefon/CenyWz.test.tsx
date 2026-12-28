// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
const m = vi.hoisted(() => ({ byId: vi.fn(), updatePrices: vi.fn(), eurRate: vi.fn(), user: { role: 'admin' } }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), wzApi: { byId: m.byId, updatePrices: m.updatePrices, pdfUrl: (x: string) => x }, fxApi: { eurRate: m.eurRate } }))
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: m.user }) }))
import { AppCtx, type AppApi } from '../shell/context'
import { nazwaPaczki, Paczka } from './Paczka'

const zmiana = vi.fn()
const pokaz = (bezCen: boolean) => render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><Paczka nazwa="BAR" onOtworz={() => {}} onZmiana={zmiana}
  papiery={[{ key: 'wz-w1', etykieta: 'WZ', numer: 'WZ/1/12/26', url: 'u', plik: 'BAR WZ 1-12-26.pdf', bezCen }, { key: 'wz-m1', etykieta: 'WM (wewnętrzny)', numer: 'WM/1/12/26', url: 'u', plik: 'x.pdf' }]} /></AppCtx.Provider>)
beforeEach(() => { vi.clearAllMocks(); m.user = { role: 'admin' }; m.eurRate.mockResolvedValue({ rate: 4.25 }); m.updatePrices.mockResolvedValue({})
  m.byId.mockResolvedValue({ valued: false, currency: 'PLN', eur_rate: null, cennik: { waluta: 'EUR', ceny: { EUR: { 't|r': 3.2 }, PLN: {} } },
    lines: [{ name: 'UDO', qty: 10, unit: 'szt', total_kg: 100, rodzaj: 't|r', price: null }, { name: 'TAVUK', qty: 5, unit: 'szt', total_kg: 50, rodzaj: 'x|r', price: null }] }) })
afterEach(cleanup)

it('ceny na wystawionym WZ z telefonu: podpowiedź klienta, kurs NBP, brakująca cena zatrzymuje', async () => {
  pokaz(true)
  expect(screen.getAllByRole('button', { name: /ceny/i })).toHaveLength(1)          // na WM cen nie ma
  fireEvent.click(screen.getByRole('button', { name: 'Wpisz ceny, WZ/1/12/26' }))
  expect((await screen.findByLabelText('Cena, UDO') as HTMLInputElement).value).toBe('3,20')
  await waitFor(() => expect((screen.getByLabelText('Kurs EUR') as HTMLInputElement).value).toBe('4,25'))
  fireEvent.click(screen.getByRole('button', { name: 'Zapisz ceny' }))
  expect((await screen.findByText('Wpisz cenę: TAVUK'))).toBeTruthy(); expect(m.updatePrices).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Cena, TAVUK'), { target: { value: '3,35' } })
  fireEvent.click(screen.getByRole('button', { name: 'Zapisz ceny' }))
  await waitFor(() => expect(m.updatePrices).toHaveBeenCalledWith('w1', [{ index: 0, price: 3.2 }, { index: 1, price: 3.35 }], 'EUR', 4.25))
  await waitFor(() => expect(zmiana).toHaveBeenCalled())
})
it('wycenione WZ można poprawić; konto tylko do podglądu nie widzi cen', () => {
  pokaz(false); expect(screen.getByRole('button', { name: 'Popraw ceny, WZ/1/12/26' })).toBeTruthy(); cleanup()
  m.user = { role: 'podglad' }; pokaz(true); expect(screen.queryByRole('button', { name: /ceny/i })).toBeNull()
})
it('nazwa jednego PDF z kilku papierów: skrót klienta, rodzaje i numery', () => {
  const p = (plik: string) => ({ key: plik, etykieta: '', numer: '', url: '', plik })
  expect(nazwaPaczki('BAR', [p('BAR WZ 1-12-26.pdf'), p('BAR HDI 5-12-26.pdf')])).toBe('BAR WZ 1-12-26, HDI 5-12-26.pdf')
  expect(nazwaPaczki('BAR', [p('BAR WZ 1-12-26.pdf')])).toBe('BAR WZ 1-12-26.pdf')
  expect(nazwaPaczki('', [p('BAR WZ 1-12-26.pdf'), p('SMAK WZ 2-12-26.pdf')])).toBe('BAR WZ 1-12-26, SMAK WZ 2-12-26.pdf')
  expect(nazwaPaczki('BAR', Array.from({ length: 9 }, (_, i) => p(`BAR HDI do faktury ${i}-12-26.pdf`)))).toBe('BAR 9 dokumentów.pdf')
})
