// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

const api = vi.hoisted(() => ({ widok: vi.fn(), wskazniki: vi.fn(), kalendarz: vi.fn(), zapiszDzien: vi.fn(), ustawienia: vi.fn(), szkic: vi.fn(), doPrzodu: vi.fn(), dodajDoPrzodu: vi.fn() }))
const zam = vi.hoisted(() => ({ braki: vi.fn(), zmniejszOBraki: vi.fn(), przelozWyjazd: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), planowanieApi: api, clientOrdersApi: zam }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => 'online' }))
import { PlanowanieModule } from './PlanowanieModule'
import { akcjeWyjazdu, jestCoRobic, paskiMasowania, kg } from './model'

const pracuje = { masownia: true, produkcja: true, magazyn: true, wyjazdy: true }
const dzien = (data: string, o: object = {}) => ({
  data, pracuje, wyjazdy: [], masowanieZaplanowaneKg: 0, masowanieDoZaplanowaniaKg: 0, masowanieSzkicKg: 0, ponadCel: false,
  produkcjaZaplanowanaKg: 0, produkcjaDoZaplanowaniaKg: 0, limitProdukcjiKg: null, mieso: null, ...o,
})
const WIDOK = {
  dzis: '2026-12-14', od: '2026-12-14', ustawienia: { celKg: 8000, maxKg: 9000 }, ostrzezenia: [],
  dni: [
    dzien('2026-12-14', { masowanieZaplanowaneKg: 7000 }),
    dzien('2026-12-15', { masowanieDoZaplanowaniaKg: 8600, ponadCel: true, wyjazdy: [{ orderId: 'o1', orderNo: 'Z/1', klient: 'TEST KLIENT A', kg: 4200, status: 'confirmed' }] }),
    dzien('2026-12-16', { pracuje: { ...pracuje, masownia: false, produkcja: false } }),
  ],
  przydzialy: [{ dzienMasowania: '2026-12-15', dzienProdukcji: '2026-12-16', orderId: 'o1', orderNo: 'Z/1', klient: 'TEST KLIENT A',
    recipeId: 'rk', recipeName: 'KIRMIZI', grupa: 2, wyjazd: '2026-12-17', kgMiesa: 8600, kgWyrobu: 12900, ponadCel: true }],
  masowanieDnia: [{ dzien: '2026-12-15', recipeId: 'rb', recipeName: 'BEYAZ AFIYET', grupa: 1, kgMiesa: 2000 },
    { dzien: '2026-12-15', recipeId: 'rk', recipeName: 'KIRMIZI', grupa: 2, kgMiesa: 6000 }],
}
const WSK = {
  dzis: { masowanie: { planKg: 8000, wykonaneKg: 2000, tempo: 'zagrożone' }, produkcja: { planKg: 0, wykonaneKg: 0, tempo: null } },
  okres7: { masowanie: 0.97, produkcja: 0.9 }, okres30: { masowanie: 0.95, produkcja: 0.88 }, dni: [],
  zagrozenia: [{ typ: 'wyjazd_bez_kompletu', waga: 3, tekst: 'Z/1 TEST KLIENT A: wyjazd jutro, brakuje 400 kg wyrobu' },
    { typ: 'zamiana', waga: 2, tekst: 'Zmień MAS/2 (1 000 kg) z BEYAZ na KIRMIZI — jeszcze nie rozpoczęte' }],
}
const app = { toast: vi.fn(), editOrder: vi.fn(), gotoOrders: vi.fn(), setPanel: vi.fn(), panel: 'bok' } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><PlanowanieModule active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)
afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  api.widok.mockResolvedValue(WIDOK); api.wskazniki.mockResolvedValue(WSK)
  api.szkic.mockResolvedValue({ mixingOrderIds: ['m'], productionPlanId: 'p', dzienMasowania: '2026-12-15', dzienProdukcji: '2026-12-16' })
})

describe('Planowanie', () => {
  it('dni: masowanie z kg, ponad cel oznaczone, dzień wolny, wyjazd klienta', async () => {
    mount()
    await waitFor(() => expect(screen.getByTestId('masowanie-2026-12-15').textContent).toContain('8 600 kg'))
    expect(screen.getByTestId('masowanie-2026-12-15').querySelector('[data-testid="ponad-cel"]')).not.toBeNull()
    expect(screen.getByTestId('masowanie-2026-12-16').textContent).toContain('wolne')
    expect(screen.getByText('TEST KLIENT A')).toBeTruthy()
    expect(screen.queryByTestId('szkic-2026-12-14')).toBeNull()      // nic do zaplanowania
  })

  it('masowanie dnia: białe, potem żółte, same kilogramy bez podziału na masownice', async () => {
    mount()
    await waitFor(() => expect(screen.getByTestId('wsady-2026-12-15')).toBeTruthy())
    const t = screen.getByTestId('wsady-2026-12-15').textContent ?? ''
    expect(t.indexOf('BEYAZ AFIYET')).toBeLessThan(t.indexOf('KIRMIZI'))
    expect(t).toContain('6 000 kg')
    expect(t).not.toMatch(/wsad|×/)     // o masownicach decyduje hala
  })

  it('przy wyjeździe widać, co zostało do zrobienia', async () => {
    const stan = { brakKg: 320, doSpakowaniaKg: 2250, doSpakowaniaKartonow: 3, bezRozpisuKg: 0, doMrozniKartonow: 0, doPoprawyKartonow: 0, naAucie: false }
    const w = { ...WIDOK.dni[1].wyjazdy[0], stan } as any
    api.widok.mockResolvedValue({ ...WIDOK, dni: [WIDOK.dni[0], { ...WIDOK.dni[1], wyjazdy: [w] }, WIDOK.dni[2]] })
    mount()
    expect(await screen.findByText('brak 320 kg')).toBeTruthy()
    expect(screen.getByText('do spakowania 2 250 kg (3 kartony)')).toBeTruthy()
    const pusty = { ...stan, brakKg: 0, doSpakowaniaKg: 0, doSpakowaniaKartonow: 0 }
    expect(akcjeWyjazdu({ ...w, stan: pusty })).toEqual([{ tekst: 'gotowe do załadunku', ton: 'dobrze' }])
    expect(akcjeWyjazdu({ ...w, stan: { ...pusty, naAucie: true } })[0].tekst).toBe('na aucie')
    expect(akcjeWyjazdu({ ...w, stan: { ...pusty, bezRozpisuKg: 1650 } })[0].tekst.replace(/\u00A0/g, ' ')).toBe('rozpisz na kartony 1 650 kg')
    expect(jestCoRobic(w)).toBe(true)
    expect(jestCoRobic({ ...w, stan: pusty })).toBe(false)
    expect(akcjeWyjazdu({ ...w, status: 'done', stan: null })[0].tekst).toBe('wysłane')
    expect(akcjeWyjazdu({ ...w, stan: undefined })).toEqual([])      // starszy serwer
  })

  describe('Produkcja do przodu', () => {
    const p = { clientId: 'c1', recipeId: 'r1', recipeName: 'KIRMIZI', productTypeId: 't1', productTypeName: 'KEBAB UDO', packagingId: 'm1', packagingName: 'METAL',
      kgPerUnit: 25, propozycja: 30, gotowe: 5, doPrzodu: 0, otwarte: 12, okresy: [30, 35, 40], coIleDni: 14, ostatnio: '2026-12-14' }
    const D = { dzis: '2026-12-14', dni: 14, wolne: [{ data: '2026-12-15', kg: 600 }], klienci: [
      { id: 'c1', klient: 'TEST KLIENT A', trafnosc: 97, pozycje: [p] }, { id: 'c2', klient: 'TEST KLIENT B', trafnosc: 70, pozycje: [{ ...p, clientId: 'c2', kgPerUnit: 10 }] }] }
    const otworz = async () => { api.doPrzodu.mockResolvedValue(D); mount(); fireEvent.click(await screen.findByRole('button', { name: /Produkcja do przodu/ })); await screen.findByText('TEST KLIENT B') }

    it('nic nie jest zaznaczone samo; wybrane sztuki z poprawioną ilością idą do planu', async () => {
      api.dodajDoPrzodu.mockResolvedValue({ ok: true, zamowienia: ['A/Z/1'] })
      await otworz()
      expect((screen.getByRole('button', { name: 'Dodaj do planu' }) as HTMLButtonElement).disabled).toBe(true)
      expect(screen.getByText('sprawdza się w 97%')).toBeTruthy()
      expect(screen.getByText('niepewne, sprawdza się w 70%')).toBeTruthy()
      fireEvent.click(screen.getByLabelText('TEST KLIENT A KEBAB UDO KIRMIZI 25 kg'))
      fireEvent.change(screen.getByLabelText(/Ile zrobić/), { target: { value: '20' } })
      fireEvent.click(screen.getByRole('button', { name: 'Dodaj do planu' }))
      await waitFor(() => expect(api.dodajDoPrzodu).toHaveBeenCalledWith([{ clientId: 'c1', recipeId: 'r1', productTypeId: 't1', packagingId: 'm1', kgPerUnit: 25, qty: 20 }]))
    })
    it('ostrzega, gdy wybrano więcej niż wolne miejsce, i nie puszcza złej liczby', async () => {
      await otworz()
      fireEvent.click(screen.getByLabelText('Wszystko dla TEST KLIENT A'))
      expect(screen.getByText(/więcej niż wolne miejsce/)).toBeTruthy()
      fireEvent.change(screen.getByLabelText(/Ile zrobić/), { target: { value: '1,5' } })
      expect((screen.getByRole('button', { name: 'Dodaj do planu' }) as HTMLButtonElement).disabled).toBe(true)
    })
  })

  describe('Co zrobić? przy wyjeździe', () => {
    const stan = { brakKg: 300, doSpakowaniaKg: 0, doSpakowaniaKartonow: 0, bezRozpisuKg: 0, doMrozniKartonow: 0, doPoprawyKartonow: 0, naAucie: false }
    const B = { orderId: 'o1', orderNo: 'Z/1', klient: 'TEST KLIENT A', wyjazd: '2026-12-15', blokada: null, najwczesniej: '2026-12-17',
      linie: [{ lineId: 'l1', nazwa: 'KEBAB UDO KIRMIZI', kgPerUnit: 15, zamowiono: 100, brak: 20, wPlanie: 0 }] }
    const otworz = async (b: object = {}) => {
      zam.braki.mockResolvedValue({ ...B, ...b })
      api.widok.mockResolvedValue({ ...WIDOK, dni: [WIDOK.dni[0], { ...WIDOK.dni[1], wyjazdy: [{ ...WIDOK.dni[1].wyjazdy[0], stan }] }, WIDOK.dni[2]] })
      mount(); fireEvent.click(await screen.findByRole('button', { name: 'Co zrobić: TEST KLIENT A' }))
      await waitFor(() => expect(zam.braki).toHaveBeenCalledWith('o1'))
    }

    it('zmniejsza o wybrane sztuki i mówi, które kartki wydrukować', async () => {
      zam.zmniejszOBraki.mockResolvedValue({ ok: true, kartony: [{ kartonNo: 1001, zabrano: 5, zostalo: 15 }] })
      await otworz()
      const pole = await screen.findByLabelText('Zdejmij KEBAB UDO KIRMIZI 15 kg')
      fireEvent.change(pole, { target: { value: '21' } })
      expect((screen.getByRole('button', { name: /Zmniejsz o/ }) as HTMLButtonElement).disabled).toBe(true)
      fireEvent.change(pole, { target: { value: '5' } })
      fireEvent.click(screen.getByRole('button', { name: 'Zmniejsz o 75 kg' }))
      await waitFor(() => expect(zam.zmniejszOBraki).toHaveBeenCalledWith('o1', { l1: 5 }))
      await waitFor(() => expect(app.toast).toHaveBeenCalledWith(expect.objectContaining({ detail: 'Wydrukuj nowe kartki kartonów: 1001.' })))
      expect(api.widok).toHaveBeenCalledTimes(2)      // plan przeliczony od nowa
    })

    it('przekłada wyjazd, podpowiadając najbliższy możliwy dzień', async () => {
      zam.przelozWyjazd.mockResolvedValue({ ok: true, wyjazd: '2026-12-17' })
      await otworz()
      await waitFor(() => expect((screen.getByLabelText('Nowy dzień wyjazdu') as HTMLInputElement).value).toBe('2026-12-17'))
      fireEvent.click(screen.getByRole('button', { name: 'Przełóż' }))
      await waitFor(() => expect(zam.przelozWyjazd).toHaveBeenCalledWith('o1', '2026-12-17'))
    })

    it('wystawione dokumenty: zmiany zablokowane, edycja i kartony otwierają zamówienie', async () => {
      await otworz({ blokada: 'Wystawiony WM/1' })
      expect(await screen.findByText('Wystawiony WM/1')).toBeTruthy()
      expect((screen.getByRole('button', { name: 'Zmniejsz o 300 kg' }) as HTMLButtonElement).disabled).toBe(true)
      expect((screen.getByRole('button', { name: 'Przełóż' }) as HTMLButtonElement).disabled).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: 'Kartony zamówienia' }))
      expect(app.gotoOrders).toHaveBeenCalledWith({ select: 'o1', tab: 'pallets' })
    })

    it('odmowa serwera zostaje w oknie', async () => {
      zam.zmniejszOBraki.mockRejectedValue(new Error('Braki się zmieniły'))
      await otworz(); fireEvent.click(await screen.findByRole('button', { name: 'Zmniejsz o 300 kg' }))
      expect((await screen.findByRole('alert')).textContent).toBe('Braki się zmieniły')
    })
  })

  it('zamówienie bez terminu: zamiast daty wyjazdu „bez terminu”', async () => {
    api.widok.mockResolvedValue({ ...WIDOK, przydzialy: [{ ...WIDOK.przydzialy[0], wyjazd: '' }] })
    mount()
    fireEvent.click(await screen.findByText(/15\.12/))
    expect(await screen.findByText('bez terminu')).toBeTruthy()
  })

  it('wskaźniki i zagrożenia od najpilniejszych', async () => {
    mount()
    await waitFor(() => expect(screen.getByTestId('kpi-masowanie').textContent).toContain('25%'))
    expect(screen.getByTestId('kpi-masowanie').textContent).toContain('tempo zagrożone')
    const li = screen.getByTestId('zagrozenia').querySelectorAll('li')
    expect(li[0].textContent).toContain('Pilne')
    expect(li[1].textContent).toContain('jeszcze nie rozpoczęte')
  })

  it('„Utwórz szkic” pyta i woła serwer, potem odświeża', async () => {
    mount()
    fireEvent.click(await screen.findByTestId('szkic-2026-12-15'))
    fireEvent.click(screen.getByTestId('szkic-potwierdz'))
    await waitFor(() => expect(api.szkic).toHaveBeenCalledWith('2026-12-15'))
    await waitFor(() => expect(api.widok).toHaveBeenCalledTimes(2))
  })

  it('dotknięcie dnia pokazuje propozycję zamówień', async () => {
    mount()
    fireEvent.click(await screen.findByTestId('dzien-2026-12-15'))
    const t = screen.getByRole('table', { name: 'Propozycja dnia' })
    expect(t.textContent).toContain('Z/1')
    expect(t.textContent).toContain('12 900 kg')
  })
})

describe('Kalendarz działów', () => {
  it('dotknięcie komórki wysyła odwróconą wartość', async () => {
    api.kalendarz.mockResolvedValue({ miesiac: '2026-12', dni: [
      { data: '2026-12-19', pracuje: { masownia: false, produkcja: true, magazyn: true, wyjazdy: true }, zmienione: { masownia: false, produkcja: false, magazyn: false, wyjazdy: false }, produkcjaKg: null }] })
    api.zapiszDzien.mockResolvedValue({ miesiac: '2026-12', dni: [] })
    const { KalendarzMiesiaca } = await import('./KalendarzMiesiaca')
    render(<AppCtx.Provider value={app}><KalendarzMiesiaca onZmiana={vi.fn()} /></AppCtx.Provider>)
    fireEvent.click(await screen.findByTestId('kal-masownia-2026-12-19'))
    await waitFor(() => expect(api.zapiszDzien).toHaveBeenCalledWith({ dzien: '2026-12-19', dzial: 'masownia', pracuje: true }))
  })
})

describe('model', () => {
  it('paski masowania względem maksimum', () => {
    expect(paskiMasowania(4500, 4500, 8000, 9000)).toEqual({ zaplanowane: 50, doZaplanowania: 50, cel: 8000 / 9000 * 100, maks: 100, razem: 9000 })
    expect(kg(12450.4)).toBe('12 450 kg')
  })
})
