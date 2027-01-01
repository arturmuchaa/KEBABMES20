// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'

const pl = vi.hoisted(() => ({ widok: vi.fn(), wskazniki: vi.fn(), szkic: vi.fn(), szkiceMasowania: vi.fn(), usunSzkic: vi.fn(), doPrzodu: vi.fn(), dodajDoPrzodu: vi.fn() }))
const mix = vi.hoisted(() => ({ dayPlan: vi.fn(), saveDayPlan: vi.fn(), demand: vi.fn(), stale: vi.fn() }))
const prod = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), updateStatus: vi.fn() }))
const units = vi.hoisted(() => ({ generateFromPlanLine: vi.fn() }))
vi.mock('../data/store', () => ({ OrdersProvider: ({ children }: { children: React.ReactNode }) => children, useOrders: () => ({ orders: [], stock: [], loading: false, error: null, stamp: null, byId: () => undefined }) }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => {} }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), planowanieApi: pl, mixingOrdersApi: mix, productionPlansApi: prod, finishedUnitsApi: units,
  recipesApi: { list: () => Promise.resolve([{ id: 'k', name: 'KIRMIZI', ingredients: [], components: [] }]) }, ingredientsApi: { stock: () => Promise.resolve([]) },
  meatStockApi: { list: () => Promise.resolve({ data: [{ id: 'm1', lotNo: '801', kgAvailable: 5000, expiryDate: '2099-01-02', materialTypeId: 'mat-mieso-zs', status: 'AVAILABLE' }] }) },
  productTypesApi: { list: () => Promise.resolve([{ id: 'u', name: 'KEBAB UDO 100%', components: [] }]) }, packagingApi: { list: () => Promise.resolve([]) },
  seasonedPalletsApi: { list: () => Promise.resolve([{ id: 'p1', palletNo: 41, batchNo: '724', recipeId: 'k', kgWeighed: 600, status: 'in_cold', isRemainder: false, mixedAt: new Date().toISOString(), planIds: [] }]) },
  clientOrdersApi: { list: () => Promise.resolve([]), productionProgress: () => Promise.resolve({ lines: [] }) } }))
const auth = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: auth.user, loading: false, loginOffice: vi.fn(), logout: vi.fn() }) }))
import { czytajAdres, Telefon } from './Telefon'
import { fmt } from './liczby'

const D = '2099-01-05'
const DZIEN = { data: D, pracuje: { masownia: true, produkcja: true, magazyn: true, wyjazdy: true }, wyjazdy: [], masowanieZaplanowaneKg: 0, masowanieDoZaplanowaniaKg: 1200, masowanieSzkicKg: 0, ponadCel: false, produkcjaZaplanowanaKg: 0, produkcjaDoZaplanowaniaKg: 0, limitProdukcjiKg: null, mieso: null }
const LINIA = { id: 'l1', position: 1, qty: 10, qtyDone: 0, kgPerUnit: 40, recipeId: 'k', productTypeId: 'u', clientName: 'KLIENT TEST', pallets: [] as unknown[] }
const plan = (o: object) => ({ id: 'pp', planNo: 'PROD/1', planDate: D, status: 'draft', summary: null, lines: [LINIA], ...o })
const tekst = (e: Element) => (e.textContent ?? '').replace(/\s/g, ' ')

beforeEach(() => {
  vi.clearAllMocks(); auth.user = { kind: 'office', role: 'office' }
  pl.widok.mockResolvedValue({ dzis: D, od: D, dni: [DZIEN], przydzialy: [], ostrzezenia: [], ustawienia: { celKg: 8000, maxKg: 9000 }, masowanieDnia: [{ dzien: D, recipeId: 'k', recipeName: 'KIRMIZI', grupa: 2, kgMiesa: 1200 }] })
  pl.wskazniki.mockResolvedValue({ zagrozenia: [] }); pl.szkic.mockResolvedValue({ dzienMasowania: D, dzienProdukcji: '2099-01-06' }); pl.usunSzkic.mockResolvedValue({ ok: true })
  pl.szkiceMasowania.mockResolvedValue([{ id: 's1', recipeId: 'k', recipeName: 'KIRMIZI', meatKg: 1200 }])
  mix.dayPlan.mockResolvedValue({ items: [] }); mix.demand.mockResolvedValue({ items: [] }); mix.stale.mockResolvedValue([]); mix.saveDayPlan.mockResolvedValue({ items: [] })
  prod.list.mockResolvedValue([plan({})]); prod.update.mockResolvedValue({ id: 'pp' }); prod.updateStatus.mockResolvedValue(undefined); units.generateFromPlanLine.mockResolvedValue([])
})
afterEach(() => { cleanup(); location.hash = '' })

describe('Planowanie z telefonu', () => {
  it('liczby: tysiące z odstępem, przecinek, minus', () => { expect([4600, 39112.5, 12, -250, 1234567].map(fmt).map(x => x.replace(/\u00a0/g, ' '))).toEqual(['4 600', '39 112,5', '12', '−250', '1 234 567']) })
  it('adres dnia musi mieć datę', () => {
    expect(czytajAdres(`#/masowanie/${D}`)).toEqual({ ekran: 'masowanie', id: D }); expect(czytajAdres('#/produkcja/cos')).toEqual({ ekran: 'plan' })
  })
  it('szkic dnia powstaje dopiero po potwierdzeniu', async () => {
    location.hash = `#/dzien/${D}`; render(<Telefon />)
    fireEvent.click(await screen.findByRole('button', { name: 'Ułóż szkic planu' })); expect(pl.szkic).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ułóż szkic' }))
    await waitFor(() => expect(pl.szkic).toHaveBeenCalledWith(D))
  })
  it('masowanie: szkic do planu z partią, zmiana kg i zapis', async () => {
    location.hash = `#/masowanie/${D}`; render(<Telefon />)
    fireEvent.click(await screen.findByRole('button', { name: 'Przenieś do planu' }))
    const poz = await screen.findByRole('region', { name: 'Pozycje planu' }); expect(tekst(poz)).toContain('1 partia 801')
    fireEvent.click(within(poz).getByRole('button', { name: /KIRMIZI/ })); fireEvent.click(screen.getByRole('button', { name: 'Więcej o 200 kg' })); fireEvent.click(screen.getByRole('button', { name: 'Dobierz od najkrótszego terminu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Gotowe' })); fireEvent.click(screen.getByRole('button', { name: 'Zapisz plan masowania' }))
    await waitFor(() => expect(mix.saveDayPlan).toHaveBeenCalledWith([expect.objectContaining({ recipeId: 'k', meatKg: 1400, meatLots: [{ meatLotId: 'm1', kgPlanned: 1400 }] })], D))
    await waitFor(() => expect(pl.usunSzkic).toHaveBeenCalledWith('s1'))
  })
  it('produkcja: bez palet nie wyśle; po dobraniu i zapisie wysyła i tworzy sztuki do etykiet', async () => {
    location.hash = `#/produkcja/${D}`; render(<Telefon />)
    expect((await screen.findByRole('button', { name: 'Wyślij na produkcję' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Dobierz palety do wszystkich' }))
    prod.list.mockResolvedValue([plan({ lines: [{ ...LINIA, pallets: [{ id: 'p1', palletNo: 41, batchNo: '724', recipeId: 'k', kgWeighed: 600, status: 'in_cold' }] }] })])
    fireEvent.click(await screen.findByRole('button', { name: 'Zapisz plan produkcji' }))
    await waitFor(() => expect(prod.update).toHaveBeenCalledWith('pp', expect.objectContaining({ planDate: D, lines: [expect.objectContaining({ palletIds: ['p1'] })] })))
    fireEvent.click(await screen.findByRole('button', { name: 'Wyślij na produkcję' })); expect(prod.updateStatus).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Wyślij' }))
    await waitFor(() => expect(prod.updateStatus).toHaveBeenCalledWith('pp', 'active')); await waitFor(() => expect(units.generateFromPlanLine).toHaveBeenCalledWith('l1'))
  })
  it('plan dnia pokazuje, co jest robione, także zamówienia bez terminu', async () => {
    const P = { dzienMasowania: D, dzienProdukcji: '2099-01-06', orderId: 'o1', orderNo: 'A/1', klient: 'KLIENT TEST', recipeId: 'k', recipeName: 'KIRMIZI', grupa: 2, wyjazd: '2099-01-08', kgMiesa: 800, kgWyrobu: 1000, ponadCel: false }
    pl.widok.mockResolvedValue({ dzis: D, od: D, dni: [DZIEN], przydzialy: [P, { ...P, orderId: 'o2', orderNo: 'B/1', klient: 'DRUGI TEST', wyjazd: '' }], ostrzezenia: [], ustawienia: { celKg: 8000, maxKg: 9000 }, masowanieDnia: [] })
    location.hash = `#/dzien/${D}`; render(<Telefon />)
    const r = await screen.findByRole('region', { name: 'Zamówienia w planie' })
    expect(tekst(r)).toContain('KLIENT TESTKIRMIZI, wyjazd 08.01'); expect(tekst(r)).toContain('DRUGI TESTKIRMIZI, bez terminu'); expect(tekst(r)).toContain('masowanie 05.01, produkcja 06.01')
  })
  describe('Produkcja do przodu', () => {
    const p = { clientId: 'c1', recipeId: 'k', recipeName: 'KIRMIZI', productTypeId: 'u', productTypeName: 'KEBAB UDO', packagingId: 'm', packagingName: 'METAL', kgPerUnit: 25, propozycja: 30, gotowe: 5, doPrzodu: 0, otwarte: 12, okresy: [30, 35, 40], coIleDni: 14, ostatnio: '2098-12-14' }
    beforeEach(() => pl.doPrzodu.mockResolvedValue({ dzis: D, dni: 14, wolne: [{ data: D, kg: 600 }], klienci: [{ id: 'c1', klient: 'KLIENT TEST', trafnosc: 97, pozycje: [p] }] }))
    it('klient zwinięty, nic nie zaznaczone samo; poprawiona ilość idzie do planu', async () => {
      pl.dodajDoPrzodu.mockResolvedValue({ ok: true, zamowienia: ['A/1'] })
      location.hash = '#/plan'; render(<Telefon />)
      fireEvent.click(await screen.findByRole('button', { name: 'Produkcja do przodu' }))
      const okno = await screen.findByRole('dialog'); const rozwin = await within(okno).findByRole('button', { name: 'Pozycje: KLIENT TEST' })
      expect((within(okno).getByRole('button', { name: 'Dodaj do planu' }) as HTMLButtonElement).disabled).toBe(true)
      expect(within(okno).queryByLabelText(/KEBAB UDO KIRMIZI/)).toBeNull()
      fireEvent.click(rozwin); fireEvent.click(within(okno).getByLabelText('KLIENT TEST KEBAB UDO KIRMIZI 25 kg'))
      fireEvent.change(within(okno).getByLabelText(/Ile zrobić/), { target: { value: '20' } }); expect(tekst(okno)).toContain('Wybrano 500 kg')
      fireEvent.click(within(okno).getByRole('button', { name: 'Dodaj do planu' }))
      await waitFor(() => expect(pl.dodajDoPrzodu).toHaveBeenCalledWith([{ clientId: 'c1', recipeId: 'k', productTypeId: 'u', packagingId: 'm', kgPerUnit: 25, qty: 20 }]))
    })
    it('konto „tylko podgląd” nie ma przycisku', async () => {
      auth.user = { kind: 'office', role: 'podglad' }; location.hash = '#/plan'; render(<Telefon />)
      await screen.findByRole('region', { name: 'Najbliższe dni' }); expect(screen.queryByRole('button', { name: 'Produkcja do przodu' })).toBeNull()
    })
  })
  it('niezapisany plan: wyjście pyta, a po odmowie zostaje na ekranie', async () => {
    location.hash = `#/masowanie/${D}`; render(<Telefon />); fireEvent.click(await screen.findByRole('button', { name: 'Przenieś do planu' }))
    const pyt = vi.spyOn(window, 'confirm').mockReturnValue(false); location.hash = '#/dzis'
    await waitFor(() => expect(pyt).toHaveBeenCalled()); expect(screen.getByRole('button', { name: 'Zapisz plan masowania' })).toBeTruthy(); expect(location.hash).toBe(`#/masowanie/${D}`); pyt.mockRestore()
  })
  it('konto „tylko podgląd” widzi plan, ale go nie zmieni', async () => {
    auth.user = { kind: 'office', role: 'podglad' }; location.hash = `#/produkcja/${D}`; render(<Telefon />)
    await screen.findByText('KLIENT TEST'); expect(screen.queryByRole('button', { name: /Dodaj z zamówień|Wyślij|Zapisz/ })).toBeNull()
  })
})
