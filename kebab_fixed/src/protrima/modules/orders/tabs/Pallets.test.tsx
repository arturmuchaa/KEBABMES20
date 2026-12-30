// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'

const api = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn() }))
const mag = vi.hoisted(() => ({ mrozniaWyjazd: vi.fn() }))
vi.mock('@/lib/api', async (orig) => { const o = await orig() as Record<string, unknown>; return { ...o, orderPalletsApi: api, magazynApi: { ...(o.magazynApi as object), ...mag } } })
const refresh = vi.fn(() => Promise.resolve())
vi.mock('../../../data/store', () => ({ useOrders: () => ({ refresh }) }))
import { mapClientOrder } from '@/lib/api'
import { mapujZamowienie } from '../../../data/mapuj'
import { PalletsTab } from './Pallets'

/** Zamówienie w kształcie API (syntetyczne): 2 pozycje, P1 spakowana, P3 rozpisana (numer 2 usunięty dawno temu). */
const RAW = { id: 'o1', order_no: 'T/Z/1', client_name: 'T', status: 'confirmed', lines: [
  { id: 'a', qty: 20, kg_per_unit: 40, recipe_id: 'k', recipe_name: 'KIRMIZI', product_type_name: 'UDO' },
  { id: 'c', qty: 10, kg_per_unit: 25, recipe_id: 'b', recipe_name: 'BEYAZ', product_type_name: 'UDO' },
] }
const FRESH = [
  { id: 'p1', palletNo: 1, cartonNo: '000634', notes: 'x', status: 'packed', items: [{ orderLineId: 'a', qty: 10 }] },
  { id: 'p3', palletNo: 3, cartonNo: '000650', notes: '', status: 'created', items: [{ orderLineId: 'a', qty: 5 }] },
]
const order = () => mapujZamowienie(mapClientOrder(RAW), { clients: [], pallets: { o1: FRESH as never }, wz: [], planByLine: {} })
const app = { toast: vi.fn(), appRef: { current: null }, scale: 1 } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><PalletsTab order={order()} /></AppCtx.Provider>)
afterEach(cleanup)
beforeEach(() => { api.list.mockReset().mockResolvedValue(FRESH); api.save.mockReset().mockImplementation((_id, p) => Promise.resolve(p.map((x: { palletNo: number }, i: number) => ({ ...x, palletNo: x.palletNo || 4 + i })))); refresh.mockClear() })

describe('zakładka Palety', () => {
  it('zakończone zamówienie pokazuje wysłane palety (doczytane), anulowane bez zmian', async () => {
    const o = (status: string) => mapujZamowienie(mapClientOrder({ ...RAW, status }), { clients: [], pallets: {}, wz: [], planByLine: {} })
    render(<AppCtx.Provider value={app}><PalletsTab order={o('done')} /></AppCtx.Provider>)
    expect(await screen.findByRole('heading', { name: 'Wysłane palety' })).toBeTruthy()
    expect(api.list).toHaveBeenCalledWith('o1')
    cleanup(); api.list.mockClear()
    render(<AppCtx.Provider value={app}><PalletsTab order={o('cancelled')} /></AppCtx.Provider>)
    expect(screen.queryByRole('heading', { name: 'Wysłane palety' })).toBeNull()
    expect(api.list).not.toHaveBeenCalled()
  })

  it('nasze i usługa tego samego wyrobu: na kafelku jeden wiersz 90 × 10 kg', () => {
    const raw = { id: 'o9', order_no: 'T/Z/9', client_name: 'T', status: 'confirmed', lines: ['a', 'b'].map(id => ({ id, qty: 45, kg_per_unit: 10, recipe_id: 'k', recipe_name: 'KIRMIZI', product_type_name: 'UDO', usluga: id === 'b' })) }
    const p = [{ id: 'p', palletNo: 19, cartonNo: '001292', notes: '', status: 'created', items: [{ orderLineId: 'a', qty: 45 }, { orderLineId: 'b', qty: 45 }] }]
    const o = mapujZamowienie(mapClientOrder(raw), { clients: [], pallets: { o9: p as never }, wz: [], planByLine: {} })
    const { container } = render(<AppCtx.Provider value={app}><PalletsTab order={o} /></AppCtx.Provider>)
    const w = [...container.querySelectorAll('.pal ul li')].map(e => (e.textContent ?? '').replace(/\u00a0/g, ' '))
    expect(w).toHaveLength(1); expect(w[0]).toMatch(/^90 × 10 kg .*KIRMIZI.*900/)
  })

  it('tuleja przy pozycji: ten sam kebab z różnymi tulejami rozróżniony na rozpisce i na karcie palety', () => {
    const RAW2 = { id: 'o2', order_no: 'T/Z/2', client_name: 'T', status: 'confirmed', lines: [
      { id: 'a', qty: 20, kg_per_unit: 15, recipe_id: 'b', recipe_name: 'BEYAZ', product_type_name: 'UDO', packaging_name: 'METAL 65CM' },
      { id: 'c', qty: 20, kg_per_unit: 15, recipe_id: 'b', recipe_name: 'BEYAZ', product_type_name: 'UDO', packaging_name: 'METAL 80CM' },
    ] }
    const P = [{ id: 'p1', palletNo: 1, cartonNo: '000700', notes: '', status: 'created', items: [{ orderLineId: 'a', qty: 20 }, { orderLineId: 'c', qty: 10 }] }]
    const o = mapujZamowienie(mapClientOrder(RAW2), { clients: [], pallets: { o2: P as never }, wz: [], planByLine: {} })
    render(<AppCtx.Provider value={app}><PalletsTab order={o} /></AppCtx.Provider>)
    const strip = screen.getByLabelText('Rozpisanie pozycji na palety')
    // Pozycja rozpisana w całości (METAL 65CM, 20/20) jest zwinięta do liczby — po rozwinięciu widać obie tuleje.
    expect(within(strip).queryByText('METAL 65CM')).toBeNull()
    expect(within(strip).getByText('METAL 80CM')).toBeTruthy()
    fireEvent.click(within(strip).getByRole('button', { name: /1 pozycja rozpisana w całości/ }))
    expect(within(strip).getByText('METAL 65CM')).toBeTruthy()
    expect(within(strip).getByText('METAL 80CM')).toBeTruthy()
    const karta = screen.getByRole('button', { name: /Paleta 1, karton 000700/ })
    expect(within(karta).getAllByText(/^METAL (65|80)CM$/).map(e => e.textContent)).toEqual(['METAL 65CM', 'METAL 80CM'])
  })

  it('pasek Rozpisanie: rozpis ponad zamówienie zawsze widoczny (czerwień + ikona), pozycje w całości zwinięte do liczby', () => {
    const P = [{ id: 'p1', palletNo: 1, cartonNo: '000700', notes: '', status: 'created', items: [{ orderLineId: 'a', qty: 25 }, { orderLineId: 'c', qty: 10 }] }]
    const o = mapujZamowienie(mapClientOrder(RAW), { clients: [], pallets: { o1: P as never }, wz: [], planByLine: {} })
    render(<AppCtx.Provider value={app}><PalletsTab order={o} /></AppCtx.Provider>)
    const strip = screen.getByLabelText('Rozpisanie pozycji na palety')
    const ponad = within(strip).getByText(/KIRMIZI/).closest('.achip') as HTMLElement
    expect(ponad.className).toContain('over')
    expect(within(ponad).getByLabelText('Krytyczne')).toBeTruthy()
    expect(within(strip).queryByText(/BEYAZ/)).toBeNull()
    expect(within(strip).getByRole('button', { name: /1 pozycja rozpisana w całości/ })).toBeTruthy()
  })

  it('jeden przycisk główny na zakładce: bez palet „Rozpisz automatycznie” i bez pustej kolumny szczegółów; z paletami „Rozpisz pozostałe”', () => {
    const pusta = mapujZamowienie(mapClientOrder(RAW), { clients: [], pallets: { o1: [] }, wz: [], planByLine: {} })
    const r = render(<AppCtx.Provider value={app}><PalletsTab order={pusta} /></AppCtx.Provider>)
    expect(r.container.querySelector('.pal-layout.solo')).toBeTruthy()
    expect(r.container.querySelector('aside')).toBeNull()
    expect([...r.container.querySelectorAll('.btn.primary')].map(b => b.textContent)).toEqual(['Rozpisz automatycznie'])
    expect(screen.getByRole('button', { name: /^Nowa paleta/ }).className).not.toContain('primary')
    r.unmount()
    const { container } = mount()
    expect(container.querySelector('.pal-layout.solo')).toBeNull()
    expect(container.querySelector('aside')).toBeTruthy()
    expect([...container.querySelectorAll('.btn.primary')].map(b => b.textContent)).toEqual(['Rozpisz pozostałe (15 szt.)'])
  })

  it('nowa paleta: limit „do rozpisania”, zapis = świeża lista + nowa z numerem 0', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /^Nowa paleta/ }))
    const dlg = screen.getByRole('dialog')
    expect(within(dlg).getByText('5 szt.')).toBeTruthy()   // KIRMIZI: 20 − 10 − 5
    fireEvent.change(within(dlg).getByLabelText('Sztuk z pozycji 1'), { target: { value: '6' } })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Dodaj paletę' }))
    expect(within(dlg).getByText('Zostało do rozpisania 5 szt.')).toBeTruthy()
    expect(api.save).not.toHaveBeenCalled()
    fireEvent.change(within(dlg).getByLabelText('Sztuk z pozycji 1'), { target: { value: '5' } })
    fireEvent.change(within(dlg).getByLabelText('Sztuk z pozycji 2'), { target: { value: '10' } })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Dodaj paletę' }))
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1))
    expect(api.list).toHaveBeenCalledWith('o1')
    const sent = api.save.mock.calls[0][1]
    expect(sent.map((p: { id?: string; palletNo: number }) => [p.id, p.palletNo])).toEqual([['p1', 1], ['p3', 3], [undefined, 0]])
    expect(sent[2].items).toEqual([{ orderLineId: 'a', qty: 5 }, { orderLineId: 'c', qty: 10 }])
    expect(sent[0].notes).toBe('x')
    expect(refresh).toHaveBeenCalled()
  })

  it('paleta spakowana nie ma zmiany ani usunięcia; rozpisana — zmiana zawartości bez zmiany numeru', async () => {
    mount()
    fireEvent.click(screen.getByLabelText(/Paleta 1, karton 000634/))
    expect(screen.queryByRole('button', { name: /Zmień zawartość/ })).toBeNull()
    expect(screen.getByText(/jest w obiegu/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/Paleta 3, karton 000650/))
    fireEvent.click(screen.getByRole('button', { name: /Zmień zawartość/ }))
    const dlg = screen.getByRole('dialog')
    const input = within(dlg).getByLabelText('Sztuk z pozycji 1') as HTMLInputElement
    expect(input.value).toBe('5')
    expect(input.closest('tr')!.textContent).toContain('10 szt.')  // 20 − 10 (P1); własne 5 wraca do puli
    fireEvent.change(input, { target: { value: '10' } })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Zapisz paletę' }))
    await waitFor(() => expect(api.save).toHaveBeenCalled())
    const sent = api.save.mock.calls[0][1]
    expect(sent.map((p: { id?: string; palletNo: number }) => [p.id, p.palletNo])).toEqual([['p1', 1], ['p3', 3]])
    expect(sent[1].items).toEqual([{ orderLineId: 'a', qty: 10 }])
  })

  it('karton w mroźni: wyjazd z mroźni do poprawek z biura — jak na HMI, kod kartki palety', async () => {
    const P = [{ id: 'p1', palletNo: 1, cartonNo: '000931', notes: '', status: 'cold_storage', items: [{ orderLineId: 'a', qty: 10 }] }]
    const o = mapujZamowienie(mapClientOrder(RAW), { clients: [], pallets: { o1: P as never }, wz: [], planByLine: {} })
    mag.mrozniaWyjazd.mockReset().mockResolvedValue({ result: 'SUCCESS', cartonNo: '000931' })
    render(<AppCtx.Provider value={app}><PalletsTab order={o} /></AppCtx.Provider>)
    fireEvent.click(screen.getByLabelText(/Paleta 1, karton 000931/))
    fireEvent.click(screen.getByRole('button', { name: /Wyjedź z mroźni/ }))
    const dlg = screen.getByRole('dialog')
    expect(within(dlg).getByText(/wróci do pakowania/)).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: /^Wyjedź z mroźni$/ }))
    await waitFor(() => expect(mag.mrozniaWyjazd).toHaveBeenCalledWith('PAL|o1|1'))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('karton w mroźni: podpowiedź o przenoszeniu — cały karton zostaje z numerem w mroźni (18.12)', () => {
    const P = [{ id: 'p1', palletNo: 1, cartonNo: '000931', notes: '', status: 'cold_storage', items: [{ orderLineId: 'a', qty: 10 }] }]
    const o = mapujZamowienie(mapClientOrder(RAW), { clients: [], pallets: { o1: P as never }, wz: [], planByLine: {} })
    render(<AppCtx.Provider value={app}><PalletsTab order={o} /></AppCtx.Provider>)
    fireEvent.click(screen.getByLabelText(/Paleta 1, karton 000931/))
    expect(screen.getByText(/Cały karton przeniesiesz z tym samym numerem i miejscem w mroźni; przy części sztuk karton wyjedzie z mroźni\./)).toBeTruthy()
    expect(screen.queryByText(/karton sam wyjedzie z mroźni/)).toBeNull()
  })

  it('wyjazd z mroźni: odmowa serwera (karton już na aucie) zostaje w oknie', async () => {
    const P = [{ id: 'p1', palletNo: 1, cartonNo: '000931', notes: '', status: 'cold_storage', items: [{ orderLineId: 'a', qty: 10 }] }]
    const o = mapujZamowienie(mapClientOrder(RAW), { clients: [], pallets: { o1: P as never }, wz: [], planByLine: {} })
    mag.mrozniaWyjazd.mockReset().mockResolvedValue({ result: 'GONE', cartonNo: '000931' })
    render(<AppCtx.Provider value={app}><PalletsTab order={o} /></AppCtx.Provider>)
    fireEvent.click(screen.getByLabelText(/Paleta 1, karton 000931/))
    fireEvent.click(screen.getByRole('button', { name: /Wyjedź z mroźni/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Wyjedź z mroźni$/ }))
    expect(await screen.findByText(/już na aucie albo wydany/)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('karton spakowany (nie w mroźni) nie ma wyjazdu z mroźni; załadunek z biura ma jasną nazwę', () => {
    mount()
    fireEvent.click(screen.getByLabelText(/Paleta 1, karton 000634/))
    expect(screen.queryByRole('button', { name: /Wyjedź z mroźni/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Załaduj na auto z biura/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Wyjazd z biura/ })).toBeNull()
  })

  it('usunięcie palety: bez przenumerowania; odmowa serwera jego słowami', async () => {
    api.save.mockRejectedValueOnce(new Error('Paleta P3 jest w obiegu skanowania lub ma historię skanów — nie można jej usunąć ani zmienić zawartości.'))
    mount()
    fireEvent.click(screen.getByLabelText(/Paleta 3, karton 000650/))
    fireEvent.click(screen.getByRole('button', { name: /Usuń paletę/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Usuń paletę' }))
    expect(await screen.findByText(/ma historię skanów/)).toBeTruthy()
    expect(api.save.mock.calls[0][1].map((p: { id: string }) => p.id)).toEqual(['p1'])
  })

  it('rozpis automatyczny: standard sztuk, resztki różnych receptur razem dopiero na końcu; zapis tylko nowych palet (numer 0)', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /Rozpisz pozostałe/ }))
    const dlg = screen.getByRole('dialog')
    // wolne: KIRMIZI 40 kg × 5 (std 20 — nie pełna), BEYAZ 25 kg × 10 (std 35 — nie pełna) → razem 450 kg, paleta mieszana
    expect(within(dlg).getByText('mieszana')).toBeTruthy()
    fireEvent.click(within(dlg).getByLabelText(/Resztki różnych receptur/))
    fireEvent.click(within(dlg).getByRole('button', { name: 'Utwórz 2 palety' }))
    await waitFor(() => expect(api.save).toHaveBeenCalled())
    const nowe = api.save.mock.calls[0][1].slice(2)
    expect(nowe.map((p: { palletNo: number; items: unknown }) => [p.palletNo, p.items])).toEqual([
      [0, [{ orderLineId: 'a', qty: 5 }]], [0, [{ orderLineId: 'c', qty: 10 }]],
    ])
  })
})

describe('zakładka Palety — czy kartki wydrukowano', () => {
  const zWydrukiem = (p: Record<string, unknown>[]) =>
    mapujZamowienie(mapClientOrder(RAW), { clients: [], pallets: { o1: p as never }, wz: [], planByLine: {} })
  const P = [
    { ...FRESH[0], lastPrintAt: '2026-11-19T11:40:00', lastPrintBy: 'am', printCount: 2 },
    { ...FRESH[1] },
    { id: 'p4', palletNo: 4, cartonNo: '000651', notes: '', status: 'created', items: [{ orderLineId: 'c', qty: 5 }], lastPrintAt: '2026-11-19T09:05:00', lastPrintBy: 'olek', printCount: 1 },
  ]
  const karta = (nr: number, karton: string) => screen.getByRole('button', { name: new RegExp(`Paleta ${nr}, karton ${karton}`) })

  it('paleta bez wydruku ma ostrzeżenie', () => {
    render(<AppCtx.Provider value={app}><PalletsTab order={zWydrukiem(P)} /></AppCtx.Provider>)
    expect(within(karta(3, '000650')).getByText('kartka niewydrukowana')).toBeTruthy()
  })

  it('paleta drukowana dwa razy pokazuje 2×, raz — bez licznika', () => {
    render(<AppCtx.Provider value={app}><PalletsTab order={zWydrukiem(P)} /></AppCtx.Provider>)
    expect(within(karta(1, '000634')).getByText('wydrukowano 19.11 11:40 · am · 2×')).toBeTruthy()
    expect(within(karta(4, '000651')).getByText('wydrukowano 19.11 09:05 · olek')).toBeTruthy()
  })

  it('licznik palet bez kartki w nagłówku, ukryty przy zera', () => {
    const bez = [{ ...P[1] }, { ...P[1], id: 'p5', palletNo: 5, cartonNo: '000652' }, { ...P[1], id: 'p6', palletNo: 6, cartonNo: '000653' }, P[0]]
    render(<AppCtx.Provider value={app}><PalletsTab order={zWydrukiem(bez)} /></AppCtx.Provider>)
    expect(screen.getByText('3 palety bez kartki')).toBeTruthy()
    cleanup()
    render(<AppCtx.Provider value={app}><PalletsTab order={zWydrukiem([P[0]])} /></AppCtx.Provider>)
    expect(screen.queryByText(/bez kartki/)).toBeNull()
  })
})

describe('zakładka Palety — odświeżenie po wydruku', () => {
  it('wydruk kartek tego zamówienia odświeża palety, innego — nie', () => {
    mount()
    window.dispatchEvent(new CustomEvent('druk:zarejestrowano', { detail: { orderId: 'inne', palletIds: ['x'] } }))
    expect(refresh).not.toHaveBeenCalled()
    window.dispatchEvent(new CustomEvent('druk:zarejestrowano', { detail: { orderId: 'o1', palletIds: ['p1'] } }))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('zaznaczone palety → pasek zaznaczenia → „Przenieś…” otwiera okno przeniesienia całych palet', () => {
    mount()
    expect(screen.queryByRole('toolbar', { name: 'Akcje na zaznaczonych' })).toBeNull()
    fireEvent.click(screen.getByLabelText(/Zaznacz paletę 1 /))
    fireEvent.click(screen.getByLabelText(/Zaznacz paletę 3 /))
    const pasek = screen.getByRole('toolbar', { name: 'Akcje na zaznaczonych' })
    expect(within(pasek).getByText('Zaznaczono 2 palety')).toBeTruthy()
    expect(within(pasek).getAllByRole('button').map(b => b.textContent)).toEqual(['Drukuj kartki (2)', 'Przenieś…', 'Podziel na dostawy…', 'Odłóż na magazyn…', ''])
    fireEvent.click(within(pasek).getByRole('button', { name: 'Przenieś…' }))
    expect(screen.getByRole('dialog', { name: /Przenieś palety do innego zamówienia/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Przenieś 2 palety' })).toBeTruthy()
  })

  it('✕ na pasku zaznaczenia odznacza wszystko', () => {
    mount()
    fireEvent.click(screen.getByLabelText(/Zaznacz paletę 1 /))
    fireEvent.click(screen.getByRole('button', { name: 'Odznacz wszystko' }))
    expect(screen.queryByRole('toolbar', { name: 'Akcje na zaznaczonych' })).toBeNull()
  })

  it('pasek zakładki: Drukuj wszystkie kartki, Więcej, Załaduj na auto z biura na końcu; niebieski dopiero gdy wszystko rozpisane', () => {
    const { container } = mount()
    const pasek = container.querySelector('.sect-h .akcje-pasek') as HTMLElement
    expect(within(pasek).getAllByRole('button').map(b => b.textContent)).toEqual(['Drukuj wszystkie kartki', 'Więcej', 'Załaduj na auto z biura…'])
    expect(within(pasek).getByRole('button', { name: /Załaduj na auto/ }).className).not.toContain('primary')
    cleanup()
    const pelne = { ...RAW, lines: [{ ...RAW.lines[0], qty: 15 }] }
    const o = mapujZamowienie(mapClientOrder(pelne), { clients: [], pallets: { o1: FRESH as never }, wz: [], planByLine: {} })
    const r2 = render(<AppCtx.Provider value={app}><PalletsTab order={o} /></AppCtx.Provider>)
    const p2 = r2.container.querySelector('.sect-h .akcje-pasek') as HTMLElement
    expect(within(p2).getByRole('button', { name: /Załaduj na auto/ }).className).toContain('primary')
  })

  it('akcje palety pod danymi: Usuń paletę osobno, czerwona, na końcu', () => {
    mount()
    fireEvent.click(screen.getByLabelText(/Paleta 3, karton 000650/))
    const grupa = screen.getByRole('group', { name: 'Działania na palecie 3' })
    const b = within(grupa).getAllByRole('button')
    expect(b.map(x => x.textContent)).toEqual(['Przenieś sztuki…', 'Dołóż innego klienta…', 'Zmień zawartość', 'Usuń paletę'])
    expect(b[2].className).toContain('danger')
    expect(b[2].closest('.akcje-rzeczy-danger')).toBeTruthy()
  })

  it('zamówienie anulowane: brak paska akcji i Więcej', () => {
    const o = mapujZamowienie(mapClientOrder({ ...RAW, status: 'cancelled' }), { clients: [], pallets: { o1: FRESH as never }, wz: [], planByLine: {} })
    const { container } = render(<AppCtx.Provider value={app}><PalletsTab order={o} /></AppCtx.Provider>)
    const pasek = container.querySelector('.sect-h .akcje-pasek') as HTMLElement
    expect(within(pasek).getAllByRole('button').map(b => b.textContent)).toEqual(['Drukuj wszystkie kartki'])
  })
})
