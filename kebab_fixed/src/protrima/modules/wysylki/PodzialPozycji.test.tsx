// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

/** Wybór pozycji na fakturę i WZ (22.12.2026). Dane fikcyjne. */
const fs = vi.hoisted(() => ({ stan: vi.fn(), propozycja: vi.fn(), zlec: vi.fn(), kurs: vi.fn(), pdfUrl: (id: string) => `/fv/${id}` }))
const zal = vi.hoisted(() => ({ get: vi.fn(), wystaw: vi.fn() }))
const przed = vi.hoisted(() => ({ rozklad: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), fakturySubiektApi: fs, zaladunkiApi: zal, przedZaladunkiemApi: przed, carriersApi: { list: () => Promise.resolve([]) }, vatUeApi: { sprawdzKurs: () => Promise.resolve([]) } }))
vi.mock('../../data/store', () => ({ useOrders: () => ({ refresh: () => Promise.resolve() }) }))
import { PapieryKursu } from './PapieryKursu'
import { PUSTA_DECYZJA, grupyPozycji, kgNaFakture, startowaDecyzja, stronaGrupy, uklad, wpiszKg, type PozycjaKursu } from './kurs'

const L = (id: string, rodzaj: string, kg_per_unit: number, qty: number, qty_invoice: number | null = null) => ({ id, rodzaj, nazwa: rodzaj, kg_per_unit, qty, qty_invoice })
const P = { order_id: 'o1', order_no: 'T/1', client_id: 'c1', client_name: 'TESTOWY', wz_status: 'do_wystawienia', kg_zaladowane: 4000, zaladowano: [], wz: [], hdi: [], cmr: [],
  linie: [L('h1', 'TAVUK HINDI', 25, 40), L('m1', 'DANA', 25, 60), L('m2', 'DANA', 15, 100)] } as PozycjaKursu
const F = { id: 'f1', orderId: 'o1', clientName: 'TESTOWY', currency: 'EUR', wdt: true, celKg: 2000, kg: 2000, szt: { h1: 0, m1: 38, m2: 70 }, netValue: 1, status: 'wystawiona', invoiceNo: 'FS 1/12/2026', gross: 1, hasPdf: true, error: '' }
/** Zastępca serwera: wskazane zostają, reszta wypełnia cel po 25 kg z „m1”. */
const licz = async (_k: string, _o: string, cel: number, stale: Record<string, number>) => {
  const szt: Record<string, number> = { h1: 0, m1: 0, m2: 0, ...stale }
  const kg = () => szt.h1 * 25 + szt.m1 * 25 + szt.m2 * 15
  for (const [id, max] of [['m1', 60], ['h1', 40]] as const) if (!(id in stale)) while (szt[id] < max && kg() + 25 <= cel) szt[id]++
  return { szt, kg_fv: kg(), kg_wz: 4000 - kg(), trafiono: kg() === cel }
}
let cmds: Array<{ id: string; disabled?: boolean; run?: () => void }> = []
const mount = async () => { render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><PapieryKursu kursId="k1" active setCmds={c => { cmds = c }} onDone={() => {}} /></AppCtx.Provider>); return within(await screen.findByLabelText('Odbiorca TESTOWY')) }
const issue = () => cmds.find(c => c.id === 'issue')!
const strona = (k: ReturnType<typeof within>, rodzaj: string, s: string) => within(k.getByRole('group', { name: `Gdzie idzie ${rodzaj}` })).getByRole('button', { name: s })
afterEach(cleanup)
beforeEach(() => {
  [fs, zal, przed].forEach(o => Object.values(o).forEach(f => 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockReset()))
  zal.get.mockResolvedValue({ id: 'k1', plate: 'KR 1', finished_at: null, printed_at: null, pozycje: [P] }); fs.kurs.mockResolvedValue([]); zal.wystaw.mockResolvedValue({})
  przed.rozklad.mockImplementation(licz)
  fs.stan.mockResolvedValue({ wlaczone: true, skonfigurowany: true, polaczony: true, podmiot: 'TEST', ostatnio: null })
})

describe('Podział pozycji na fakturę i WZ', () => {
  it('pół na pół, ale tavuk hindi cały na WZ — dokładnie te sztuki idą na dokumenty', async () => {
    const k = await mount()
    expect(k.queryByRole('table')).toBeNull()                       // całość na fakturę: nie ma czego wybierać
    fireEvent.click(k.getByRole('button', { name: 'Podział' }))
    fireEvent.click(strona(k, 'TAVUK HINDI', 'WZ'))
    await waitFor(() => expect(issue().disabled).toBe(false))
    expect(przed.rozklad).toHaveBeenLastCalledWith('k1', 'o1', 2000, { h1: 0 })
    expect((k.getByLabelText('kg na fakturę, TESTOWY') as HTMLInputElement).value).toBe('1500')
    expect(k.getByText(/Z wybranych pozycji i pełnych sztuk wychodzi/)).toBeTruthy()
    issue().run!()
    const okno = within(await screen.findByRole('dialog'))
    expect(okno.getByText(/Brak numeru faktury: TESTOWY/)).toBeTruthy()
    zal.wystaw.mockReturnValue(new Promise(() => {}))
    fireEvent.click(okno.getByRole('button', { name: 'Wystaw bez przewoźnika' }))
    expect(await screen.findByText('Wystawiam dokumenty')).toBeTruthy()   // widać, że program pracuje
    expect(zal.wystaw.mock.calls[0][1]).toEqual([{ order_id: 'o1', cel_kg: 1500, invoice_no: '', hdi_fv: false, szt_fv: { h1: 0, m1: 60, m2: 0 } }])
  })
  it('sztuki jednego rozmiaru można wpisać; „Dzielone” cofa wskazanie', async () => {
    const k = await mount(); fireEvent.click(k.getByRole('button', { name: 'Podział' }))
    fireEvent.click(k.getByRole('button', { name: /^DANA/ }))
    const pole = await k.findByLabelText('Sztuki na fakturę: DANA 15 kg') as HTMLInputElement
    await waitFor(() => expect(pole.value).toBe('0'))
    fireEvent.change(pole, { target: { value: '999' } }); fireEvent.blur(pole)
    await waitFor(() => expect(przed.rozklad).toHaveBeenLastCalledWith('k1', 'o1', 2000, { m2: 100 }))
    fireEvent.click(strona(k, 'DANA', 'Dzielone'))
    await waitFor(() => expect(przed.rozklad).toHaveBeenLastCalledWith('k1', 'o1', 2000, {}))
  })
  it('dopóki sztuki się liczą albo serwer nie odpowiedział, nic nie wystawimy', async () => {
    przed.rozklad.mockRejectedValueOnce(new Error('Brak połączenia'))
    const k = await mount(); fireEvent.click(k.getByRole('button', { name: 'Podział' }))
    await waitFor(() => expect(issue().disabled).toBe(true))
    fireEvent.click(await k.findByRole('button', { name: 'Przelicz ponownie' }))
    await waitFor(() => expect(issue().disabled).toBe(false))
  })
  it('faktura dostaje te same sztuki, a po wystawieniu blokuje wybór', async () => {
    fs.propozycja.mockReturnValue(new Promise(() => {}))
    const k = await mount(); fireEvent.click(k.getByRole('button', { name: 'Podział' })); fireEvent.click(strona(k, 'TAVUK HINDI', 'WZ'))
    const btn = await k.findByRole('button', { name: 'Wystaw fakturę w Subiekcie, TESTOWY' }) as HTMLButtonElement
    await waitFor(() => expect(btn.disabled).toBe(false)); fireEvent.click(btn)
    expect(fs.propozycja).toHaveBeenCalledWith('k1', 'o1', 1500, { h1: 0, m1: 60, m2: 0 })
    cleanup(); fs.kurs.mockResolvedValue([F]); przed.rozklad.mockClear()
    const k2 = await mount()
    await waitFor(() => expect((k2.getByLabelText('Nr faktury, TESTOWY') as HTMLInputElement).value).toBe('FS 1/12/2026'))
    expect((k2.getByLabelText('kg na fakturę, TESTOWY') as HTMLInputElement).value).toBe('2000')
    expect((strona(k2, 'TAVUK HINDI', 'WZ') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true')
    expect((strona(k2, 'DANA', 'WZ') as HTMLButtonElement).disabled).toBe(true)
    expect(przed.rozklad).not.toHaveBeenCalled()
    await waitFor(() => expect(issue().disabled).toBe(false))
  })
  it('starsza faktura bez sztuk: kilogramy z faktury, sztuki liczy serwer, bez zapętlenia', async () => {
    fs.kurs.mockResolvedValue([{ ...F, szt: null, celKg: 2010, kg: 2000 }]); await mount()
    await waitFor(() => expect(issue().disabled).toBe(false))
    await new Promise(r => setTimeout(r, 500))
    expect(przed.rozklad).toHaveBeenCalledTimes(1)
  })
  it('kilku klientów na aucie: linijki, szczegóły tylko tam, gdzie dzielimy, i u jednego naraz', async () => {
    zal.get.mockResolvedValue({ id: 'k1', plate: 'KR 1', finished_at: null, printed_at: null, pozycje: [P, { ...P, order_id: 'o2', client_name: 'DRUGI' }, { ...P, order_id: 'o3', client_name: 'TRZECI' }, { ...P, order_id: 'o4', client_name: 'CZWARTY' }] })
    fs.kurs.mockResolvedValue([{ ...F, orderId: 'o3', status: 'w_toku', invoiceNo: '' }, { ...F, id: 'f4', orderId: 'o4', status: 'czeka', invoiceNo: '' }])
    const k = await mount(), k2 = within(screen.getByLabelText('Odbiorca DRUGI'))
    expect(screen.queryByLabelText(/^kg na fakturę/)).toBeNull()
    expect(within(screen.getByLabelText('Odbiorca TRZECI')).getByText('Subiekt wystawia…')).toBeTruthy()
    expect(within(screen.getByLabelText('Odbiorca CZWARTY')).getByText('W kolejce')).toBeTruthy()
    fireEvent.click(k.getByRole('button', { name: 'Podział' }))
    fireEvent.click(strona(k, 'TAVUK HINDI', 'WZ'))
    await waitFor(() => expect((k.getByLabelText('kg na fakturę, TESTOWY') as HTMLInputElement).value).toBe('1500'))
    fireEvent.click(k2.getByRole('button', { name: 'Podział' }))
    expect(k.queryByRole('table')).toBeNull(); expect(k2.getByRole('table')).toBeTruthy()
    expect(k.getByText(/na fakturę 1\s?500 kg, na WZ 2\s?500 kg; w całości na WZ: TAVUK HINDI/)).toBeTruthy()
    fireEvent.click(k2.getByRole('button', { name: 'Całość na WZ' }))
    expect(k2.queryByRole('table')).toBeNull(); expect(k2.getByText('bez faktury')).toBeTruthy()
  })
  it('biuro widzi, że magazyn zmniejszył karton przy załadunku', async () => {
    zal.get.mockResolvedValue({ id: 'k1', plate: 'KR 1', finished_at: null, printed_at: null, pozycje: [{ ...P, ujecia: [{ id: 'u1', cartonNo: '000931', tryb: 'dorob', qty: 3, kgPerUnit: 25, recipeName: 'HINDI', decyzja: 'zmniejszony', gdzie: 'zaladunek', rozliczone: null, rozliczyl: 'Magazynier' }] }] })
    await mount()
    expect(screen.getByRole('status', { name: 'Kartony TESTOWY' }).textContent).toMatch(/Karton 000931: zmniejszony przy załadunku o 3 × HINDI 25 kg.*Czeka na nową kartkę i ważenie/)
  })
  it('zapisany podział wraca ze wskazaniami; zmiana kilogramów ich nie gubi', () => {
    const p = { ...P, kg_fv_podzial: 2000, linie: P.linie!.map(l => ({ ...l, qty_invoice: F.szt[l.id as 'h1'] })) }
    const d = startowaDecyzja(p), [hindi, dana] = grupyPozycji(p)
    expect([kgNaFakture(p, d), stronaGrupy(hindi, d), stronaGrupy(dana, d), uklad(p, d)]).toEqual([2000, 'wz', 'dziel', 'podzial'])
    expect(wpiszKg(p, d, 'fv', '1000')).toMatchObject({ stale: { h1: 0 }, szt: undefined })
    expect(startowaDecyzja({ ...P, kg_fv_podzial: null })).toEqual(PUSTA_DECYZJA)
  })
})
