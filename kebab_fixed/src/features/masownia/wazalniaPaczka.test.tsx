// @vitest-environment jsdom
/** Ważalnia (19.12.2026): paczka idzie do bazy z dostawą każdej przyprawy. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'

const waga = vi.hoisted(() => ({ gross: 0, stable: true, connected: true, available: true, tare: vi.fn() }))
vi.mock('@/features/deboning/useScale', () => ({ useScale: () => ({ ...waga }) }))

const api = vi.hoisted(() => ({
  createCart: vi.fn(async (_d: any) => ({ cart_no: 7 })),
  dostawyPrzypraw: vi.fn(async (_ids: string[]) => ({
    'ing-sol': [
      { lotId: 'lot-a', dfNo: 'DF/3/11', receivedDate: '2026-11-03', expiryDate: '2027-05-01', qtyAvailable: 40, supplierBatchNo: null, podpowiedz: true },
      { lotId: 'lot-b', dfNo: 'DF/1/12', receivedDate: '2026-12-01', expiryDate: '2027-06-01', qtyAvailable: 40, supplierBatchNo: null, podpowiedz: false },
    ],
  })),
}))
vi.mock('@/lib/api', () => ({
  masowniaApi: {
    meat: vi.fn(async () => ({ pallets: [], lots: [], taken: {} })),
    carts: vi.fn(async () => []), charges: vi.fn(async () => []), chargesToday: vi.fn(async () => []),
    createCart: api.createCart, dostawyPrzypraw: api.dostawyPrzypraw,
    weighIngredient: vi.fn(), cancelCart: vi.fn(), load: vi.fn(), start: vi.fn(), startAll: vi.fn(), finish: vi.fn(),
  },
  mixingOrdersApi: {
    dayPlan: vi.fn(async () => ({ items: [{ id: 'o1', orderNo: 'MAS/19/12/26', recipeId: 'r1', recipeName: 'KIRMIZI',
      meatKg: 1000, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }], rev: 'r1', planDate: '2026-12-19' })),
  },
  recipesApi: { list: vi.fn(async () => [{ id: 'r1', name: 'KIRMIZI',
    ingredients: [{ ingredientId: 'ing-sol', ingredientName: 'Sól', qtyPer100kg: 1, unit: 'kg' }] }]) },
}))
const zebra = vi.hoisted(() => ({ sendZpl: vi.fn(async (_d: any, _z: string) => {}) }))
vi.mock('@/lib/zebra', () => ({ getDevices: vi.fn(async () => ({ default: { name: 'ZD421', uid: '1' }, list: [] })), sendZpl: zebra.sendZpl }))
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', fullName: 'Mehmet Testowy' } }) }))

import { MasowanieHmiPage } from '@/pages/tablet/MasowanieHmiPage'

beforeEach(() => { localStorage.setItem('masowanie_stanowisko', 'wazalnia'); waga.gross = 0; api.createCart.mockClear() })
afterEach(() => { cleanup(); localStorage.clear() })

async function dojdzDoWazenia() {
  const v = render(<MasowanieHmiPage />)
  await waitFor(() => expect(screen.getByRole('button', { name: /Przygotuj przyprawy/i })).toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: /Inne zlecenie lub wielkość/i }))
  await waitFor(() => expect(screen.getByText(/Na które zlecenie/i)).toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: /MAS\/19\/12\/26/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: /^200 kg/ })).toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: /^200 kg/ }))
  // Najstarsza dostawa jest wybrana od razu — operator waży bez dotykania ekranu.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Zmień dostawę' })).toBeInTheDocument())
  return v
}

describe('ważalnia — paczka z dostawami', () => {
  it('paczka wysyła dostawy, podpowiedź, składnik i operatora', async () => {
    const v = await dojdzDoWazenia()
    expect(api.dostawyPrzypraw).toHaveBeenCalledWith(['ing-sol'])
    fireEvent.click(screen.getByRole('button', { name: 'Zmień dostawę' }))
    fireEvent.click(screen.getByRole('button', { name: /DF\/1\/12/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Otwarty worek z innej dostawy' }))
    await act(async () => { waga.gross = 0; v.rerender(<MasowanieHmiPage />) })
    await act(async () => { waga.gross = 2; v.rerender(<MasowanieHmiPage />) })
    await waitFor(() => expect(screen.getByText('Przyprawy odważone')).toBeInTheDocument(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: '1' }))
    await waitFor(() => expect(api.createCart).toHaveBeenCalled())
    const dto = api.createCart.mock.calls[0][0]
    expect(dto.weighedBy).toBe('Mehmet Testowy')
    await waitFor(() => expect(zebra.sendZpl).toHaveBeenCalled())
    expect(zebra.sendZpl.mock.calls[0][1]).toContain('PRZ7')
    expect(dto.ingredients[0]).toMatchObject({
      ingredientId: 'ing-sol', weighed: 2, lots: [{ lotId: 'lot-b', kg: 2 }],
      suggestedLotId: 'lot-a', overrideReason: 'Otwarty worek z innej dostawy',
    })
  })
})

describe('etykieta paczki', () => {
  it('drukarka nie wydrukowała — zostaje „Drukuj ponownie” i dodruk idzie tą samą etykietą', async () => {
    zebra.sendZpl.mockClear()
    zebra.sendZpl.mockImplementationOnce(async () => { throw new Error('drukarka offline') })
    const v = await dojdzDoWazenia()
    await act(async () => { waga.gross = 0; v.rerender(<MasowanieHmiPage />) })
    await act(async () => { waga.gross = 2; v.rerender(<MasowanieHmiPage />) })
    await waitFor(() => expect(screen.getByText('Przyprawy odważone')).toBeInTheDocument(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: '1' }))
    await waitFor(() => expect(screen.getByText(/Etykieta paczki nr 7 czeka na drukarkę/)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Drukuj ponownie' }))
    await waitFor(() => expect(zebra.sendZpl).toHaveBeenCalledTimes(2))
    expect(zebra.sendZpl.mock.calls[1][1]).toContain('PRZ7')
    await waitFor(() => expect(screen.queryByText(/czeka na drukarkę/)).not.toBeInTheDocument())
  })
})

describe('tryby stanowiska na ekranie', () => {
  it('tryb ważalnia nie pokazuje masownic', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByRole('button', { name: /Przygotuj przyprawy/i })).toBeInTheDocument())
    expect(screen.queryByText('Masownica 1')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Załaduj masownicę/i })).not.toBeInTheDocument()
    expect(screen.getByText('Ważalnia przypraw')).toBeInTheDocument()
  })
  it('tryb masownia nie przygotowuje przypraw', async () => {
    localStorage.setItem('masowanie_stanowisko', 'masownia')
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText('Masownica 1')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /Przygotuj przyprawy/i })).not.toBeInTheDocument()
  })
  it('tryb oba — jak dotąd: masownice i przyprawy', async () => {
    localStorage.setItem('masowanie_stanowisko', 'oba')
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText('Masownica 1')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /Przygotuj przyprawy/i })).toBeInTheDocument()
  })
})
