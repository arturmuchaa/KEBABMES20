// @vitest-environment jsdom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuchWyrobu } from '@/lib/api'

const api = vi.hoisted(() => ({ pobierz: vi.fn() }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), wyrobRuchApi: api }))
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { AppCtx, type AppApi } from '../../shell/context'
import { WyrobRuchModule } from './WyrobRuchModule'
import { Sprzedaz } from '../../telefon/Sprzedaz'

const r = (produkcja: number, faktury: number, wz: number, usluga = 0): RuchWyrobu => Object.fromEntries(
  Object.entries({ produkcja, faktury, wz, usluga, bezPodzialu: 0, bezDokumentow: 0 }).map(([k, kg]) => [k, { kg, szt: kg / 20 }])) as unknown as RuchWyrobu
const D = { od: '2027-01-01', do: '2027-03-12', razem: r(3000, 1500, 500), stan: { kg: 700, szt: 35 }, bezFaktury: { kg: 400, wysylki: 1 },
  dni: [{ data: '2027-03-02', ...r(1000, 1500, 0) }, { data: '2027-01-05', ...r(2000, 0, 500) }], rodzaje: [{ nazwa: 'KEBAB UDO', ...r(3000, 1500, 500) }] }
const tekst = (e: Element) => (e.textContent ?? '').replace(/\u00a0/g, ' ')
const nic = () => {}
const app = { toast: vi.fn(), openModule: vi.fn() } as unknown as AppApi
function Biuro() { const [c, setC] = useState<React.ReactNode>(null); return <AppCtx.Provider value={app}><WyrobRuchModule active setCtx={setC} setCmds={nic} /><footer>{c}</footer></AppCtx.Provider> }

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(new Date(2027, 2, 12, 10)); api.pobierz.mockReset().mockResolvedValue(D); kanal.l?.reset(); window.scrollTo = vi.fn() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe.each([['biuro', Biuro], ['telefon', Sprzedaz]] as const)('Produkcja i sprzedaż — %s', (_n, Ekran) => {
  it('od 1 stycznia: wyprodukowano, na faktury, na WZ, stan i brakująca faktura', async () => {
    render(<Ekran />)
    await screen.findByText('Wyprodukowano', { selector: 'dt' })
    expect(api.pobierz).toHaveBeenCalledWith('2027-01-01', '2027-03-12')
    expect([...document.querySelectorAll('.sr-liczby > div')].map(tekst)).toEqual(
      ['Wyprodukowano3 000 kg150 szt.', 'Na faktury1 500 kg75%, 75 szt.', 'Na WZ500 kg25%, 25 szt.', 'W magazynie teraz700 kg35 szt.'])
    expect(screen.getByText('Czeka na fakturę')).toBeTruthy()
    expect(screen.queryByText('Usługowo')).toBeNull()
  })
  it('miesiąc z listy otwiera swoje dni', async () => {
    render(<Ekran />)
    fireEvent.click(await screen.findByRole('button', { name: /^Styczeń 2027/ }))
    await waitFor(() => expect(api.pobierz).toHaveBeenLastCalledWith('2027-01-01', '2027-01-31'))
  })
  it('na żywo: zmiana w wyrobie odświeża od razu', async () => {
    render(<Ekran />)
    await screen.findByText('Wyprodukowano', { selector: 'dt' })
    act(() => kanal.l.emit('wyrob'))
    await waitFor(() => expect(api.pobierz).toHaveBeenCalledTimes(2))
  })
  it('błąd serwera: jasny komunikat i ponowienie', async () => {
    api.pobierz.mockRejectedValueOnce(new Error('padło'))
    render(<Ekran />)
    fireEvent.click(await screen.findByRole('button', { name: 'Spróbuj ponownie' }))
    await screen.findByText('Wyprodukowano', { selector: 'dt' })
  })
})

it('biuro: tabela dni ma sumę zgodną z góry', async () => {
  render(<Biuro />)
  const w = within(await screen.findByRole('table', { name: 'Miesiące' })).getAllByRole('row').map(tekst)
  expect(w[w.length - 1]).toBe('Razem3 0001 5005002 000')
})
