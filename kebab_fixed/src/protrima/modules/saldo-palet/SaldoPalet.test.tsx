// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

const api = vi.hoisted(() => ({ balances: vi.fn(), movements: vi.fn(), createMovement: vi.fn(), statementPdfUrl: vi.fn() }))
const pobierz = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), containersApi: api, downloadDocPdf: pobierz }))
import { SaldoPaletModule } from './SaldoPaletModule'

const zero = { e2: 0, net_e1: 0, pallet_h1: 0, pallet_euro: 0, pallet_plastic: 0, pallet_wood: 0, pallet_other: 0 }
const SALDA = [
  { ...zero, id: 'cp2', nip: 'PL0000000002', name: 'Mały Klient', address: '', pallet_euro: -3, unconfirmed: 0, last_movement: '2026-12-10', roles: ['client'] },
  { ...zero, id: 'cp1', nip: 'DE999999999', name: 'Yalcin Handel GmbH', address: '', pallet_euro: -27, pallet_plastic: -4, unconfirmed: 0, last_movement: '2026-12-19', roles: ['client'] },
  { ...zero, id: 'cp3', nip: 'PL0000000003', name: 'Tylko Pojemniki', address: '', e2: -40, unconfirmed: 0, last_movement: '2026-12-01', roles: ['supplier'] },
]
const RUCHY = [
  { id: 'm1', partnerId: 'cp1', assetType: 'pallet_euro', qty: -15, sourceType: 'kurs_palety', sourceId: 'k1:cp1', sourceLabel: 'Wydanie palet z kursu', docId: 'p1', docNumber: 'PAL/1/12/26', partnerRef: '', movementDate: '2026-12-19', confirmed: true, note: '' },
  { id: 'm2', partnerId: 'cp1', assetType: 'e2', qty: -5, sourceType: 'reczny', sourceId: null, sourceLabel: 'Ręczny', docId: null, docNumber: null, partnerRef: '', movementDate: '2026-12-18', confirmed: true, note: '' },
]
const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'bok' } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><SaldoPaletModule active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)
const lista = () => screen.getByRole('grid', { name: 'Saldo palet klientów' })
afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  api.balances.mockResolvedValue(SALDA); api.movements.mockResolvedValue(RUCHY); api.createMovement.mockResolvedValue({ id: 'x', balance: zero })
  api.statementPdfUrl.mockImplementation((p: string, od: string, d: string) => `http://s/api/containers/statement/pdf?partnerId=${p}&from=${od}&to=${d}`)
  pobierz.mockResolvedValue(undefined)
})

describe('Saldo palet', () => {
  it('lista: tylko klienci z paletami, od największego salda, liczby „u klienta” bez minusa', async () => {
    mount()
    await waitFor(() => expect(within(lista()).getAllByTestId('klient').map(e => e.textContent)).toEqual(['Yalcin Handel GmbH', 'Mały Klient']))
    const w = within(lista()).getByText('Yalcin Handel GmbH').closest('tr')!
    expect(within(w).getByTestId('pallet_euro').textContent).toBe('27')
    expect(within(w).getByTestId('pallet_plastic').textContent).toBe('4')
    expect(within(w).getByTestId('razem').textContent).toBe('31')
    expect(screen.queryByText('Tylko Pojemniki')).toBeNull()
  })

  it('dostawcy nie trafiają do salda palet, nawet z paletami (to osobny dział pojemników)', async () => {
    api.balances.mockResolvedValue([
      ...SALDA,
      { ...zero, id: 'cp4', nip: 'PL0000000004', name: 'Dostawca Mięsa', address: '', pallet_h1: 2164, pallet_plastic: -6, unconfirmed: 0, last_movement: '2026-12-19', roles: ['supplier'] },
      { ...zero, id: 'cp5', nip: 'PL0000000005', name: 'Bez Roli Odbiorca', address: '', pallet_euro: -2, unconfirmed: 0, last_movement: '2026-12-19', roles: [] },
    ])
    mount()
    await waitFor(() => expect(within(lista()).getAllByTestId('klient').map(e => e.textContent))
      .toEqual(['Yalcin Handel GmbH', 'Mały Klient', 'Bez Roli Odbiorca']))
    expect(screen.queryByText('Dostawca Mięsa')).toBeNull()
  })

  it('panel klienta: historia samych palet z numerem druku', async () => {
    mount()
    fireEvent.click(await within(lista()).findByText('Yalcin Handel GmbH'))
    const h = await screen.findByRole('table', { name: 'Historia palet' })
    await waitFor(() => expect(h.textContent).toContain('PAL/1/12/26'))
    expect(h.textContent).toContain('Wydanie palet z kursu')
    expect(h.textContent).toContain('−15')
    expect(h.textContent).not.toContain('Ręczny')
    expect(api.movements).toHaveBeenCalledWith({ partnerId: 'cp1' })
  })

  it('Wpisz zwrot: zapis dopiero po wpisaniu liczby, zwrot to ruch dodatni', async () => {
    mount()
    fireEvent.click(await within(lista()).findByText('Yalcin Handel GmbH'))
    fireEvent.click(await screen.findByRole('button', { name: 'Wpisz zwrot…' }))
    const dlg = await screen.findByRole('dialog', { name: /Zwrot palet — Yalcin Handel GmbH/ })
    const zapisz = within(dlg).getByRole('button', { name: 'Zapisz zwrot' }) as HTMLButtonElement
    expect(zapisz.disabled).toBe(true)
    fireEvent.change(within(dlg).getByLabelText('Europalety'), { target: { value: '5' } })
    expect(zapisz.disabled).toBe(false)
    fireEvent.click(zapisz)
    await waitFor(() => expect(api.createMovement).toHaveBeenCalledTimes(1))
    expect(api.createMovement.mock.calls[0][0]).toMatchObject({ partnerId: 'cp1', assetType: 'pallet_euro', qty: 5 })
    await waitFor(() => expect(api.balances).toHaveBeenCalledTimes(2))
  })

  it('Zestawienie PDF dla klienta za wybrany okres', async () => {
    mount()
    fireEvent.click(await within(lista()).findByText('Yalcin Handel GmbH'))
    fireEvent.change(await screen.findByLabelText('Zestawienie od'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Zestawienie do'), { target: { value: '2026-12-19' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zestawienie PDF' }))
    await waitFor(() => expect(pobierz).toHaveBeenCalledTimes(1))
    expect(pobierz.mock.calls[0][0]).toBe('http://s/api/containers/statement/pdf?partnerId=cp1&from=2026-12-01&to=2026-12-19')
  })
})
