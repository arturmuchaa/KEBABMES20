// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppCtx } from '../../shell/context'

const api = vi.hoisted(() => ({ lista: vi.fn(), zapisz: vi.fn() }))
vi.mock('@/lib/api', async o => ({ ...(await o() as object), nazwyFakturyApi: api, towaryApi: { list: async () => [] } }))
import { KartotekaTowarow } from './KartotekaTowarow'
afterEach(cleanup)

it('biuro zmienia nazwę kebabu na fakturze i wie, że w Subiekcie musi być ta sama', async () => {
  const K = { id: 'u1', nazwa: 'KEBAB UDO', sklad: [{ nazwa: 'Mięso z/s', pct: 100 }], nazwa_faktury: 'Kebab mrożony kurczak', symbol: 'KEBAB KURCZAK', wlasna: false, razem_z: ['KEBAB FILET'] }
  api.lista.mockResolvedValue([K]); api.zapisz.mockResolvedValue([{ ...K, nazwa_faktury: 'Kebab z kurczaka', wlasna: true }])
  render(<AppCtx.Provider value={{ toast: vi.fn() } as never}><KartotekaTowarow active setCtx={() => {}} setCmds={() => {}} /></AppCtx.Provider>)
  fireEvent.click(screen.getByRole('tab', { name: 'Kebab' })); fireEvent.click(await screen.findByText('KEBAB UDO'))
  expect(screen.getByText('KEBAB FILET')).toBeTruthy()
  const zapisz = screen.getByRole('button', { name: 'Zapisz nazwę' }) as HTMLButtonElement
  expect(zapisz.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Nazwa na fakturze i WZ'), { target: { value: 'Kebab z kurczaka' } })
  expect(screen.getByText(/Zmień też nazwę towaru/)).toBeTruthy()
  fireEvent.click(zapisz)
  await waitFor(() => expect(api.zapisz).toHaveBeenCalledWith('u1', 'Kebab z kurczaka', 'KEBAB KURCZAK'))
  expect(await screen.findByRole('button', { name: 'Przywróć nazwę według mięsa' })).toBeTruthy()
})
