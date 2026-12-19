// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import type { BilansDostawy, StanOtwarcia as Stan } from '@/lib/api'

const pc = vi.hoisted(() => ({
  days: vi.fn(), card: vi.fn(), saveDraft: vi.fn(), confirm: vi.fn(), reopen: vi.fn(), lots: vi.fn(),
  lotBalance: vi.fn(), opening: vi.fn(), saveOpening: vi.fn(),
}))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), productionCardsApi: pc }))
import { BilansDostaw } from './BilansDostaw'
import { StanOtwarcia } from './StanOtwarcia'
import { KartyPkModule } from './KartyPkModule'

const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'dol', appRef: { current: null }, scale: 1 } as unknown as AppApi
const wrap = (el: React.ReactNode) => render(<AppCtx.Provider value={app}>{el}</AppCtx.Provider>)

const BILANS: BilansDostawy[] = [
  { lotKind: 'ingredient_stock', lotRef: 'st1', kind: 'przyprawa', itemRef: 'pieprz', dfNo: 'DF/3/11', name: 'Pieprz', unit: 'kg',
    receivedDate: '2026-11-13', przyjeto: 25, otwarcie: null, rozpisano: 27, zostalo: -2, przekroczenie: true,
    karty: [{ cardId: 'c1', cardNo: 'PK/1/11/26', date: '2026-11-27', qty: 20 }, { cardId: 'c2', cardNo: 'PK/2/11/26', date: '2026-11-27', qty: 7 }] },
  { lotKind: 'reception_packaging', lotRef: 'irp4', kind: 'opakowanie', itemRef: 'm65', dfNo: 'DF/4/11', name: 'METAL 65CM', unit: 'szt',
    receivedDate: '2026-11-23', przyjeto: 1000, otwarcie: 300, rozpisano: 160, zostalo: 140, przekroczenie: false, karty: [] },
]
const STAN: Stan = { start: null, dostawy: [
  { lotKind: 'reception_packaging', lotRef: 'irp4', kind: 'opakowanie', dfNo: 'DF/4/11', name: 'METAL 65CM', unit: 'szt', przyjeto: 1000, podpowiedz: 1000, remaining: null },
  { lotKind: 'ingredient_stock', lotRef: 'st1', kind: 'przyprawa', dfNo: 'DF/3/11', name: 'Pieprz', unit: 'kg', przyjeto: 25, podpowiedz: 12.5, remaining: null },
] }

describe('Bilans dostaw i stan otwarcia', () => {
  afterEach(cleanup)
  beforeEach(() => { Object.values(pc).forEach(f => f.mockReset()); (app.toast as ReturnType<typeof vi.fn>).mockClear() })

  it('przekroczenie jest czerwone, numer PK otwiera kartę', async () => {
    pc.lotBalance.mockResolvedValue(BILANS)
    const otworz = vi.fn()
    wrap(<BilansDostaw onOtworz={otworz} />)
    const wiersz = (await screen.findByText('DF/3/11')).closest('tr')!
    expect(wiersz.className).toMatch(/kp-przekroczenie/)
    expect(within(wiersz).getByText('rozpisano 27,0 z 25,0 kg')).toBeTruthy()
    fireEvent.click(within(wiersz).getByRole('button', { name: 'PK/2/11/26' }))
    expect(otworz).toHaveBeenCalledWith('c2')
    expect(screen.getByText('DF/4/11').closest('tr')!.className).not.toMatch(/kp-przekroczenie/)
  })

  it('otwarcie w osobnej kolumnie', async () => {
    pc.lotBalance.mockResolvedValue(BILANS)
    wrap(<BilansDostaw onOtworz={vi.fn()} />)
    const wiersz = (await screen.findByText('DF/4/11')).closest('tr')!
    const kol = [...screen.getAllByRole('columnheader')].map(h => h.textContent)
    expect(kol).toContain('Otwarcie')
    expect(wiersz.children[kol.indexOf('Otwarcie')].textContent).toBe('300')
  })

  it('liczby w bilansie wyrównane do prawej (bez klasy tnum)', async () => {
    pc.lotBalance.mockResolvedValue(BILANS)
    const { container } = wrap(<BilansDostaw onOtworz={vi.fn()} />)
    await screen.findByText('DF/4/11')
    expect(container.querySelectorAll('td.num.tnum').length).toBe(0)
  })

  it('filtr tylko przekroczenia', async () => {
    pc.lotBalance.mockResolvedValue(BILANS)
    wrap(<BilansDostaw onOtworz={vi.fn()} />)
    await screen.findByText('DF/4/11')
    fireEvent.click(screen.getByRole('button', { name: /Tylko przekroczenia/ }))
    expect(screen.queryByText('DF/4/11')).toBeNull()
    expect(screen.getByText('DF/3/11')).toBeTruthy()
  })

  it('stan otwarcia: podpowiedzi w polach, zapis wysyła datę i wartości', async () => {
    pc.opening.mockResolvedValue(STAN)
    pc.saveOpening.mockResolvedValue({ ...STAN, start: '2026-12-01' })
    wrap(<StanOtwarcia />)
    const pole = await screen.findByLabelText('Zostało: METAL 65CM DF/4/11') as HTMLInputElement
    expect(pole.value).toBe('1000')
    fireEvent.change(pole, { target: { value: '280' } })
    fireEvent.change(screen.getByLabelText('Data startu ewidencji'), { target: { value: '2026-12-01' } })
    fireEvent.click(screen.getByRole('button', { name: /Uruchom ewidencję/ }))
    await waitFor(() => expect(pc.saveOpening).toHaveBeenCalled())
    expect(pc.saveOpening.mock.calls[0][0]).toEqual({ start: '2026-12-01', dostawy: [
      { lotKind: 'reception_packaging', lotRef: 'irp4', remaining: 280 },
      { lotKind: 'ingredient_stock', lotRef: 'st1', remaining: 12.5 },
    ] })
  })

  it('moduł: pasek, gdy ewidencja nie jest uruchomiona', async () => {
    pc.days.mockResolvedValue([])
    pc.opening.mockResolvedValue(STAN)
    wrap(<div className="app"><KartyPkModule active setCtx={vi.fn()} setCmds={vi.fn()} /></div>)
    expect(await screen.findByText(/Ewidencja dostaw nie jest uruchomiona/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Ustaw stan otwarcia/ }))
    expect(await screen.findByLabelText('Data startu ewidencji')).toBeTruthy()
  })
})
