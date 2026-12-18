// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

const ustaw = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (orig) => { const o = await orig() as Record<string, unknown>; return { ...o, rozliczeniaApi: { ...(o.rozliczeniaApi as object), ustawKlienta: ustaw } } })
import { SaldoNaWz } from './SaldoNaWz'

const app = { toast: vi.fn() }
const mount = (wlaczone: boolean, onZmiana = vi.fn()) => {
  render(<AppCtx.Provider value={app as unknown as AppApi}><SaldoNaWz clientId="c1" klient="KEVN" wlaczone={wlaczone} onZmiana={onZmiana} /></AppCtx.Provider>)
  return onZmiana
}
afterEach(cleanup)
beforeEach(() => { ustaw.mockReset(); app.toast.mockReset() })

describe('ptaszek „z saldem” przy WZ', () => {
  it('zaznaczony wg ustawienia klienta', () => {
    mount(true)
    expect((screen.getByRole('checkbox', { name: 'Saldo klienta na WZ: KEVN' }) as HTMLInputElement).checked).toBe(true)
  })

  it('odznaczenie zapisuje ustawienie klienta', async () => {
    ustaw.mockResolvedValue({ ok: true })
    const onZmiana = mount(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /Saldo klienta na WZ/ }))
    expect(onZmiana).toHaveBeenCalledWith(false)
    expect(ustaw).toHaveBeenCalledWith('c1', { saldo_na_wz: false })
    await waitFor(() => expect(app.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ok', title: 'KEVN: WZ bez salda' })))
  })

  it('odmowa serwera cofa ptaszek', async () => {
    ustaw.mockRejectedValue(new Error('Brak uprawnień'))
    const onZmiana = mount(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /Saldo klienta na WZ/ }))
    await waitFor(() => expect(onZmiana.mock.calls).toEqual([[false], [true]]))
    expect(app.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warn', title: 'Nie zapisano wyboru salda', detail: 'Brak uprawnień' }))
  })
})
