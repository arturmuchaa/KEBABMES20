// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PozycjaSztuk, WyjazdSztuk } from '@/lib/api'

const api = vi.hoisted(() => ({ wyjazdy: vi.fn(), wyjazdSkan: vi.fn(), wyjazdPartia: vi.fn(), wyjazdBezPartii: vi.fn(), wyjazdCofnij: vi.fn(), wyjazdTowar: vi.fn(), wyjazdIlosc: vi.fn(), wyjazdZaladowane: vi.fn() }))
const gong = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async o => ({ ...(await o() as object), magazynApi: api }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => 'online' }))
vi.mock('../dzwiek', () => ({ grajDostawa: gong, grajBlad: vi.fn(), grajInny: vi.fn() }))
import { EkranWyjazdu } from './EkranWyjazdu'
import { PaskiWyjazdow } from './PasekWyjazdu'
import { useWyjazdy } from './useWyjazdy'

const poz = (p: Partial<PozycjaSztuk> = {}): PozycjaSztuk => ({ id: 'p1', product_type_id: 'pt', recipe_id: 'r', rodzaj: 'KEBAB UDO', receptura: 'WROCŁAW', kg_per_unit: 50, qty: 2, bez_partii: 0, gotowe: 0, wybrane: [],
  zrodla: [{ goods_id: 'g1', pallet_id: null, partia: '281226 802', karton: '', szt: 5, obcy: '', tuleja: '' }], na_stanie: 5, ...p })
const W = (p: Partial<WyjazdSztuk> = {}): WyjazdSztuk => ({ id: 'w1', client_id: 'c', klient: 'ALFA DONER', data: '2027-01-04', plate: 'KR 1TEST', uwagi: '', faktura: 'pozniej', status: 'wyslany', cudze: false, zaladowal: '',
  order_id: null, order_no: null, loading_id: null, pozycje: [poz()], towary: [], zmiany: [], dzwonek: 'w1:0', szt: 2, kg: 100, czeka_na_partie: false, dokumenty: null, ...p })
const pelna = poz({ gotowe: 2, wybrane: [{ id: 'x', goods_id: 'g1', pallet_id: null, unit_id: null, qty: 2, partia: '281226 802', karton: '' }] })
const ekran = (w: WyjazdSztuk, p = {}) => { const f = { onZobaczone: vi.fn(), onAlarm: vi.fn(), onZmiana: vi.fn(), onKoniec: vi.fn() }; render(<EkranWyjazdu wyjazd={w} zmieniony={false} {...f} {...p} />); return f }

beforeEach(() => { localStorage.clear(); Object.values(api).forEach(x => x.mockReset()); gong.mockReset() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('wyjazd sztuk na HMI', () => {
  it('wybór partii bierze brakujące sztuki, a komplet pozwala załadować bez pytania', async () => {
    api.wyjazdPartia.mockResolvedValue(W({ pozycje: [pelna] }))
    api.wyjazdZaladowane.mockResolvedValue(W({ status: 'zaladowany', dokumenty: { wm: 'WM/3/01/27', hdi: '4/1/27' } }))
    ekran(W())
    fireEvent.click(screen.getByRole('button', { name: /281226 802/ }))
    await waitFor(() => expect(api.wyjazdPartia).toHaveBeenCalledWith('w1', 'p1', expect.objectContaining({ goods_id: 'g1', pallet_id: null }), 2))
    fireEvent.click(await screen.findByRole('button', { name: 'Załadowane' }))
    expect(await screen.findByText('WM/3/01/27')).toBeTruthy()
    expect(api.wyjazdZaladowane).toHaveBeenCalledWith('w1', false)
  })

  it('niepełny wyjazd najpierw pyta i mówi, czego brakuje', async () => {
    api.wyjazdZaladowane.mockResolvedValue(W({ status: 'zaladowany' }))
    ekran(W({ szt: 3, pozycje: [pelna, poz({ id: 'p2', kg_per_unit: 80, qty: 1 })], towary: [{ id: 't', towar_id: 't', nazwa: 'BUŁKI', jednostka: 'szt', ilosc: 120, jest: false, klienta: true }] }))
    fireEvent.click(screen.getByRole('button', { name: /^Załadowane \(brakuje: 1 szt\. kebabu, BUŁKI\)/ }))
    expect(api.wyjazdZaladowane).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Tak, auto jedzie' }))
    await waitFor(() => expect(api.wyjazdZaladowane).toHaveBeenCalledWith('w1', true))
  })

  it('magazyn zmienia ilość tylko z powodem', async () => {
    api.wyjazdIlosc.mockResolvedValue(W({ szt: 1, pozycje: [poz({ qty: 1 })] }))
    ekran(W())
    fireEvent.click(screen.getByRole('button', { name: 'Zmień ilość' }))
    const okno = within(screen.getByRole('dialog'))
    fireEvent.click(okno.getByRole('button', { name: 'Mniej' }))
    const zapisz = okno.getByRole('button', { name: /Zapisz/ }) as HTMLButtonElement
    expect(zapisz.disabled).toBe(true)
    fireEvent.click(okno.getByRole('button', { name: 'Nie mogę znaleźć' })); fireEvent.click(zapisz)
    await waitFor(() => expect(api.wyjazdIlosc).toHaveBeenCalledWith('w1', 'p1', 1, 'Nie mogę znaleźć'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('sztuka z kartonu: pyta z którego i na końcu mówi, że karton jest do poprawy', async () => {
    const zKartonu = poz({ gotowe: 2, wybrane: [{ id: 'x', goods_id: 'g1', pallet_id: 'k1', unit_id: 'u', qty: 2, partia: '281226 802', karton: '001432' }] })
    api.wyjazdSkan.mockResolvedValueOnce({ result: 'KTORY_KARTON', kg: 50, partia: '281226 802', miejsca: [{ pallet_id: '', karton: '', szt: 3 }, { pallet_id: 'k1', karton: '001432', szt: 3 }] })
      .mockResolvedValueOnce({ result: 'OK', wyjazd: W({ pozycje: [zKartonu] }) })
    api.wyjazdZaladowane.mockResolvedValue(W({ status: 'zaladowany', pozycje: [zKartonu] }))
    ekran(W())
    const pole = screen.getByPlaceholderText(/Skanuj etykietę/)
    fireEvent.change(pole, { target: { value: 'U|0123456789abcdef0123' } }); fireEvent.keyDown(pole, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: /Karton 001432/ }))
    await waitFor(() => expect(api.wyjazdSkan).toHaveBeenLastCalledWith('w1', 'U|0123456789abcdef0123', 'k1'))
    fireEvent.click(await screen.findByRole('button', { name: 'Załadowane' }))
    expect((await screen.findByRole('status')).textContent).toContain('001432: zabrano 2 szt.')
  })

  it('zmianę biura trzeba potwierdzić', () => {
    const f = ekran(W({ dzwonek: 'w1:7', zmiany: [{ id: 7, skad: 'biuro', kto: 'Biuro', opis: 'WROCŁAW 50 kg: 1 → 2 szt.', kiedy: '2027-01-04T05:00:00Z' }] }), { zmieniony: true })
    expect(screen.getByRole('alert').textContent).toContain('1 → 2 szt.')
    f.onZobaczone.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Rozumiem' }))
    expect(f.onZobaczone).toHaveBeenCalledWith('w1:7')
  })

  it('gong: nowy wyjazd dzwoni co 30 s do obejrzenia, zmiana biura dzwoni od nowa', async () => {
    vi.useFakeTimers()
    api.wyjazdy.mockResolvedValue({ sztuki: [W()], auta: [] })
    const { result } = renderHook(() => useWyjazdy())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(gong).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(gong).toHaveBeenCalledTimes(2)
    act(() => result.current.zobaczone('w1:0'))
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(gong).toHaveBeenCalledTimes(2)
    api.wyjazdy.mockResolvedValue({ sztuki: [W({ dzwonek: 'w1:9' })], auta: [] })
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(gong).toHaveBeenCalledTimes(3)
    expect(result.current.nowe.map(x => x.id)).toEqual(['w1'])
  })

  it('pasek auta pokazuje kolejność załadunku', () => {
    const onAuto = vi.fn()
    const a = { vehicle_id: 'v', id: 'z1', auto: 'TIR', plate: 'KR 2TEST', uwagi: 'rampa 2', wezwal: '', wezwano_at: '', odebral: '', odebrano_at: null, zamowienia: ['ALFA', 'BETA', 'GAMMA'].map(k => ({ id: k, numer: k, klient: k, szt: 1, kg: 1 })) }
    render(<PaskiWyjazdow auta={[a]} sztuki={[W()]} nowe={[]} wszystkie={false} otwarty="" onAuto={onAuto} onWyjazd={vi.fn()} />)
    const pasek = screen.getByTestId('pasek-wyjazdu')
    expect(pasek.textContent).toContain('1. ALFA, 2. BETA, 3. GAMMA (rampa 2)')
    fireEvent.click(pasek); expect(onAuto).toHaveBeenCalledWith(a)
  })
})
