// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WyjazdSztuk } from '@/lib/api'
import { AppCtx, type Cmd } from '../../../shell/context'

const api = vi.hoisted(() => ({ wyjazdy: { zapisz: vi.fn(), wyslij: vi.fn(), ostatni: vi.fn(), stan: vi.fn(), jeden: vi.fn(), partia: vi.fn(), auta: vi.fn(), powiadom: vi.fn() }, stanAuta: vi.fn(), toast: vi.fn(), orders: [] as unknown[] }))
vi.mock('@/lib/api', async o => ({ ...(await o() as object),
  wyjazdySztukApi: api.wyjazdy, vehicleLoadingApi: { state: api.stanAuta },
  clientsApi: { list: async () => [{ id: 'c1', name: 'ALFA', displayName: 'ALFA DONER', groupId: 'g1' }] },
  productTypesApi: { list: async () => [{ id: 'pt', name: 'KEBAB UDO' }] }, recipesApi: { list: async () => [{ id: 'r', name: 'WROCŁAW', productTypeId: 'pt' }] },
  vehiclesApi: { list: async () => [{ id: 'v1', name: 'TIR', plate: 'KR 1TEST', active: true, sortOrder: 1 }] }, towaryApi: { list: async () => [] } }))
vi.mock('../../../data/store', () => ({ useOrders: () => ({ orders: api.orders }) }))
vi.mock('../../../data/model', async o => ({ ...(await o() as object), computeMetrics: () => ({ orderedKg: 100 }) }))
import { braki, doApi, nowyWyjazd, stanWyjazdu, zWyjazdu } from './model'
import { PowiadomMagazyn } from './PowiadomMagazyn'
import { WyjazdEditor } from './WyjazdEditor'

const app = (x: React.ReactNode) => render(<AppCtx.Provider value={{ toast: api.toast, appRef: { current: document.body }, scale: 1 } as never}>{x}</AppCtx.Provider>)
const W = (p: Partial<WyjazdSztuk> = {}): WyjazdSztuk => ({ id: 'w1', client_id: 'c1', klient: 'ALFA DONER', data: '2027-01-04', plate: 'KR 1TEST', uwagi: '', faktura: 'pozniej', status: 'szkic', cudze: false, zaladowal: '', order_id: null, order_no: null, loading_id: null,
  pozycje: [{ id: 'p1', product_type_id: 'pt', recipe_id: 'r', rodzaj: 'KEBAB UDO', receptura: 'WROCŁAW', kg_per_unit: 50, qty: 2, bez_partii: 0, gotowe: 0, wybrane: [] }],
  towary: [{ id: 't1', towar_id: 'jog', nazwa: 'JOGURT', jednostka: 'szt', ilosc: 3, jest: false, klienta: false }, { id: 't2', towar_id: 'bul', nazwa: 'BUŁKI', jednostka: 'szt', ilosc: 120, jest: false, klienta: true }],
  zmiany: [], dzwonek: 'w1:0', szt: 2, kg: 100, czeka_na_partie: false, dokumenty: null, ...p })

beforeEach(() => { Object.values(api.wyjazdy).forEach(f => f.mockReset()); api.wyjazdy.ostatni.mockResolvedValue(null); api.wyjazdy.stan.mockResolvedValue([{ na_stanie: 1, u_innych: 4 }]); api.wyjazdy.auta.mockResolvedValue([]) })
afterEach(cleanup)

describe('wyjazd sztuk w biurze', () => {
  it('model: tam i z powrotem bez zmian, braki i stany po ludzku', () => {
    expect(doApi(zWyjazdu(W()))).toEqual({ client_id: 'c1', data: '2027-01-04', plate: 'KR 1TEST', uwagi: '', faktura: 'pozniej', pozycje: [{ product_type_id: 'pt', recipe_id: 'r', kg_per_unit: 50, qty: 2 }], towary: [{ towar_id: 'jog', ilosc: '3' }, { towar_id: 'bul', ilosc: '120' }] })
    expect(braki(nowyWyjazd('2027-01-04'))).toEqual(['wybierz klienta', 'dodaj kebab'])
    expect(stanWyjazdu(W({ status: 'zaladowany', czeka_na_partie: true })).opis).toBe('Podaj partię')
  })

  it('zmiana wysłanego wyjazdu idzie jednym zapisem i mówi, że magazyn dostał zmianę', async () => {
    const stary = W({ status: 'wyslany' })
    api.wyjazdy.jeden.mockResolvedValue(stary)
    api.wyjazdy.zapisz.mockResolvedValue({ ...stary, szt: 4, dzwonek: 'w1:5' })
    let cmds: Cmd[] = []; const onDone = vi.fn()
    app(<WyjazdEditor tabId="t" wyjazdId="w1" active setCmds={c => { cmds = c }} onDone={onDone} />)
    const szt = await screen.findByDisplayValue('2')
    expect(await screen.findByText('brakuje 1 szt.')).toBeTruthy()
    fireEvent.change(szt, { target: { value: '4' } })
    await waitFor(() => expect(cmds[0]).toMatchObject({ label: 'Zapisz zmiany', disabled: false }))
    cmds[0].run!()
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('w1'))
    expect(api.wyjazdy.zapisz.mock.calls[0][0].pozycje[0].qty).toBe(4)
    expect(api.wyjazdy.wyslij).not.toHaveBeenCalled()
    expect(api.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Magazyn dostał zmianę' }))
  })

  it('powiadom magazyn: kolejność klikania to kolejność załadunku, a to, co już jest na aucie, zostaje', async () => {
    const o = (id: string, name: string) => ({ id, no: `ZAM ${id}`, client: { name }, status: 'confirmed', delivery: null })
    api.orders = [o('1', 'ALFA'), o('2', 'BETA'), o('3', 'GAMMA')]
    api.stanAuta.mockResolvedValue({ orders: [{ id: '3' }] })
    api.wyjazdy.powiadom.mockResolvedValue({ auto: 'TIR', zamowienia: [] })
    const onClose = vi.fn()
    app(<PowiadomMagazyn zaznaczone={[]} onClose={onClose} />)
    await screen.findByRole('option', { name: 'TIR KR 1TEST' })
    fireEvent.change(screen.getByLabelText('Auto'), { target: { value: 'v1' } })
    await screen.findByLabelText('Zdejmij GAMMA')
    fireEvent.click(screen.getByRole('button', { name: /^BETA/ })); fireEvent.click(screen.getByRole('button', { name: /^ALFA/ }))
    fireEvent.click(screen.getByLabelText('ALFA wcześniej'))
    fireEvent.click(screen.getByRole('button', { name: 'Powiadom magazyn' }))
    await waitFor(() => expect(api.wyjazdy.powiadom).toHaveBeenCalledWith('v1', ['3', '1', '2'], ''))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})
