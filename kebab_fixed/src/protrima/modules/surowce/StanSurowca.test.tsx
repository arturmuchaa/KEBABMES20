// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

/** Stan surowca — dane fikcyjne w kształcie odpowiedzi serwera. */
const wz = vi.hoisted(() => ({ stanSurowca: vi.fn(), stockRawCard: vi.fn() }))
const raw = vi.hoisted(() => ({ adjustStock: vi.fn() }))
const meat = vi.hoisted(() => ({ adjust: vi.fn() }))
const plik = vi.hoisted(() => ({ openDocumentBlob: vi.fn() }))
const druk = vi.hoisted(() => ({ drukuj: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), wzApi: wz, rawBatchesApi: raw, meatStockApi: meat, ...plik }))
vi.mock('@/lib/print', async (orig) => ({ ...(await orig() as object), ...druk }))
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { StanSurowca } from './StanSurowca'

const p = (o: object) => ({ id: 'x', ids: ['x'], typ: 'meat', towar: 'Mięso z/s', partia: '1', dostawca: 'DOSTAWCA A', przyjeto: '2026-12-15', termin: '2026-12-25', poTerminie: false,
  mrozone: false, przychodKg: 1000, stanKg: 400, zarezerwowanoKg: 0, pojemniki: null, cena: 7.5, cenaZRozbioru: true, ...o })
const STAN = { dzis: '2026-12-22', zuzyteDni: 60, pozycje: [
  p({ id: 'r1', ids: ['r1'], typ: 'raw', towar: 'Ćwiartka z kurczaka', partia: '901', termin: '2026-12-28', przychodKg: 4665, stanKg: 300, pojemniki: 20, cena: 4.4, cenaZRozbioru: false }),
  p({ id: 'm1', ids: ['m1'], partia: '885', termin: '2026-12-22' }),
  p({ id: 'm9', ids: ['m9'], partia: '777', termin: '2026-10-01', poTerminie: true, stanKg: 5000 }),
  p({ id: 's1', ids: ['s1'], typ: 'seasoned', towar: 'Mięso przyprawione', partia: 'S 12', dostawca: 'RECEPTURA TESTOWA' }),
  p({ id: 'k2', ids: ['k1', 'k2'], typ: 'byproduct', towar: 'Kości', partia: '885', termin: null, stanKg: 90, przychodKg: null, cena: null }),
] }
const karta = (o: object = {}) => ({ stock_type: 'raw', header: { batch_no: '901', name: 'Ćwiartka' }, identity: { supplier_batch_no: 'D-77', expiry_date: '2026-12-28' }, stock: { kg_initial: 4665, kg_available: 300, kg_reserved: null },
  chain: [{ stage: 'supplier', title: 'DOSTAWCA A' }], movements: [
    { id: '1', date: '2026-12-22T05:00:00', movement_type: 'IN', qty: 4665, source_type: 'reception', label: 'Przyjęcie' },
    { id: '2', date: '2026-12-22T09:00:00', movement_type: 'OUT', qty: 4365, source_type: 'deboning', label: 'Rozbiór', number: 'ROZ/1', detail: 'JAN TESTOWY' }], ...o })
const app = { toast: vi.fn(), openModule: vi.fn(), issueWzFromRaw: vi.fn() } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><StanSurowca active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)
const tekst = (e: Element) => (e.textContent ?? '').replace(/\u00a0/g, ' ')
const partie = async () => await screen.findByRole('table', { name: 'Partie surowca' })
const wiersz = (t: HTMLElement, nr: string) => within(t).getAllByText(nr)[0].closest('tr')!

beforeEach(() => {
  kanal.l?.reset(); sessionStorage.clear()
  for (const o of [wz, raw, meat, plik, druk]) for (const f of Object.values(o)) f.mockReset()
  for (const f of [app.toast, app.openModule, app.issueWzFromRaw]) (f as ReturnType<typeof vi.fn>).mockClear()
  wz.stanSurowca.mockResolvedValue(STAN); wz.stockRawCard.mockResolvedValue(karta()); druk.drukuj.mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('Stan surowca', () => {
  it('partie pod towarem: przychód, rozchód, stan, pojemniki i cena; po terminie ukryte, ale policzone w stopce', async () => {
    mount()
    const t = await partie()
    expect(tekst(wiersz(t, '901'))).toBe('901DOSTAWCA A15.1228.126 dni4 6654 365300204,40')
    expect(tekst(wiersz(t, '885'))).toContain('dziś')
    expect(within(t).queryByText('777')).toBeNull()
    expect(tekst(screen.getByRole('region', { name: 'Partie' }))).toContain('ukryte po terminie: 1 partii, 5 000 kg')
    expect(tekst(screen.getByRole('region', { name: 'Towary' }))).toContain('Mięso z/s *4001')
  })
  it('klik w towar i szukanie zawężają listę', async () => {
    mount()
    const t = await partie()
    fireEvent.click(within(screen.getByRole('region', { name: 'Towary' })).getByText('Kości'))
    expect(within(t).queryByText('901')).toBeNull()
    expect(tekst(screen.getByRole('region', { name: 'Partie' }))).toContain('Stan razem 90 kg')
    fireEvent.click(screen.getByText('Wszystkie towary'))
    fireEvent.change(screen.getByLabelText('Szukaj partii lub dostawcy'), { target: { value: '901' } })
    expect(within(t).queryByText('885')).toBeNull()
  })
  it('Po terminie i Zużyte', async () => {
    mount()
    await partie()
    fireEvent.click(screen.getByRole('button', { name: 'Po terminie' }))
    expect(tekst(wiersz(await partie(), '777'))).toContain('82 dni po')
    fireEvent.click(screen.getByRole('button', { name: 'Zużyte' }))
    await waitFor(() => expect(wz.stanSurowca).toHaveBeenLastCalledWith(true))
  })
  it('ruchy zaznaczonej partii od najnowszego, ze stanem po; dane z przyjęcia', async () => {
    mount()
    const r = await screen.findByRole('table', { name: 'Ruchy partii' })
    await within(r).findByText('ROZ/1')
    expect(within(r).getAllByRole('row').slice(1).map(tekst)).toEqual([expect.stringMatching(/RozbiórROZ\/1JAN TESTOWY−4 365300$/), expect.stringMatching(/Przyjęcie\+4 6654 665$/)])
    expect(tekst(screen.getByRole('table', { name: 'Dane partii' }))).toBe('Partia dostawcyD-77Termin28.12')
  })
  it('kości ważone na raty: ruchy obu wpisów razem', async () => {
    mount()
    fireEvent.click(within(await partie()).getByText('Kości').closest('tr')!.nextElementSibling!)
    await waitFor(() => expect(wz.stockRawCard).toHaveBeenCalledWith('byproduct', 'k1'))
    expect(wz.stockRawCard).toHaveBeenCalledWith('byproduct', 'k2')
    expect(screen.queryByRole('button', { name: 'Korekta stanu' })).toBeNull()
  })
  it('zaznaczone partie → WZ; przyprawionego nie da się zaznaczyć', async () => {
    mount()
    await partie()
    expect((screen.getByRole('button', { name: 'Wystaw WZ' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByLabelText(/Zaznacz partię S 12/)).toBeNull()
    fireEvent.click(screen.getByLabelText('Zaznacz partię 901, Ćwiartka z kurczaka'))
    fireEvent.click(screen.getByLabelText('Zaznacz partię 885, Kości'))
    fireEvent.click(screen.getByRole('button', { name: 'Wystaw WZ (2)' }))
    expect(app.issueWzFromRaw).toHaveBeenCalledWith(['r1', 'k1', 'k2'])
  })
  it('korekta: wpisuje się policzone kg, na serwer idzie różnica i powód', async () => {
    raw.adjustStock.mockResolvedValue({})
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Korekta stanu' }))
    const zapisz = () => screen.getByRole('button', { name: 'Zapisz korektę' }) as HTMLButtonElement
    fireEvent.change(screen.getByLabelText('Policzone kg'), { target: { value: '285' } })
    expect(zapisz().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Powód'), { target: { value: 'przeliczenie' } })
    fireEvent.click(zapisz())
    await waitFor(() => expect(raw.adjustStock).toHaveBeenCalledWith('r1', { kg: -15, reason: 'przeliczenie' }))
    await waitFor(() => expect(wz.stanSurowca).toHaveBeenCalledTimes(2))
  })
  it('Karta partii otwiera Śledzenie z tym numerem', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Karta partii' }))
    expect(sessionStorage.getItem('sledzenie:partia')).toBe('901')
    expect(app.openModule).toHaveBeenCalledWith('sledzenie')
  })
  it('Excel i Drukuj biorą to, co widać na liście', async () => {
    let arkusz = ''
    druk.drukuj.mockImplementation(async () => { arkusz = tekst(document.querySelector('.print-sheet')!) })
    mount()
    await partie()
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }))
    await waitFor(() => expect(plik.openDocumentBlob).toHaveBeenCalledWith(expect.any(Blob), 'Stan surowca 2026-12-22.csv'))
    fireEvent.click(screen.getByRole('button', { name: 'Drukuj' }))
    await waitFor(() => expect(arkusz).toContain('Stan surowca, 22.12.2026'))
    expect(arkusz).toContain('901'); expect(arkusz).not.toContain('777')
  })
  it('zmiana na hali odświeża stan', async () => {
    mount()
    await partie()
    act(() => kanal.l.emit('rozbior'))
    await waitFor(() => expect(wz.stanSurowca).toHaveBeenCalledTimes(2))
  })
})
