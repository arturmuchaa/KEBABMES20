// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import type { DzienKart, KartaPk, WierszKarty } from '@/lib/api'

const pc = vi.hoisted(() => ({
  days: vi.fn(), card: vi.fn(), saveDraft: vi.fn(), confirm: vi.fn(), reopen: vi.fn(), lots: vi.fn(),
  lotBalance: vi.fn(), opening: vi.fn(), saveOpening: vi.fn(),
}))
const pk = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('../../zaklad/firma', () => ({ useFirma: () => ({ name: 'Zakład Testowy' }) }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), productionCardsApi: pc, packagingApi: pk }))
import { KartyPkModule } from './KartyPkModule'

const wiersz = (o: Partial<WierszKarty> = {}): WierszKarty => ({
  itemId: null, kind: 'przyprawa', itemRef: 'pieprz', name: 'Pieprz', unit: 'kg', qty: 3.1, source: 'receptura',
  bezDostawy: false, tryb: 'fifo', brak: 0,
  rozpis: [{ lotKind: 'ingredient_stock', lotRef: 'st1', dfNo: 'DF/3/11', qty: 3.1, chosenBy: 'fifo' }], ...o,
})
const KARTA: KartaPk = {
  cardId: 'c41', cardNo: 'PK/41/11/26', date: '2026-11-28', recipe: { id: 'r1', name: 'KIRMIZI' },
  status: 'szkic', revision: 0, confirmedAt: null, confirmedBy: null, confirmNote: null,
  kgWyrobu: 4120, kgMiesa: 3245.5, udzialMiesa: 0.7877,
  wyroby: [{ batchNo: '281126 736', productTypeName: 'KEBAB 15 kg', kgPerUnit: 15, clientName: 'Klient Testowy', szt: 160, kg: 2400, tps: '2027-11-27', wsady: ['736'] }],
  mieso: [{ grupa: '281126 736', wsad: '736', kgGrupy: 3245.5, kg: 3245.5, znaleziona: true, materialName: 'Mięso z/s', receptionNo: '38/11',
    receivedDate: '2026-11-24', supplierName: 'Hurtownia Testowa', documentNo: 'WZ 1', supplierBatches: [{ no: 'P-1', slaughterDate: '2026-11-23', kg: 2000 }] }],
  skladniki: [wiersz(), wiersz({ itemRef: 'sol', name: 'Sól', qty: 41.2, rozpis: [], tryb: 'fifo', brak: 41.2 })],
  opakowania: [wiersz({ kind: 'opakowanie', itemRef: 'm65', name: 'METAL 65CM', unit: 'szt', qty: 160, source: 'sztuki',
    rozpis: [{ lotKind: 'reception_packaging', lotRef: 'irp4', dfNo: 'DF/4/11', qty: 160, chosenBy: 'fifo' }] })],
  ostrzezenia: [], blokuja: [], zmianyOdZatwierdzenia: false,
  pola: { freezeTempC: null, freezeHours: null, organoleptic: null, organolepticNote: null, lossKg: null, notes: '', doneBy: null },
}
const KOMPLET: KartaPk = { ...KARTA, skladniki: [wiersz()] }
const DNI: DzienKart[] = [{ date: '2026-11-28', cards: [
  { cardId: 'c41', cardNo: 'PK/41/11/26', recipeId: 'r1', recipeName: 'KIRMIZI', szt: 160, kg: 4120, status: 'szkic', confirmedAt: null, confirmedBy: null },
  { cardId: null, cardNo: null, recipeId: 'r2', recipeName: 'VATAN', szt: 60, kg: 900, status: 'nowa', confirmedAt: null, confirmedBy: null },
] }]

const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'dol', appRef: { current: null }, scale: 1 } as unknown as AppApi
const mount = (cmds = vi.fn()) => render(<AppCtx.Provider value={app}><div className="app"><KartyPkModule active setCtx={vi.fn()} setCmds={cmds} /></div></AppCtx.Provider>)
const cmd = (cmds: ReturnType<typeof vi.fn>, id: string) => cmds.mock.lastCall![0].find((c: { id: string }) => c.id === id)

describe('Karty produkcji — ekran', () => {
  afterEach(cleanup)
  beforeEach(() => {
    Object.values(pc).forEach(f => f.mockReset()); pk.list.mockReset(); (app.toast as ReturnType<typeof vi.fn>).mockClear()
    pc.days.mockResolvedValue(DNI)
    pc.opening.mockResolvedValue({ start: '2026-11-01', dostawy: [] })
    pc.card.mockResolvedValue(KARTA)
    pc.lots.mockResolvedValue([
      { lotKind: 'ingredient_stock', lotRef: 'st1', dfNo: 'DF/3/11', supplierName: 'Hurtownia Testowa', supplierBatchNo: null, expiryDate: null, zostalo: 10, receivedDate: '2026-11-01' },
      { lotKind: 'ingredient_stock', lotRef: 'st7', dfNo: 'DF/7/11', supplierName: 'Hurtownia Testowa', supplierBatchNo: null, expiryDate: null, zostalo: 50, receivedDate: '2026-11-07' },
    ])
    pk.list.mockResolvedValue([{ id: 'fs', name: 'Folia stretch', unit: 'rolka' }])
  })

  it('pokazuje dni i statusy kart', async () => {
    mount()
    expect(await screen.findByText('PK/41/11/26')).toBeTruthy()
    expect(screen.getByText('VATAN')).toBeTruthy()
    expect(screen.getByText('Nowa')).toBeTruthy()
  })

  it('otwiera kartę z mięsem z partii, przyprawami i wyrobami', async () => {
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    const k = await screen.findByLabelText('Karta realizacji produkcji')
    expect(within(k).getByText('38/11')).toBeTruthy()
    expect(within(k).getByText('281126 736')).toBeTruthy()
    expect(within(k).getByText('27.11.2027')).toBeTruthy()
    expect(pc.card).toHaveBeenCalledWith('2026-11-28', 'r1')
  })

  it('liczby na karcie wyrównane do prawej (bez klasy tnum)', async () => {
    const { container } = mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    await screen.findByLabelText('Karta realizacji produkcji')
    expect(container.querySelectorAll('td.num.tnum').length).toBe(0)
  })

  it('blokuje zatwierdzenie z brakiem dostawy', async () => {
    const cmds = vi.fn()
    mount(cmds)
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    const k = await screen.findByLabelText('Karta realizacji produkcji')
    expect(within(k).getByText('brak dostawy – wybierz albo wpisz')).toBeTruthy()
    await waitFor(() => expect(cmd(cmds, 'confirm').disabled).toBe(true))
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Dostawa: Sól')
  })

  it('zatwierdza podpowiedzi jednym kliknięciem', async () => {
    pc.card.mockResolvedValue(KOMPLET)
    pc.saveDraft.mockResolvedValue(KOMPLET)
    pc.confirm.mockResolvedValue({ ...KOMPLET, status: 'zatwierdzona', revision: 1, confirmedBy: 'am', confirmedAt: '2026-11-28T15:42:00Z' })
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    fireEvent.click(await screen.findByRole('button', { name: /Zatwierdź kartę/ }))
    await waitFor(() => expect(pc.confirm).toHaveBeenCalledWith('c41', undefined))
    expect(pc.saveDraft).toHaveBeenCalled()
    expect(await screen.findByText(/Zatwierdzona/, { selector: '.kp-status' })).toBeTruthy()
  })

  it('Ctrl+Enter zatwierdza', async () => {
    pc.card.mockResolvedValue(KOMPLET); pc.saveDraft.mockResolvedValue(KOMPLET)
    pc.confirm.mockResolvedValue({ ...KOMPLET, status: 'zatwierdzona', revision: 1 })
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    const k = await screen.findByLabelText('Karta realizacji produkcji')
    fireEvent.keyDown(k, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(pc.confirm).toHaveBeenCalled())
  })

  it('ostrzeżenia proszą o wyjaśnienie', async () => {
    pc.card.mockResolvedValue(KOMPLET); pc.saveDraft.mockResolvedValue(KOMPLET)
    const odmowa = Object.assign(new Error('409'), { status: 409, detail: { ostrzezenia: ['dostawa DF/3/11 ma już tylko 2 kg'], wymaga_uwag: true, blokady: [] } })
    pc.confirm.mockRejectedValueOnce(odmowa).mockResolvedValueOnce({ ...KOMPLET, status: 'zatwierdzona', revision: 1 })
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    fireEvent.click(await screen.findByRole('button', { name: /Zatwierdź kartę/ }))
    const okno = await screen.findByRole('dialog')
    expect(within(okno).getByText('dostawa DF/3/11 ma już tylko 2 kg')).toBeTruthy()
    fireEvent.change(within(okno).getByLabelText('Wyjaśnienie'), { target: { value: 'worek z nowej dostawy' } })
    fireEvent.click(within(okno).getByRole('button', { name: /Zatwierdź z wyjaśnieniem/ }))
    await waitFor(() => expect(pc.confirm).toHaveBeenLastCalledWith('c41', 'worek z nowej dostawy'))
  })

  it('zmiana dostawy oznacza wiersz jako ręczny, Esc zamyka listę', async () => {
    pc.card.mockResolvedValue(KOMPLET)
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    const pole = await screen.findByLabelText('Dostawa: Pieprz')
    fireEvent.click(pole)
    const lista = await screen.findByRole('listbox')
    fireEvent.keyDown(lista, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
    fireEvent.click(pole)
    fireEvent.click(await screen.findByRole('option', { name: /DF\/7\/11/ }))
    expect(await screen.findByText('wybrano ręcznie')).toBeTruthy()
    expect(pc.lots).toHaveBeenCalledWith('przyprawa', 'pieprz', '2026-11-28', 'c41')
  })

  it('wpisanie numeru ręcznie', async () => {
    pc.card.mockResolvedValue(KARTA)
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    fireEvent.click(await screen.findByLabelText('Dostawa: Sól'))
    fireEvent.click(await screen.findByRole('option', { name: /Wpisz numer ręcznie/ }))
    const pole = await screen.findByLabelText('Numer dostawy: Sól')
    fireEvent.change(pole, { target: { value: 'DF/9/10' } })
    fireEvent.keyDown(pole, { key: 'Enter' })
    expect(await screen.findByText('DF/9/10')).toBeTruthy()
    expect(screen.queryByText('brak dostawy – wybierz albo wpisz')).toBeNull()
  })

  it('poprawka pyta o powód', async () => {
    const zatw = { ...KOMPLET, status: 'zatwierdzona' as const, revision: 1, confirmedBy: 'am', confirmedAt: '2026-11-28T15:42:00Z' }
    pc.card.mockResolvedValue(zatw)
    pc.reopen.mockResolvedValue({ ...KOMPLET })
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    fireEvent.click(await screen.findByRole('button', { name: /Popraw kartę/ }))
    const okno = await screen.findByRole('dialog')
    fireEvent.click(within(okno).getByRole('button', { name: /Popraw kartę/ }))
    expect(within(okno).getByText('Podaj powód poprawki')).toBeTruthy()
    expect(pc.reopen).not.toHaveBeenCalled()
    fireEvent.change(within(okno).getByLabelText('Powód poprawki'), { target: { value: 'zła temperatura' } })
    fireEvent.click(within(okno).getByRole('button', { name: /Popraw kartę/ }))
    await waitFor(() => expect(pc.reopen).toHaveBeenCalledWith('c41', 'zła temperatura'))
  })

  it('pokazuje ostrzeżenie o zmianach hali', async () => {
    pc.card.mockResolvedValue({ ...KOMPLET, status: 'zatwierdzona', revision: 1, zmianyOdZatwierdzenia: true })
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    expect(await screen.findByText(/Zmieniły się dane hali od zatwierdzenia/)).toBeTruthy()
  })

  it('dopisuje opakowanie ręcznie', async () => {
    pc.card.mockResolvedValue(KOMPLET); pc.saveDraft.mockResolvedValue(KOMPLET)
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    fireEvent.click(await screen.findByRole('button', { name: /Dodaj opakowanie/ }))
    const okno = await screen.findByRole('dialog')
    fireEvent.change(await within(okno).findByLabelText('Opakowanie'), { target: { value: 'fs' } })
    fireEvent.change(within(okno).getByLabelText('Ilość'), { target: { value: '2' } })
    fireEvent.click(within(okno).getByRole('button', { name: /^Dodaj$/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Zapisz szkic/ }))
    await waitFor(() => expect(pc.saveDraft).toHaveBeenCalled())
    const dto = pc.saveDraft.mock.calls[0][1]
    expect(dto.wiersze.find((w: WierszKarty) => w.itemRef === 'fs')).toMatchObject({ kind: 'opakowanie', name: 'Folia stretch', qty: 2, source: 'reczne' })
  })

  it('pokazuje wcześniejsze niezatwierdzone karty', async () => {
    pc.card.mockResolvedValue({ ...KOMPLET, blokuja: ['PK/40/11/26'] })
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    const notes = await screen.findAllByText((_, el) => el?.tagName === 'DIV' && /^Najpierw zatwierdź PK\/40\/11\/26/.test(el.textContent ?? ''))
    const note = notes[notes.length - 1]
    expect(within(note).getByRole('button', { name: 'PK/40/11/26' })).toBeTruthy()
  })

  it('drukuje kartę z podglądem', async () => {
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    await screen.findByLabelText('Karta realizacji produkcji')
    fireEvent.click(screen.getByRole('button', { name: /^Drukuj$/ }))
    const okno = await screen.findByRole('dialog')
    expect(within(okno).getByText('Wydruk — PK/41/11/26')).toBeTruthy()
  })

  it('drukuje wszystkie karty dnia', async () => {
    pc.card.mockImplementation(async (_d: string, r: string) => ({ ...KARTA, cardId: `c-${r}`, cardNo: r === 'r1' ? 'PK/41/11/26' : 'PK/42/11/26' }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Drukuj wszystkie karty dnia 28.11.2026' }))
    const okno = await screen.findByRole('dialog')
    expect(within(okno).getByText('Wydruk — 2 karty')).toBeTruthy()
    expect(pc.card).toHaveBeenCalledWith('2026-11-28', 'r2')
  })

  it('licznik do zatwierdzenia liczy od startu ewidencji', async () => {
    const ctx = vi.fn()
    pc.days.mockResolvedValue([...DNI, { date: '2026-11-10', cards: [{ cardId: null, cardNo: null, recipeId: 'r9', recipeName: 'STARA', szt: 1, kg: 10, status: 'nowa', confirmedAt: null, confirmedBy: null }] }])
    pc.opening.mockResolvedValue({ start: '2026-11-20', dostawy: [] })
    render(<AppCtx.Provider value={app}><div className="app"><KartyPkModule active setCtx={ctx} setCmds={vi.fn()} /></div></AppCtx.Provider>)
    await screen.findByText('STARA')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Karty/ }).textContent).toBe('Karty2'))
    const { container } = render(<>{ctx.mock.lastCall![0]}</>)
    expect(container.textContent).toBe('Karty produkcji · do zatwierdzenia 2 · zatwierdzone 0')
  })

  it('długa lista wcześniejszych kart jest skrócona', async () => {
    pc.card.mockResolvedValue({ ...KOMPLET, blokuja: ['PK/1/11/26', 'PK/2/11/26', 'PK/3/11/26', 'PK/4/11/26', 'PK/5/11/26'] })
    mount()
    fireEvent.click(await screen.findByText('PK/41/11/26'))
    expect(await screen.findByText(/i jeszcze 2/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'PK/4/11/26' })).toBeNull()
  })
})
