// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import type { Spis } from '@/lib/api'

const api = vi.hoisted(() => ({
  lista: vi.fn(), utworz: vi.fn(), pobierz: vi.fn(), wpisz: vi.fn(), dopisz: vi.fn(), zero: vi.fn(), roznice: vi.fn(), zatwierdz: vi.fn(),
}))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), inwentaryzacjaApi: api }))
import { InwentaryzacjaModule } from './InwentaryzacjaModule'
import { parseLiczba } from './model'
import { ArkuszSpisu, ProtokolSpisu } from './WydrukInwentaryzacji'

const W = (o: Partial<Spis['wiersze'][number]>) => ({
  id: 'w', sekcja: 'mieso', lp: 1, refTyp: 'meat', refId: 'x', nazwa: 'Mięso z/s', partia: 'ROZ/1', data: '2026-12-18', jednostka: 'kg',
  stanSystemu: 100, policzono: null, dopisany: false, ref: {}, uwagi: null, ...o,
}) as Spis['wiersze'][number]
const SPIS: Spis = {
  id: 's1', numer: 'INW/1/12/26', dataSpisu: '2026-12-31', liczacy: 'Jan T.', status: 'szkic', utworzono: '', zatwierdzono: null, zatwierdzil: null,
  wiersze: [W({ id: 'w1', lp: 1 }), W({ id: 'w2', lp: 2, partia: 'ROZ/2', stanSystemu: 40 }), W({ id: 'w3', sekcja: 'surowiec', refTyp: 'raw', partia: 'P/1', stanSystemu: 500 })],
}
const ROZNICE = { sekcje: [{ sekcja: 'mieso', pozycji: 2, wpisanych: 0, plus: 0, minus: 0, roznicaSuma: 0 }], puste: [{ sekcja: 'mieso', lp: 1 }, { sekcja: 'mieso', lp: 2 }] }
const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'bok' } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><InwentaryzacjaModule active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  api.lista.mockResolvedValue([{ ...SPIS, pozycji: 3, wpisanych: 0 }])
  api.pobierz.mockResolvedValue(SPIS)
  api.roznice.mockResolvedValue(ROZNICE)
  api.wpisz.mockImplementation((_s: string, wid: string, v: number | null) => Promise.resolve(W({ id: wid, policzono: v })))
})

const otworz = async () => {
  mount()
  fireEvent.click(await screen.findByText('INW/1/12/26'))
  fireEvent.click(await screen.findByRole('tab', { name: /Mięso z rozbioru/ }))
  return screen.findByRole('grid', { name: /Spis — Mięso z rozbioru/ })
}

describe('parseLiczba', () => {
  it('przecinek, spacje, puste, śmieci', () => {
    expect(parseLiczba('12,5')).toBe(12.5)
    expect(parseLiczba(' 1 250 ')).toBe(1250)
    expect(parseLiczba('')).toBeNull()
    expect(Number.isNaN(parseLiczba('abc') as number)).toBe(true)
    expect(Number.isNaN(parseLiczba('-3') as number)).toBe(true)
  })
})

describe('Inwentaryzacja — przepisywanie', () => {
  it('wpis „12,5” zapisuje 12.5, Enter przechodzi do następnej pozycji', async () => {
    const g = await otworz()
    const pola = within(g).getAllByRole('textbox', { name: /Policzono/ })
    pola[0].focus()
    fireEvent.change(pola[0], { target: { value: '12,5' } })
    fireEvent.keyDown(pola[0], { key: 'Enter' })
    await waitFor(() => expect(api.wpisz).toHaveBeenCalledWith('s1', 'w1', 12.5))
    expect(document.activeElement).toBe(pola[1])
  })
  it('zatwierdzenie zablokowane, dopóki są puste pozycje — z listą Lp', async () => {
    await otworz()
    fireEvent.click(screen.getByRole('button', { name: /Zatwierdź spis/ }))
    const d = await screen.findByRole('dialog')
    expect(within(d).getByText(/Mięso z rozbioru: Lp 1, 2/)).toBeTruthy()
    expect((within(d).getByRole('button', { name: 'Zatwierdź i ustaw stany' }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('zatwierdzony spis — tylko do odczytu', async () => {
    api.pobierz.mockResolvedValue({ ...SPIS, status: 'zatwierdzony', wiersze: SPIS.wiersze.map(w => ({ ...w, policzono: 1 })) })
    const g = await otworz()
    for (const p of within(g).getAllByRole('textbox', { name: /Policzono/ })) expect((p as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: /Zatwierdź spis/ })).toBeNull()
  })
})

describe('Inwentaryzacja — powłoka', () => {
  it('powrót do zakładki pobiera spis na nowo', async () => {
    const ui = (active: boolean) => <AppCtx.Provider value={app}><InwentaryzacjaModule active={active} setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>
    const { rerender } = render(ui(true))
    fireEvent.click(await screen.findByText('INW/1/12/26'))
    await screen.findByRole('tablist', { name: 'Sekcje spisu' })
    const przed = api.pobierz.mock.calls.length
    rerender(ui(false))
    rerender(ui(true))
    await waitFor(() => expect(api.pobierz.mock.calls.length).toBe(przed + 1))
  })
  it('otwarty spis nie wpada w pętlę ustawiania poleceń (rodzic trzyma polecenia w stanie)', async () => {
    const bledy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let renderow = 0
    function Host() {
      const [, setCmds] = React.useState<unknown[]>([])
      const [, setCtx] = React.useState<React.ReactNode>(null)
      renderow++
      return <InwentaryzacjaModule active setCtx={setCtx} setCmds={setCmds as never} />
    }
    render(<AppCtx.Provider value={app}><Host /></AppCtx.Provider>)
    fireEvent.click(await screen.findByText('INW/1/12/26'))
    await screen.findByRole('tablist', { name: 'Sekcje spisu' })
    await new Promise(r => setTimeout(r, 300))
    expect(bledy.mock.calls.some(c => String(c[0]).includes('Maximum update depth'))).toBe(false)
    expect(renderow).toBeLessThan(30)
    bledy.mockRestore()
  })
})

describe('Inwentaryzacja — wydruki', () => {
  it('arkusz spisu nie pokazuje stanu z systemu', () => {
    render(<ArkuszSpisu spis={SPIS} sekcja="mieso" />)
    expect(screen.queryByText('100')).toBeNull()
    expect(screen.queryByText(/System/)).toBeNull()
    expect(screen.getByText('ROZ/1')).toBeTruthy()
    expect(screen.getAllByTestId('pusty-wiersz')).toHaveLength(6)
  })
  it('arkusz spisu ma też pozycje dopisane, a pustej kolumny Partia nie drukuje', () => {
    render(<ArkuszSpisu spis={{ ...SPIS, wiersze: [W({ id: 'd', partia: '', nazwa: 'SKROBIA', dopisany: true })] }} sekcja="mieso" />)
    expect(screen.getByText('SKROBIA')).toBeTruthy()
    expect(screen.queryByText('Partia')).toBeNull()
  })
  it('protokół: tylko wiersze z różnicą, ze znakiem', () => {
    const s = { ...SPIS, status: 'zatwierdzony' as const, wiersze: [W({ id: 'a', policzono: 90 }), W({ id: 'b', lp: 2, partia: 'ROZ/2', stanSystemu: 40, policzono: 40 })] }
    render(<ProtokolSpisu spis={s} />)
    const w = screen.getByText('ROZ/1').closest('tr')!
    expect(within(w).getByText('−10')).toBeTruthy()
    expect(screen.getByText('Razem różnica').closest('tr')!.textContent).toContain('−10')
    expect(screen.queryByText('ROZ/2')).toBeNull()
  })
})
