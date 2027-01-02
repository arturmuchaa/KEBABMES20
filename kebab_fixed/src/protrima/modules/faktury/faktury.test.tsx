// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DostawaDoFaktury, KlientDoFaktury } from '@/lib/api'
import { AppCtx } from '../../shell/context'

const api = vi.hoisted(() => ({ dostawy: vi.fn(), wystawione: vi.fn(), stan: vi.fn(), dostawyPropozycja: vi.fn(), zlecDostawy: vi.fn(), ponow: vi.fn(), anuluj: vi.fn(), odlacz: vi.fn() }))
const pdf = vi.hoisted(() => ({ blob: vi.fn(), strony: vi.fn() }))
const app = vi.hoisted(() => ({ toast: vi.fn(), gotoOrders: vi.fn(), openKurs: vi.fn() }))
vi.mock('@/lib/api', async o => ({ ...(await o() as object), fakturySubiektApi: { ...api, pdfUrl: (id: string) => `/fv/${id}` }, fetchBlob: pdf.blob, blobToBase64: async () => 'JVBERg==' }))
vi.mock('@/lib/druk/podglad', () => ({ stronyPodgladu: pdf.strony }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); return { live: fakeLive() } })
import { FakturyModule } from './FakturyModule'
import { ilosc, podzialZDostaw, rozneMiesiace, wiersze, zostaje } from './model'

const poz = (n: number, jm = '') => ({ product_type_id: jm ? 'towar' : 'pt', recipe_id: jm ? 'jog' : 'r', kg_per_unit: jm ? 0 : 50, nazwa: jm ? 'JOGURT' : 'UDO WROCŁAW', jm, wydane: n, zostalo: n })
const D = (i: number, p: Partial<DostawaDoFaktury> = {}): DostawaDoFaktury => ({ wyjazd_id: `w${i}`, order_id: `o${i}`, loading_id: `l${i}`, data: `2027-01-0${i}`, plate: 'KR 1TEST', wm: `WM/${i}/01/27`, wm_data: `2027-01-0${i}`, client_id: 'ca', klient: 'ALFA', od_razu: false, blokada: '', pozycje: [poz(5)], ...p })
const K = (dostawy: DostawaDoFaktury[]): KlientDoFaktury => ({ id: 'g', nazwa: 'ALFA GRUPA', firmy: [{ id: 'ca', nazwa: 'ALFA', nip: '1' }, { id: 'cp', nazwa: 'ALFA POŁUDNIE', nip: '2' }], dostawy })
const F = (p: object) => ({ id: 'f1', orderId: '', clientName: 'ALFA', currency: 'PLN', wdt: false, celKg: 500, kg: 500, netValue: 8500, status: 'wystawiona', invoiceNo: 'FS 7/01/2027', gross: 8925, hasPdf: true, pdfCzeka: false, error: '', brakTowarow: [], data: '2027-01-08', wm: ['WM/1/01/27'], zrodlo: 'zbiorcza', termin: null, ...p })
const cena = { v: 17 as number | null }

beforeEach(() => {
  Object.values(api).forEach(f => f.mockReset()); Object.values(app).forEach(f => f.mockReset()); cena.v = 17
  pdf.blob.mockReset().mockResolvedValue(new Blob(['%PDF'])); pdf.strony.mockReset().mockImplementation(async (_b: string, na: any) => { na(0, { src: 'data:,1', szer: 595, wys: 842 }, 2); na(1, { src: 'data:,2', szer: 595, wys: 842 }, 2); return 2 })
  api.dostawy.mockResolvedValue([K([D(1), D(2), D(3)])]); api.wystawione.mockResolvedValue([]); api.stan.mockResolvedValue({ wlaczone: true, skonfigurowany: true, polaczony: true, podmiot: '', ostatnio: null })
  api.dostawyPropozycja.mockImplementation(async (ids: string[], f: any[]) => f.map(x => { const kg = x.ilosci.reduce((s: number, i: any) => s + i.ilosc * i.kg_per_unit, 0)
    return { clientId: x.client_id, clientName: '', currency: 'PLN', wdt: false, powod: '', terminDni: 7, kg, blad: '', wm: ids.map(o => `WM/${o.slice(1)}/01/27`), dataDostawy: `2027-01-0${ids[ids.length - 1].slice(1)}`, lines: [{ productTypeId: 'pt', recipeId: 'r', name: 'UDO WROCŁAW', invoiceName: 'Kebab z kurczaka', kg, price: cena.v }] } }))
  api.zlecDostawy.mockResolvedValue([{}])
})
afterEach(cleanup)
const ekran = (cmd?: { n: number; wyjazd?: string }) => render(<AppCtx.Provider value={{ ...app, appRef: { current: document.body }, scale: 1 } as never}><FakturyModule cmd={cmd} active setCtx={() => {}} setCmds={() => {}} /></AppCtx.Provider>)
const wystaw = (n = /Wystaw fakturę w Subiekcie/) => screen.findByRole('button', { name: n }) as Promise<HTMLButtonElement>

describe('Faktury: podział', () => {
  it('ta sama pozycja z kilku dostaw to jeden wiersz, start wg firmy z dostawy', () => {
    const d = [D(1), D(2, { client_id: 'cp' }), D(3, { pozycje: [poz(2), poz(1.5, 'kg')] })], w = wiersze(d), p = podzialZDostaw(d)
    expect(w.map(x => x.zostalo)).toEqual([12, 1.5])
    expect(p[w[0].klucz]).toEqual({ ca: '7', cp: '5' }); expect(zostaje(w[0], p, ['ca', 'cp'])).toBe(0); expect(zostaje(w[1], p, ['ca'])).toBe(0)
  })
  it('kebab tylko w całych sztukach; różne miesiące widać', () => {
    expect([ilosc('2,5', ''), ilosc('2,5', 'kg'), ilosc('', ''), ilosc('-1', '')]).toEqual([null, 2.5, 0, null])
    expect(rozneMiesiace([D(1), D(2)])).toBe(false); expect(rozneMiesiace([D(1), D(2, { wm_data: '2026-12-31' })])).toBe(true)
  })
})

describe('Faktury: do wyfakturowania', () => {
  it('trzy dostawy, dwie firmy: wysyła obie faktury i przechodzi do wystawionych', async () => {
    ekran()
    fireEvent.click(await screen.findByRole('button', { name: /^Podziel/ }))
    const pole = (f: string) => screen.getByLabelText(`UDO WROCŁAW 50 kg: ${f}`)
    fireEvent.change(pole('ALFA POŁUDNIE'), { target: { value: '5' } })
    expect(screen.getByText('za dużo o 5')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Reszta tutaj: UDO WROCŁAW 50 kg: ALFA'))
    expect((pole('ALFA') as HTMLInputElement).value).toBe('10'); expect(screen.getByText('podzielone')).toBeTruthy()
    const b = await wystaw(/Wystaw 2 faktury/); await waitFor(() => expect(b.disabled).toBe(false))
    fireEvent.click(b)
    await waitFor(() => expect(api.zlecDostawy).toHaveBeenCalled())
    const [ids, f] = api.zlecDostawy.mock.calls[0]
    expect(ids).toEqual(['o1', 'o2', 'o3'])
    expect(f.map((x: any) => [x.client_id, x.ilosci[0].ilosc, x.lines[0].price, x.lines[0].zapisz, x.termin_dni])).toEqual([['ca', 10, 17, false, 7], ['cp', 5, 17, false, 7]])
    expect(await screen.findByLabelText('Szukaj faktury')).toBeTruthy()
  })
  it('wszystko na drugą firmę z grupy jednym kliknięciem', async () => {
    ekran()
    fireEvent.click(await screen.findByRole('button', { name: /^ALFA POŁUDNIE/ }))
    const b = await wystaw(); await waitFor(() => expect(b.disabled).toBe(false)); fireEvent.click(b)
    await waitFor(() => expect(api.zlecDostawy).toHaveBeenCalled())
    expect(api.zlecDostawy.mock.calls[0][1].map((x: any) => [x.client_id, x.ilosci[0].ilosc])).toEqual([['cp', 15]])
  })
  it('wejście z wyjazdu zaznacza tylko jego dostawę', async () => {
    api.dostawy.mockResolvedValue([{ ...K([D(7)]), id: 'inny', nazwa: 'BETA' }, K([D(1), D(2), D(3)])])
    ekran({ n: 1, wyjazd: 'w2' })
    expect((await screen.findByLabelText('Dostawa 02.01, WM/2/01/27') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Dostawa 01.01, WM/1/01/27') as HTMLInputElement).checked).toBe(false)
  })
  it('odznaczona dostawa wypada z faktury i z uwag', async () => {
    ekran()
    expect(await screen.findByText('3.01.2027')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Dostawa 02.01, WM/2/01/27'))
    expect(await screen.findByText('WM/1/01/27, WM/3/01/27')).toBeTruthy()
    const b = await wystaw(); await waitFor(() => expect(b.disabled).toBe(false)); fireEvent.click(b)
    await waitFor(() => expect(api.zlecDostawy.mock.calls[0][0]).toEqual(['o1', 'o3']))
    expect(api.zlecDostawy.mock.calls[0][1][0].ilosci[0].ilosc).toBe(10)
  })
  it('bez ceny nie wystawi; wpisana cena idzie też do cennika', async () => {
    cena.v = null; ekran()
    const c = await screen.findByLabelText(/Cena za kg: UDO WROCŁAW/), b = await wystaw()
    expect(b.disabled).toBe(true)
    fireEvent.change(c, { target: { value: '16,5' } }); await waitFor(() => expect(b.disabled).toBe(false)); fireEvent.click(b)
    await waitFor(() => expect(api.zlecDostawy.mock.calls[0][1][0].lines[0]).toMatchObject({ price: 16.5, zapisz: true }))
  })
  it('bez Subiekta przycisk nieczynny i wiadomo dlaczego; dostawa bez partii prowadzi do wyjazdu', async () => {
    api.stan.mockResolvedValue({ wlaczone: true, skonfigurowany: true, polaczony: false, podmiot: '', ostatnio: null })
    api.dostawy.mockResolvedValue([K([D(1), D(2, { order_id: null, loading_id: null, wm: null, blokada: 'Podaj partię', pozycje: [] })])])
    ekran()
    expect((await wystaw()).disabled).toBe(true)
    expect(await screen.findByText(/Subiekt nie jest połączony/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Podaj partię…' }))
    expect(app.gotoOrders).toHaveBeenCalledWith({ view: 'sztuki', select: 'w2' })
  })
})

describe('Faktury: wystawione', () => {
  it('szuka po numerze WM; nieudaną można ponowić, usuniętą w Subiekcie odłączyć', async () => {
    api.wystawione.mockResolvedValue([F({}), F({ id: 'f2', status: 'blad', invoiceNo: '', clientName: 'BETA', hasPdf: false, gross: null, error: 'Brak klienta', wm: ['WM/9/01/27'] })])
    api.ponow.mockResolvedValue({}); api.odlacz.mockResolvedValue({})
    ekran()
    fireEvent.click(await screen.findByRole('tab', { name: /Wystawione/ }))
    fireEvent.click(await screen.findByText('FS 7/01/2027'))
    fireEvent.click(screen.getByRole('button', { name: 'Usunięta w Subiekcie…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Usunięta w Subiekcie, odłącz' }))
    await waitFor(() => expect(api.odlacz).toHaveBeenCalledWith('f1'))
    fireEvent.change(screen.getByLabelText('Szukaj faktury'), { target: { value: 'wm/9' } })
    const t = within(screen.getByRole('table', { name: 'Wystawione faktury' }))
    expect(t.queryByText('FS 7/01/2027')).toBeNull(); fireEvent.click(t.getByText('BETA'))
    fireEvent.click(screen.getByRole('button', { name: 'Wystaw ponownie' }))
    await waitFor(() => expect(api.ponow).toHaveBeenCalledWith('f2'))
  })
  it('wybrana faktura od razu pokazuje swój wydruk; bez PDF nic nie pobiera', async () => {
    api.wystawione.mockResolvedValue([F({}), F({ id: 'f2', invoiceNo: 'FS 8/01/2027', hasPdf: false })])
    ekran()
    fireEvent.click(await screen.findByRole('tab', { name: /Wystawione/ }))
    fireEvent.click(await screen.findByText('FS 8/01/2027'))
    expect(screen.queryByLabelText('Wydruk faktury FS 8/01/2027')).toBeNull()
    fireEvent.click(screen.getByText('FS 7/01/2027'))
    const w = within(await screen.findByLabelText('Wydruk faktury FS 7/01/2027'))
    expect(await w.findByAltText('Strona 2')).toBeTruthy(); expect(w.getAllByRole('img')).toHaveLength(2)
    expect(pdf.blob.mock.calls).toEqual([['/fv/f1']])
  })
  it('gdy wydruku nie da się pokazać, mówi dlaczego i pozwala spróbować jeszcze raz', async () => {
    api.wystawione.mockResolvedValue([F({})]); pdf.blob.mockRejectedValueOnce(new Error('Brak połączenia'))
    ekran()
    fireEvent.click(await screen.findByRole('tab', { name: /Wystawione/ }))
    fireEvent.click(await screen.findByText('FS 7/01/2027'))
    expect(await screen.findByText(/Brak połączenia/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }))
    expect(await screen.findByAltText('Strona 1')).toBeTruthy()
  })
})
