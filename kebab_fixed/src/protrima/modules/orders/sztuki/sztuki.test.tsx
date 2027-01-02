// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WyjazdSztuk } from '@/lib/api'
import { AppCtx, type Cmd } from '../../../shell/context'

const api = vi.hoisted(() => ({ wyjazdy: { zapisz: vi.fn(), wyslij: vi.fn(), ostatni: vi.fn(), stan: vi.fn(), jeden: vi.fn(), partia: vi.fn(), auta: vi.fn(), powiadom: vi.fn(), oknoPoprawki: vi.fn(), popraw: vi.fn(), lista: vi.fn(), firmy: vi.fn() }, stanAuta: vi.fn(), toast: vi.fn(), orders: [] as unknown[] }))
vi.mock('@/lib/api', async o => ({ ...(await o() as object),
  wyjazdySztukApi: api.wyjazdy, vehicleLoadingApi: { state: api.stanAuta },
  clientsApi: { list: async () => [{ id: 'c1', name: 'ALFA', displayName: 'ALFA DONER', groupId: 'g1' }] },
  productTypesApi: { list: async () => [{ id: 'pt', name: 'KEBAB UDO' }] }, recipesApi: { list: async () => [{ id: 'r', name: 'WROCŁAW', productTypeId: 'pt' }] },
  vehiclesApi: { list: async () => [{ id: 'v1', name: 'TIR', plate: 'KR 1TEST', active: true, sortOrder: 1 }] }, towaryApi: { list: async () => [] } }))
vi.mock('../../../data/store', () => ({ useOrders: () => ({ orders: api.orders }) }))
vi.mock('../../../data/model', async o => ({ ...(await o() as object), computeMetrics: () => ({ orderedKg: 100 }) }))
import { braki, doApi, nowyWyjazd, stanWyjazdu, zWyjazdu } from './model'
import { PoprawZamowienie } from './PoprawZamowienie'
import { orderCommands } from '../OrderDetail'
import { PowiadomMagazyn } from './PowiadomMagazyn'
import { WyjazdEditor } from './WyjazdEditor'
import { WyjazdySztuk } from './WyjazdySztuk'

const app = (x: React.ReactNode) => render(<AppCtx.Provider value={{ toast: api.toast, appRef: { current: document.body }, scale: 1 } as never}>{x}</AppCtx.Provider>)
const W = (p: Partial<WyjazdSztuk> = {}): WyjazdSztuk => ({ id: 'w1', client_id: 'c1', klient: 'ALFA DONER', data: '2027-01-04', plate: 'KR 1TEST', uwagi: '', faktura: 'pozniej', status: 'szkic', cudze: false, zaladowal: '', order_id: null, order_no: null, loading_id: null,
  pozycje: [{ id: 'p1', product_type_id: 'pt', recipe_id: 'r', rodzaj: 'KEBAB UDO', receptura: 'WROCŁAW', kg_per_unit: 50, qty: 2, bez_partii: 0, gotowe: 0, wybrane: [] }],
  towary: [{ id: 't1', towar_id: 'jog', nazwa: 'JOGURT', jednostka: 'szt', ilosc: 3, jest: false, klienta: false }, { id: 't2', towar_id: 'bul', nazwa: 'BUŁKI', jednostka: 'szt', ilosc: 120, jest: false, klienta: true }],
  zmiany: [], dzwonek: 'w1:0', szt: 2, kg: 100, czeka_na_partie: false, dokumenty: null, ...p })

beforeEach(() => { Object.values(api.wyjazdy).forEach(f => f.mockReset()); api.wyjazdy.ostatni.mockResolvedValue(null); api.wyjazdy.stan.mockResolvedValue([{ na_stanie: 1, u_innych: 4 }]); api.wyjazdy.auta.mockResolvedValue([]); api.wyjazdy.firmy.mockResolvedValue([]) })
afterEach(cleanup)

describe('wyjazd sztuk w biurze', () => {
  it('model: tam i z powrotem bez zmian, braki i stany po ludzku', () => {
    expect(doApi(zWyjazdu(W()))).toEqual({ client_id: 'c1', data: '2027-01-04', plate: 'KR 1TEST', uwagi: '', faktura: 'pozniej', rozladunek: '', pozycje: [{ product_type_id: 'pt', recipe_id: 'r', kg_per_unit: 50, qty: 2 }], towary: [{ towar_id: 'jog', ilosc: '3' }, { towar_id: 'bul', ilosc: '120' }] })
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

describe('wyjazd po załadunku', () => {
  const po = W({ status: 'zaladowany', order_id: 'o1', loading_id: 'l1', dokumenty: { wm: 'WM/1/01/27', hdi: '1/01/27' }, faktury: [],
    pozycje: [{ ...W().pozycje[0], gotowe: 2, wybrane: [{ id: 'c1', goods_id: 'f1', pallet_id: null, unit_id: null, qty: 2, partia: '281226 802', karton: '' }] }] })
  const okno = { przeszkoda: '', pula: 'g1', towary: [{ id: 't2', towar_id: 'bul', nazwa: 'BUŁKI', jednostka: 'opak.', ilosc: 5, jest: true, klienta: true }],
    pozycje: [{ id: 'p1', rodzaj: 'KEBAB UDO', receptura: 'WROCŁAW', kg_per_unit: 50, qty: 2, partie: [
      { goods_id: 'f1', pallet_id: null, partia: '281226 802', karton: '', obcy: '', szt: 2, max: 46 }, { goods_id: 'f2', pallet_id: null, partia: '311226 809', karton: '', obcy: '', szt: 0, max: 8 }] }] }
  const goto = vi.fn()
  const lista = (w: WyjazdSztuk) => { api.wyjazdy.jeden.mockResolvedValue(w)
    return render(<AppCtx.Provider value={{ toast: api.toast, gotoFaktury: goto, appRef: { current: document.body }, scale: 1 } as never}><WyjazdySztuk lista={[w]} blad={null} sel="w1" onSel={() => {}} odswiez={() => {}} /></AppCtx.Provider>) }

  it('biuro poprawia partię i bułki jednym zapisem', async () => {
    api.wyjazdy.oknoPoprawki.mockResolvedValue(okno); api.wyjazdy.popraw.mockResolvedValue(po)
    lista(po)
    fireEvent.click(await screen.findByRole('button', { name: 'Popraw wyjazd…' }))
    const a = await screen.findByLabelText('50 kg, partia 281226 802'), b = screen.getByLabelText('50 kg, partia 311226 809')
    const zapisz = screen.getByRole('button', { name: 'Zapisz poprawkę' }) as HTMLButtonElement
    expect(zapisz.disabled).toBe(true)                                     // nic się nie zmieniło
    fireEvent.change(a, { target: { value: '0' } }); expect(zapisz.disabled).toBe(true)      // auto nie mogło jechać puste
    fireEvent.change(b, { target: { value: '9' } }); expect(zapisz.disabled).toBe(true)      // tyle nie ma
    fireEvent.change(b, { target: { value: '2' } }); fireEvent.change(screen.getByLabelText('BUŁKI'), { target: { value: '6' } })
    fireEvent.click(zapisz)
    await waitFor(() => expect(api.wyjazdy.popraw).toHaveBeenCalledWith('w1', { pozycje: [{ id: 'p1', partie: [{ goods_id: 'f2', pallet_id: null, qty: 2 }] }], towary: [{ towar_id: 'bul', ilosc: '6' }] }))
    await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ detail: 'Wydrukuj jeszcze raz: WM/1/01/27, HDI 1/01/27' })))
  })
  it('dodaje kebab, którego w wyjeździe nie było', async () => {
    const dodac = { product_type_id: 'pt', recipe_id: 'r', rodzaj: 'KEBAB UDO', receptura: 'WROCŁAW', kg_per_unit: 80, partie: [{ goods_id: 'f8', pallet_id: null, partia: '311226 809', karton: '', obcy: '', szt: 0, max: 3 }] }
    api.wyjazdy.oknoPoprawki.mockResolvedValue({ ...okno, mozna_dodac: [dodac] }); api.wyjazdy.popraw.mockResolvedValue(po)
    lista(po)
    fireEvent.click(await screen.findByRole('button', { name: 'Popraw wyjazd…' }))
    fireEvent.change(await screen.findByLabelText('Dodaj kebab'), { target: { value: '0' } })
    const zapisz = screen.getByRole('button', { name: 'Zapisz poprawkę' }) as HTMLButtonElement
    expect(zapisz.disabled).toBe(true)                                     // dodany, ale jeszcze bez sztuk
    fireEvent.change(screen.getByLabelText('80 kg, partia 311226 809'), { target: { value: '1' } })
    fireEvent.click(zapisz)
    await waitFor(() => expect(api.wyjazdy.popraw).toHaveBeenCalledWith('w1', expect.objectContaining({ pozycje: [
      { id: 'p1', partie: [{ goods_id: 'f1', pallet_id: null, qty: 2 }] },
      { id: '', nowy: { product_type_id: 'pt', recipe_id: 'r', kg_per_unit: 80 }, partie: [{ goods_id: 'f8', pallet_id: null, qty: 1 }] }] })))
  })
  it('sama zmiana firmy wystarczy do zapisu', async () => {
    api.wyjazdy.oknoPoprawki.mockResolvedValue({ ...okno, client_id: 'c1', firmy: [{ id: 'c1', nazwa: 'ALFA', miasto: 'Miasto', nip: '1' }, { id: 'c2', nazwa: 'ALFA SPÓŁKA', miasto: 'Osada', nip: '2' }] }); api.wyjazdy.popraw.mockResolvedValue(po)
    lista(po)
    fireEvent.click(await screen.findByRole('button', { name: 'Popraw wyjazd…' }))
    fireEvent.change(await screen.findByLabelText('Firma na WM i HDI'), { target: { value: 'c2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz poprawkę' }))
    await waitFor(() => expect(api.wyjazdy.popraw).toHaveBeenCalledWith('w1', expect.objectContaining({ client_id: 'c2', pozycje: [{ id: 'p1', partie: [{ goods_id: 'f1', pallet_id: null, qty: 2 }] }] })))
  })
  it('rozładunek: z kartoteki, z innej firmy klienta albo wpisany', async () => {
    api.wyjazdy.oknoPoprawki.mockResolvedValue({ ...okno, client_id: 'c2', rozladunek: '', firmy: [{ id: 'c1', nazwa: 'ALFA', miasto: '', nip: '', rozladunek: 'LOKAL Nowa 3' }, { id: 'c2', nazwa: 'ALFA SPÓŁKA', miasto: '', nip: '', rozladunek: 'ALFA SPÓŁKA, Osada' }] }); api.wyjazdy.popraw.mockResolvedValue(po)
    lista(po)
    fireEvent.click(await screen.findByRole('button', { name: 'Popraw wyjazd…' }))
    const s = await screen.findByLabelText('Miejsce rozładunku na HDI') as HTMLSelectElement
    expect([...s.options].map(o => o.text)).toEqual(['ALFA SPÓŁKA, Osada', 'LOKAL Nowa 3', 'Inny adres…'])
    fireEvent.change(s, { target: { value: s.options[2].value } })
    fireEvent.change(screen.getByLabelText('Inny adres rozładunku'), { target: { value: 'Hala 7' } })
    expect((screen.getByRole('button', { name: 'Zapisz poprawkę' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.change(s, { target: { value: 'LOKAL Nowa 3' } })
    expect(screen.queryByLabelText('Inny adres rozładunku')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz poprawkę' }))
    await waitFor(() => expect(api.wyjazdy.popraw).toHaveBeenCalledWith('w1', expect.objectContaining({ rozladunek: 'LOKAL Nowa 3' })))
  })
  it('z zamówienia: okno poprawki otwiera się po samym zamówieniu, a brak wyjazdu mówi, co jest nie tak', async () => {
    api.wyjazdy.lista.mockResolvedValue([W({ id: 'inny', order_id: 'o9' }), po]); api.wyjazdy.oknoPoprawki.mockResolvedValue(okno)
    app(<PoprawZamowienie orderId="o1" onClose={() => {}} onZapis={() => {}} />)
    expect(await screen.findByLabelText('50 kg, partia 281226 802')).toBeTruthy()
    expect(api.wyjazdy.oknoPoprawki).toHaveBeenCalledWith('w1')
    cleanup(); app(<PoprawZamowienie orderId="brak" onClose={() => {}} onZapis={() => {}} />)
    expect(await screen.findByText(/Nie znaleziono wyjazdu/)).toBeTruthy()
  })
  it('zrealizowany wyjazd sztuk ma „Popraw wyjazd” zamiast „Cofnij realizację”', () => {
    const popraw = vi.fn(), z = (sztuki: boolean) => orderCommands({ id: 'o1', no: 'A/Z/1', status: 'done', docs: [], pallets: [], lines: [], sztuki } as never, { poprawWyjazd: popraw } as never, () => {}, () => {})
    expect(z(true).some(c => c.id === 'undo')).toBe(false); expect(z(false).some(c => c.id === 'popraw')).toBe(false)
    const c = z(true).find(x => x.id === 'popraw')!
    expect(c.label).toBe('Popraw wyjazd…'); c.run!(); expect(popraw).toHaveBeenCalledWith('o1')
  })
  it('wystaw fakturę prowadzi do działu Faktury; po fakturze nie ma już ani jej, ani poprawki', async () => {
    lista(po)
    fireEvent.click(await screen.findByRole('button', { name: 'Wystaw fakturę…' }))
    expect(goto).toHaveBeenCalledWith('w1')
    cleanup(); lista({ ...po, faktury: ['FS 1/01/2027'] })
    expect((await screen.findAllByText('FS 1/01/2027')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Wystaw fakturę…' })).toBeNull(); expect(screen.queryByRole('button', { name: 'Popraw wyjazd…' })).toBeNull()
  })
})
