// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

/** Faktury z papierów kursu przez Subiekta (22.12.2026). Dane fikcyjne. */
const fs = vi.hoisted(() => ({ stan: vi.fn(), polacz: vi.fn(), propozycja: vi.fn(), zlec: vi.fn(), kurs: vi.fn(), anuluj: vi.fn(), rozstrzygnij: vi.fn(), zalozTowary: vi.fn(), pdfPonownie: vi.fn(), pdfUrl: (id: string) => `/fv/${id}` }))
const strona = vi.hoisted(() => vi.fn(() => Promise.resolve({ ok: true })))
const ustawCene = vi.hoisted(() => vi.fn(() => Promise.resolve({ ok: true })))
const JOG = vi.hoisted(() => ({ id: 'j1', nazwa: 'Jogurt', jednostka: 'szt', symbol: 'JOGURT', nazwaFaktury: 'Jogurt', vat: null }))
const zal = vi.hoisted(() => ({ get: vi.fn(), wystaw: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), fakturySubiektApi: fs, zaladunkiApi: zal, towaryApi: { ustawStrone: strona, ustawCene, list: () => Promise.resolve([JOG]) }, carriersApi: { list: () => Promise.resolve([]) }, vatUeApi: { sprawdzKurs: () => Promise.resolve([]) } }))
vi.mock('../../data/store', () => ({ useOrders: () => ({ refresh: () => Promise.resolve() }) }))
import { PapieryKursu } from './PapieryKursu'
import { papieryPozycji } from './kurs'

const KURS = { id: 'k1', plate: 'KR 1', finished_at: null, printed_at: null, pozycje: [
  { order_id: 'o1', order_no: 'T/1', client_id: 'c1', client_name: 'TESTOWY GMBH', wz_status: 'do_wystawienia', kg_zaladowane: 1000, zaladowano: [], wz: [], hdi: [], cmr: [] }] }
const F = { id: 'f1', orderId: 'o1', clientName: 'TESTOWY GMBH', currency: 'EUR', wdt: true, celKg: 600, kg: 600, netValue: 1920, status: 'wystawiona', invoiceNo: 'FS 1/12/2026', gross: 1920, hasPdf: true, error: '' }
const PROP = { clientName: 'TESTOWY GMBH', currency: 'EUR', wdt: true, powod: '', terminDni: 7, kg: 1000, lines: [
  { productTypeId: 't1', recipeId: 'r1', name: 'MIX CZERWONA', invoiceName: 'Kebab mrożony kurczak / Frozen kebab chicken', kg: 600, price: 3.2 }, { productTypeId: 't2', recipeId: 'r1', name: 'YAPRAK CZERWONA', invoiceName: 'Kebab mrożony yaprak / Frozen kebab yaprak', kg: 400, price: null }] }
let cmds: Array<{ id: string; disabled?: boolean }> = []
const mount = () => render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><PapieryKursu kursId="k1" active setCmds={c => { cmds = c }} onDone={() => {}} /></AppCtx.Provider>)
const wystawBtn = () => screen.findByRole('button', { name: 'Wystaw fakturę w Subiekcie, TESTOWY GMBH' }) as Promise<HTMLButtonElement>
afterEach(cleanup)
beforeEach(() => {
  [fs, zal].forEach(o => Object.values(o).forEach(f => 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockReset()))
  zal.get.mockResolvedValue(KURS); fs.kurs.mockResolvedValue([]); fs.propozycja.mockResolvedValue(PROP); fs.zlec.mockResolvedValue(F)
  fs.stan.mockResolvedValue({ wlaczone: true, skonfigurowany: true, polaczony: true, podmiot: 'TEST', ostatnio: null })
})

describe('Faktura w Subiekcie', () => {
  it('zły wydruk: PDF można pobrać z Subiekta jeszcze raz, bez nowej faktury', async () => {
    fs.kurs.mockResolvedValue([F]); fs.pdfPonownie.mockResolvedValue({ ...F, pdfCzeka: true })
    mount(); const b = await screen.findByRole('button', { name: 'Pobierz PDF ponownie' })
    fs.kurs.mockResolvedValue([{ ...F, pdfCzeka: true }]); fireEvent.click(b)
    await waitFor(() => expect(fs.pdfPonownie).toHaveBeenCalledWith('f1'))
    expect(await screen.findByText('Subiekt przygotowuje PDF…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Pobierz PDF ponownie' })).toBeNull(); expect(fs.zlec).not.toHaveBeenCalled()
  })
  it('ceny z cennika, brakującą trzeba wpisać; ceny zapamiętują się przy kliencie', async () => {
    mount(); fireEvent.click(await wystawBtn())
    const okno = await screen.findByRole('dialog')
    const zlec = await within(okno).findByRole('button', { name: 'Wystaw w Subiekcie' }) as HTMLButtonElement
    expect((await within(okno).findByLabelText('Cena za kg: MIX CZERWONA') as HTMLInputElement).value).toBe('3,20')
    expect(zlec.disabled).toBe(true)
    expect(within(okno).getByText('Kebab mrożony yaprak / Frozen kebab yaprak')).toBeTruthy()
    fireEvent.change(within(okno).getByLabelText('Cena za kg: YAPRAK CZERWONA'), { target: { value: '4' } })
    expect(within(okno).getByText(/^3\s?520,00 €$/)).toBeTruthy()
    fireEvent.click(zlec); fireEvent.click(zlec)
    await waitFor(() => expect(fs.zlec).toHaveBeenCalledTimes(1))
    expect(fs.zlec).toHaveBeenCalledWith('k1', 'o1', 1000, 'EUR', [
      { productTypeId: 't1', recipeId: 'r1', price: 3.2, zapisz: true }, { productTypeId: 't2', recipeId: 'r1', price: 4, zapisz: true }], { gotowka: false, terminDni: 7 })
  })
  it('część fakturowa na dwóch fakturach: wpisana pierwsza, druga bierze resztę, jedno zlecenie', async () => {
    fs.propozycja.mockResolvedValue({ ...PROP, lines: [PROP.lines[0]], faktury: [{ kg: 250, numer: '', lines: [{ ...PROP.lines[0], kg: 250 }] }, { kg: 350, numer: '', lines: [{ ...PROP.lines[0], kg: 350 }] }] })
    mount(); await wystawBtn()
    fireEvent.click(screen.getByRole('button', { name: 'Podziel na dwie faktury, TESTOWY GMBH' }))
    const p1 = screen.getByLabelText('kg na fakturze 1, TESTOWY GMBH') as HTMLInputElement
    for (const zle of ['', '0', '1000', '-5']) { fireEvent.change(p1, { target: { value: zle } }); expect((await wystawBtn()).disabled).toBe(true) }
    fireEvent.change(p1, { target: { value: '250' } })
    fireEvent.click(await wystawBtn())
    const okno = await screen.findByRole('dialog')
    expect(fs.propozycja).toHaveBeenLastCalledWith('k1', 'o1', 1000, undefined, [250, 750])
    expect(await within(okno).findByText('Faktura 2', { selector: 'th' })).toBeTruthy()
    expect(within(okno).getByText(/^1\s?120,00 €$/)).toBeTruthy()
    fireEvent.click(within(okno).getByRole('button', { name: 'Wystaw 2 faktury w Subiekcie' }))
    await waitFor(() => expect(fs.zlec).toHaveBeenCalledTimes(1))
    expect(fs.zlec.mock.calls[0].slice(6)).toEqual([undefined, [250, 750]])
  })
  it('druga faktura nie powstała: kilogramy zostają zamknięte, ponowić można tylko ją albo dopisać numer', async () => {
    fs.kurs.mockResolvedValue([{ ...F, status: 'blad', invoiceNo: 'FS 1/01/2027', error: 'Faktura 2 z 2: odmowa', czesci: [
      { id: 'f1', kg: 250, status: 'wystawiona', invoiceNo: 'FS 1/01/2027', hasPdf: true, pdfCzeka: false }, { id: 'f2', kg: 350, status: 'blad', invoiceNo: '', hasPdf: false, pdfCzeka: false }] }])
    mount(); expect(await wystawBtn()).toBeTruthy()
    const nr = screen.getByLabelText('Nr faktury, TESTOWY GMBH') as HTMLInputElement
    await waitFor(() => expect(nr.value).toBe('FS 1/01/2027'))
    expect(screen.getByText('faktury gotowe: 1 z 2')).toBeTruthy(); expect(nr.readOnly).toBe(false)
    expect((screen.getByLabelText('kg na fakturę, TESTOWY GMBH').closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    fireEvent.change(nr, { target: { value: 'FS 1/01/2027, FS 9/01/2027' } })
    await waitFor(() => expect(nr.value).toBe('FS 1/01/2027, FS 9/01/2027'))
  })
  it('obie wystawione: dwa numery w papierach i dwa PDF-y do druku', async () => {
    fs.pdfPonownie.mockResolvedValue(F)
    fs.kurs.mockResolvedValue([{ ...F, invoiceNo: 'FS 1/01/2027, FS 2/01/2027', czesci: [
      { id: 'f1', kg: 250, status: 'wystawiona', invoiceNo: 'FS 1/01/2027', hasPdf: true, pdfCzeka: false }, { id: 'f2', kg: 350, status: 'wystawiona', invoiceNo: 'FS 2/01/2027', hasPdf: true, pdfCzeka: false }] }])
    mount()
    await waitFor(() => expect((screen.getByLabelText('Nr faktury, TESTOWY GMBH') as HTMLInputElement).value).toBe('FS 1/01/2027, FS 2/01/2027'))
    fireEvent.click(screen.getByRole('button', { name: 'FS 2/01/2027: Pobierz PDF ponownie' }))
    expect(fs.pdfPonownie).toHaveBeenCalledWith('f2')
    expect(papieryPozycji({ wz: [], hdi: [], cmr: [], client_id: 'c1', client_name: 'X', faktura: { id: 'f1', number: 'FS 1' }, faktury: [{ id: 'f2', number: 'FS 2' }] }).map(p => p.numer)).toEqual(['FS 1', 'FS 2'])
  })
  it('płatność: termin można zmienić albo wybrać gotówkę', async () => {
    fs.propozycja.mockResolvedValue({ ...PROP, lines: [PROP.lines[0]] })
    mount(); fireEvent.click(await wystawBtn())
    const dni = await screen.findByLabelText('Termin płatności w dniach') as HTMLInputElement
    const zlec = screen.getByRole('button', { name: 'Wystaw w Subiekcie' }) as HTMLButtonElement
    expect(dni.value).toBe('7')
    for (const zle of ['', '-1', '366', '1,5']) { fireEvent.change(dni, { target: { value: zle } }); expect(zlec.disabled).toBe(true) }
    fireEvent.change(dni, { target: { value: '21' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gotówka' }))
    expect(screen.queryByLabelText('Termin płatności w dniach')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Przelew' }))
    expect((screen.getByLabelText('Termin płatności w dniach') as HTMLInputElement).value).toBe('21')
    fireEvent.click(screen.getByRole('button', { name: 'Gotówka' })); fireEvent.click(zlec)
    await waitFor(() => expect(fs.zlec.mock.calls[0][5]).toEqual({ gotowka: true, terminDni: 0 }))
  })
  it('zmiana waluty czyści ceny z drugiej waluty', async () => {
    mount(); fireEvent.click(await wystawBtn())
    const p = await screen.findByLabelText('Cena za kg: MIX CZERWONA') as HTMLInputElement
    fireEvent.click(screen.getByRole('button', { name: 'PLN' }))
    expect(p.value).toBe('')
  })
  it('numer i kilogramy z faktury wchodzą do papierów i są zablokowane', async () => {
    fs.kurs.mockResolvedValue([F]); mount()
    await waitFor(async () => expect((await screen.findByLabelText('Nr faktury, TESTOWY GMBH') as HTMLInputElement).value).toBe('FS 1/12/2026'))
    const kg = screen.getByLabelText('kg na fakturę, TESTOWY GMBH') as HTMLInputElement
    expect(kg.value).toBe('600')
    expect(kg.closest('fieldset')!.disabled).toBe(true)
    expect(cmds.find(c => c.id === 'issue')!.disabled).toBe(false)
  })
  it('uwaga programu przy wystawionej fakturze jest widoczna', async () => {
    fs.kurs.mockResolvedValue([{ ...F, error: 'Wycofaj w Subiekcie skutek magazynowy tej faktury' }]); mount()
    expect(await screen.findByText(/Wycofaj w Subiekcie skutek/)).toBeTruthy()
  })
  it('dopóki Subiekt wystawia, kompletu nie można wystawić', async () => {
    fs.kurs.mockResolvedValue([{ ...F, status: 'w_toku', invoiceNo: '' }]); mount()
    await screen.findByText('Subiekt wystawia…')
    expect(cmds.find(c => c.id === 'issue')!.disabled).toBe(true)
  })
  it('niepewna faktura: numer z Subiekta albo potwierdzenie, że jej nie ma', async () => {
    fs.kurs.mockResolvedValue([{ ...F, status: 'do_sprawdzenia', invoiceNo: '', error: 'Zgasł prąd' }]); fs.rozstrzygnij.mockResolvedValue(F); mount()
    fireEvent.click(await screen.findByRole('button', { name: /Sprawdź fakturę w Subiekcie/ }))
    const jest = screen.getByRole('button', { name: 'Jest, zapisz numer' }) as HTMLButtonElement
    expect(jest.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Numer z Subiekta'), { target: { value: 'FS 9/12/2026' } })
    fireEvent.change(screen.getByLabelText('Kwota brutto (EUR)'), { target: { value: '1 920,00' } })
    fireEvent.click(jest)
    await waitFor(() => expect(fs.rozstrzygnij).toHaveBeenCalledWith('f1', 'FS 9/12/2026', 1920))
  })
  it('błąd Subiekta widać i można ponowić; niepołączony Subiekt blokuje przycisk', async () => {
    fs.kurs.mockResolvedValue([{ ...F, status: 'blad', invoiceNo: '', error: 'Nie ma klienta o tym NIP' }])
    fs.stan.mockResolvedValue({ wlaczone: true, skonfigurowany: true, polaczony: false, podmiot: '', ostatnio: null }); mount()
    expect(await screen.findByText(/Nie ma klienta o tym NIP/)).toBeTruthy()
    expect((await wystawBtn()).disabled).toBe(true)
  })
  it('bez połączenia z Subiektem papiery działają jak dotąd', async () => {
    fs.stan.mockResolvedValue({ wlaczone: true, skonfigurowany: false, polaczony: false, podmiot: '', ostatnio: null }); mount()
    await screen.findByRole('button', { name: 'Połącz Subiekta' })
    expect(screen.queryByRole('button', { name: /Wystaw fakturę w Subiekcie/ })).toBeNull()
    expect((screen.getByLabelText('Nr faktury, TESTOWY GMBH') as HTMLInputElement).readOnly).toBe(false)
  })
  it('przed włączeniem na serwerze nic o Subiekcie nie widać', async () => {
    fs.stan.mockResolvedValue({ wlaczone: false, skonfigurowany: true, polaczony: true, podmiot: '', ostatnio: null }); mount()
    await screen.findByLabelText('Nr faktury, TESTOWY GMBH')
    await waitFor(() => expect(fs.stan).toHaveBeenCalled())
    expect(screen.queryByText(/Subiek/)).toBeNull()
  })
  it('PDF faktury jest w komplecie do druku', () => {
    const p = papieryPozycji({ ...KURS.pozycje[0], faktura: { id: 'f1', number: 'FS 1/12/2026' } })
    expect(p).toMatchObject([{ key: 'fv-f1', etykieta: 'Faktura', numer: 'FS 1/12/2026', url: '/fv/f1' }])
  })
})

describe('Inne towary w papierach kursu (24.12.2026)', () => {
  const Z_JOGURTEM = { ...KURS, pozycje: [{ ...KURS.pozycje[0], towary: [{ id: 'p1', nazwa: 'Jogurt naturalny', jednostka: 'szt', ilosc: 20, strona: 'fv' }] }] }
  it('domyślnie na fakturę; biuro przenosi na WZ; przy całości na WZ nie ma wyboru', async () => {
    zal.get.mockResolvedValue(Z_JOGURTEM); mount()
    const g = await screen.findByRole('group', { name: 'Jogurt naturalny: faktura czy WZ' })
    expect(within(g).getByRole('button', { name: 'Faktura' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(g).getByRole('button', { name: 'WZ' }))
    await waitFor(() => expect(strona).toHaveBeenCalledWith('o1', 'k1', { p1: 'wz' }))
    expect(within(g).getByRole('button', { name: 'WZ' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Całość na WZ' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Jogurt naturalny: faktura czy WZ' })).toBeNull())
    expect(within(screen.getByRole('group', { name: 'Inne towary, TESTOWY GMBH' })).getByText('na WZ')).toBeTruthy()
  })
  it('na fakturze liczy się za sztukę, nie za kilogram', async () => {
    fs.propozycja.mockResolvedValue({ ...PROP, lines: [PROP.lines[0], { productTypeId: 'towar', recipeId: 'j1', name: 'Jogurt naturalny', invoiceName: 'Jogurt naturalny', kg: 0, ilosc: 20, jm: 'szt', price: 4.5 }] })
    mount(); fireEvent.click(await wystawBtn())
    const okno = await screen.findByRole('dialog')
    expect((await within(okno).findByLabelText('Cena za szt: Jogurt naturalny') as HTMLInputElement).value).toBe('4,50')
    expect(within(okno).getByText('20 szt')).toBeTruthy()
    expect(within(okno).getByText(/^2\s?010,00 €$/)).toBeTruthy()
  })
})

describe('Zakładanie towaru w Subiekcie i marża (24.12.2026)', () => {
  it('pyta przed założeniem; nazwę wpisuje biuro, VAT trzeba wybrać', async () => {
    fs.kurs.mockResolvedValue([{ ...F, status: 'blad', invoiceNo: '', error: 'W Subiekcie nie ma jeszcze: Jogurt', brakTowarow: ['JOGURT'] }]); fs.zalozTowary.mockResolvedValue(F)
    mount(); fireEvent.click(await screen.findByRole('button', { name: 'Załóż w Subiekcie…' }))
    const okno = await screen.findByRole('dialog', { name: /Założyć towar w Subiekcie/ })
    const zaloz = within(okno).getByRole('button', { name: 'Załóż i wystaw fakturę' }) as HTMLButtonElement
    fireEvent.change(await within(okno).findByLabelText('Nazwa w Subiekcie: Jogurt'), { target: { value: 'Jogurt grecki' } })
    expect(zaloz.disabled).toBe(true)
    fireEvent.click(within(okno).getByRole('button', { name: '5 %' }))
    fireEvent.click(zaloz); fireEvent.click(zaloz)
    await waitFor(() => expect(fs.zalozTowary).toHaveBeenCalledTimes(1))
    expect(fs.zalozTowary).toHaveBeenCalledWith('f1', 1000, [{ id: 'j1', nazwa: 'Jogurt grecki', vat: 5 }], undefined)
  })
  it('WZ poniżej zakupu: ostrzega przy towarze i przed wystawieniem, poprawka ceny je zdejmuje', async () => {
    zal.get.mockResolvedValue({ ...KURS, pozycje: [{ ...KURS.pozycje[0], towary: [{ id: 'p1', towar_id: 'j1', nazwa: 'Jogurt', jednostka: 'szt', ilosc: 20, strona: 'wz', cena: 4, waluta: 'EUR', zakup: 5 }] }] })
    mount(); fireEvent.click(await screen.findByRole('button', { name: 'Całość na WZ' }))
    expect(await screen.findByText('poniżej zakupu (5,00 €)')).toBeTruthy()
    React.act(() => { (cmds.find(c => c.id === 'issue') as unknown as { run: () => void }).run() })
    expect(within(screen.getByRole('dialog')).getByText(/Jogurt po 4,00 €, zakup 5,00/)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Wróć' }))
    const pole = screen.getByLabelText('Cena na WZ: Jogurt'); fireEvent.change(pole, { target: { value: '6,25' } }); fireEvent.blur(pole)
    await waitFor(() => expect(ustawCene).toHaveBeenCalledWith('o1', 'j1', 6.25))
    expect(screen.getByText('marża 20 %, zakup 5,00 €')).toBeTruthy()
  })
  it('faktura też pokazuje sprzedaż poniżej zakupu', async () => {
    fs.propozycja.mockResolvedValue({ ...PROP, lines: [{ productTypeId: 'towar', recipeId: 'j1', name: 'Jogurt', invoiceName: 'Jogurt', kg: 0, ilosc: 20, jm: 'szt', price: 4, zakup: { PLN: 20, EUR: 5 } }] })
    mount(); fireEvent.click(await wystawBtn())
    expect(await screen.findByText('poniżej zakupu (5,00 €)')).toBeTruthy()
  })
})
