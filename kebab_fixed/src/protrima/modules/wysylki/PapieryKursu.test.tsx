// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

/** Papiery kursu: wystawienie zdejmuje towar ze stanu (WM) — test na danych w kształcie API. */
const api = vi.hoisted(() => ({ get: vi.fn(), wystaw: vi.fn(), wydrukowano: vi.fn(), doWydruku: vi.fn(), numerAuta: vi.fn() }))
const wzMock = vi.hoisted(() => ({ opisPozycji: vi.fn(() => new Promise(() => {})), list: vi.fn(() => Promise.resolve([])) }))
const pdf = vi.hoisted(() => vi.fn((_u: string, n: string) => Promise.resolve({ nazwa: n, sciezka: null as string | null })))
const otworzBlob = vi.hoisted(() => vi.fn((_b: Blob, _n: string) => Promise.resolve()))
const pobraneUrl = vi.hoisted(() => [] as string[])
const vatUe = vi.hoisted(() => ({ sprawdzKurs: vi.fn(), sprawdzKlienta: vi.fn(), historia: vi.fn() }))
const ustawKlienta = vi.hoisted(() => vi.fn(() => Promise.resolve({ ok: true })))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), rozliczeniaApi: { ...((await orig() as { rozliczeniaApi: object }).rozliczeniaApi), ustawKlienta }, vatUeApi: vatUe, wzApi: { ...((await orig() as { wzApi: object }).wzApi), ...wzMock }, zaladunkiApi: api, downloadDocPdf: pdf, zapiszDokumentPdf: pdf, openDocumentBlob: otworzBlob,
  fetchBlob: async (url: string) => { pobraneUrl.push(url); const { PDFDocument } = await import('pdf-lib'); const d = await PDFDocument.create(); d.addPage([200, 200]); const b = await d.save(); return { arrayBuffer: async () => b.slice().buffer } }, carriersApi: { list: () => Promise.resolve([{ id: 'c1', name: 'TRANS-POL', city: 'Kraków', defaultPlate: 'KR1234A' }]) } }))
const refresh = vi.fn(() => Promise.resolve())
vi.mock('../../data/store', () => ({ useOrders: () => ({ refresh }) }))
import { PapieryKursu } from './PapieryKursu'
import { papieryPozycji, papieryKursu, polaczPdfBajty, zamowieniaDoWystawienia, zCmr, wpiszKg, calosc, PUSTA_DECYZJA, kgSprzedazy, uklad, type Kurs, type PozycjaKursu } from './kurs'

const KURS_SALDO: Kurs = {
  id: 'k2', plate: 'KOL1', finished_at: '2026-10-30T07:08:40Z', printed_at: '2026-10-30T09:00:00Z',
  pozycje: [
    { order_id: 'o1', order_no: 'A/1', client_id: 'c1', rozliczenia_otwarte: true, client_name: 'ODBIORCA PIERWSZY', wz_status: 'wystawiony', kg_zaladowane: 100, zaladowano: [],
      wz: [{ id: 'w1', number: 'WM/1/10/26', doc_series: 'WM' }], hdi: [], cmr: [] },
    { order_id: 'o2', order_no: 'B/1', client_id: 'c2', rozliczenia_otwarte: true, client_name: 'ODBIORCA DRUGI', wz_status: 'wystawiony', kg_zaladowane: 100, zaladowano: [],
      wz: [{ id: 'w2', number: 'WZ/2/10/26', doc_series: 'WZ' }], hdi: [], cmr: [] },
    { order_id: 'o3', order_no: 'C/1', client_id: null, client_name: 'BEZ KLIENTA', wz_status: 'wystawiony', kg_zaladowane: 100, zaladowano: [],
      wz: [], hdi: [], cmr: [] },
    // Bez salda otwarcia saldo nie idzie do klienta (dostałby „Brak należności”, choć wisi z Excela).
    { order_id: 'o4', order_no: 'D/1', client_id: 'c4', rozliczenia_otwarte: false, client_name: 'NIEOTWARTY', wz_status: 'wystawiony', kg_zaladowane: 100, zaladowano: [],
      wz: [], hdi: [], cmr: [] },
  ],
}

const KURS: Kurs = {
  id: 'k1', plate: 'KOL47267', finished_at: '2026-10-30T07:08:40Z', printed_at: null,
  pozycje: [
    { order_id: 'o1', order_no: 'ISSA/Z/3/10/26', client_name: 'ISSA DISTRIB', wz_status: 'do_wystawienia', kg_zaladowane: 5200, zaladowano: [{ stock_id: 's1', batch_no: 'b1', szt: 34 }], wz: [], hdi: [], cmr: [] },
    { order_id: 'o2', order_no: 'POLAT/Z/4/10/26', client_name: 'POLAT', wz_status: 'wystawiony', kg_zaladowane: 900, zaladowano: [],
      wz: [{ id: 'w1', number: 'WM/27/10/26', doc_series: 'WM' }], hdi: [{ id: 'h1', number: '52/10/26', scope: 'calosc' }, { id: 'h2', number: '53/10/26', scope: 'fv' }], cmr: [{ id: 'c1', number: '68/10/26', scope: 'calosc' }] },
  ],
}
const app = { toast: vi.fn() } as unknown as AppApi
let cmds: Array<{ id: string; run?: () => void; disabled?: boolean }> = []
const run = (id: string) => cmds.find(c => c.id === id)!.run!()
afterEach(cleanup)
beforeEach(() => { Object.values(api).forEach(f => f.mockReset()); pdf.mockClear(); refresh.mockClear(); api.get.mockResolvedValue(KURS); api.wystaw.mockResolvedValue({}); Object.values(vatUe).forEach(f => f.mockReset()); vatUe.sprawdzKurs.mockResolvedValue([]) })

describe('Papiery kursu — wydruk faktury jeszcze raz', () => {
  it('po wystawieniu kompletu i wydruku widać „Pobierz PDF ponownie”', async () => {
    const { fakturySubiektApi } = await import('@/lib/api')
    vi.spyOn(fakturySubiektApi, 'stan').mockResolvedValue({ wlaczone: true, skonfigurowany: true, polaczony: true, podmiot: '', ostatnio: null })
    vi.spyOn(fakturySubiektApi, 'kurs').mockResolvedValue([{ id: 'f1', orderId: 'o1', status: 'wystawiona', hasPdf: true, pdfCzeka: false, error: '' } as never])
    // Podział zmieniony wcześniej, nowa faktura już jest — przycisk ma zostać.
    const { podzialApi } = await import('@/lib/api')
    const zm = vi.spyOn(podzialApi, 'kurs').mockResolvedValue({ o1: { czeka: false, stare: ['FS 9'], kg: 100 } } as never)
    const ponow = vi.spyOn(fakturySubiektApi, 'pdfPonownie').mockResolvedValue({} as never)
    api.get.mockResolvedValue({ ...KURS_SALDO, pozycje: [{ ...KURS_SALDO.pozycje[0], faktura: { id: 'f1', number: 'FS 1' } }] })
    render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><PapieryKursu kursId="k2" active setCmds={() => {}} onDone={() => {}} /></AppCtx.Provider>)
    await screen.findByText(/FS 9/)
    fireEvent.click(await screen.findByRole('button', { name: 'Pobierz PDF ponownie, ODBIORCA PIERWSZY' }))
    await waitFor(() => expect(ponow).toHaveBeenCalledWith('f1'))
    expect(zm).toHaveBeenCalled()
    expect(screen.getByText(/FS 9/)).toBeTruthy()
    vi.restoreAllMocks()
  })
})

describe('Papiery kursu — saldo na WZ', () => {
  it('dwa zamówienia jednego klienta mają jeden wybór salda', async () => {
    const poz = (oid: string, wz: string) => ({ order_id: oid, order_no: oid, client_id: 'c1', rozliczenia_otwarte: true, saldo_na_wz: true, client_name: 'KEVN', wz_status: 'wystawiony', kg_zaladowane: 100, zaladowano: [],
      wz: [{ id: wz, number: `WZ/${wz}`, doc_series: 'WZ' }], hdi: [], cmr: [] })
    api.get.mockResolvedValue({ ...KURS_SALDO, pozycje: [poz('A/1', '1'), poz('A/2', '2')] })
    render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><PapieryKursu kursId="k2" active setCmds={() => {}} onDone={() => {}} /></AppCtx.Provider>)
    const cb = await screen.findAllByRole('combobox', { name: 'Saldo klienta na WZ: KEVN' }) as HTMLSelectElement[]
    expect(cb).toHaveLength(2)
    fireEvent.change(cb[0], { target: { value: 'fv' } })
    await waitFor(() => expect(cb.map(c => c.value)).toEqual(['fv', 'fv']))
    expect(ustawKlienta).toHaveBeenCalledWith('c1', { saldo_zakres: 'fv' })
  })
})

describe('Papiery kursu — logika', () => {
  it('nic nie wpisano = całość na fakturę; HDI do faktury domyślnie odznaczone', () => {
    expect(zamowieniaDoWystawienia(KURS, {})).toEqual({ orders: [{ order_id: 'o1', cel_kg: 5200, invoice_no: '', hdi_fv: false }] })
  })
  it('pola połączone: wpis na WZ liczy fakturę i odwrotnie (9000 → WZ 3000 = FV 6000)', () => {
    const p = { ...KURS.pozycje[0], kg_zaladowane: 9000 }
    expect(wpiszKg(p, PUSTA_DECYZJA, 'wz', '3000')).toMatchObject({ kgWz: '3000', kgFv: '6000' })
    expect(wpiszKg(p, PUSTA_DECYZJA, 'fv', '2500,5')).toMatchObject({ kgFv: '2500,5', kgWz: '6499,5' })
    expect(wpiszKg(p, PUSTA_DECYZJA, 'fv', '')).toMatchObject({ kgFv: '', kgWz: '' })
  })
  it('całość na WZ = 0 kg na fakturę, bez HDI i numeru faktury; więcej niż wyjechało — odmowa', () => {
    const p = KURS.pozycje[0]
    expect(zamowieniaDoWystawienia(KURS, { o1: { ...calosc(p, PUSTA_DECYZJA, 'wz'), fakturaNr: 'FV 1' } }))
      .toEqual({ orders: [{ order_id: 'o1', cel_kg: 0, invoice_no: '', hdi_fv: false }] })
    expect(zamowieniaDoWystawienia(KURS, { o1: wpiszKg(p, PUSTA_DECYZJA, 'fv', '6000') })).toMatchObject({ blad: expect.stringMatching(/więcej niż wyjechało/) })
    expect(zamowieniaDoWystawienia(KURS, { o1: wpiszKg(p, PUSTA_DECYZJA, 'wz', '6000') })).toMatchObject({ blad: expect.stringMatching(/na WZ nie może iść więcej/) })
    expect(zamowieniaDoWystawienia(KURS, { o1: { ...PUSTA_DECYZJA, kgFv: '-5', kgWz: '5205' } })).toMatchObject({ blad: expect.stringMatching(/ujemne/) })
    expect(zamowieniaDoWystawienia(KURS, { o1: { ...wpiszKg(p, PUSTA_DECYZJA, 'fv', '3 000,5'), fakturaNr: ' FV 1/10 ', hdiFv: false } }))
      .toEqual({ orders: [{ order_id: 'o1', cel_kg: 3000.5, invoice_no: 'FV 1/10', hdi_fv: false }] })
    expect(zamowieniaDoWystawienia(KURS, { o1: { ...PUSTA_DECYZJA, kgFv: 'abc', kgWz: '1' } })).toMatchObject({ blad: expect.stringMatching(/wpisz kilogramy/) })
  })
  it('dokumenty odbiorcy: WM, HDI na całość i do faktury, CMR — z adresami PDF', () => {
    const p = papieryPozycji(KURS.pozycje[1])
    expect(p.map(d => `${d.etykieta} ${d.numer}`)).toEqual(['HDI 52/10/26', 'HDI do faktury 53/10/26', 'CMR na drogę 68/10/26', 'WM (wewnętrzny) WM/27/10/26'])
    expect(p[3].url).toMatch(/\/wz\/w1\/pdf$/)
    expect(p[3].plik).toBe('POLAT WM 27-10-26.pdf')
  })
  it('druk palet klienta z dwoma zamówieniami w kursie jest na liście raz (drukuje się raz)', () => {
    const druk = { id: 'd1', number: '7/12/26', date: '2026-12-19', status: 'oczekuje', kind: 'palety_kursu', lines: [], balance_after: {} }
    const kurs = { ...KURS, pozycje: [{ ...KURS.pozycje[1], palety: [druk] }, { ...KURS.pozycje[1], order_id: 'o9', wz: [], hdi: [], cmr: [], palety: [druk] }] }
    const keys = papieryKursu(kurs, '2026-12-19', 'zaznaczanie').map(p => p.key)
    expect(keys.filter(k => k === 'palety-d1')).toHaveLength(1)
    expect(papieryKursu(kurs, '2026-12-19', 'wszystkie').filter(p => p.key === 'palety-d1')).toHaveLength(1)
  })
  it('druk palet z kursu to papier „WZ na palety” z PDF serwera', () => {
    const p = papieryPozycji({ ...KURS.pozycje[1], wz: [], hdi: [], cmr: [],
      palety: [{ id: 'd1', number: '7/12/26', date: '2026-12-19', status: 'oczekuje', kind: 'palety_kursu', lines: [], balance_after: {} }] })
    expect(p).toEqual([{ data: '2026-12-19', key: 'palety-d1', etykieta: 'WZ na palety', numer: '7/12/26',
      url: expect.stringMatching(/\/containers\/docs\/d1\/pdf$/), plik: 'POLAT PALETY 7-12-26.pdf' }])
  })
})

describe('Papiery kursu — jeden PDF z zaznaczonych', () => {
  it('łączy strony wszystkich dokumentów w kolejności listy', async () => {
    const { PDFDocument } = await import('pdf-lib')
    const dok = async (stron: number) => { const d = await PDFDocument.create(); for (let i = 0; i < stron; i++) d.addPage([100 + stron, 100]); const b = await d.save(); return { arrayBuffer: async () => b.slice().buffer as ArrayBuffer } }
    const zrodla: Record<string, number> = { a: 2, b: 1 }
    const bajty = await polaczPdfBajty([{ key: 'a', etykieta: 'CMR', numer: '1', url: 'a', plik: 'a.pdf' }, { key: 'b', etykieta: 'HDI', numer: '2', url: 'b', plik: 'b.pdf' }], url => dok(zrodla[url]))
    const wynik = await PDFDocument.load(bajty)
    expect(wynik.getPages().map(p => Math.round(p.getWidth()))).toEqual([102, 102, 101])
    const fv = await PDFDocument.load(await polaczPdfBajty([{ key: 'fv-1', etykieta: 'Faktura', numer: 'FS 1', url: 'a', plik: 'f.pdf', kopie: 2 }, { key: 'b', etykieta: 'HDI', numer: '2', url: 'b', plik: 'b.pdf' }], url => dok(zrodla[url])))
    expect(fv.getPages().map(p => Math.round(p.getWidth()))).toEqual([102, 102, 102, 102, 101])
  })
})

describe('Papiery kursu — ekran', () => {
  const mount = () => render(<AppCtx.Provider value={app}><PapieryKursu kursId="k1" active setCmds={c => { cmds = c }} onDone={vi.fn()} /></AppCtx.Provider>)

  it('wystawienie: podział + nr faktury + przewoźnik, potwierdzenie przed zapisem, numer rejestracyjny z załadunku', async () => {
    mount()
    expect(await screen.findByText('Do wystawienia · 1')).toBeTruthy()
    const karta = screen.getByLabelText('Odbiorca ISSA DISTRIB')
    expect((within(karta).getByLabelText('kg na fakturę, ISSA DISTRIB') as HTMLInputElement).value).toBe('5200')
    fireEvent.change(within(karta).getByLabelText('kg na WZ, ISSA DISTRIB'), { target: { value: '1200' } })
    expect((within(karta).getByLabelText('kg na fakturę, ISSA DISTRIB') as HTMLInputElement).value).toBe('4000')
    expect(within(karta).getByRole('button', { name: 'Podział' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(within(karta).getByLabelText('Nr faktury, ISSA DISTRIB'), { target: { value: 'FV 11/10/2026' } })
    await waitFor(() => expect(screen.getByRole('option', { name: 'TRANS-POL, Kraków' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Przewoźnik'), { target: { value: 'c1' } })
    expect((screen.getByLabelText('Numer rejestracyjny') as HTMLInputElement).value).toBe('KOL47267')
    run('issue')
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).getByText(/zdejmie towar ze stanu/)).toBeTruthy()
    expect(api.wystaw).not.toHaveBeenCalled()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Wystaw komplet' }))
    await waitFor(() => expect(api.wystaw).toHaveBeenCalledTimes(1))
    const [id, orders, transport] = api.wystaw.mock.calls[0]
    expect(id).toBe('k1')
    expect(orders).toEqual([{ order_id: 'o1', cel_kg: 4000, invoice_no: 'FV 11/10/2026', hdi_fv: false }])
    expect(transport).toMatchObject({ carrier_id: 'c1', plate: 'KOL47267', instructions: 'TRANSPORT MROŻNICZY -22' })
    expect(refresh).toHaveBeenCalled()
  })

  it('całość na WZ: bez pól faktury, w potwierdzeniu „bez dokumentów do faktury”, wysyła 0 kg', async () => {
    mount()
    const karta = await screen.findByLabelText('Odbiorca ISSA DISTRIB')
    fireEvent.click(within(karta).getByRole('button', { name: 'Całość na WZ' }))
    expect((within(karta).getByLabelText('kg na WZ, ISSA DISTRIB') as HTMLInputElement).value).toBe('5200')
    expect((within(karta).getByLabelText('kg na fakturę, ISSA DISTRIB') as HTMLInputElement).value).toBe('0')
    expect(within(karta).queryByLabelText('Nr faktury, ISSA DISTRIB')).toBeNull()
    run('issue')
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).getByText(/na WZ — bez dokumentów do faktury/)).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Wystaw bez przewoźnika' }))
    await waitFor(() => expect(api.wystaw).toHaveBeenCalledTimes(1))
    expect(api.wystaw.mock.calls[0][1]).toEqual([{ order_id: 'o1', cel_kg: 0, invoice_no: '', hdi_fv: false }])
  })

  it('pobranie PDF pojedynczo i wszystkich; „wydrukowane” zablokowane, dopóki ktoś czeka na wystawienie', async () => {
    mount()
    await screen.findByText('WM/27/10/26')
    fireEvent.click(screen.getByRole('button', { name: /CMR na drogę/ }))
    await waitFor(() => expect(pdf).toHaveBeenCalledWith(expect.stringMatching(/\/cmr\/c1\/pdf$/), 'POLAT CMR 68-10-26.pdf'))
    expect(cmds.find(c => c.id === 'printed')!.disabled).toBe(true)
    run('all')
    await waitFor(() => expect(pdf).toHaveBeenCalledTimes(5))
  })

  it('ptaszki: zaznaczone CMR i HDI do faktury idą do JEDNEGO PDF-a w kolejności listy; bez zaznaczenia druk zablokowany', async () => {
    otworzBlob.mockClear(); pobraneUrl.length = 0
    mount()
    await screen.findByText('WM/27/10/26')
    expect(cmds.find(c => c.id === 'print-sel')!.disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Zaznacz do wydruku: CMR na drogę 68/10/26'))
    fireEvent.click(screen.getByLabelText('Zaznacz do wydruku: HDI do faktury 53/10/26'))
    const guzik = await screen.findByRole('button', { name: 'Drukuj zaznaczone (2)' })
    fireEvent.click(guzik)
    await waitFor(() => expect(otworzBlob).toHaveBeenCalledTimes(1))
    // Kolejność listy (HDI przed CMR), nie kolejność klikania.
    expect(pobraneUrl.map(u => u.replace(/^.*\/api/, ''))).toEqual(['/hdi/h2/pdf', '/cmr/c1/pdf'])
    expect(otworzBlob.mock.calls[0][1]).toBe('Kurs_KOL47267_—_papiery.pdf')
    expect(pdf).not.toHaveBeenCalled()
  })

  it('„Zaznacz wszystkie” zaznacza komplet kursu', async () => {
    mount()
    await screen.findByText('WM/27/10/26')
    fireEvent.click(screen.getByRole('button', { name: 'Zaznacz wszystkie' }))
    expect(await screen.findByRole('button', { name: 'Drukuj zaznaczone (4)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Odznacz wszystkie' }))
    expect(await screen.findByRole('button', { name: 'Drukuj zaznaczone' })).toBeTruthy()
  })
})

describe('Papiery kursu — pytania przed wystawieniem (30.12.2026)', () => {
  const PL: Kurs = { ...KURS, plate: '', pozycje: [{ ...KURS.pozycje[0], client_name: 'POLSKI TEST', cmr_pytanie: 'nie' }] }
  const mount = () => render(<AppCtx.Provider value={app}><PapieryKursu kursId="k1" active setCmds={c => { cmds = c }} onDone={vi.fn()} /></AppCtx.Provider>)

  it('klient z Polski: pyta o CMR, podpowiada „Bez CMR” i nie pyta wtedy o przewoźnika', async () => {
    api.get.mockResolvedValue(PL); mount()
    await screen.findByLabelText('Odbiorca POLSKI TEST'); run('issue')
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).getByRole('button', { name: 'Bez CMR' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(dlg).queryByText('Czy na pewno bez przewoźnika?')).toBeNull()
    fireEvent.change(within(dlg).getByLabelText('Numer rejestracyjny auta'), { target: { value: 'KR 1TEST' } })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Wystaw komplet' }))
    await waitFor(() => expect(api.wystaw).toHaveBeenCalledTimes(1))
    expect(api.wystaw.mock.calls[0][1]).toEqual([{ order_id: 'o1', cel_kg: 5200, invoice_no: '', hdi_fv: false, cmr: false }])
    expect(api.wystaw.mock.calls[0][2]).toMatchObject({ carrier_id: '', plate: 'KR 1TEST' })
  })
  it('„Wystaw CMR”: pyta, czy na pewno bez przewoźnika; wybór w oknie zmienia przycisk', async () => {
    api.get.mockResolvedValue(PL); mount()
    await screen.findByLabelText('Odbiorca POLSKI TEST'); run('issue')
    const dlg = await screen.findByRole('dialog')
    fireEvent.click(within(dlg).getByRole('button', { name: 'Wystaw CMR' }))
    expect(within(dlg).getByText('Czy na pewno bez przewoźnika?')).toBeTruthy()
    expect(within(dlg).getByRole('button', { name: 'Wystaw bez przewoźnika' })).toBeTruthy()
    await within(dlg).findByRole('option', { name: 'TRANS-POL, Kraków' })
    fireEvent.change(within(dlg).getByLabelText('Przewoźnik na CMR'), { target: { value: 'c1' } })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Wystaw komplet' }))
    await waitFor(() => expect(api.wystaw).toHaveBeenCalledTimes(1))
    expect(api.wystaw.mock.calls[0][1][0]).not.toHaveProperty('cmr')
  })
  it('klient bez NIP-u: pyta, ale podpowiada wystawienie; zagraniczny bez pytania', () => {
    expect(zCmr({ cmr_pytanie: 'tak' }, PUSTA_DECYZJA)).toBe(true)
    expect(zCmr({ cmr_pytanie: null }, { ...PUSTA_DECYZJA, cmr: false })).toBe(true)
  })
  it('numer auta po wystawieniu zapisuje się na papiery kursu', async () => {
    api.get.mockResolvedValue({ ...KURS_SALDO, plate: '' }); api.numerAuta.mockResolvedValue({ ok: true, plate: 'KR 2TEST' }); mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Wpisz numer auta…' }))
    fireEvent.change(screen.getByLabelText('Nowy numer rejestracyjny'), { target: { value: 'kr 2test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz numer' }))
    await waitFor(() => expect(api.numerAuta).toHaveBeenCalledWith('k1', 'kr 2test'))
  })
  it('kolejność druku: faktura, WZ, HDI, HDI do faktury, CMR do faktury, CMR na drogę, palety, saldo, WM', () => {
    const druk = { id: 'd1', number: '7/12/26', date: '', status: 'oczekuje', kind: 'palety_kursu', lines: [], balance_after: {} }
    const p = { ...KURS.pozycje[1], client_id: 'c2', rozliczenia_otwarte: true, faktura: { id: 'f', number: 'FS 1' }, palety: [druk],
      wz: [{ id: 'm', number: 'WM/1', doc_series: 'WM' }, { id: 'w', number: 'WZ/1', doc_series: 'WZ' }],
      hdi: [{ id: 'h2', number: '2', scope: 'fv' }, { id: 'h1', number: '1', scope: 'calosc' }], cmr: [{ id: 'c1', number: '5/12/26/1', scope: 'calosc' }, { id: 'c2', number: '5/12/26', scope: 'fv' }] }
    expect(papieryKursu({ pozycje: [p] }, '2026-12-30', 'zaznaczanie').map(d => d.etykieta)).toEqual(
      ['Faktura', 'WZ', 'HDI', 'HDI do faktury', 'CMR do faktury', 'CMR na drogę', 'WZ na palety', 'Zestawienie należności', 'WM (wewnętrzny)'])
  })
})

describe('Papiery kursu — zestawienie należności', () => {
  const mount = () => render(<AppCtx.Provider value={app}><PapieryKursu kursId="k2" active setCmds={c => { cmds = c }} onDone={vi.fn()} /></AppCtx.Provider>)
  const dzis = new Date().toISOString().slice(0, 10)

  it('bez WZ klienta: pozycja z tagiem i w „wszystkich”; z WZ: pojedynczo, ale poza „wszystkimi”; bez client_id albo bez salda otwarcia: brak', async () => {
    api.get.mockResolvedValue(KURS_SALDO)
    mount()
    await screen.findByText('WM/1/10/26')
    const przyciski = screen.getAllByRole('button', { name: /Zestawienie należności/ })
    expect(przyciski).toHaveLength(2)
    expect(screen.getAllByText('do wydruku — brak WZ')).toHaveLength(1)
    fireEvent.click(przyciski[1])
    await waitFor(() => expect(pdf).toHaveBeenCalledWith(expect.stringMatching(/\/rozliczenia\/klient\/c2\/zestawienie\/pdf/), `ODBIORCA DRUGI SALDO ${dzis}.pdf`))
    pdf.mockClear()
    run('all')
    await waitFor(() => expect(pdf).toHaveBeenCalledTimes(3))
    const urle = (pdf.mock.calls as unknown as string[][]).map(c => c[0])
    expect(urle.some(u => /\/rozliczenia\/klient\/c1\/zestawienie\/pdf/.test(u))).toBe(true)
    expect(urle.some(u => /\/rozliczenia\/klient\/c2\//.test(u))).toBe(false)
    expect(urle.some(u => /\/rozliczenia\/klient\/c4\//.test(u))).toBe(false)
  })
})

describe('kurs z usługą (VATAN)', () => {
  const p = { order_id: 'o9', order_no: 'VATAN/1', client_name: 'VATAN', wz_status: 'do_wystawienia', kg_zaladowane: 400, kg_usluga: 300,
    zaladowano: [], wz: [], hdi: [], cmr: [] } as PozycjaKursu
  const k = { id: 'k9', plate: 'KR 1', finished_at: null, printed_at: null, pozycje: [p] } as Kurs
  it('na fakturę i WZ dzieli się tylko sprzedaż', () => {
    expect(kgSprzedazy(p)).toBe(100)
    expect(zamowieniaDoWystawienia(k, {})).toEqual({ orders: [{ order_id: 'o9', cel_kg: 100, invoice_no: '', hdi_fv: false }] })
    expect(wpiszKg(p, PUSTA_DECYZJA, 'wz', '40').kgFv).toBe('60')
    expect('blad' in zamowieniaDoWystawienia(k, { o9: { ...PUSTA_DECYZJA, kgFv: '400', kgWz: '0' } })).toBe(true)
  })
  it('sama usługa: nic na fakturę, układ „WZ” bez dokumentów do faktury', () => {
    const sama = { ...p, kg_usluga: 400 }
    expect(uklad(sama, PUSTA_DECYZJA)).toBe('wz')
    expect(zamowieniaDoWystawienia({ ...k, pozycje: [sama] }, {})).toEqual({ orders: [{ order_id: 'o9', cel_kg: 0, invoice_no: '', hdi_fv: false }] })
  })
  it('HDI usługa ma własną etykietę na liście papierów', () => {
    const papiery = papieryPozycji({ ...p, hdi: [{ id: 'h1', number: '12/11/26', scope: 'calosc' }, { id: 'h2', number: '13/11/26', scope: 'usluga' }] })
    expect(papiery.map(x => x.etykieta)).toEqual(['HDI', 'HDI usługa'])
  })
})

describe('Papiery kursu — dopisanie pozycji po wystawieniu', () => {
  it('„Dopisz pozycję…” przy odbiorcy z dokumentami: celuje w WZ klienta, gdy jest, inaczej w WM', async () => {
    api.get.mockResolvedValue(KURS_SALDO)
    render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><PapieryKursu kursId="k2" active setCmds={() => {}} onDone={() => {}} /></AppCtx.Provider>)
    const btns = await screen.findAllByRole('button', { name: /Pozycje i nazwy/ })
    expect(btns).toHaveLength(2)          // odbiorcy bez dokumentów nie mają przycisku
    fireEvent.click(btns[1])
    await waitFor(() => expect(wzMock.opisPozycji).toHaveBeenCalledWith('w2'))
  })
})

describe('Papiery kursu — VAT UE odbiorców (27.11.2026)', () => {
  const KURS_UE: Kurs = { ...KURS, pozycje: KURS.pozycje.map((p, i) => ({ ...p, client_id: i === 0 ? 'issa' : 'polat' })) }
  const W = (clientId: string, status: string, extra = {}) => ({ clientId, vatNumber: 'X', kraj: 'FR', status, requestId: '', checkedAt: '2026-11-27T10:00:00+00:00', komunikat: '', ostatniPewny: null, ...extra })
  const mount = () => render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><PapieryKursu kursId="k1" active setCmds={c => { cmds2 = c }} onDone={vi.fn()} /></AppCtx.Provider>)
  let cmds2: Array<{ id: string; disabled?: boolean }> = []

  it('sprawdza kurs raz po wczytaniu; nieaktywny odbiorca dostaje ostrzeżenie o fakturze z VAT', async () => {
    api.get.mockResolvedValue(KURS_UE)
    vatUe.sprawdzKurs.mockResolvedValue([W('issa', 'nieaktywny'), W('polat', 'aktywny', { requestId: 'WAPI9' })])
    mount()
    expect((await screen.findAllByText('VAT UE NIEAKTYWNY — wystaw fakturę z VAT 5 %')).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: 'VAT UE aktywny' }).length).toBeGreaterThan(0)
    expect(screen.queryByText(/WAPI9/)).toBeNull()   // 28.11: numer dopiero po kliknięciu
    expect(vatUe.sprawdzKurs).toHaveBeenCalledTimes(1)
    expect(vatUe.sprawdzKurs).toHaveBeenCalledWith('k1')
  })
  it('plakietka blad pokazuje ostatni pewny wynik; „Sprawdź ponownie” podmienia wynik tego klienta', async () => {
    api.get.mockResolvedValue(KURS_UE)
    vatUe.sprawdzKurs.mockResolvedValue([W('polat', 'blad', { ostatniPewny: { status: 'aktywny', checkedAt: '2026-11-20T08:00:00+00:00', requestId: 'A' } })])
    vatUe.sprawdzKlienta.mockResolvedValue(W('polat', 'aktywny', { requestId: 'WAPI2' }))
    mount()
    expect((await screen.findAllByText(/ostatni wynik z 20\.11: aktywny/)).length).toBeGreaterThan(0)
    fireEvent.click(screen.getAllByRole('button', { name: 'Sprawdź ponownie' })[0])
    await waitFor(() => expect(vatUe.sprawdzKlienta).toHaveBeenCalledWith('polat', { context: 'kurs' }))
    expect((await screen.findAllByRole('button', { name: 'VAT UE aktywny' })).length).toBeGreaterThan(0)
  })
  it('odrzucone sprawdzenie kursu nie blokuje wystawienia', async () => {
    api.get.mockResolvedValue(KURS_UE)
    vatUe.sprawdzKurs.mockRejectedValue(new Error('Brak połączenia'))
    mount()
    await screen.findByLabelText('Odbiorca ISSA DISTRIB')
    await waitFor(() => expect(vatUe.sprawdzKurs).toHaveBeenCalled())
    const issue = cmds2.find(c => c.id === 'issue')
    expect(issue).toBeTruthy()
    expect(issue!.disabled).toBe(false)
  })
})

describe('Papiery kursu — przejście do kartoteki (27.11.2026)', () => {
  it('nazwa odbiorcy otwiera jego kartę w Kontrahentach', async () => {
    const openModule = vi.fn()
    api.get.mockResolvedValue({ ...KURS, pozycje: KURS.pozycje.map(p => ({ ...p, client_id: 'polat' })) })
    render(<AppCtx.Provider value={{ toast: vi.fn(), openModule } as unknown as AppApi}><PapieryKursu kursId="k1" active setCmds={() => {}} onDone={() => {}} /></AppCtx.Provider>)
    fireEvent.click(await screen.findByRole('button', { name: 'Karta kontrahenta: POLAT' }))
    expect(sessionStorage.getItem('protrima.kontrahenci.wybrany')).toBe('polat')
    expect(openModule).toHaveBeenCalledWith('kontrahenci')
    sessionStorage.clear()
  })
})
