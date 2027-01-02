// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

/** „Wystaw dokumenty przed załadunkiem” = ten sam ekran co papiery kursu (22.12.2026). Dane fikcyjne. */
const fs = vi.hoisted(() => ({ stan: vi.fn(), propozycja: vi.fn(), zlec: vi.fn(), kurs: vi.fn(), odlacz: vi.fn(), pdfUrl: (id: string) => `/fv/${id}` }))
const przed = vi.hoisted(() => ({ get: vi.fn(), wystaw: vi.fn() }))
const zal = vi.hoisted(() => ({ get: vi.fn(), wystaw: vi.fn() }))
const split = vi.hoisted(() => ({ cancelDocuments: vi.fn() }))
const vat = vi.hoisted(() => ({ sprawdzKurs: vi.fn(), sprawdzKlienta: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), fakturySubiektApi: fs, przedZaladunkiemApi: przed, zaladunkiApi: zal, orderSplitApi: split, vatUeApi: vat,
  carriersApi: { list: () => Promise.resolve([{ id: 'p1', name: 'TRANS TEST', city: 'Kraków', defaultPlate: 'KR 1' }]) } }))
const zywo = vi.hoisted(() => ({ odswiez: () => {} }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: (_t: string[], f: () => void) => { zywo.odswiez = f } }))
vi.mock('../../data/store', () => ({ useOrders: () => ({ refresh: () => Promise.resolve() }) }))
import { PapieryKursu } from './PapieryKursu'
import { zamowieniaDoWystawienia, wpiszKg, PUSTA_DECYZJA, type Kurs } from './kurs'

const POZ = { order_id: 'o1', order_no: 'T/1', client_id: 'c1', client_name: 'TESTOWY GMBH', wz_status: 'do_wystawienia', kg_zaladowane: 1000, kg_usluga: 0, zaladowano: [{ stock_id: '', batch_no: null, szt: 50 }], wz: [], hdi: [], cmr: [] }
const ZAM = { id: 'przed:o1', plate: '', finished_at: null, printed_at: null, przeszkoda: null, kurs_id: null, transport: null, pozycje: [POZ] }
const GOTOWE = { ...ZAM, transport: { carrier_id: 'p1', plate: 'KR 9', instructions: '-20' }, pozycje: [{ ...POZ, wz_status: 'wystawiony', kg_fv_podzial: 600, faktura_nr: 'FV 7',
  wz: [{ id: 'w1', number: 'WZ/1/12/26', doc_series: 'WZ' }], cmr: [{ id: 'm1', number: '3/12/26', scope: 'calosc' }] }] }
const F = { id: 'f1', orderId: 'o1', clientName: 'TESTOWY GMBH', currency: 'EUR', wdt: true, celKg: 600, kg: 600, netValue: 1920, status: 'wystawiona', invoiceNo: 'FS 1/12/2026', gross: 1920, hasPdf: true, error: '' }
let cmds: Array<{ id: string; disabled?: boolean; run?: () => void }> = []
const openKurs = vi.fn()
const mount = (kursId = 'przed:o1') => render(<AppCtx.Provider value={{ toast: vi.fn(), openKurs } as unknown as AppApi}><PapieryKursu kursId={kursId} active setCmds={c => { cmds = c }} onDone={() => {}} /></AppCtx.Provider>)
const run = (id: string) => cmds.find(c => c.id === id)!.run!()
const ma = (id: string) => cmds.some(c => c.id === id)
afterEach(cleanup)
beforeEach(() => {
  [fs, przed, zal, split, vat].forEach(o => Object.values(o).forEach(f => 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockReset())); openKurs.mockReset()
  przed.get.mockResolvedValue(ZAM); przed.wystaw.mockResolvedValue({}); fs.kurs.mockResolvedValue([])
  split.cancelDocuments.mockResolvedValue({}); vat.sprawdzKlienta.mockResolvedValue({ clientId: 'c1', status: 'nie_dotyczy' })
  fs.stan.mockResolvedValue({ wlaczone: true, skonfigurowany: true, polaczony: true, podmiot: 'TEST', ostatnio: null })
})

describe('Dokumenty przed załadunkiem', () => {
  it('ten sam ekran co papiery kursu: podział, faktura z Subiekta, CMR; bez kursu i bez WM', async () => {
    mount()
    const karta = await screen.findByLabelText('Odbiorca TESTOWY GMBH')
    expect(screen.getByText('Wystaw dokumenty przed załadunkiem')).toBeTruthy()
    expect(within(karta).getByText(/do wysłania/)).toBeTruthy()
    expect(await within(karta).findByRole('button', { name: 'Wystaw fakturę w Subiekcie, TESTOWY GMBH' })).toBeTruthy()
    expect(zal.get).not.toHaveBeenCalled()
    expect(fs.kurs).toHaveBeenCalledWith('przed:o1')
    await waitFor(() => expect(vat.sprawdzKlienta).toHaveBeenCalledWith('c1', { context: 'zamowienie', orderId: 'o1' }))
    expect(ma('printed')).toBe(false)
    fireEvent.change(within(karta).getByLabelText('kg na WZ, TESTOWY GMBH'), { target: { value: '400' } })
    fireEvent.change(within(karta).getByLabelText('Nr faktury, TESTOWY GMBH'), { target: { value: 'FV 7' } })
    fireEvent.change(await screen.findByLabelText('Przewoźnik'), { target: { value: 'p1' } })
    await waitFor(() => expect(cmds.find(c => c.id === 'issue')!.disabled).toBe(false))
    run('issue')
    const okno = await screen.findByRole('dialog')
    expect(within(okno).getByText(/Stan magazynu się nie zmieni/)).toBeTruthy()
    expect(within(okno).queryByText(/zdejmie towar ze stanu/)).toBeNull()
    fireEvent.click(within(okno).getByRole('button', { name: 'Wystaw komplet' }))
    await waitFor(() => expect(przed.wystaw).toHaveBeenCalledWith('o1', { cel_kg: 600, invoice_no: 'FV 7', hdi_fv: false }, expect.objectContaining({ carrier_id: 'p1', plate: 'KR 1' })))
    expect(zal.wystaw).not.toHaveBeenCalled()
  })
  it('wystawione: lista do druku, a poprawka otwiera to samo z tym, co było wpisane', async () => {
    przed.get.mockResolvedValue(GOTOWE); mount()
    expect(await screen.findByText(/WZ\/1\/12\/26/)).toBeTruthy()
    expect(screen.queryByLabelText('Odbiorca TESTOWY GMBH')).toBeNull()
    expect(screen.queryByRole('button', { name: /Pozycje i nazwy/ })).toBeNull()
    await waitFor(() => expect(ma('popraw')).toBe(true)); run('popraw')
    const karta = await screen.findByLabelText('Odbiorca TESTOWY GMBH')
    expect((within(karta).getByLabelText('kg na fakturę, TESTOWY GMBH') as HTMLInputElement).value).toBe('600')
    expect((within(karta).getByLabelText('Nr faktury, TESTOWY GMBH') as HTMLInputElement).value).toBe('FV 7')
    expect((screen.getByLabelText('Numer rejestracyjny') as HTMLInputElement).value).toBe('KR 9')
  })
  it('powód odmowy zostaje na ekranie, choć dane odświeżą się na żywo', async () => {
    przed.wystaw.mockRejectedValue(new Error('Brak wyprodukowanej produkcji')); mount()
    await screen.findByLabelText('Odbiorca TESTOWY GMBH'); run('issue')
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Wystaw bez przewoźnika' }))
    await screen.findByText(/Brak wyprodukowanej produkcji/)
    const n = przed.get.mock.calls.length; zywo.odswiez()
    await waitFor(() => expect(przed.get.mock.calls.length).toBe(n + 1)); await new Promise(r => setTimeout(r, 20))
    expect(screen.getByText(/Brak wyprodukowanej produkcji/)).toBeTruthy()
  })
  it('anulowanie WZ pyta i odblokowuje zamówienie', async () => {
    przed.get.mockResolvedValue(GOTOWE); mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Anuluj WZ…' }))
    expect(split.cancelDocuments).not.toHaveBeenCalled()
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Anuluj WZ' }))
    await waitFor(() => expect(split.cancelDocuments).toHaveBeenCalledWith('o1'))
  })
  it('auto załadowane: nic tu nie wystawimy, prowadzi do papierów kursu', async () => {
    przed.get.mockResolvedValue({ ...ZAM, przeszkoda: 'Auto jest już załadowane. Dokumenty wystaw z papierów kursu.', kurs_id: 'k9' }); mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Otwórz papiery kursu' }))
    expect(openKurs).toHaveBeenCalledWith('k9')
    expect(ma('issue')).toBe(false)
  })
  it('fakturę usuniętą w Subiekcie można odłączyć — tylko przed załadunkiem i po potwierdzeniu', async () => {
    fs.kurs.mockResolvedValue([F]); fs.odlacz.mockResolvedValue({ ...F, status: 'anulowana' }); mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Odłącz fakturę…' })); fs.kurs.mockResolvedValue([])
    expect(fs.odlacz).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Usunięta w Subiekcie, odłącz' }))
    await waitFor(() => expect(fs.odlacz).toHaveBeenCalledWith('f1'))
    await waitFor(() => expect((screen.getByLabelText('Nr faktury, TESTOWY GMBH') as HTMLInputElement).value).toBe(''))
    cleanup(); fs.kurs.mockResolvedValue([F]); zal.get.mockResolvedValue({ ...ZAM, id: 'k1' }); vat.sprawdzKurs.mockResolvedValue([]); mount('k1')
    await screen.findByText(/^wystawiona/)
    expect(screen.queryByRole('button', { name: 'Odłącz fakturę…' })).toBeNull()
  })
  it('kurs: na auto weszło mniej niż jest na fakturze — papiery na to, co wyjechało, i ostrzeżenie', async () => {
    fs.kurs.mockResolvedValue([{ ...F, celKg: 1200, kg: 1200 }]); zal.get.mockResolvedValue({ ...ZAM, id: 'k1' }); vat.sprawdzKurs.mockResolvedValue([]); mount('k1')
    expect(await screen.findByText(/Skoryguj ją w Subiekcie/)).toBeTruthy()
    expect((screen.getByLabelText('kg na fakturę, TESTOWY GMBH') as HTMLInputElement).value).toBe('1000')
    expect(cmds.find(c => c.id === 'issue')!.disabled).toBe(false)
  })
  it('za dużo kilogramów: komunikat mówi o zamówieniu, nie o wyjeździe', () => {
    const k = ZAM as unknown as Kurs
    expect(zamowieniaDoWystawienia(k, { o1: wpiszKg(k.pozycje[0], PUSTA_DECYZJA, 'fv', '1500') })).toMatchObject({ blad: expect.stringMatching(/więcej niż jest w zamówieniu/) })
  })
})
