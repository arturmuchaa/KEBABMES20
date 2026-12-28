// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { SUROWA_KARTA, SUROWA_LISTA } from '../modules/rozrachunki/daneTestowe.fixture'
import { mapujListe } from '../modules/rozrachunki/model'

const api = vi.hoisted(() => ({ lista: vi.fn(), karta: vi.fn(), blob: vi.fn() }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), rozliczeniaApi: api, fetchBlob: api.blob, rozliczeniaPdf: { zestawienie: (id: string, d: string) => `/pdf/${id}/${d}`, historia: (id: string, a: string, b: string) => `/hist/${id}/${a}/${b}` }, wzApi: { pdfUrl: (id: string) => `/wz/${id}` }, fakturySubiektApi: { pdfUrl: (id: string) => `/fv/${id}` } }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => {} }))
const wys = vi.hoisted(() => ({ wyslijPliki: vi.fn(() => Promise.resolve()), pobierzPliki: vi.fn(() => Promise.resolve()) }))
vi.mock('./PodgladPdf', () => ({ ...wys, PodgladPdf: ({ plik, url }: { plik: string; url: string }) => <div role="dialog" aria-label="Podgląd">{plik}|{url}</div> }))
import { Rozrachunki } from './Rozrachunki'
import { SaldoKlienta } from './SaldoKlienta'
import { listaSald, nazwyPlikow, plikSalda } from './salda'
import { czytajAdres } from './Telefon'

const tekst = (e: Element) => (e.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ')
const nazwy = (l: { nazwa: string }[]) => l.map(k => k.nazwa)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-09T10:00:00') })
  api.lista.mockReset().mockResolvedValue(SUROWA_LISTA); api.karta.mockReset().mockResolvedValue({ ...SUROWA_KARTA, rozliczenia_otwarte: true, fv_bez_kwoty: 0 })
  api.blob.mockReset().mockResolvedValue(new Blob(['x'])); wys.wyslijPliki.mockClear(); wys.pobierzPliki.mockClear()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('Rozrachunki na telefonie', () => {
  it('adresy ekranów', () => {
    expect(czytajAdres('#/rozrachunki')).toEqual({ ekran: 'rozrachunki' }); expect(czytajAdres('#/saldo/c%2F1')).toEqual({ ekran: 'saldo', id: 'c/1' }); expect(czytajAdres('#/saldo')).toEqual({ ekran: 'dzis' })
  })
  it('najdłużej zalegający pierwszy; szukanie po nazwie i NIP', () => {
    const l = mapujListe(SUROWA_LISTA).kontrahenci
    expect(nazwy(listaSald(l, 'zalegaja', ''))).toEqual(['TESTOWA GASTRONOMIA', 'RONDO GRILL'])
    expect(listaSald(l, 'wszyscy', '')).toHaveLength(l.length); expect(nazwy(listaSald(l, 'wszyscy', 'przykladowy'))).toEqual(['BAR PRZYKŁADOWY']); expect(nazwy(listaSald(l, 'wszyscy', 'hu9900'))).toEqual(['RONDO GRILL'])
  })
  it('nazwa pliku mówi, czyje saldo i z którego dnia; bez znaków zakazanych i bez powtórek', () => {
    expect(plikSalda('DÖNER A/B "TEST" SP. Z O.O.', '2026-12-24')).toBe('DÖNER A B TEST SP. Z O.O. Saldo 24.12.2026.pdf')
    expect([...nazwyPlikow([{ id: '1', nazwa: 'BAR' }, { id: '2', nazwa: 'Bar' }], '2026-12-24').values()]).toEqual(['BAR Saldo 24.12.2026.pdf', 'Bar Saldo 24.12.2026 (2).pdf'])
  })
  it('lista: euro i złotówki osobno, zaległość słowami, przejście do klienta', async () => {
    render(<Rozrachunki />)
    const s = tekst(await screen.findByRole('region', { name: 'Ile są winni' }))
    expect(s).toContain('Klienci w euro38 447,70 €po terminie 15 689,50 €'); expect(s).toContain('Klienci w złotówkach17 700,00 zł')
    const r = screen.getByRole('link', { name: /RONDO GRILL/ }); expect(r.getAttribute('href')).toBe('#/saldo/c1'); expect(tekst(r)).toContain('13 dni po terminie')
  })
  it('kilku klientów: osobny plik dla każdego, wysyłka przy kliencie i pobranie kompletu', async () => {
    render(<Rozrachunki />)
    fireEvent.click(await screen.findByLabelText('Zaznacz RONDO GRILL')); fireEvent.click(screen.getByLabelText('Zaznacz TESTOWA GASTRONOMIA'))
    fireEvent.click(screen.getByRole('button', { name: 'PDF: 2 salda' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pobierz 2 pliki' }))
    expect((wys.pobierzPliki.mock.calls as unknown as File[][][])[0][0].map(f => f.name).sort()).toEqual(['RONDO GRILL Saldo 09.11.2026.pdf', 'TESTOWA GASTRONOMIA Saldo 09.11.2026.pdf'])
    fireEvent.click(screen.getByRole('button', { name: 'Wyślij saldo RONDO GRILL' }))
    expect((wys.wyslijPliki.mock.calls as unknown as File[][][])[0][0].map(f => f.name)).toEqual(['RONDO GRILL Saldo 09.11.2026.pdf'])
  })
  it('błąd jednego klienta nie zatrzymuje reszty, ponowienie robi tylko brakujący; braki widać przed wysłaniem', async () => {
    api.karta.mockResolvedValue({ ...SUROWA_KARTA, rozliczenia_otwarte: false, fv_bez_kwoty: 2 })
    api.blob.mockImplementationOnce(() => Promise.reject(new Error('Serwer zajęty')))
    render(<Rozrachunki />)
    fireEvent.click(await screen.findByLabelText('Zaznacz RONDO GRILL')); fireEvent.click(screen.getByLabelText('Zaznacz TESTOWA GASTRONOMIA')); fireEvent.click(screen.getByRole('button', { name: 'PDF: 2 salda' }))
    expect(await screen.findByText('Serwer zajęty')).toBeTruthy(); await screen.findByRole('button', { name: 'Pobierz 1 plik' })
    expect(screen.getByText('Nie wpisano salda otwarcia, dług może być większy')).toBeTruthy(); expect(screen.getByText('Faktury bez kwoty: 2, nie ma ich w saldzie')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Spróbuj jeszcze raz' })); await screen.findByRole('button', { name: 'Pobierz 2 pliki' }); expect(api.blob).toHaveBeenCalledTimes(3)
  })
  it('karta klienta: niezapłacone dokumenty i saldo w PDF', async () => {
    render(<SaldoKlienta id="c1" />)
    const n = await screen.findByRole('region', { name: 'Niezapłacone' }); expect(within(n).getAllByText(/po terminie|termin/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Saldo w PDF' }))
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Podgląd' }).textContent).toMatch(/^.+ Saldo 09\.11\.2026\.pdf\|\/pdf\/c1\/2026-11-09$/))
  })
  it('dokument otwiera się po dotknięciu, wszystkie dokumenty także zapłacone, historia za okres', async () => {
    const fv = (SUROWA_KARTA.dokumenty.fv as object[]).map((d, i) => ({ ...d, pdf: i === 0 ? { rodzaj: 'faktura', id: 'f1' } : null }))
    api.karta.mockResolvedValue({ ...SUROWA_KARTA, dokumenty: { fv, wz: SUROWA_KARTA.dokumenty.wz } })
    render(<SaldoKlienta id="c1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Wszystkie' })); const r = screen.getByRole('region', { name: 'Wszystkie dokumenty' })
    expect(within(r).getByText('Dokumenty bez strzałki nie mają PDF w PROTRIMIE')).toBeTruthy()
    const otworz = within(r).getAllByRole('button', { name: /^Otwórz/ }); expect(otworz).toHaveLength(1); fireEvent.click(otworz[0])
    expect(screen.getByRole('dialog', { name: 'Podgląd' }).textContent).toMatch(/^.+ FAKTURA .+\.pdf\|\/fv\/f1$/)
    fireEvent.click(screen.getByRole('button', { name: 'Historia w PDF' })); fireEvent.click(screen.getByRole('button', { name: /^Poprzedni miesiąc/ }))
    expect(screen.getByRole('dialog', { name: 'Podgląd' }).textContent).toMatch(/^.+ Rozliczenia 01\.10\.2026-31\.10\.2026\.pdf\|\/hist\/c1\/2026-10-01\/2026-10-31$/)
  })
})
