// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { mapClientOrder } from '@/lib/api'
import { mapujZamowienie } from '../data/mapuj'

const st = vi.hoisted(() => ({ orders: [] as unknown[], stock: [] as unknown[] }))
vi.mock('../data/store', () => ({ OrdersProvider: ({ children }: { children: React.ReactNode }) => children,
  useOrders: () => ({ orders: st.orders, stock: st.stock, loading: false, error: null, stamp: new Date(), refresh: () => Promise.resolve(), byId: (id: string) => (st.orders as Array<{ id: string }>).find(o => o.id === id) }) }))
const przed = vi.hoisted(() => ({ get: vi.fn(), wystaw: vi.fn(), rozklad: vi.fn() }))
const dok = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), przedZaladunkiemApi: przed, clientOrdersApi: { documents: dok },
  zaladunkiApi: { doWydruku: () => Promise.resolve([{ id: 'k1', plate: 'KR 5', klienci: ['AUTO TEST'], doWystawienia: true }]) },
  hdiApi: { list: () => Promise.resolve([]), pdfUrl: (id: string) => `/hdi/${id}` },
  carriersApi: { list: () => Promise.resolve([{ id: 'p1', name: 'TRANS TEST', defaultPlate: 'KR 1' }]) },
  vatUeApi: { sprawdzKlienta: () => Promise.resolve({ clientId: 'c1', status: 'aktywny' }) },
  fakturySubiektApi: { kurs: () => Promise.resolve([]), stan: () => Promise.resolve({ wlaczone: true, skonfigurowany: true, polaczony: true }), pdfUrl: (id: string) => `/fv/${id}` } }))
const kursPdf = vi.hoisted(() => ({ polacz: vi.fn(() => Promise.resolve(new Blob(['x']))) as ReturnType<typeof vi.fn> }))
vi.mock('../modules/wysylki/kurs', async orig => ({ ...(await orig() as object), polaczPdf: kursPdf.polacz }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => {} }))
const auth = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: auth.user, loading: false, loginOffice: vi.fn(), logout: vi.fn() }) }))
import { czytajAdres, Telefon } from './Telefon'
import { EKRANY_MENU } from './Menu'
import { filtrujWyrob, opcje, ulozWyrob } from './wyrobLista'

const zam = (id: string, klient: string, status = 'confirmed') => mapujZamowienie(mapClientOrder({ id, order_no: `T/Z/${id}`, client_name: klient, status, lines: ['a', 'b'].map(l => ({
  id: id + l, qty: 45, kg_per_unit: 10, recipe_id: 'k', recipe_name: 'KIRMIZI', product_type_name: 'KEBAB UDO 100%', packaging_name: 'KARTON 50CM', usluga: l === 'b' })) }),
{ clients: [], pallets: { [id]: [{ id: 'p', palletNo: 19, cartonNo: '001292', notes: '', status: 'created', items: [{ orderLineId: id + 'a', qty: 45 }, { orderLineId: id + 'b', qty: 45 }] }] as never }, wz: [], planByLine: {} })
const tekst = (e: Element) => (e.textContent ?? '').replace(/\u00a0/g, ' ')

beforeEach(() => { dok.mockReset().mockResolvedValue({ wz: [], hdi: [], cmr: [] }); st.orders = [zam('1', 'ŁOŚ TEST'), zam('2', 'INNY TEST')]; st.stock = []; auth.user = { kind: 'office' } })
afterEach(() => { cleanup(); location.hash = '' })

describe('PROTRIMA na telefon', () => {
  it('adres → ekran; nieznany adres otwiera Pulpit', () => {
    expect(czytajAdres('#/zamowienie/a%2Fb')).toEqual({ ekran: 'zamowienie', id: 'a/b' })
    expect(czytajAdres('#/magazyn')).toEqual({ ekran: 'magazyn' })
    expect(czytajAdres('#/cos')).toEqual({ ekran: 'dzis' }); expect(czytajAdres('')).toEqual({ ekran: 'dzis' })
  })
  it('menu: wszystkie działy, wybór otwiera ekran, a „wstecz” tylko zamyka menu', async () => {
    location.hash = '#/zamowienia'; render(<Telefon />)
    fireEvent.click(screen.getByRole('button', { name: 'Menu' })); const m = screen.getByRole('dialog', { name: 'Menu' })
    for (const n of ['Pulpit zakładu', 'Planowanie', 'Rozrachunki', 'Surowiec', 'Opakowania i przyprawy', 'Pracownicy', 'Śledzenie partii', 'Klienci']) expect(within(m).getByRole('link', { name: n })).toBeTruthy()
    expect(within(m).getByRole('link', { name: 'Zamówienia' }).getAttribute('aria-current')).toBe('page')
    fireEvent.click(within(m).getByRole('button', { name: 'Zamknij menu' })); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(location.hash).toBe('#/zamowienia')
    fireEvent.click(screen.getByRole('button', { name: 'Menu' })); fireEvent.click(screen.getByRole('link', { name: 'Wyrób gotowy' }))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Wyrób gotowy')); expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('każdy ekran z menu ma swój adres', () => { for (const e of Object.keys(EKRANY_MENU)) expect(czytajAdres(`#/${e}`)).toEqual({ ekran: e }) })
  it('bez logowania i kontem hali: tylko ekran logowania', () => {
    auth.user = null; render(<Telefon />); expect(screen.getByLabelText('Hasło')).toBeTruthy(); cleanup()
    auth.user = { kind: 'operator' }; render(<Telefon />); expect(screen.getByRole('alert').textContent).toContain('konto hali'); expect(screen.queryByRole('navigation')).toBeNull()
  })
  it('lista zamówień: szukanie bez polskich znaków', () => {
    location.hash = '#/zamowienia'; render(<Telefon />)
    expect(screen.getAllByText(/TEST$/)).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Szukaj zamówienia'), { target: { value: 'los' } })
    expect(screen.getAllByText(/TEST$/).map(tekst)).toEqual(['ŁOŚ TEST'])
  })
  it('zamówienie: pozycje osobno, na palecie razem 90 × 10 kg', () => {
    location.hash = '#/zamowienie/1'; render(<Telefon />)
    expect(tekst(screen.getByRole('region', { name: 'Pozycje' })).match(/45 szt\. po 10 kg/g)).toHaveLength(2)
    expect(tekst(screen.getByRole('region', { name: 'Palety' }))).toContain('90 × 10 kg KIRMIZI')
  })
  it('zrealizowane zamówienie: dokumenty do podglądu i wysłania; bez dokumentów mówi to wprost', async () => {
    st.orders = [zam('1', 'ŁOŚ TEST', 'done')]
    dok.mockResolvedValue({ wz: [{ id: 'm', number: 'WM/1', doc_series: 'WM' }, { id: 'w', number: 'WZ/1', doc_series: 'WZ' }], hdi: [], cmr: [], faktury: [{ id: 'f', number: 'FS 1' }, { id: 'g', number: 'FS 2' }] })
    location.hash = '#/zamowienie/1'; render(<Telefon />)
    const r = await screen.findByRole('region', { name: 'Dokumenty' }); await within(r).findByText('FS 2')
    expect((within(r).getByRole('checkbox', { name: 'WM (wewnętrzny) WM/1' }) as HTMLInputElement).checked).toBe(false)
    expect(within(r).getByRole('button', { name: 'Przygotuj 3 dokumenty do wysłania' })).toBeTruthy(); expect(within(r).getByRole('button', { name: 'Otwórz Faktura FS 1' })).toBeTruthy()
    cleanup(); dok.mockResolvedValue({ wz: [], hdi: [], cmr: [] }); render(<Telefon />); expect(await screen.findByText(/nie wystawiono dokumentów/)).toBeTruthy()
  })
  const W = (id: string, qty: number, x: object = {}) => ({ id, qty, product: 'KEBAB UDO 100%', recipe: 'KIRMIZI', kgPerUnit: 10, packaging: 'KARTON 50CM', status: 'stock', batch: '801', cartons: [], prodDate: new Date(2026, 11, 20), ...x })
  const MAG = () => [W('1', 5), W('2', 3, { orderNo: 'Z/1', orderId: '1', clientName: 'ŁOŚ TEST' }), W('3', 2, { status: 'blocked' }), W('4', 4, { recipe: 'BEYAZ', kgPerUnit: 40, batch: '802', prodDate: new Date(2026, 11, 18) })] as never[]
  it('wyrób: grupy, kolejność i wolne sztuki', () => {
    const g = ulozWyrob(MAG(), 'receptura', 'waga')
    expect(g.map(x => [x.klucz, x.szt, x.wolne, x.kg])).toEqual([['BEYAZ', 4, 4, 160], ['KIRMIZI', 10, 5, 100]]); expect(g[1].wiersze).toHaveLength(1)
    expect(ulozWyrob(MAG(), 'klient', 'waga').map(x => [x.klucz, x.szt])).toEqual([['Wolne', 9], ['ŁOŚ TEST', 3], ['Zablokowane', 2]])
    expect(ulozWyrob(MAG(), 'data', 'stare').map(x => x.klucz)).toEqual(['2026-12-18', '2026-12-20']); expect(ulozWyrob(MAG(), 'receptura', 'szt')[0].klucz).toBe('KIRMIZI')
    expect(ulozWyrob(MAG(), 'waga', 'waga').map(x => x.klucz)).toEqual(['40 kg', '10 kg'])
  })
  it('wyrób: filtry się składają, a opcje jednego filtra nie znikają po jego wyborze', () => {
    const id = (f: object, k: 'wszystko' | 'wolne' | 'zajete' = 'wszystko', s = '') => filtrujWyrob(MAG(), k, f, s).map(p => p.id).join('')
    expect([id({}), id({}, 'wolne'), id({}, 'zajete'), id({ receptura: ['KIRMIZI'] }, 'wolne'), id({ waga: ['40 kg'], receptura: ['KIRMIZI'] }), id({}, 'wszystko', 'los'), id({}, 'wszystko', '802 beyaz')]).toEqual(['1234', '14', '2', '1', '', '2', '4'])
    expect(opcje(MAG(), 'receptura', 'wszystko', { receptura: ['BEYAZ'] }, '').map(o => [o.v, o.szt])).toEqual([['BEYAZ', 4], ['KIRMIZI', 10]])
    expect(opcje(MAG(), 'waga', 'wszystko', { receptura: ['BEYAZ'] }, '').map(o => o.v)).toEqual(['40 kg'])
  })
  it('wyrób na ekranie: filtr z okna, zdjęcie filtra, skąd są sztuki i przejście do dokumentów', () => {
    st.stock = MAG(); location.hash = '#/magazyn'; render(<Telefon />)
    fireEvent.click(screen.getByRole('button', { name: 'Filtry' })); fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^KIRMIZI/ })); fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pokaż 10 sztuk' }))
    expect(screen.queryByRole('region', { name: 'BEYAZ' })).toBeNull(); const r = screen.getByRole('region', { name: 'KIRMIZI' })
    fireEvent.click(within(r).getAllByRole('button')[1]); const o = screen.getByRole('dialog')
    expect(within(o).getByRole('link', { name: 'Dokumenty' }).getAttribute('href')).toBe('#/wyjazd/przed%3A1'); expect(tekst(within(o).getByRole('region', { name: 'Z/1' }))).toContain('partia 801')
    fireEvent.click(within(o).getByRole('button', { name: /Zamknij/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Usuń filtr KIRMIZI' })); expect(screen.getByRole('region', { name: 'BEYAZ' })).toBeTruthy()
  })

  const POZ = { order_id: '1', order_no: 'T/Z/1', client_id: 'c1', client_name: 'ŁOŚ TEST', wz_status: 'do_wystawienia', kg_zaladowane: 900, kg_usluga: 0, zaladowano: [], wz: [], hdi: [], cmr: [] }
  const KURS = { id: 'przed:1', plate: '', finished_at: null, printed_at: null, przeszkoda: null, kurs_id: null, transport: null, pozycje: [POZ] }
  it('wyjazdy: auto po załadunku i zamówienia do przygotowania', async () => {
    location.hash = '#/wyjazdy'; render(<Telefon />)
    expect(tekst(await screen.findByRole('region', { name: 'Auta po załadunku' }))).toContain('wystaw dokumenty')
    expect(screen.getByRole('link', { name: /ŁOŚ TEST/ }).getAttribute('href')).toBe('#/wyjazd/przed%3A1')
  })
  it('dokumenty przed wyjazdem: pyta, potem wystawia tak samo jak biuro', async () => {
    przed.get.mockResolvedValue(KURS); przed.wystaw.mockResolvedValue({}); przed.wystaw.mockClear()
    location.hash = '#/wyjazd/przed%3A1'; render(<Telefon />)
    fireEvent.change(await screen.findByLabelText('Nr faktury, ŁOŚ TEST'), { target: { value: 'FS 1' } })
    await screen.findByRole('option', { name: 'TRANS TEST' }); fireEvent.change(screen.getByLabelText('Przewoźnik', { selector: 'select' }), { target: { value: 'p1' } })
    await screen.findByRole('button', { name: /Wystaw fakturę w Subiekcie/ })
    fireEvent.click(screen.getByRole('button', { name: 'Wystaw dokumenty' })); expect(przed.wystaw).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Wystaw' }))
    await waitFor(() => expect(przed.wystaw).toHaveBeenCalledWith('1', { cel_kg: 900, invoice_no: 'FS 1', hdi_fv: false }, expect.objectContaining({ carrier_id: 'p1', plate: 'KR 1' })))
  })
  it('konto „tylko podgląd” widzi dokumenty, ale nie ma czym ich wystawić', async () => {
    auth.user = { kind: 'office', role: 'podglad' }; przed.get.mockResolvedValue(KURS); location.hash = '#/wyjazd/przed%3A1'; render(<Telefon />)
    await screen.findByRole('region', { name: 'Odbiorca ŁOŚ TEST' })
    expect(screen.queryByRole('button', { name: 'Wystaw dokumenty' })).toBeNull(); expect(screen.queryByRole('button', { name: /Subiekcie/ })).toBeNull()
  })
  it('paczka: wybór dokumentów, WM domyślnie odznaczony, faktura raz', async () => {
    kursPdf.polacz.mockClear(); przed.get.mockResolvedValue({ ...KURS, pozycje: [{ ...POZ, wz_status: 'wystawione', wz: [{ id: 'm', number: 'WM/1', doc_series: 'WM' }, { id: 'w', number: 'WZ/1', doc_series: 'WZ' }], hdi: [{ id: 'h', number: 'HDI/1' }], faktura: { id: 'f', number: 'FS 1' } }] })
    location.hash = '#/wyjazd/przed%3A1'; render(<Telefon />)
    const r = await screen.findByRole('region', { name: 'Dokumenty ŁOŚ TEST' }), p = (n: string) => within(r).getByRole('checkbox', { name: n }) as HTMLInputElement
    expect(['WM (wewnętrzny) WM/1', 'WZ WZ/1', 'HDI HDI/1', 'Faktura FS 1'].map(n => p(n).checked)).toEqual([false, true, true, true])
    fireEvent.click(p('WZ WZ/1')); fireEvent.click(within(r).getByRole('button', { name: 'Przygotuj 2 dokumenty do wysłania' }))
    await within(r).findByRole('button', { name: 'Wyślij 2 dokumenty' }); expect(kursPdf.polacz.mock.calls[0][0].map((d: { numer: string; kopie: number }) => [d.numer, d.kopie])).toEqual([['FS 1', 1], ['HDI/1', 1]])
    // Zmiana wyboru po przygotowaniu: stary plik nie może pójść do klienta.
    fireEvent.click(p('HDI HDI/1')); expect(within(r).queryByRole('button', { name: /^Wyślij/ })).toBeNull()
  })
  it('kilku klientów na dokumentach: wiersz na klienta, szczegóły po dotknięciu', async () => {
    przed.get.mockResolvedValue({ ...KURS, pozycje: [POZ, { ...POZ, order_id: '2', client_id: 'c2', client_name: 'INNY TEST' }] }); location.hash = '#/wyjazd/przed%3A1'; render(<Telefon />)
    const w = await screen.findByRole('region', { name: 'Odbiorca INNY TEST' })
    expect(tekst(w)).toContain('całość na fakturę, brak numeru'); expect(within(w).queryByRole('textbox')).toBeNull()
    fireEvent.click(within(w).getByRole('button')); expect(within(w).getByLabelText('Nr faktury, INNY TEST')).toBeTruthy()
  })
})
