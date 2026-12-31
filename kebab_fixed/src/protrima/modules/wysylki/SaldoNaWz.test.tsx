// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

const ustaw = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (orig) => { const o = await orig() as Record<string, unknown>; return { ...o, rozliczeniaApi: { ...(o.rozliczeniaApi as object), ustawKlienta: ustaw } } })
import { SaldoNaWz, zakresSalda, type ZakresSalda } from './SaldoNaWz'

const app = { toast: vi.fn() }
const mount = (zakres: ZakresSalda, onZmiana = vi.fn(), onZapisuje = vi.fn()) => {
  render(<AppCtx.Provider value={app as unknown as AppApi}><SaldoNaWz clientId="c1" klient="KEVN" zakres={zakres} onZmiana={onZmiana} onZapisuje={onZapisuje} /></AppCtx.Provider>)
  return { onZmiana, onZapisuje, pole: screen.getByRole('combobox', { name: 'Saldo klienta na WZ: KEVN' }) as HTMLSelectElement }
}
afterEach(cleanup)
beforeEach(() => { ustaw.mockReset(); app.toast.mockReset() })

describe('wybór salda przy WZ', () => {
  it('cztery możliwości, zaznaczona ta z ustawienia klienta', () => {
    const { pole } = mount('fv')
    expect(pole.value).toBe('fv')
    expect([...pole.options].map(o => o.text)).toEqual(['Saldo: WZ i faktury', 'Saldo: tylko WZ', 'Saldo: tylko faktury', 'Bez salda'])
  })

  it('w trakcie zapisu zablokowany i rodzic o tym wie (druk nie wyprzedzi zapisu)', async () => {
    let koniec: (v: unknown) => void = () => {}
    ustaw.mockReturnValue(new Promise(r => { koniec = r }))
    const { pole, onZapisuje } = mount('wszystko')
    fireEvent.change(pole, { target: { value: 'wz' } })
    expect(pole.disabled).toBe(true)
    expect(onZapisuje).toHaveBeenLastCalledWith(true)
    koniec({ ok: true })
    await waitFor(() => expect(pole.disabled).toBe(false))
    expect(onZapisuje).toHaveBeenLastCalledWith(false)
  })

  it('wybór zapisuje ustawienie klienta', async () => {
    ustaw.mockResolvedValue({ ok: true })
    const { pole, onZmiana } = mount('wszystko')
    fireEvent.change(pole, { target: { value: 'wz' } })
    expect(onZmiana).toHaveBeenCalledWith('wz')
    expect(ustaw).toHaveBeenCalledWith('c1', { saldo_zakres: 'wz' })
    await waitFor(() => expect(app.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ok', title: 'KEVN: na WZ saldo tylko z WZ' })))
  })

  it('odmowa serwera cofa do poprzedniego wyboru', async () => {
    ustaw.mockRejectedValue(new Error('Brak uprawnień'))
    const { pole, onZmiana } = mount('fv')
    fireEvent.change(pole, { target: { value: 'brak' } })
    await waitFor(() => expect(onZmiana.mock.calls).toEqual([['brak'], ['fv']]))
    expect(app.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warn', title: 'Nie zapisano wyboru salda', detail: 'Brak uprawnień' }))
  })

  it('serwer bez nowego pola: tak/nie jak dotąd', () => {
    expect(zakresSalda({})).toBe('wszystko')
    expect(zakresSalda({ saldo_na_wz: false })).toBe('brak')
    expect(zakresSalda({ saldo_na_wz: true, saldo_zakres: 'fv' })).toBe('fv')
  })
})
