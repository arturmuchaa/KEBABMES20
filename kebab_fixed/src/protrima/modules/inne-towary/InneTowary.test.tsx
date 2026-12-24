// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi, type Cmd } from '../../shell/context'

const api = vi.hoisted(() => ({ list: vi.fn(), zapisz: vi.fn(), przyjecie: vi.fn(), spis: vi.fn(), historia: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), towaryApi: api }))
import { InneTowaryModule } from './InneTowaryModule'

const T = { id: 'j1', nazwa: 'Jogurt naturalny', jednostka: 'szt', kgSzt: 1, cenaPln: 19, cenaEur: 4.5, symbol: 'JOGURT', nazwaFaktury: 'Jogurt naturalny', aktywny: true, stan: 30, liczony: true, zamowione: 50 }
let cmds: Cmd[] = []
const mount = () => render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><InneTowaryModule active setCtx={() => {}} setCmds={c => { cmds = c }} /></AppCtx.Provider>)
afterEach(cleanup)
beforeEach(() => { Object.values(api).forEach(f => f.mockReset()); api.list.mockResolvedValue([T, { ...T, id: 't2', nazwa: 'Tortilla', liczony: false, stan: -5, zamowione: 0 }]); api.historia.mockResolvedValue([
  { id: 'r1', rodzaj: 'wydanie', ilosc: -20, data: '2026-12-24', dostawca: '', dokument: '', uwagi: '', kto: '', orderNo: 'T/1', clientName: 'TESTOWY' }]) })

describe('Inne towary', () => {
  it('pokazuje, ile zabraknie po zamówieniach; bez przyjęcia nie straszy minusem', async () => {
    mount()
    expect(await screen.findByText('brakuje 20 szt')).toBeTruthy()
    expect(screen.getByText('bez stanu')).toBeTruthy()
    expect(screen.queryByText(/-5|−5/)).toBeNull()
  })
  it('przyjęcie: ilość, dostawca i dokument, bez HACCP; błąd zostaje w oknie', async () => {
    mount(); fireEvent.click(await screen.findByText('Jogurt naturalny'))
    expect(await screen.findByText('TESTOWY T/1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Przyjmij…' }))
    const okno = screen.getByRole('dialog')
    fireEvent.change(within(okno).getByLabelText('Ilość'), { target: { value: '100' } })
    fireEvent.change(within(okno).getByLabelText('Dostawca'), { target: { value: 'Mleczarnia' } })
    api.przyjecie.mockRejectedValueOnce(new Error('Brak połączenia')).mockResolvedValue(T)
    fireEvent.click(within(okno).getByRole('button', { name: 'Przyjmij' }))
    expect((await within(okno).findByRole('alert')).textContent).toContain('Brak połączenia')
    fireEvent.click(within(okno).getByRole('button', { name: 'Przyjmij' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.przyjecie).toHaveBeenLastCalledWith('j1', expect.objectContaining({ ilosc: '100', dostawca: 'Mleczarnia' }))
  })
  it('nowy towar z polecenia na pasku', async () => {
    mount(); await screen.findByText('Tortilla')
    React.act(() => { cmds.find(c => c.id === 'nowy')!.run!() })
    fireEvent.change(screen.getByLabelText('Nazwa towaru'), { target: { value: 'Sos' } })
    api.zapisz.mockResolvedValue({ ...T, id: 's', nazwa: 'Sos' })
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz towar' }))
    await waitFor(() => expect(api.zapisz).toHaveBeenCalledWith(expect.objectContaining({ nazwa: 'Sos', jednostka: 'szt' }), undefined))
  })
})
