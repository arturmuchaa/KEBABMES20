// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

const dok = vi.hoisted(() => ({ wz: vi.fn(), cmr: vi.fn(), hdi: vi.fn() }))
const blob = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), dokumentyApi: dok, podgladDrukuApi: { adres: blob } }))
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { DokumentyModule } from './DokumentyModule'

const DZIS = new Date().toISOString().slice(0, 10)
const WZ = [
  { id: 'w1', number: 'WZ/2/11/26', buyer_name: 'VATAN Sp. z o.o.', total_value: 8670.3, valued: true, status: 'wstepny', release_date: DZIS, currency: 'PLN', source_type: 'manual', doc_series: 'WZ' },
  { id: 'w2', number: 'WM/1/11/26', buyer_name: 'VATAN Sp. z o.o.', total_value: 0, valued: false, status: 'wstepny', release_date: DZIS, source_type: 'order', source_id: 'o1', order_id: 'o1', order_no: 'VATAN/Z/3/11/26', split_scope: 'calosc', doc_series: 'WM', loaded_at: 'x' },
  { id: 'w3', number: 'WZ/1/11/26', buyer_name: 'BEYOGLU', total_value: 100, valued: true, status: 'wstepny', release_date: DZIS, source_type: 'manual', doc_series: 'WZ' },
]
const DZIS_PL = DZIS.split('-').reverse().join('.')
const CMR = [{ id: 'c1', number: '68/11/26', client_name: 'VATAN Sp. z o.o.', status: 'wystawiony', issue_date: DZIS_PL, carrier_name: 'TRANS-POL', order_no: 'VATAN/Z/3/11/26' }]
const HDI = [{ id: 'h1', number: '52/11/26', client_name: 'BEYOGLU', status: 'wystawiony', issue_date: DZIS_PL, scope: 'calosc' }]
const app = { toast: vi.fn(), openOrder: vi.fn(), setPanel: vi.fn(), panel: 'bok' } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><DokumentyModule active setCtx={vi.fn()} setCmds={vi.fn()} /></AppCtx.Provider>)
const lista = () => screen.getByRole('grid', { name: /Lista dokumentów/ })
const numery = () => within(lista()).queryAllByTestId('numer').map(e => e.textContent)
afterEach(cleanup)
beforeEach(() => {
  dok.wz.mockResolvedValue(WZ); dok.cmr.mockResolvedValue(CMR); dok.hdi.mockResolvedValue(HDI)
  blob.mockReset(); blob.mockImplementation((r: string, id: string) => Promise.resolve(`http://serwer/office/${r}/${id}/druk?pdf=1&render_token=t`))
  ;(globalThis.URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => 'blob:x')
  ;(globalThis.URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn()
})

describe('moduł Dokumenty', () => {
  it('nowe dokumenty po zakończonym załadunku pojawiają się na żywo, bez restartu (19.12.2026)', async () => {
    mount()
    await waitFor(() => expect(numery()).toContain('WZ/2/11/26'))
    dok.wz.mockResolvedValue([{ ...WZ[0], id: 'w9', number: 'WZ/9/12/26' }, ...WZ])
    act(() => kanal.l.emit('zamowienia'))
    await waitFor(() => expect(numery()).toContain('WZ/9/12/26'))
  })

  it('sygnał na żywo nie przeładowuje otwartego podglądu', async () => {
    mount()
    await waitFor(() => expect(numery()).toContain('WZ/2/11/26'))
    fireEvent.click(within(lista()).getByText('WZ/2/11/26'))
    await waitFor(() => expect(blob).toHaveBeenCalledTimes(1))
    const przed = dok.wz.mock.calls.length
    act(() => kanal.l.emit('zamowienia'))
    await waitFor(() => expect(dok.wz.mock.calls.length).toBe(przed + 1))
    await new Promise(r => setTimeout(r, 450))  // podgląd ładuje się po 250 ms zwłoki
    expect(blob).toHaveBeenCalledTimes(1)
  })

  it('trzy zakładki z licznikami; WZ na start, najnowsze numery na górze', async () => {
    mount()
    await waitFor(() => expect(numery()).toEqual(['WZ/2/11/26', 'WZ/1/11/26', 'WM/1/11/26']))
    expect(screen.getByRole('tab', { name: /WZ.*3/ })).toBeTruthy()
    expect(screen.getByRole('tab', { name: /CMR.*1/ })).toBeTruthy()
    expect(screen.getByRole('tab', { name: /HDI.*1/ })).toBeTruthy()
  })
  it('szukaj i klient zostają po przełączeniu zakładki', async () => {
    mount()
    await waitFor(() => expect(numery().length).toBe(3))
    fireEvent.change(screen.getByLabelText('Szukaj dokumentu'), { target: { value: 'vatan' } })
    expect(numery()).toEqual(['WZ/2/11/26', 'WM/1/11/26'])
    fireEvent.click(screen.getByRole('tab', { name: /HDI/ }))
    expect((screen.getByLabelText('Szukaj dokumentu') as HTMLInputElement).value).toBe('vatan')
    expect(numery()).toEqual([])
    fireEvent.click(screen.getByRole('tab', { name: /CMR/ }))
    expect(numery()).toEqual(['68/11/26'])
  })
  it('sort po kliknięciu nagłówka „Klient”', async () => {
    mount()
    await waitFor(() => expect(numery().length).toBe(3))
    fireEvent.click(within(lista()).getByRole('columnheader', { name: /Klient/ }))
    expect(numery()[0]).toBe('WZ/1/11/26')   // BEYOGLU przed VATAN
  })
  it('zaznaczenie jest osobne dla każdej zakładki (druk nie miesza WZ z CMR)', async () => {
    mount()
    await waitFor(() => expect(numery().length).toBe(3))
    fireEvent.click(within(lista()).getByLabelText('Zaznacz WZ/2/11/26'))
    expect(screen.getByRole('button', { name: /Drukuj zaznaczone \(1\)/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /CMR/ }))
    expect(screen.getByRole('button', { name: /^Drukuj zaznaczone$/ })).toBeTruthy()
  })
  it('podgląd = strona wydruku w ramce; „Anuluj” przy WM z kursu wyłączone z podpowiedzią', async () => {
    mount()
    await waitFor(() => expect(numery().length).toBe(3))
    fireEvent.click(within(lista()).getByText('WM/1/11/26'))
    await waitFor(() => expect(document.querySelector('iframe[title^="Podgląd"]')?.getAttribute('src')).toBe('http://serwer/office/wz/w2/druk?pdf=1&render_token=t'))
    const an = screen.getByRole('button', { name: 'Anuluj dokument' }) as HTMLButtonElement
    expect(an.disabled).toBe(true)
    expect(an.getAttribute('data-tip')).toMatch(/komplet/)
  })
  it('błąd pobrania PDF: komunikat i „Otwórz PDF” zamiast pustej ramki', async () => {
    blob.mockRejectedValue(new Error('401'))
    mount()
    await waitFor(() => expect(numery().length).toBe(3))
    fireEvent.click(within(lista()).getByText('WZ/2/11/26'))
    expect(await screen.findByText(/Nie udało się wczytać podglądu/)).toBeTruthy()
    expect(document.querySelector('iframe[title^="Podgląd"]')).toBeNull()
  })
})

describe('moduł Dokumenty — poprawki z przeglądu', () => {
  it('#1: powłoka renderująca się po setCmds nie wpada w pętlę', async () => {
    let wywolan = 0
    function Powloka() {
      const [, setC] = React.useState<unknown>(null)
      const ustaw = React.useCallback((c: unknown) => { wywolan++; setC(c) }, [])
      const ctx = React.useCallback(() => {}, [])
      return <AppCtx.Provider value={app}><DokumentyModule active setCtx={ctx} setCmds={ustaw} /></AppCtx.Provider>
    }
    render(<Powloka />)
    await waitFor(() => expect(numery().length).toBe(3))
    const po = wywolan
    await new Promise(r => setTimeout(r, 80))
    expect(wywolan).toBe(po)
    expect(wywolan).toBeLessThan(15)
  })
  it('#7: szybkie przechodzenie po liście nie zamawia PDF dla każdego wiersza', async () => {
    mount()
    await waitFor(() => expect(numery().length).toBe(3))
    const l = lista()
    fireEvent.click(within(l).getByText('WZ/2/11/26'))
    fireEvent.click(within(l).getByText('WZ/1/11/26'))
    fireEvent.click(within(l).getByText('WM/1/11/26'))
    await waitFor(() => expect(document.querySelector('iframe[title^="Podgląd"]')).toBeTruthy())
    expect(blob).toHaveBeenCalledTimes(1)
  })
})

describe('moduł Dokumenty — podgląd po zmianie', () => {
  it('#2: po odświeżeniu listy (np. po zmianie cen) podgląd PDF pobiera się od nowa', async () => {
    let cmds: Array<{ id: string; run?: () => void }> = []
    render(<AppCtx.Provider value={app}><DokumentyModule active setCtx={vi.fn()} setCmds={c => { cmds = c }} /></AppCtx.Provider>)
    await waitFor(() => expect(numery().length).toBe(3))
    fireEvent.click(within(lista()).getByText('WZ/2/11/26'))
    await waitFor(() => expect(blob).toHaveBeenCalledTimes(1))
    React.act(() => { cmds.find(c => c.id === 'reload')!.run!() })
    await waitFor(() => expect(blob).toHaveBeenCalledTimes(2))
  })
})
