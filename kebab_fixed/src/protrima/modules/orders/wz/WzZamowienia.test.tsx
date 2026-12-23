// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'

const wz = vi.hoisted(() => ({ fromOrderPicks: vi.fn(), nextNumber: vi.fn(), createManual: vi.fn(), stockFg: vi.fn(), stockRaw: vi.fn(), list: vi.fn(), pdfUrl: (id: string) => `/api/wz/${id}/pdf` }))
const clients = vi.hoisted(() => ({ list: vi.fn() }))
const pdf = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const vatUe = vi.hoisted(() => ({ sprawdzKlienta: vi.fn(), sprawdzKurs: vi.fn(), historia: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), wzApi: wz, clientsApi: clients, downloadDocPdf: pdf, fxApi: { eurRate: vi.fn() }, vatUeApi: vatUe }))
const refresh = vi.fn(() => Promise.resolve())
vi.mock('../../../data/store', () => ({ useOrders: () => ({ refresh }) }))
import { WzZamowienia } from './WzZamowienia'

const PICKS = { order_id: 'o1', order_no: 'NYSA/Z/1/10/26', client_id: 'c1', ordered: 25,
  buyer: { name: 'BUBU KEBAB S.C.', address: 'KWIATOWA 12', nip: '7532482090' },
  picks: [{ stock_id: 'f1', qty: 20, batch_no: '291026 669', name: 'KEBAB UDO BEYAZ HALAL 20kg', product_type_name: 'KEBAB UDO', recipe_name: 'BEYAZ HALAL', kg_per_unit: 20, qty_available: 20 }] }
let cmds: Array<{ id: string; run?: () => void }> = []
const app = { toast: vi.fn() } as unknown as AppApi
const mount = () => { const onDone = vi.fn(); render(<AppCtx.Provider value={app}><WzZamowienia orderId="o1" active setCmds={c => { cmds = c }} onDone={onDone} /></AppCtx.Provider>); return onDone }
const run = (id: string) => cmds.find(c => c.id === id)!.run!()
afterEach(cleanup)
beforeEach(() => { Object.values(wz).forEach(f => typeof f === 'function' && 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockReset()); wz.fromOrderPicks.mockResolvedValue(PICKS); wz.nextNumber.mockResolvedValue({ number: 'WZ/7/10/26' }); wz.list.mockResolvedValue([]); wz.stockRaw.mockResolvedValue([{ id: 'rb1', stock_type: 'raw', internal_batch_no: '950', name: 'Łój wołowy otokowy', supplier_name: 'KOKO', kg_available: 100, expiry_date: '2026-11-30' }]); pdf.mockClear(); refresh.mockClear(); vatUe.sprawdzKlienta.mockReset(); vatUe.sprawdzKlienta.mockResolvedValue({ clientId: 'c1', vatNumber: '', kraj: 'PL', status: 'nie_dotyczy', requestId: '', checkedAt: '', komunikat: '', ostatniPewny: null }) })

describe('WZ z zamówienia', () => {
  it('pozycje z serwera; brak 5 szt. do pełnego zamówienia; ilość ponad stan blokuje zapis', async () => {
    mount()
    const q = await screen.findByLabelText(/Ilość do wydania, KEBAB UDO BEYAZ HALAL 20kg/) as HTMLInputElement
    expect(q.value).toBe('20')
    expect(screen.getByText(/brakuje/i).textContent).toContain('5 szt.')
    fireEvent.change(q, { target: { value: '21' } })
    run('issue')
    expect(await screen.findByText(/przekracza stan magazynowy/)).toBeTruthy()
    expect(wz.createManual).not.toHaveBeenCalled()
  })
  it('wystawienie: DTO z orderId i stock_id, ekran sukcesu z numerem i PDF', async () => {
    wz.createManual.mockResolvedValue({ id: 'w9', number: 'WZ/7/10/26', buyer_name: 'BUBU KEBAB S.C.', valued: false, status: 'wstepny', lines: [], total_value: 0 })
    const onDone = mount()
    const q = await screen.findByLabelText(/Ilość do wydania/) as HTMLInputElement
    fireEvent.change(q, { target: { value: '15' } })
    run('issue')
    await waitFor(() => expect(wz.createManual).toHaveBeenCalledTimes(1))
    const dto = wz.createManual.mock.calls[0][0]
    expect(dto).toMatchObject({ orderId: 'o1', valued: false, containersTotal: null, buyer: { name: 'BUBU KEBAB S.C.', nip: '7532482090' } })
    expect(dto.items).toEqual([expect.objectContaining({ stockType: 'fg', stockId: 'f1', qty: 15, batchNo: '291026 669', kgPerUnit: 20 })])
    expect(await screen.findByText('Wystawiono WZ/7/10/26')).toBeTruthy()
    expect(refresh).toHaveBeenCalled()
    const karta = within(document.querySelector('.ph-card') as HTMLElement)
    fireEvent.click(karta.getByRole('button', { name: /Otwórz PDF/ }))
    await waitFor(() => expect(pdf).toHaveBeenCalledWith('/api/wz/w9/pdf', 'WZ-7-10-26.pdf'))
    fireEvent.click(karta.getByRole('button', { name: 'Zamknij' }))
    expect(onDone).toHaveBeenCalled()
  })
  it('karta Ceny: jedna cena za kg dla wszystkich pozycji, wartość za kilogram jak na serwerze, ręczna poprawka wiersza', async () => {
    wz.fromOrderPicks.mockResolvedValue({ ...PICKS, picks: [...PICKS.picks, { stock_id: 'f2', qty: 10, batch_no: '291026 670', name: 'KEBAB UDO BEYAZ HALAL 10kg', product_type_name: 'KEBAB UDO', recipe_name: 'BEYAZ HALAL', kg_per_unit: 10, qty_available: 10 }] })
    wz.createManual.mockResolvedValue({ id: 'w9', number: 'WZ/7/10/26', buyer_name: 'BUBU KEBAB S.C.', valued: true, status: 'wstepny', lines: [], total_value: 6250 })
    mount()
    await screen.findByLabelText(/Ilość do wydania, KEBAB UDO BEYAZ HALAL 20kg/)
    fireEvent.click(screen.getByLabelText('Dokument wartościowy'))
    const wsz = screen.getByLabelText('Cena za kg dla wszystkich pozycji') as HTMLInputElement
    fireEvent.change(wsz, { target: { value: '12,50' } })
    expect((screen.getByLabelText('Cena za kg, KEBAB UDO BEYAZ HALAL 20kg') as HTMLInputElement).value).toBe('12,50')
    expect((screen.getByLabelText('Cena za kg, KEBAB UDO BEYAZ HALAL 10kg') as HTMLInputElement).value).toBe('12,50')
    // 20 szt × 20 kg × 12,50 = 5000 zł; 10 × 10 × 12,50 = 1250 zł (nie 20 × 12,50).
    expect(screen.getAllByText(/^5\s?000,00\s?zł$/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/^6\s?250,00\s?zł$/).length).toBeGreaterThan(0)
    expect(screen.getByText('wszystkie pozycje mają cenę')).toBeTruthy()
    // Jeden wiersz poprawiony ręcznie → pole „wszystkie” pokazuje różne ceny.
    fireEvent.change(screen.getByLabelText('Cena za kg, KEBAB UDO BEYAZ HALAL 10kg'), { target: { value: '13' } })
    expect(wsz.value).toBe('')
    expect(wsz.placeholder).toBe('różne ceny')
    run('issue')
    await waitFor(() => expect(wz.createManual).toHaveBeenCalledTimes(1))
    expect(wz.createManual.mock.calls[0][0].items.map((i: { price: number }) => i.price)).toEqual([12.5, 13])
  })
  it('odmowa serwera — jego słowami, formularz zostaje', async () => {
    wz.createManual.mockRejectedValue(new Error('Partia 291026 669: na stanie 18 szt.'))
    mount()
    await screen.findByLabelText(/Ilość do wydania/)
    run('issue')
    expect(await screen.findByText(/na stanie 18 szt/)).toBeTruthy()
    expect(screen.getByLabelText(/Ilość do wydania/)).toBeTruthy()
  })
})

describe('WZ z magazynu (zaznaczone w Wyrobie gotowym)', () => {
  const FG = [
    { id: 'g1', batch_no: '291026 659', qty_available: 12, kg_per_unit: 20, name: 'KEBAB YAPRAK 20kg', product_type_name: 'KEBAB YAPRAK', recipe_name: 'YAPRAK', client_name: 'DEM`S', client_order_no: 'DEM-S/Z/4/10/26' },
    { id: 'g2', batch_no: '291026 660', qty_available: 5, kg_per_unit: 20, name: 'KEBAB YAPRAK 20kg', product_type_name: 'KEBAB YAPRAK', recipe_name: 'YAPRAK', client_name: 'DEM`S', client_order_no: 'DEM-S/Z/4/10/26' },
  ]
  beforeEach(() => {
    clients.list.mockReset()
    clients.list.mockResolvedValue([{ id: 'c1', name: 'DEM`S GMBH', displayName: 'DEM`S', address: 'Hauptstr. 1', city: 'Wien', nip: 'ATU12345678' }, { id: 'c2', name: 'BUBU KEBAB S.C.', city: 'Nysa', nip: '7532482090' }])
    wz.stockFg.mockImplementation((id = '') => Promise.resolve(id === 'c1' ? FG.map(g => ({ ...g, name: 'DÖNER YAPRAK 20kg' })) : FG))
  })
  const mountMag = () => { const onDone = vi.fn(); render(<AppCtx.Provider value={app}><WzZamowienia wybor={[{ id: 'g2', qty: 5 }, { id: 'g1', qty: 12 }]} active setCmds={c => { cmds = c }} onDone={onDone} /></AppCtx.Provider>); return onDone }

  it('odbiorca podpowiedziany z zaznaczenia, nazwy wg jego kartoteki, zapis BEZ zamówienia', async () => {
    wz.createManual.mockResolvedValue({ id: 'w9', number: 'WZ/66/10/26', buyer_name: 'DEM`S GMBH', valued: false, status: 'wstepny', lines: [], total_value: 0 })
    mountMag()
    expect(await screen.findByText('WZ z magazynu')).toBeTruthy()
    await waitFor(() => expect((screen.getByLabelText('Odbiorca z kartoteki') as HTMLSelectElement).value).toBe('c1'))
    expect((screen.getByLabelText('Nazwa odbiorcy') as HTMLInputElement).value).toBe('DEM`S GMBH')
    await screen.findAllByText('DÖNER YAPRAK 20kg')
    run('issue')
    await waitFor(() => expect(wz.createManual).toHaveBeenCalledTimes(1))
    const dto = wz.createManual.mock.calls[0][0]
    expect(dto.orderId).toBeUndefined()
    expect(dto.buyer).toEqual({ name: 'DEM`S GMBH', address: 'Hauptstr. 1 Wien', nip: 'ATU12345678' })
    expect(dto.items.map((i: { stockId: string; qty: number; name: string }) => [i.stockId, i.qty, i.name])).toEqual([['g2', 5, 'DÖNER YAPRAK 20kg'], ['g1', 12, 'DÖNER YAPRAK 20kg']])
  })

  it('inny odbiorca niż stempel → pytanie o cudzą rezerwację przed wystawieniem', async () => {
    mountMag()
    await waitFor(() => expect((screen.getByLabelText('Odbiorca z kartoteki') as HTMLSelectElement).value).toBe('c1'))
    fireEvent.change(screen.getByLabelText('Odbiorca z kartoteki'), { target: { value: 'c2' } })
    expect((screen.getByLabelText('Nazwa odbiorcy') as HTMLInputElement).value).toBe('BUBU KEBAB S.C.')
    run('issue')
    expect(await screen.findByText('Wydajesz towar zarezerwowany pod inne zamówienia')).toBeTruthy()
    expect(wz.createManual).not.toHaveBeenCalled()
  })
})

describe('WZ — pozycje dodatkowe w edytorze', () => {
  it('jogurt z ręki i łój z magazynu surowca idą razem z wyrobem do wystawienia', async () => {
    wz.createManual.mockResolvedValue({ id: 'w9', number: 'WZ/7/10/26', buyer_name: 'BUBU KEBAB S.C.', valued: true, status: 'wstepny', lines: [], total_value: 1 })
    mount()
    await screen.findByLabelText(/Ilość do wydania, KEBAB UDO BEYAZ HALAL 20kg/)
    fireEvent.click(screen.getByLabelText('Dokument wartościowy'))
    fireEvent.change(screen.getByLabelText('Cena za kg dla wszystkich pozycji'), { target: { value: '12,50' } })

    fireEvent.click(screen.getByRole('button', { name: /Pozycja z ręki/ }))
    const okno = within(await screen.findByRole('dialog'))
    fireEvent.change(okno.getByLabelText('Nazwa pozycji'), { target: { value: 'Jogurt naturalny' } })
    fireEvent.change(okno.getByLabelText('Ilość'), { target: { value: '10' } })
    fireEvent.change(okno.getByLabelText('Cena za szt'), { target: { value: '4,50' } })
    fireEvent.click(okno.getByRole('button', { name: 'Dodaj pozycję' }))

    fireEvent.click(okno.getByRole('tab', { name: 'Z magazynu surowca' }))
    fireEvent.click(within(await okno.findByRole('table', { name: 'Partie surowca' })).getByText('950'))
    fireEvent.change(okno.getByLabelText('Ilość w kg'), { target: { value: '15' } })
    fireEvent.change(okno.getByLabelText('Cena za kg'), { target: { value: '2' } })
    fireEvent.click(okno.getByRole('button', { name: 'Dodaj pozycję' }))
    fireEvent.click(okno.getByRole('button', { name: 'Gotowe' }))

    const tab = screen.getByLabelText('Pozycje dodatkowe')
    expect(within(tab).getByText('Jogurt naturalny')).toBeTruthy()
    // „Razem” pod wyrobem = tylko wyrób (20 szt. × 20 kg × 12,50 = 5 000), pozycje dodatkowe mają swoją tabelę.
    const razem = screen.getByLabelText('Pozycje wyrobu').querySelector('tfoot') as HTMLElement
    expect(razem.textContent).toMatch(/5\s?000,00/)
    expect(within(tab).getByText(/45,00/)).toBeTruthy()
    expect(within(tab).getByText('Łój wołowy otokowy')).toBeTruthy()
    run('issue')
    await waitFor(() => expect(wz.createManual).toHaveBeenCalledTimes(1))
    const items = wz.createManual.mock.calls[0][0].items
    expect(items).toEqual([
      expect.objectContaining({ stockType: 'fg', stockId: 'f1' }),
      expect.objectContaining({ stockType: 'reczna', name: 'Jogurt naturalny', qty: 10, price: 4.5, unit: 'szt' }),
      expect.objectContaining({ stockType: 'raw', stockId: 'rb1', qty: 15, price: 2, unit: 'kg', batchNo: '950' }),
    ])
  })
  it('dokument w EUR: pole ceny pozycji dodatkowej pokazuje €', async () => {
    mount()
    await screen.findByLabelText(/Ilość do wydania/)
    fireEvent.click(screen.getByLabelText('Dokument wartościowy'))
    fireEvent.click(screen.getByRole('button', { name: 'EUR' }))
    fireEvent.click(screen.getByRole('button', { name: /Pozycja z ręki/ }))
    const okno = within(await screen.findByRole('dialog'))
    expect((okno.getByLabelText('Cena za szt').parentElement as HTMLElement).textContent).toContain('€')
  })
})

describe('WZ z zamówienia — VAT UE (27.11.2026)', () => {
  const AT = { ...PICKS, client_id: 'at1', buyer: { name: 'Emin Handels GmbH', address: 'Hauptplatz 7', nip: 'ATU12345675' } }
  const wynik = (status: string, extra = {}) => ({ clientId: 'at1', vatNumber: 'ATU12345675', kraj: 'AT', status, requestId: '', checkedAt: '2026-11-27T10:00:00+00:00', komunikat: '', ostatniPewny: null, ...extra })
  const stawka = () => (screen.getByLabelText('VAT, KEBAB UDO BEYAZ HALAL 20kg') as HTMLSelectElement).value

  it('sprawdza klienta przy otwarciu z kontekstem wz i zamówieniem', async () => {
    wz.fromOrderPicks.mockResolvedValue(AT)
    vatUe.sprawdzKlienta.mockResolvedValue(wynik('aktywny', { requestId: 'WAPI1' }))
    mount()
    await waitFor(() => expect(vatUe.sprawdzKlienta).toHaveBeenCalledWith('at1', { orderId: 'o1', context: 'wz' }))
    expect(await screen.findByRole('button', { name: 'VAT UE aktywny' })).toBeTruthy()
    expect(screen.queryByText(/WAPI1/)).toBeNull()   // 28.11: numer dopiero po kliknięciu
  })
  it('nieaktywny: ostrzeżenie i 5 % w wierszach', async () => {
    wz.fromOrderPicks.mockResolvedValue(AT)
    vatUe.sprawdzKlienta.mockResolvedValue(wynik('nieaktywny'))
    mount()
    expect(await screen.findByText('VAT UE NIEAKTYWNY — wystaw fakturę z VAT 5 %')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Dokument wartościowy'))
    expect(stawka()).toBe('5')
  })
  it('zmiana statusu nie rusza ręcznie zmienionej stawki', async () => {
    wz.fromOrderPicks.mockResolvedValue(AT)
    let rozwiaz: (v: unknown) => void = () => undefined
    vatUe.sprawdzKlienta.mockReturnValue(new Promise(r => { rozwiaz = r }))
    mount()
    await screen.findByLabelText(/Ilość do wydania/)
    fireEvent.click(screen.getByLabelText('Dokument wartościowy'))
    fireEvent.change(screen.getByLabelText('VAT, KEBAB UDO BEYAZ HALAL 20kg'), { target: { value: '8' } })
    rozwiaz(wynik('nieaktywny'))
    await screen.findByText('VAT UE NIEAKTYWNY — wystaw fakturę z VAT 5 %')
    expect(stawka()).toBe('8')
  })
  it('„Wczytaj ponownie” zostawia stawkę 5 % przy nieaktywnym VAT UE', async () => {
    wz.fromOrderPicks.mockResolvedValue(AT)
    vatUe.sprawdzKlienta.mockResolvedValue(wynik('nieaktywny'))
    mount()
    await screen.findByText('VAT UE NIEAKTYWNY — wystaw fakturę z VAT 5 %')
    run('reload')
    await waitFor(() => expect(wz.fromOrderPicks).toHaveBeenCalledTimes(2))
    fireEvent.click(await screen.findByLabelText('Dokument wartościowy'))
    await waitFor(() => expect(stawka()).toBe('5'))
  })
  it('formularz działa gdy sprawdzenie rzuca', async () => {
    wz.fromOrderPicks.mockResolvedValue(AT)
    vatUe.sprawdzKlienta.mockRejectedValue(new Error('Brak połączenia'))
    mount()
    expect(await screen.findByText(/VIES nie odpowiada — nie sprawdzono/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Dokument wartościowy'))
    expect(stawka()).toBe('0')
    expect((screen.getByLabelText(/Ilość do wydania/) as HTMLInputElement).disabled).toBe(false)
  })
})

describe('WZ ze Stanu surowca', () => {
  const RAW = [
    { id: 'r1', stock_type: 'raw', internal_batch_no: '901', name: 'Ćwiartka z kurczaka', kg_available: 300, containers: 20 },
    { id: 'm1', stock_type: 'meat', internal_batch_no: '885', name: 'Mięso z/s', kg_available: 500, kg_reserved: 120, containers: null },
    { id: 'm2', stock_type: 'meat', internal_batch_no: '886', name: 'Mięso z/s', kg_available: 700, containers: null },
  ]
  const otworz = async () => {
    wz.stockRaw.mockResolvedValue(RAW)
    clients.list.mockResolvedValue([{ id: 'c7', name: 'ODBIORCA TESTOWY', address: 'POLNA 1', city: 'TESTOWO', nip: '1111111111', active: true }])
    render(<AppCtx.Provider value={app}><WzZamowienia surowiec={['r1', 'm1']} active setCmds={c => { cmds = c }} onDone={vi.fn()} /></AppCtx.Provider>)
    return await screen.findByLabelText('Wydać kg, Ćwiartka z kurczaka, partia 901') as HTMLInputElement
  }
  it('tylko zaznaczone partie, cały wolny stan bez rezerwacji; pojemniki schodzą z kg; zapis samych pozycji surowca', async () => {
    wz.createManual.mockResolvedValue({ id: 'w9', number: 'WZ/8/12/26', buyer_name: 'ODBIORCA TESTOWY', valued: false, status: 'wstepny', lines: [], total_value: 0 })
    const q = await otworz()
    expect(q.value).toBe('300')
    expect((screen.getByLabelText('Wydać kg, Mięso z/s, partia 885') as HTMLInputElement).value).toBe('380')
    expect(screen.queryByText('886')).toBeNull()
    fireEvent.change(q, { target: { value: '150' } })
    expect((screen.getByLabelText('Pojemniki, Ćwiartka z kurczaka, partia 901') as HTMLInputElement).value).toBe('10')
    fireEvent.change(screen.getByLabelText('Odbiorca z kartoteki'), { target: { value: 'c7' } })
    run('issue')
    await waitFor(() => expect(wz.createManual).toHaveBeenCalledTimes(1))
    const dto = wz.createManual.mock.calls[0][0]
    expect(dto.orderId).toBeUndefined()
    expect(dto.items).toEqual([
      expect.objectContaining({ stockType: 'raw', stockId: 'r1', qty: 150, unit: 'kg', batchNo: '901', containers: 10 }),
      expect.objectContaining({ stockType: 'meat', stockId: 'm1', qty: 380 }),
    ])
    expect(dto.items[1].containers).toBeUndefined()
  })
  it('więcej niż wolne → nie zapisuje', async () => {
    const q = await otworz()
    fireEvent.change(screen.getByLabelText('Odbiorca z kartoteki'), { target: { value: 'c7' } })
    fireEvent.change(q, { target: { value: '301' } })
    run('issue')
    expect(await screen.findByText(/partia 901 ma wolne 300 kg/)).toBeTruthy()
    expect(wz.createManual).not.toHaveBeenCalled()
  })
})
