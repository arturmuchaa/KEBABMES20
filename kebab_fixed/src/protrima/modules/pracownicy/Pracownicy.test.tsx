// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AppCtx, type AppApi, type Cmd } from '../../shell/context'

const api = vi.hoisted(() => Object.fromEntries(['pracownicy', 'zapiszPracownika', 'tydzien', 'rozlicz', 'cofnij', 'historia', 'dodajPotracenie', 'usunPotracenie', 'korektaKg', 'paskiPdfUrl', 'godziny', 'zapiszDni', 'bezKonca'].map(k => [k, vi.fn()])))
const otworz = vi.hoisted(() => vi.fn())
const wz = vi.hoisted(() => ({ stockRaw: vi.fn(), stockFg: vi.fn(), cenyPracownicze: vi.fn(), createManual: vi.fn(), pdfUrl: (id: string) => `/wz/${id}/pdf` }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), zalogaApi: api, wzApi: wz, openDocument: otworz }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => 'online' }))
import { GodzinyModule } from './GodzinyModule'
import { WyplatyModule } from './WyplatyModule'
import { PracownicyModule } from './PracownicyModule'
import { dodajDni } from './model'
import { tenTydzien } from './Tydzien'

const P = { id: 'a', name: 'JAN', fullName: '', role: 'WORKER_GENERAL', active: true, departments: ['magazyn'], payMode: 'hourly', payPeriod: 'weekly', ratePerKg: 0.55, ratePerHour: 30, ratePerDay: 0, saturdayBonusEnabled: false, saturdayBonusPerHour: 5,
  sundayBonusEnabled: false, sundayBonusPerHour: 0, contractType: 'zlecenie', employerCostAmount: 0, crewSize: 1, isWrapper: false, canSignPerformed: false, canSignChecked: true }
const pon = dodajDni(tenTydzien(), -7)
const dz = (n: number, ile: number, x = {}) => ({ data: dodajDni(pon, n), ile, status: 'work', zmiany: ['6:00–14:00'], otwarty: false, rozliczony: false, zwazone: null, korekta: null, ...x })
const O = { id: 'a', nazwa: 'JAN', rola: 'WORKER_GENERAL', aktywny: true, miesiecznie: false, podstawa: 'hours', stawka: 30, dodatekSob: 0, dodatekNd: 0, dni: [dz(0, 8), dz(1, 8)], zalegle: [dz(-10, 10)], rozliczenia: [], potracenia: [], zaleglePotracenia: [], innyAkord: { dni: 0, kg: 0 } }
const OLA = { ...O, id: 'b', nazwa: 'OLA', dni: [dz(0, 8), dz(1, 0, { otwarty: true })], zalegle: [] }
let cmds: Cmd[] = []
const app = { toast: vi.fn(), appRef: { current: null }, scale: 1 } as unknown as AppApi
const mount = (M: typeof WyplatyModule) => render(<AppCtx.Provider value={app}><M active setCtx={vi.fn()} setCmds={c => { cmds = c }} /></AppCtx.Provider>)
const naGodziny = () => fireEvent.click(screen.getByRole('button', { name: /^Na godziny/ }))
const polecenie = (id: string) => React.act(() => { cmds.find(c => c.id === id)!.run!() })
afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  api.pracownicy.mockResolvedValue([P, { ...P, id: 'b', name: 'OLA' }]); api.godziny.mockResolvedValue([]); api.bezKonca.mockResolvedValue([]); api.zapiszDni.mockResolvedValue({ ok: true })
  api.tydzien.mockImplementation(async (od: string) => ({ od, do: od, osoby: [O, OLA] })); api.historia.mockResolvedValue([]); api.paskiPdfUrl.mockImplementation((i: string[]) => i.join()); otworz.mockResolvedValue(undefined)
  api.zapiszPracownika.mockResolvedValue(P); api.dodajPotracenie.mockResolvedValue({})
})

describe('Godziny pracy', () => {
  const pole = async (n: string) => (await screen.findAllByRole('textbox', { name: new RegExp(`^${n}, `) }))[0] as HTMLInputElement
  it('jedno pole na dzień, Enter przechodzi do następnej osoby i zapisuje raz', async () => {
    mount(GodzinyModule); const p = await pole('JAN'); p.focus()
    fireEvent.change(p, { target: { value: '6-14,5, 18-20' } }); fireEvent.keyDown(p, { key: 'Enter' })
    expect(document.activeElement).toBe(await pole('OLA'))
    await waitFor(() => expect(api.zapiszDni).toHaveBeenCalledWith([{ workerId: 'a', workDate: tenTydzien(), status: 'work', zmiany: [{ od: '6', do: '14,5' }, { od: '18', do: '20' }] }]))
    expect(api.zapiszDni).toHaveBeenCalledTimes(1)
  })
  it('zły wpis zostaje w polu i nie idzie na serwer', async () => {
    mount(GodzinyModule); const p = await pole('JAN'); p.focus(); fireEvent.change(p, { target: { value: '6-14, 13-15' } }); fireEvent.blur(p)
    await waitFor(() => expect(p.getAttribute('aria-invalid')).toBe('true')); expect(p.value).toBe('6-14, 13-15'); expect(api.zapiszDni).not.toHaveBeenCalled()
  })
  it('odmowa serwera nie kasuje wpisu', async () => {
    api.zapiszDni.mockRejectedValue(new Error('Dzień jest już rozliczony'))
    mount(GodzinyModule); const p = await pole('JAN'); p.focus(); fireEvent.change(p, { target: { value: '6-14' } }); fireEvent.blur(p)
    await waitFor(() => expect(p.getAttribute('aria-invalid')).toBe('true')); expect(p.value).toBe('6-14')
  })
  it('dzień dla wielu osób pomija te, które już mają wpis', async () => {
    api.godziny.mockResolvedValue([{ workerId: 'b', workDate: tenTydzien(), seq: 1, status: 'off', timeFrom: '', timeTo: '', hours: null, settled: false }])
    mount(GodzinyModule); await pole('JAN'); polecenie('dzien'); const okno = screen.getByRole('dialog')
    fireEvent.change(within(okno).getByLabelText('Godziny'), { target: { value: '6-14' } })
    fireEvent.click(await within(okno).findByRole('button', { name: 'Zapisz: 1 osobę' }))
    await waitFor(() => expect(api.zapiszDni.mock.calls[0][0].map((d: { workerId: string }) => d.workerId)).toEqual(['a']))
  })
})

describe('Wypłaty', () => {
  it('kto ma dzień bez końca, nie jest zaznaczony; reszta idzie z kwotą z ekranu i paskami', async () => {
    api.rozlicz.mockResolvedValue({ rozliczone: [{ id: 's1', workerId: 'a', nazwa: 'JAN', netto: 480 }], bledy: [], razem: 480 })
    mount(WyplatyModule); naGodziny(); expect((await screen.findByRole('checkbox', { name: 'Do wypłaty: JAN' }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: 'Do wypłaty: OLA' }) as HTMLInputElement).checked).toBe(false)
    polecenie('rozlicz'); const b = within(screen.getByRole('dialog', { name: /Rozliczyć 1 osobę/ })).getByRole('button', { name: 'Rozlicz i drukuj paski' })
    fireEvent.click(b); fireEvent.click(b)
    await waitFor(() => expect(otworz).toHaveBeenCalledWith('s1', 'Paski.pdf'))
    expect(api.rozlicz).toHaveBeenCalledTimes(1)
    expect(api.rozlicz).toHaveBeenCalledWith(pon, dodajDni(pon, 6), [{ workerId: 'a', dni: [pon, dodajDni(pon, 1)], potracenia: [], netto: 480 }])
  })
  it('jedna grupa naraz: rozlicza się tylko to, co widać', async () => {
    const ROZ = { ...O, id: 'r', nazwa: 'ROZBIERACZ', rola: 'WORKER_DEBONING', podstawa: 'kg', stawka: 0.5, dni: [dz(0, 1000)], zalegle: [] }
    api.tydzien.mockImplementation(async (od: string) => ({ od, do: od, osoby: [O, ROZ] }))
    mount(WyplatyModule); expect(await screen.findByText('ROZBIERACZ')).toBeTruthy(); expect(screen.queryByText('JAN')).toBeNull()
    polecenie('rozlicz'); expect(within(screen.getByRole('dialog', { name: /Rozliczyć 1 osobę/ })).getByText('ROZBIERACZ')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' })); naGodziny()
    expect(await screen.findByText('JAN')).toBeTruthy(); expect(screen.queryByText('ROZBIERACZ')).toBeNull()
  })
  it('kto ma wypłatę co miesiąc, nie zaznacza się w tygodniu, tylko w miesiącu', async () => {
    api.tydzien.mockImplementation(async (od: string) => ({ od, do: od, osoby: [O, { ...OLA, miesiecznie: true, dni: [dz(0, 8)] }] }))
    mount(WyplatyModule); naGodziny()
    const ola = async () => (await screen.findByRole('checkbox', { name: 'Do wypłaty: OLA' }) as HTMLInputElement).checked
    expect(await ola()).toBe(false); expect(screen.getByText('wypłata co miesiąc')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Miesiąc' }))
    await waitFor(() => { const [od, do_] = api.tydzien.mock.calls[api.tydzien.mock.calls.length - 1]; expect(od).toMatch(/-01$/); expect(dodajDni(do_, 1)).toMatch(/-01$/) })
    expect(await ola()).toBe(true); expect((screen.getByRole('checkbox', { name: 'Do wypłaty: JAN' }) as HTMLInputElement).checked).toBe(false)
  })
  it('zaległy dzień: widać go, dołącza się zaznaczeniem i podnosi kwotę', async () => {
    mount(WyplatyModule); naGodziny(); fireEvent.click(await screen.findByText('JAN'))
    const c = within(screen.getByRole('table', { name: 'Zaległe' })).getByRole('checkbox') as HTMLInputElement
    expect(c.checked).toBe(false); fireEvent.click(c)
    await waitFor(() => expect(screen.getAllByText(/^780,00.zł$/).length).toBeGreaterThan(0))
  })
  it('odmowa dla jednej osoby zostaje na ekranie z nazwiskiem', async () => {
    api.rozlicz.mockResolvedValue({ rozliczone: [], bledy: [{ workerId: 'a', blad: 'Dane zmieniły się od wyświetlenia. Teraz wychodzi 500,00 zł' }], razem: 0 })
    mount(WyplatyModule); naGodziny(); await screen.findByRole('checkbox', { name: 'Do wypłaty: JAN' }); polecenie('rozlicz')
    fireEvent.click(screen.getByRole('button', { name: 'Rozlicz bez druku' }))
    const okno = await screen.findByRole('dialog', { name: 'Nie wszyscy rozliczeni' })
    expect(within(okno).getByText('JAN')).toBeTruthy(); expect(within(okno).getByText(/Teraz wychodzi 500,00/)).toBeTruthy(); expect(otworz).not.toHaveBeenCalled()
  })
  it('zaliczka', async () => {
    mount(WyplatyModule); naGodziny(); fireEvent.click(await screen.findByText('JAN')); fireEvent.click(screen.getByRole('button', { name: 'Zaliczka, dodatek…' }))
    const okno = screen.getByRole('dialog'); fireEvent.change(within(okno).getByLabelText('Kwota'), { target: { value: '300,50' } }); fireEvent.click(within(okno).getByRole('button', { name: 'Zapisz' }))
    await waitFor(() => expect(api.dodajPotracenie).toHaveBeenCalledWith({ workerId: 'a', deductionDate: dodajDni(pon, 6), description: 'Zaliczka', amount: 300.5, kind: 'deduction' }))
  })
})

describe('Kartoteka', () => {
  it('zapis nie gubi pól i nie rusza PIN-u, gdy pusty', async () => {
    mount(PracownicyModule); naGodziny(); fireEvent.click(await screen.findByRole('button', { name: 'JAN' }))
    fireEvent.change(screen.getByLabelText('Stawka'), { target: { value: '31,5' } }); fireEvent.click(screen.getByRole('button', { name: 'Zapisz' }))
    await waitFor(() => expect(api.zapiszPracownika).toHaveBeenCalledTimes(1))
    const [dane, id] = api.zapiszPracownika.mock.calls[0]
    expect(id).toBe('a'); expect(dane).toMatchObject({ name: 'JAN', ratePerHour: 31.5, ratePerKg: 0.55, departments: ['magazyn'], canSignChecked: true, saturdayBonusEnabled: false }); expect('pin' in dane).toBe(false)
  })
  it('kartoteka pokazuje tylko wybraną grupę, a nowa osoba trafia do niej', async () => {
    api.pracownicy.mockResolvedValue([P, { ...P, id: 'r', name: 'ROZBIERACZ', role: 'WORKER_DEBONING' }])
    mount(PracownicyModule); await screen.findByText('ROZBIERACZ'); expect(screen.queryByText('JAN')).toBeNull()
    polecenie('nowy'); expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rozbiór' }).getAttribute('aria-pressed')).toBe('true')
  })
  it('archiwum wysyła tylko zmianę statusu', async () => {
    mount(PracownicyModule); naGodziny(); fireEvent.click(await screen.findByRole('button', { name: 'JAN' })); fireEvent.click(screen.getByRole('button', { name: 'Do archiwum' }))
    await waitFor(() => expect(api.zapiszPracownika).toHaveBeenCalledWith({ active: false }, 'a'))
  })
})

describe('Zakup pracownika', () => {
  beforeEach(() => {
    wz.stockRaw.mockResolvedValue([{ id: 'r1', stock_type: 'raw', name: 'Ćwiartka z kurczaka', internal_batch_no: '900', kg_available: 100, expiry_date: '2026-12-30' }, { id: 'r0', stock_type: 'raw', name: 'Pusta', internal_batch_no: '899', kg_available: 0 }])
    wz.stockFg.mockResolvedValue([]); wz.cenyPracownicze.mockResolvedValue({ partie: { 'raw|r1': { zakup: 4.4, cena: 5.4 } }, ostatnie: {} }); wz.createManual.mockResolvedValue({ id: 'wm1', number: 'WM/1/12/26' })
  })
  it('cena to zakup partii + 1 zł, a zapis tworzy potrącenie na wartość towaru', async () => {
    mount(WyplatyModule); await waitFor(() => expect(cmds.find(c => c.id === 'zakup')?.disabled).toBeFalsy()); polecenie('zakup')
    const okno = screen.getByRole('dialog'); fireEvent.change(within(okno).getByLabelText('Pracownik'), { target: { value: 'a' } })
    fireEvent.click(await within(okno).findByRole('button', { name: /^Dodaj: Ćwiartka/ })); expect(within(okno).queryByText('Pusta')).toBeNull()
    expect((within(okno).getByLabelText(/^Cena:/) as HTMLInputElement).value).toBe('5,40')
    const zapisz = within(okno).getByRole('button', { name: 'Zapisz' }) as HTMLButtonElement
    fireEvent.change(within(okno).getByLabelText(/^Ilość:/), { target: { value: '101' } }); expect(zapisz.disabled).toBe(true)
    fireEvent.change(within(okno).getByLabelText(/^Ilość:/), { target: { value: '10' } }); fireEvent.change(within(okno).getByLabelText(/^Cena:/), { target: { value: '5' } })
    fireEvent.click(zapisz); await waitFor(() => expect(wz.createManual).toHaveBeenCalledTimes(1))
    expect(wz.createManual.mock.calls[0][0]).toMatchObject({ buyer: { name: 'JAN' }, items: [{ stockType: 'raw', stockId: 'r1', qty: 10, price: 5 }], payrollDeduction: { workerId: 'a', amount: 50 } })
    expect(otworz).not.toHaveBeenCalled()
  })
})
