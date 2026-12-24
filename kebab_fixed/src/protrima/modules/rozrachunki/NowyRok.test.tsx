// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

const api = vi.hoisted(() => ({ nowyRok: vi.fn(), zapiszNowyRok: vi.fn(), zacznijNowyRok: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), rozliczeniaApi: api }))
import { NowyRok } from './NowyRok'

const dok = (id: string, ksiega: string, numer: string, kwota: number | null, zostalo: number | null) =>
  ({ id, ksiega, numer, data: '2026-12-04', termin: '2026-12-11', kwota, zostalo, reczny: false, nowy: false })
const klient = (id: string, nazwa: string, stan: string, dokumenty: unknown[] = []) =>
  ({ id, nazwa, waluta: 'EUR', termin_wz: 7, termin_fv: 7, stan, odcisk: `o-${id}`, dokumenty, nadplata: { wz: 0, fv: 0 }, inna_waluta: [] })
const ALFA = klient('a', 'ALFA TEST', 'czeka', [dok('f1', 'fv', 'FS 1', 7200, 2700), dok('f2', 'fv', 'FS 2', null, null), dok('w1', 'wz', 'WZ/1', 3450, 3450)])
const stan = (klienci: unknown[], z = {}) => ({ start: '2027-01-01', rozpoczety: false, mozna_zaczac: false, bez_kontrahenta: [], klienci, ...z })

describe('Stan na 1 stycznia', () => {
  const app = { toast: vi.fn(), appRef: { current: null }, scale: 1 } as unknown as AppApi
  const wroc = vi.fn()
  const mount = async (s: unknown) => {
    api.nowyRok.mockResolvedValue(s)
    render(<AppCtx.Provider value={app}><NowyRok onWroc={wroc} /></AppCtx.Provider>)
    await screen.findByRole('navigation', { name: 'Klienci' })
  }
  const btn = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
  const pole = (n: string) => screen.getByLabelText(`Zostało do zapłaty: ${n}`) as HTMLInputElement
  afterEach(cleanup)
  beforeEach(() => { Object.values(api).forEach(f => f.mockReset()); wroc.mockReset() })

  it('podstawia kwoty, czeka na brakującą, zapisuje i przechodzi do następnego klienta', async () => {
    await mount(stan([ALFA, klient('b', 'BETA TEST', 'czeka')]))
    expect(pole('FS 1').value.replace(/\s/g, ' ')).toBe('2 700,00')
    expect(btn('Zapisz i następny').disabled).toBe(true)
    expect(screen.getByText('do uzupełnienia: 1')).toBeTruthy()
    fireEvent.click(btn('Zapłacone: WZ/1'))
    fireEvent.change(pole('FS 2'), { target: { value: '1 200,50' } })
    api.zapiszNowyRok.mockResolvedValue({ ...ALFA, stan: 'wpisany', dokumenty: [dok('f1', 'fv', 'FS 1', 7200, 2700), dok('f2', 'fv', 'FS 2', null, 1200.5), dok('w1', 'wz', 'WZ/1', 3450, 0)] })
    fireEvent.keyDown(pole('FS 2'), { key: 'Enter' })
    await screen.findByRole('region', { name: 'BETA TEST' })
    const [id, dto] = api.zapiszNowyRok.mock.calls[0]
    expect(id).toBe('a')
    expect([dto.odcisk, dto.dokumenty.map((d: { id: string; zostalo: number }) => [d.id, d.zostalo])]).toEqual(['o-a', [['f1', 2700], ['f2', 1200.5], ['w1', 0]]])
    expect(within(screen.getByRole('navigation')).getByText(/3.900,50/)).toBeTruthy()
    expect(screen.getByText('Wpisane 1 z 2')).toBeTruthy()
  })

  it('starsza faktura: termin sam się liczy, zły numer zatrzymuje zapis', async () => {
    await mount(stan([klient('a', 'ALFA TEST', 'czeka', [dok('f1', 'fv', 'FS 1', 100, 100)])]))
    fireEvent.click(btn('Dodaj starszą fakturę'))
    fireEvent.change(screen.getByLabelText('Numer dokumentu'), { target: { value: 'FS 1' } })
    fireEvent.change(screen.getByLabelText('Data dokumentu'), { target: { value: '2026-10-02' } })
    fireEvent.change(screen.getAllByLabelText('Zostało do zapłaty: FS 1')[1], { target: { value: '100' } })
    expect((screen.getByLabelText('Termin zapłaty') as HTMLInputElement).value).toBe('2026-10-09')
    expect(screen.getByText('Ten numer już jest na liście')).toBeTruthy()
    expect(btn('Zapisz i następny').disabled).toBe(true)
  })

  it('nic nie jest winien i nadpłata', async () => {
    await mount(stan([klient('b', 'BETA TEST', 'czeka')]))
    api.zapiszNowyRok.mockResolvedValue(klient('b', 'BETA TEST', 'wpisany'))
    fireEvent.click(btn('Ma nadpłatę'))
    fireEvent.change(screen.getByLabelText('Nadpłata WZ'), { target: { value: '40' } })
    fireEvent.click(btn('Nic nie jest winien'))
    await waitFor(() => expect(api.zapiszNowyRok).toHaveBeenCalledWith('b', { odcisk: 'o-b', nadplata: { wz: 40, fv: 0 }, dokumenty: [] }))
  })

  it('start: zablokowany do 1 stycznia i do ostatniego klienta, potem z potwierdzeniem', async () => {
    await mount(stan([klient('b', 'BETA TEST', 'wpisany')]))
    expect(btn('Zacznij od 1 stycznia').disabled).toBe(true)
    cleanup()
    await mount(stan([klient('b', 'BETA TEST', 'sprawdz')], { mozna_zaczac: true }))
    expect(btn('Zacznij od 1 stycznia').disabled).toBe(true)
    cleanup()
    await mount(stan([klient('b', 'BETA TEST', 'wpisany')], { mozna_zaczac: true }))
    api.zacznijNowyRok.mockResolvedValue({ klienci: 1 })
    fireEvent.click(btn('Zacznij od 1 stycznia'))
    expect(api.zacznijNowyRok).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Zacznij od 1 stycznia' }))
    await waitFor(() => expect(wroc).toHaveBeenCalled())
  })

  it('wyjście z niezapisanymi zmianami pyta', async () => {
    await mount(stan([ALFA]))
    fireEvent.change(pole('FS 2'), { target: { value: '5' } })
    fireEvent.click(btn('Wróć do rozrachunków'))
    expect(wroc).not.toHaveBeenCalled()
    fireEvent.click(btn('Wyjdź bez zapisania'))
    expect(wroc).toHaveBeenCalled()
  })
})
