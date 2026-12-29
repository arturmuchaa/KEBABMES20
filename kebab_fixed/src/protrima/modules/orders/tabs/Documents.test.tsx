// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within, waitFor, act } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'
import { mapClientOrder } from '@/lib/api'
import { mapujZamowienie } from '../../../data/mapuj'
const dokumenty = vi.hoisted(() => vi.fn())
const palety = vi.hoisted(() => ({ popraw: vi.fn(), zwrot: vi.fn() }))
const otworzBlob = vi.hoisted(() => vi.fn((_b: Blob, _n: string) => Promise.resolve()))
vi.mock('@/lib/api', async (orig) => { const o = await orig() as Record<string, unknown>; return { ...o, clientOrdersApi: { ...(o.clientOrdersApi as object), documents: dokumenty },
  containersApi: { ...(o.containersApi as object), poprawWydane: palety.popraw, settleDoc: palety.zwrot }, openDocumentBlob: otworzBlob,
  fetchBlob: async () => { const { PDFDocument } = await import('pdf-lib'); const d = await PDFDocument.create(); d.addPage([200, 200]); const b = await d.save(); return { arrayBuffer: async () => b.slice().buffer } } } })
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { DocumentsTab } from './Documents'

/** Zamówienie w kształcie API (syntetyczne): jedna pozycja 20 × 40 kg, połowa w magazynie. */
const order = (status = 'confirmed') => mapujZamowienie(mapClientOrder({ id: 'o1', order_no: 'T/Z/1', client_name: 'T', status, lines: [
  { id: 'a', qty: 20, kg_per_unit: 40, recipe_id: 'k', recipe_name: 'KIRMIZI', product_type_name: 'UDO', qty_stock: 10 },
] }), { clients: [], pallets: {}, wz: [], planByLine: {} })
const app = { genHdi: vi.fn(), issueWz: vi.fn(), openCmr: vi.fn(), splitOrder: vi.fn(), printOrder: vi.fn(), printPicking: vi.fn(), printPallets: vi.fn(), openKurs: vi.fn(), toast: vi.fn() }
const mount = (status?: string) => render(<AppCtx.Provider value={app as unknown as AppApi}><DocumentsTab order={order(status)} /></AppCtx.Provider>)
afterEach(cleanup)
beforeEach(() => { Object.values(app).forEach(f => f.mockReset()); dokumenty.mockReset(); dokumenty.mockRejectedValue(new Error('brak')); otworzBlob.mockClear() })

const drukPalet = (status = 'oczekuje') => ({ id: 'd1', number: '7/12/26', date: '2026-12-19', status, kind: 'palety_kursu',
  lines: [{ asset_type: 'pallet_euro', in_qty: 15, out_qty: 0 }], balance_after: { pallet_euro: -27 } })
const zPaletami = (status?: string) => ({ order_id: 'o1', order_no: 'T/Z/1', client_id: null, client_name: 'T', rozliczenia_otwarte: false,
  wz: [], hdi: [], cmr: [], palety: [drukPalet(status)] })

describe('zakładka Dokumenty — papiery kursu', () => {
  it('zrealizowane zamówienie: papiery kursu otwierają się także po zdjęciu wyjazdu z pulpitu', async () => {
    dokumenty.mockResolvedValue({ ...zPaletami(), kurs: { id: 'k9', plate: 'KR1' } })
    mount('done')
    fireEvent.click(await screen.findByRole('button', { name: 'Papiery kursu, zmiana podziału…' }))
    expect(app.openKurs).toHaveBeenCalledWith('k9', 'KR1')
  })
  it('bez kursu nie ma przycisku', async () => {
    dokumenty.mockResolvedValue({ ...zPaletami(), kurs: null })
    mount('done'); await screen.findByText('7/12/26')
    expect(screen.queryByRole('button', { name: /Papiery kursu/ })).toBeNull()
  })
})

describe('zakładka Dokumenty — palety zwrotne', () => {
  it('druk palet na liście jako „WZ na palety” z wydanymi i saldem, z akcjami, dopóki czeka na zwrot', async () => {
    dokumenty.mockResolvedValue(zPaletami())
    mount()
    expect(await screen.findByText('7/12/26')).toBeTruthy()
    expect(screen.getByText('WZ na palety')).toBeTruthy()
    expect(screen.getByText(/wydano 15 · saldo 27 u klienta/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Popraw wydane na 7/12/26' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Wpisz zwrot na 7/12/26' })).toBeTruthy()
  })

  it('rozliczony druk: bez akcji', async () => {
    dokumenty.mockResolvedValue(zPaletami('rozliczony'))
    mount()
    await screen.findByText('7/12/26')
    expect(screen.queryByRole('button', { name: /Popraw wydane/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Wpisz zwrot/ })).toBeNull()
  })

  it('Popraw wydane wysyła liczby per rodzaj i odświeża listę', async () => {
    dokumenty.mockResolvedValue(zPaletami())
    palety.popraw.mockResolvedValue({})
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Popraw wydane na 7/12/26' }))
    const dlg = screen.getByRole('dialog')
    const pole = within(dlg).getByLabelText('Europalety') as HTMLInputElement
    expect(pole.value).toBe('15')
    fireEvent.change(pole, { target: { value: '12' } })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Zapisz' }))
    await waitFor(() => expect(palety.popraw).toHaveBeenCalledWith('d1', { pallet_euro: 12 }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(dokumenty.mock.calls.length).toBeGreaterThan(1)
  })

  it('Wpisz zwrot: puste pola nie zamykają druku — Zapisz dopiero po wpisaniu liczby (także 0)', async () => {
    dokumenty.mockResolvedValue(zPaletami())
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Wpisz zwrot na 7/12/26' }))
    const dlg = screen.getByRole('dialog')
    const zapisz = within(dlg).getByRole('button', { name: 'Zapisz' }) as HTMLButtonElement
    expect(zapisz.disabled).toBe(true)
    fireEvent.change(within(dlg).getByLabelText('Europalety'), { target: { value: '0' } })
    expect(zapisz.disabled).toBe(false)
  })

  it('Wpisz zwrot zapisuje zwrot pustych palet', async () => {
    dokumenty.mockResolvedValue(zPaletami())
    palety.zwrot.mockResolvedValue({})
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Wpisz zwrot na 7/12/26' }))
    const dlg = screen.getByRole('dialog')
    const pole = within(dlg).getByLabelText('Europalety') as HTMLInputElement
    expect(pole.value).toBe('')
    fireEvent.change(pole, { target: { value: '10' } })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Zapisz' }))
    await waitFor(() => expect(palety.zwrot).toHaveBeenCalledWith('d1', { pallet_euro: 10 }))
  })
})

describe('zakładka Dokumenty', () => {
  it('HDI wystawione po załadunku pojawia się na żywo (19.12.2026)', async () => {
    const d = (hdi: unknown[]) => ({ order_id: 'o1', order_no: 'T/Z/1', client_id: null, client_name: 'T', rozliczenia_otwarte: false, wz: [{ id: 'w1', number: 'WZ/1/12/26', doc_series: 'WZ' }], hdi, cmr: [] })
    dokumenty.mockResolvedValue(d([]))
    mount()
    await screen.findByText('WZ/1/12/26')
    dokumenty.mockResolvedValue(d([{ id: 'h1', number: 'HDI/7/12/26', scope: 'calosc' }]))
    act(() => kanal.l.emit('zamowienia'))
    expect(await screen.findByText('HDI/7/12/26')).toBeTruthy()
  })

  it('ptaszek „z saldem” tylko gdy rozliczenia otwarte i jest WZ', async () => {
    const dok = (otwarte: boolean) => ({ order_id: 'o1', order_no: 'T/Z/1', client_id: 'c1', client_name: 'T', rozliczenia_otwarte: otwarte, saldo_na_wz: false,
      wz: [{ id: 'w1', number: 'WZ/1/12/26', doc_series: 'WZ' }], hdi: [], cmr: [] })
    dokumenty.mockResolvedValue(dok(false))
    mount()
    await screen.findByText('WZ/1/12/26')
    expect(screen.queryByRole('checkbox', { name: /Saldo klienta na WZ/ })).toBeNull()
    cleanup()
    dokumenty.mockResolvedValue(dok(true))
    mount()
    const cb = await screen.findByRole('checkbox', { name: 'Saldo klienta na WZ: T' }) as HTMLInputElement
    expect(cb.checked).toBe(false)
  })

  it('Wystaw HDI: najpierw pytanie (numer HDI nie wraca do puli), Wróć niczego nie wystawia', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /Wystaw HDI/ }))
    const dlg = screen.getByRole('dialog')
    expect(app.genHdi).not.toHaveBeenCalled()
    // Okno mówi o obu przypadkach — przeglądarka nie wie, czy HDI już jest.
    expect(within(dlg).getByText(/Pierwsze wystawienie nada numer HDI/)).toBeTruthy()
    expect(within(dlg).getByText(/Ponowne odświeży treść/)).toBeTruthy()
    // Brak wyrobu (10 z 20 szt. × 40 kg) — ostrzeżenie przed, nie toast po fakcie.
    expect(within(dlg).getByText(/400 kg/)).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Wróć' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(app.genHdi).not.toHaveBeenCalled()
  })

  it('Wystaw HDI po potwierdzeniu: jedno wywołanie, okno znika', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /Wystaw HDI/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Wystaw HDI/ }))
    expect(app.genHdi).toHaveBeenCalledTimes(1)
    expect(app.genHdi).toHaveBeenCalledWith('o1')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('zamknięte zamówienie: Podgląd HDI bez pytania (HDI zamrożone, numer już nadany); WZ i podział zablokowane', () => {
    mount('done')
    fireEvent.click(screen.getByRole('button', { name: /Podgląd HDI/ }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(app.genHdi).toHaveBeenCalledWith('o1')
    expect((screen.getByRole('button', { name: /Wystaw WZ/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /Wystaw dokumenty przed załadunkiem/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('skutek słowem: WZ zdejmuje towar ze stanu, HDI, CMR i dokumenty przed załadunkiem nadają numer, wydruki bez skutku', () => {
    mount()
    const skutek = (nazwa: RegExp) => screen.getByRole('button', { name: nazwa }).querySelector('.dt-s')?.textContent ?? null
    expect(skutek(/Wystaw WZ/)).toBe('zdejmuje towar ze stanu')
    expect(skutek(/Wystaw dokumenty przed załadunkiem/)).toBe('nadaje numer')
    expect(skutek(/Wystaw HDI/)).toBe('nadaje numer')
    expect(skutek(/Wystaw CMR/)).toBe('nadaje numer')
    expect(skutek(/^Zamówienie/)).toBeNull()
    expect(skutek(/Lista kompletacji/)).toBeNull()
    const wydruki = screen.getByRole('region', { name: 'Wydruki' })
    expect(within(wydruki).getByText('nic nie zmieniają w systemie')).toBeTruthy()
  })

  it('szkic: dokumenty wydania zablokowane z powodem w podpowiedzi, wydruki działają', () => {
    mount('draft')
    for (const n of [/Wystaw WZ/, /Wystaw HDI/, /Wystaw CMR/, /Wystaw dokumenty przed załadunkiem/]) {
      const b = screen.getByRole('button', { name: n }) as HTMLButtonElement
      expect(b.disabled).toBe(true)
      expect(b.dataset.tip).toBe('Najpierw potwierdź zamówienie')
    }
    fireEvent.click(screen.getByRole('button', { name: /^Zamówienie/ }))
    expect(app.printOrder).toHaveBeenCalledWith('o1')
  })

  it('zrealizowane zamówienie: WM, WZ, HDI, CMR i zestawienie należności w jednej liście; zaznaczone drukują się jednym PDF-em', async () => {
    dokumenty.mockResolvedValue({ order_id: 'o1', order_no: 'T/Z/1', client_id: 'c1', client_name: 'T', rozliczenia_otwarte: true,
      wz: [{ id: 'w1', number: 'WM/1/11/26', doc_series: 'WM', date: '2026-11-12' }, { id: 'w2', number: 'WZ/7/11/26', doc_series: 'WZ', date: '2026-11-12' }],
      hdi: [{ id: 'h1', number: 'HDI/1/11/26', scope: 'fv', date: '2026-11-12' }], cmr: [{ id: 'c1', number: 'CMR/1/11/26', scope: 'fv', date: '2026-11-13' }] })
    mount('done')
    expect(await screen.findByText('Wszystkie dokumenty zamówienia')).toBeTruthy()
    for (const nr of ['WM/1/11/26', 'WZ/7/11/26', 'HDI/1/11/26', 'CMR/1/11/26']) expect(screen.getByText(nr)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Zestawienie należności/ })).toBeTruthy()
    expect(screen.getByText('13.11.2026')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Zaznacz do wydruku: CMR do faktury CMR/1/11/26'))
    fireEvent.click(screen.getByLabelText('Zaznacz do wydruku: HDI do faktury HDI/1/11/26'))
    fireEvent.click(screen.getByLabelText('Zaznacz do wydruku: Zestawienie należności'))
    fireEvent.click(await screen.findByRole('button', { name: 'Drukuj zaznaczone (3)' }))
    await waitFor(() => expect(otworzBlob).toHaveBeenCalledTimes(1))
    expect(otworzBlob.mock.calls[0][1]).toBe('T_Z_1_—_dokumenty.pdf')
  })

  it('lista dokumentów: pasek zaznaczenia dopiero po zaznaczeniu, Drukuj ostatni i niebieski', async () => {
    dokumenty.mockResolvedValue({ order_id: 'o1', order_no: 'T/Z/1', client_id: 'c1', client_name: 'T', rozliczenia_otwarte: false,
      wz: [{ id: 'w2', number: 'WZ/7/11/26', doc_series: 'WZ', date: '2026-11-12' }], hdi: [], cmr: [] })
    mount('done')
    await screen.findByText('WZ/7/11/26')
    expect(screen.queryByRole('toolbar', { name: 'Akcje na zaznaczonych' })).toBeNull()
    fireEvent.click(screen.getByLabelText(/Zaznacz do wydruku: .*WZ\/7\/11\/26/))
    const pasek = screen.getByRole('toolbar', { name: 'Akcje na zaznaczonych' })
    expect(within(pasek).getByText('Zaznaczono 1 dokument')).toBeTruthy()
    const b = within(pasek).getAllByRole('button').filter(x => x.textContent)
    expect(b.map(x => x.textContent)).toEqual(['Zapisz zaznaczone PDF (1)', 'Drukuj zaznaczone (1)'])
    expect(b[1].className).toContain('primary')
  })

  it('gdy serwer nie odda listy — zostaje dotychczasowa lista WZ/WM', async () => {
    mount()
    expect(await screen.findByText('Wystawione WZ / WM')).toBeTruthy()
  })
})
