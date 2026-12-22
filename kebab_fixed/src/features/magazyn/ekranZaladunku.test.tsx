// @vitest-environment jsdom
/**
 * Załadunek na kiosku magazynu.
 *
 * Pilnuje dwóch rzeczy, które kosztowały już produkcję:
 * 1. skan poza kolejnością OSTRZEGA, ale palety NIE odrzuca (21.09.2026),
 * 2. odmowa niesie KOD z backendu, nie zdanie.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act, within } from '@testing-library/react'

const s = vi.hoisted(() => ({
  migawka: null as any, wynik: null as any, odmowa: null as any,
  skany: [] as string[], dodane: [] as string[],
  finalize: vi.fn(),
  state: vi.fn(), scan: vi.fn(), zmniejsz: vi.fn(), wazenie: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  vehicleLoadingApi: {
    state: () => s.state(),
    addOrder: (_v: string, id: string) => { s.dodane.push(id); return Promise.resolve(s.migawka) },
    removeOrder: () => Promise.resolve(s.migawka),
  },
  palletScanApi: {
    scan: (kod: string, ...args: unknown[]) => {
      s.skany.push(kod)
      return s.scan(kod, ...args)
    },
    activeLoading: () => Promise.resolve([
      { id: 'nazar', orderNo: 'NAZAR/Z/4/09/26', clientName: 'NAZAR', deliveryDate: null,
        orderStatus: 'confirmed', totalPallets: 2, loadedPallets: 0, coldPallets: 2, createdPallets: 0 },
    ]),
    finalizeLoading: s.finalize,
  },
  magazynApi: {
    zmniejszKarton: s.zmniejsz, mrozniaWazenie: s.wazenie,
    mrozniaSprawdz: () => Promise.resolve({ nowaKartka: false, result: 'OK', code: 'PAL|polat|1', cartonNo: '000318', netKg: 525, lines: [], ujecia: [] }),
    paletyMrozni: () => Promise.resolve([{ id: 'euro', name: 'EURO', tareMinKg: 33, tareMaxKg: 37, marginPct: 1 }]),
  },
  errCode: (e: any) => e?.code ?? '',
  isOfflineError: (e: any) => e?.offline === true,
}))
vi.mock('./drukEtykietyWagi', () => ({ drukujEtykieteWagi: () => Promise.resolve(null) }))
vi.mock('./dzwiek', () => ({ grajInny: () => {}, grajBlad: () => {} }))

import { EkranZaladunku } from './EkranZaladunku'

const MIGAWKA = {
  vehicle: { id: 'v1', name: 'SOLÓWKA', plate: 'KR 8842L', kind: 'own' },
  orders: [{
    id: 'polat', orderNo: 'POLAT/Z/2/09/26', clientName: 'POLAT', deliveryDate: null,
    orderStatus: 'confirmed', position: 0,
    pallets: [{ id: 'p1', palletNo: 1, status: 'cold_storage', totalKg: 620, totalQty: 24, items: [], onThisVehicle: false }],
    totals: { totalPallets: 1, loadedPallets: 0, coldPallets: 1, createdPallets: 0, shippedPallets: 0, totalKg: 620, loadedKg: 0 },
  }],
  totals: { totalPallets: 1, loadedPallets: 0, shippedPallets: 0, totalKg: 620, loadedKg: 0 },
}

beforeEach(() => {
  sessionStorage.clear()
  s.finalize.mockReset(); s.zmniejsz.mockReset(); s.wazenie.mockReset().mockResolvedValue({ code: 'PAL|polat|1' })
  s.state.mockReset().mockImplementation(() => Promise.resolve(s.migawka))
  s.scan.mockReset().mockImplementation(() => s.odmowa ? Promise.reject(s.odmowa) : Promise.resolve(s.wynik))
  s.migawka = MIGAWKA; s.odmowa = null; s.skany = []; s.dodane = []
  s.wynik = { result: 'SUCCESS', palletNo: 1, totalKg: 620,
    order: { id: 'polat', orderNo: 'POLAT/Z/2/09/26' }, pozaKolejnoscia: null }
})

function loaded() {
  s.migawka = { ...MIGAWKA,
    totals: { ...MIGAWKA.totals, loadedPallets: 1, loadedKg: 620 },
    orders: MIGAWKA.orders.map(o => ({ ...o, totals: { ...o.totals, loadedPallets: 1, loadedKg: 620 },
      pallets: o.pallets.map(p => ({ ...p, onThisVehicle: true, cartonNo: '000318' })) })),
  }
}

describe('potwierdzanie kursu', () => {
  it('wymaga świadomego potwierdzenia braków przed zapisem wydania częściowego', async () => {
    loaded()
    const coverage = { complete: false, extra_qty: 0, missing: [
      { order_line_id: 'l1', name: 'KIRMIZI', kg_per_unit: 20, ordered_qty: 160, missing_qty: 40, missing_kg: 800 },
    ] }
    s.finalize.mockRejectedValueOnce({ code: 'PARTIAL_LOADING_CONFIRMATION_REQUIRED', detail: {
      confirmation_token: 'checked-contents', orders: [{ order_id: 'polat', client_name: 'POLAT', order_no: 'Z/2', coverage }],
    } }).mockResolvedValueOnce({ ok: true, loading_id: 'partial', orders: [
      { order_id: 'polat', client_name: 'POLAT', order_no: 'Z/2', coverage, pallets: 1, wz_status: 'do_wystawienia' },
    ] })
    const koniec = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={koniec} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await screen.findByText('40 szt. / 800 kg')
    expect(s.finalize).toHaveBeenCalledTimes(1)
    expect(koniec).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Potwierdzam wydanie częściowe'))
    await screen.findByText('Kurs zapisany — wymaga wyjaśnienia')
    expect(s.finalize.mock.calls[1][5]).toBe('checked-contents')
    expect(s.finalize.mock.calls[1][3]).toBe(s.finalize.mock.calls[0][3])
    expect(screen.getByText(/Dokumenty obejmują tylko potwierdzony załadunek/)).toBeTruthy()
  })

  it('mówi, że reszta idzie do szkicu następnej dostawy, i pokazuje jej numer po zapisie', async () => {
    loaded()
    const coverage = { complete: false, extra_qty: 0, missing: [
      { order_line_id: 'l1', name: 'KIRMIZI', kg_per_unit: 20, ordered_qty: 160, missing_qty: 40, missing_kg: 800 },
    ] }
    s.finalize.mockRejectedValueOnce({ code: 'PARTIAL_LOADING_CONFIRMATION_REQUIRED', detail: {
      confirmation_token: 't', orders: [{ order_id: 'polat', client_name: 'POLAT', order_no: 'Z/2', coverage }],
    } }).mockResolvedValueOnce({ ok: true, loading_id: 'partial', orders: [
      { order_id: 'polat', client_name: 'POLAT', order_no: 'Z/2', coverage, pallets: 1, wz_status: 'do_wystawienia',
        reszta: { orderId: 'r', orderNo: 'POLAT/Z/3/12/26' }, resztaPominieta: null },
    ] })
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await screen.findByText('To, co zostaje, biuro dostanie jako szkic następnej dostawy.')
    fireEvent.click(screen.getByText('Potwierdzam wydanie częściowe'))
    await screen.findByText('Reszta: POLAT/Z/3/12/26 — szkic w biurze')
  })

  it('gdy WZ była wystawiona wcześniej, mówi biuru, co poprawić', async () => {
    loaded()
    const coverage = { complete: false, extra_qty: 0, missing: [
      { order_line_id: 'l1', name: 'KIRMIZI', kg_per_unit: 20, ordered_qty: 160, missing_qty: 40, missing_kg: 800 },
    ] }
    const tekst = 'WZ była wystawiona na całość, a pojechała część — popraw WZ i podziel zamówienie w biurze'
    s.finalize.mockRejectedValueOnce({ code: 'PARTIAL_LOADING_CONFIRMATION_REQUIRED', detail: {
      confirmation_token: 't', orders: [{ order_id: 'polat', client_name: 'POLAT', order_no: 'Z/2', coverage }],
    } }).mockResolvedValueOnce({ ok: true, loading_id: 'partial', orders: [
      { order_id: 'polat', client_name: 'POLAT', order_no: 'Z/2', coverage, pallets: 1, wz_status: 'rozjazd',
        reszta: null, resztaPominieta: tekst },
    ] })
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    fireEvent.click(await screen.findByText('Potwierdzam wydanie częściowe'))
    await screen.findByText(tekst)
  })

  it('po cofnięciu potwierdzenia częściowego nie wysyła drugiego żądania', async () => {
    loaded()
    s.finalize.mockRejectedValueOnce({ code: 'PARTIAL_LOADING_CONFIRMATION_REQUIRED', detail: {
      confirmation_token: 'token', orders: [],
    } })
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await screen.findByText('Potwierdzam wydanie częściowe')
    fireEvent.click(screen.getByText('Wróć', { exact: true }))
    expect(s.finalize).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('magazyn.finalize.v1')).toBeNull()
  })

  it('Escape odrzuca ostrzeżenie częściowe także przed kolejnym otwarciem', async () => {
    loaded()
    s.finalize.mockRejectedValueOnce({ code: 'PARTIAL_LOADING_CONFIRMATION_REQUIRED', detail: {
      confirmation_token: 'old-token', orders: [],
    } })
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await screen.findByText('Potwierdzam wydanie częściowe')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sessionStorage.getItem('magazyn.finalize.v1')).toBeNull()
    fireEvent.click(screen.getByText('Zakończ załadunek'))
    expect(screen.queryByText('Potwierdzam wydanie częściowe')).toBeNull()
    expect(screen.getByText('Zakończ', { exact: true })).toBeTruthy()
  })

  it('zmiana składu unieważnia zapisany token i wymaga nowego potwierdzenia', async () => {
    loaded()
    for (const token of ['first', 'changed']) s.finalize.mockRejectedValueOnce({
      code: 'PARTIAL_LOADING_CONFIRMATION_REQUIRED', detail: { confirmation_token: token, orders: [] },
    })
    s.finalize.mockResolvedValueOnce({ ok: true, loading_id: 'course', orders: [] })
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    fireEvent.click(await screen.findByText('Potwierdzam wydanie częściowe'))
    await waitFor(() => expect(s.finalize).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(sessionStorage.getItem('magazyn.finalize.v1')).toBeNull())
    expect(s.finalize.mock.calls[1][5]).toBe('first')
    fireEvent.click(screen.getByText('Potwierdzam wydanie częściowe'))
    await waitFor(() => expect(s.finalize).toHaveBeenCalledTimes(3))
    expect(s.finalize.mock.calls[2][5]).toBe('changed')
  })

  it('po ostrzeżeniu wysyła poprawioną rejestrację zamiast starej wartości', async () => {
    loaded()
    s.migawka.vehicle = { ...MIGAWKA.vehicle, kind: 'external' }
    s.finalize.mockRejectedValueOnce({ code: 'PARTIAL_LOADING_CONFIRMATION_REQUIRED', detail: {
      confirmation_token: 'token', orders: [],
    } }).mockResolvedValueOnce({ ok: true, loading_id: 'course', orders: [] })
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await screen.findByText('Potwierdzam wydanie częściowe')
    fireEvent.change(screen.getByLabelText('Numer rejestracyjny (spedycja)'), { target: { value: 'NEW 123' } })
    fireEvent.click(screen.getByText('Potwierdzam wydanie częściowe'))
    await waitFor(() => expect(s.finalize).toHaveBeenCalledTimes(2))
    expect(s.finalize.mock.calls[1][2]).toBe('NEW 123')
    expect(s.finalize.mock.calls[1][3]).not.toBe(s.finalize.mock.calls[0][3])
  })
  it('wyjaśnia brak przypisania kartonu do zamówienia', async () => {
    const alarm = vi.fn()
    s.odmowa = new Error('Biuro musi najpierw przypisać karton do zamówienia')
    render(<EkranZaladunku vehicleId="v1" onAlarm={alarm} onKoniec={vi.fn()} />)
    await screen.findByText('SOLÓWKA')
    skan('SCARTON|abcdef12345678901234')
    await waitFor(() => expect(alarm).toHaveBeenCalledWith(expect.objectContaining({ szczegol: s.odmowa.message })))
  })

  it('odrzuca kod QR wpisany w numer rejestracyjny', async () => {
    loaded()
    s.migawka.vehicle = { ...MIGAWKA.vehicle, kind: 'external' }
    const alarm = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={alarm} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.change(screen.getByLabelText('Numer rejestracyjny (spedycja)'), { target: { value: 'PAL|polat|1' } })
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    expect(s.finalize).not.toHaveBeenCalled()
    expect(alarm).toHaveBeenCalledWith(expect.objectContaining({ naglowek: 'TO KOD SKANERA, NIE REJESTRACJA' }))
  })

  it.each(['SCARTON6ecfaf91b52e45cb8816', 'U6ecfaf91b52e45cb8816', 'sp6ecfaf91b52e45cb8816'])(
    'odrzuca kod z etykiety DataMatrix (bez „|”) %s wpisany w numer rejestracyjny', async kod => {
      loaded()
      s.migawka.vehicle = { ...MIGAWKA.vehicle, kind: 'external' }
      const alarm = vi.fn()
      render(<EkranZaladunku vehicleId="v1" onAlarm={alarm} onKoniec={vi.fn()} />)
      fireEvent.click(await screen.findByText('Zakończ załadunek'))
      fireEvent.change(screen.getByLabelText('Numer rejestracyjny (spedycja)'), { target: { value: kod } })
      fireEvent.click(screen.getByText('Zakończ', { exact: true }))
      expect(s.finalize).not.toHaveBeenCalled()
      expect(alarm).toHaveBeenCalledWith(expect.objectContaining({ naglowek: 'TO KOD SKANERA, NIE REJESTRACJA' }))
    })

  it('przyjmuje rejestrację ciągnik/naczepa z ukośnikiem', async () => {
    loaded()
    s.migawka.vehicle = { ...MIGAWKA.vehicle, kind: 'external' }
    s.finalize.mockResolvedValueOnce({ ok: true, loading_id: 'course', orders: [] })
    const alarm = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={alarm} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.change(screen.getByLabelText('Numer rejestracyjny (spedycja)'), { target: { value: 'wgm 12345/wgm 678p' } })
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await waitFor(() => expect(s.finalize).toHaveBeenCalledTimes(1))
    expect(s.finalize.mock.calls[0][2]).toBe('WGM 12345/WGM 678P')
    expect(alarm).not.toHaveBeenCalledWith(expect.objectContaining({ naglowek: 'TO KOD SKANERA, NIE REJESTRACJA' }))
  })

  it('odrzuca adres z kartki QR wpisany w numer rejestracyjny', async () => {
    loaded()
    s.migawka.vehicle = { ...MIGAWKA.vehicle, kind: 'external' }
    const alarm = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={alarm} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.change(screen.getByLabelText('Numer rejestracyjny (spedycja)'), { target: { value: 'http://10.0.0.5/m/p/polat/1' } })
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    expect(s.finalize).not.toHaveBeenCalled()
    expect(alarm).toHaveBeenCalledWith(expect.objectContaining({ naglowek: 'TO KOD SKANERA, NIE REJESTRACJA' }))
  })

  it('daje klawiaturę ekranową do numeru rejestracyjnego', async () => {
    loaded()
    s.migawka.vehicle = { ...MIGAWKA.vehicle, kind: 'external' }
    s.finalize.mockResolvedValueOnce({ ok: true, loading_id: 'course', orders: [] })
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Klawiatura'))
    await screen.findByText('Klawiatura · Numer rejestracyjny')
    for (const c of ['K', 'R', '1', '/', '2']) fireEvent.click(screen.getByRole('button', { name: c }))
    fireEvent.click(screen.getByText('Gotowe'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await waitFor(() => expect(s.finalize).toHaveBeenCalledTimes(1))
    // Pole startuje z tablicą z kartoteki auta — klawiatura dopisuje na końcu.
    expect(s.finalize.mock.calls[0][2]).toBe('KR 8842LKR1/2')
  })

  it('odzyskuje identyfikator niepotwierdzonego zapisu po ponownym otwarciu ekranu', async () => {
    loaded()
    s.finalize.mockRejectedValueOnce({ offline: true })
    const props = { vehicleId: 'v1', onAlarm: vi.fn(), onKoniec: vi.fn() }
    const view = render(<EkranZaladunku {...props} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await screen.findByText(/Nie otrzymano potwierdzenia/)
    const first = s.finalize.mock.calls[0]
    view.unmount()
    s.finalize.mockResolvedValue({ ok: true, loading_id: 'course1', orders: [] })
    render(<EkranZaladunku {...props} />)
    await screen.findByText(/Nie otrzymano potwierdzenia/)
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await waitFor(() => expect(s.finalize).toHaveBeenCalledTimes(2))
    expect(s.finalize.mock.calls[1]).toEqual(first)
    await waitFor(() => expect(sessionStorage.getItem('magazyn.finalize.v1')).toBeNull())
  })

  it('blokuje skaner pod dialogiem i pokazuje numery kartonów', async () => {
    loaded()
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect((screen.getByLabelText('Pole skanowania') as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText('Karton 000318')).toBeTruthy()
    expect(screen.getByText(/Wyjeżdża: 1/)).toBeTruthy()
    skan('PAL|polat|1')
    await Promise.resolve()
    expect(s.skany).toEqual([])
  })

  it('nie ogłasza sukcesu, gdy backend nie utworzył kursu', async () => {
    loaded()
    s.finalize.mockResolvedValue({ ok: false, loading_id: null, orders: [] })
    const alarm = vi.fn(), koniec = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={alarm} onKoniec={koniec} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await waitFor(() => expect(alarm).toHaveBeenCalledWith(expect.objectContaining({ naglowek: 'KURS NIE ZOSTAŁ ZAPISANY' })))
    expect(koniec).not.toHaveBeenCalled()
  })

  it('ponawia po utracie odpowiedzi tym samym identyfikatorem i składem', async () => {
    loaded()
    s.finalize.mockRejectedValueOnce(Object.assign(new Error('offline'), { offline: true }))
      .mockResolvedValueOnce({ ok: true, loading_id: 'course1', orders: [] })
    const koniec = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={koniec} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await screen.findByText(/Nie otrzymano potwierdzenia/)
    await waitFor(() => expect((screen.getByText('Zakończ', { exact: true }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await waitFor(() => expect(koniec).toHaveBeenCalledOnce())
    expect(s.finalize.mock.calls[1]).toEqual(s.finalize.mock.calls[0])
    expect(s.finalize.mock.calls[0][4]).toEqual(['p1'])
  })

  it('pokazuje rozjazd i pominięte zamówienia zamiast zwykłego sukcesu', async () => {
    loaded()
    s.finalize.mockResolvedValue({ ok: true, loading_id: 'course1', orders: [
      { order_id:'polat',client_name:'POLAT',order_no:'Z/1',wz_status:'rozjazd',pallets:1 },
      { order_id:'nazar',client_name:'NAZAR',order_no:'Z/2',skipped:'brak załadowanych sztuk',pallets:0 },
    ] })
    const koniec = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={koniec} />)
    fireEvent.click(await screen.findByText('Zakończ załadunek'))
    fireEvent.click(screen.getByText('Zakończ', { exact: true }))
    await screen.findByText('Kurs zapisany — wymaga wyjaśnienia')
    expect(screen.getByText(/Nie wydano: brak załadowanych sztuk/)).toBeTruthy()
    expect(koniec).not.toHaveBeenCalled()
  })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

function skan(kod: string) {
  const pole = screen.getByLabelText('Pole skanowania')
  fireEvent.change(pole, { target: { value: kod } })
  fireEvent.keyDown(pole, { key: 'Enter' })
}

describe('załadunek na kiosku', () => {
  it('symulacja: automatyczny Enter → POST → zielony po 25 ms odpowiedzi, bez 800 ms ani pollingu', async () => {
    vi.useFakeTimers()
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    await act(async () => {})
    loaded()
    s.scan.mockImplementation(() => new Promise(resolve => {
      setTimeout(() => resolve({ ...s.wynik, vehicleState: s.migawka }), 25)
    }))
    await act(async () => { skan('PAL|polat|1') })
    expect(s.skany).toEqual(['PAL|polat|1']) // już wysłane, bez przesuwania zegara
    expect(screen.getByLabelText('Pole skanowania')).toHaveProperty('value', '')
    await act(async () => { vi.advanceTimersByTime(24) })
    expect(screen.queryByText('✓ Na aucie')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(screen.getByText('✓ Na aucie')).toBeTruthy()
    expect(screen.getByLabelText('Pole skanowania')).toHaveProperty('disabled', false)
    expect(s.state).toHaveBeenCalledTimes(1)
  })

  it('zielony kafel od razu po POST, bez drugiego GET; kolejny skan czeka tylko na zapis', async () => {
    let potwierdz!: (w: any) => void
    s.scan.mockImplementationOnce(() => new Promise(resolve => { potwierdz = resolve }))
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    await screen.findByText('SOLÓWKA')
    s.state.mockImplementation(() => new Promise(() => {})) // odczyt nie może opóźnić ani zablokować skanu
    skan('PAL|polat|1')
    skan('PAL|polat|2')
    await waitFor(() => expect(s.skany).toHaveLength(1))
    expect(screen.queryByText('✓ Na aucie')).toBeNull() // bez fałszywego sukcesu przed commitem
    expect(screen.getByLabelText('Pole skanowania')).toHaveProperty('disabled', false)
    expect(screen.getByLabelText('Pole skanowania')).toHaveProperty('value', '')
    loaded()
    const potwierdzenie = { ...s.wynik, vehicleState: s.migawka }
    s.scan.mockResolvedValue(potwierdzenie)
    await act(async () => { potwierdz(potwierdzenie) })
    expect(screen.getByText('✓ Na aucie')).toBeTruthy()
    expect(s.skany).toEqual(['PAL|polat|1', 'PAL|polat|2'])
    expect(s.state).toHaveBeenCalledTimes(1) // tylko wejście na ekran
    expect(s.scan).toHaveBeenNthCalledWith(1, 'PAL|polat|1', 'loaded', '', 'v1', true, undefined)
    expect(screen.queryByTestId('skany-oczekujace')).toBeNull()
  })

  it('stary serwer lub błąd GET nie blokuje kolejnych skanów; zamknięcie kursu czeka na synchronizację', async () => {
    loaded()
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    await screen.findByText('SOLÓWKA')
    let zakonczGet!: (w: any) => void
    s.state.mockImplementation(() => new Promise(resolve => { zakonczGet = resolve }))
    skan('PAL|polat|1')
    await waitFor(() => expect(s.state).toHaveBeenCalledTimes(2))
    skan('PAL|polat|2')
    await waitFor(() => expect(s.skany).toHaveLength(2))
    await waitFor(() => expect(s.state).toHaveBeenCalledTimes(3))
    expect(screen.getByText('Zakończ załadunek').closest('button')).toHaveProperty('disabled', true)
    expect(screen.getByLabelText('Pole skanowania')).toHaveProperty('disabled', false)
    await act(async () => { zakonczGet(s.migawka) })
    expect(screen.getByText('Zakończ załadunek').closest('button')).toHaveProperty('disabled', false)
  })

  it('starszy polling nie cofa zielonego kafla potwierdzonego przez skan', async () => {
    vi.useFakeTimers()
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    await act(async () => {})
    expect(screen.getByText('SOLÓWKA')).toBeTruthy()
    let zakonczPolling!: (w: any) => void
    s.state.mockImplementationOnce(() => new Promise(resolve => { zakonczPolling = resolve }))
    await act(async () => { vi.advanceTimersByTime(4000) })
    loaded()
    s.wynik = { ...s.wynik, vehicleState: s.migawka }
    await act(async () => { skan('PAL|polat|1') })
    expect(screen.getByText('✓ Na aucie')).toBeTruthy()
    await act(async () => { zakonczPolling(MIGAWKA) })
    expect(screen.getByText('✓ Na aucie')).toBeTruthy()
  })

  it('przełącza zamówienia bez pokazywania wszystkich kartonów naraz', async () => {
    s.migawka = { ...MIGAWKA, orders: [MIGAWKA.orders[0], {
      ...MIGAWKA.orders[0], id: 'yalcin', clientName: 'YALCIN', orderNo: 'YAL/Z/2',
      pallets: [{ ...MIGAWKA.orders[0].pallets[0], id: 'p2', cartonNo: '000343' }],
    }] }
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    await screen.findByText('SOLÓWKA')
    expect(document.getElementById('kartony-yalcin')!.hidden).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /YALCIN · .* · 0\/1/ }))
    expect(document.getElementById('kartony-yalcin')!.hidden).toBe(false)
    expect(document.getElementById('kartony-polat')!.hidden).toBe(true)
    // Skan nadal działa dla całego auta, nie tylko oglądanego zamówienia.
    skan('PAL|polat|1')
    await waitFor(() => expect(document.getElementById('kartony-polat')!.hidden).toBe(false))
  })

  it('pokazuje pełny mieszany rozpis i zachowuje przycisk cofnięcia', async () => {
    loaded()
    s.migawka.orders[0].pallets[0].items = [
      { qty: 30, kgPerUnit: 30, recipeName: 'KIRMIZI', productTypeName: 'UDO' },
      { qty: 12, kgPerUnit: 70, recipeName: 'BEYAZ', packagingName: '80 cm' },
      { qty: 2, kgPerUnit: 70, recipeName: 'BEYAZ', packagingName: '100 cm' },
    ]
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    expect(await screen.findByText('30 × 30 kg KIRMIZI')).toBeTruthy()
    expect(screen.getByText('12 × 70 kg BEYAZ')).toBeTruthy()
    expect(screen.getByText('2 × 70 kg BEYAZ')).toBeTruthy()
    expect(screen.getByText('80 cm').className).toContain('text-[15px]')
    expect(screen.getByText('100 cm')).toBeTruthy()
    expect(screen.getByText('UDO')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cofnij Karton 000318' })).toBeTruthy()
  })

  it('nie wymyśla składu, gdy stary serwer nie przekazał szczegółów', async () => {
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    expect(await screen.findByText('Brak szczegółów rozpisu')).toBeTruthy()
  })

  it('pokazuje auto i zamówienia w kolejności załadunku', async () => {
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={() => {}} />)
    expect(await screen.findByText('SOLÓWKA')).toBeTruthy()
    expect(screen.getByText('1. POLAT')).toBeTruthy()
  })

  it('udany skan NIE podnosi alarmu — cisza znaczy dobrze', async () => {
    const onAlarm = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={onAlarm} onKoniec={() => {}} />)
    await screen.findByText('SOLÓWKA')
    skan('PAL|polat|1')
    await waitFor(() => expect(s.skany).toEqual(['PAL|polat|1']))
    expect(onAlarm).not.toHaveBeenCalled()
  })

  it('poza kolejnością: BURSZTYN z liczbami, paleta zaliczona', async () => {
    s.wynik = { ...s.wynik, pozaKolejnoscia: { pozycja: 3,
      czeka: { orderNo: 'POLAT/Z/2/09/26', clientName: 'POLAT', pozycja: 1, loaded: 2, total: 3 } } }
    const onAlarm = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={onAlarm} onKoniec={() => {}} />)
    await screen.findByText('SOLÓWKA')
    skan('PAL|nazar|1')
    await waitFor(() => expect(onAlarm).toHaveBeenCalled())
    const a = onAlarm.mock.calls[0][0]
    expect(a.ton).toBe('uwaga')
    expect(a.szczegol).toContain('POLAT')
    expect(a.szczegol).toContain('2 z 3')
  })

  it('paleta z obcego zamówienia to CZERWONY alarm', async () => {
    const e: any = new Error('nie ma go na tym samochodzie'); e.code = 'WRONG_ORDER'
    s.odmowa = e
    const onAlarm = vi.fn()
    render(<EkranZaladunku vehicleId="v1" onAlarm={onAlarm} onKoniec={() => {}} />)
    await screen.findByText('SOLÓWKA')
    skan('PAL|obce|1')
    await waitFor(() => expect(onAlarm).toHaveBeenCalled())
    expect(onAlarm.mock.calls[0][0].ton).toBe('blad')
  })

  it('zamówienie dokłada się do auta z listy „Dołóż zamówienie"', async () => {
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /Dołóż zamówienie/ }))
    fireEvent.click((await screen.findByText('NAZAR')).closest('button')!)
    await waitFor(() => expect(s.dodane).toEqual(['nazar']))
  })
})

describe('lista załadunku dla operatora', () => {
  it('17 kartonów: osobne stany ważenia, waga brutto nie podmienia kilogramów z rozpisu', async () => {
    const weighing = { id: 'w1', grossKg: 655.5, diffKg: 0, ok: true, weighedAt: '2026-10-11T10:00:00Z' }
    const pallets = Array.from({ length: 17 }, (_, i) => ({
      ...MIGAWKA.orders[0].pallets[0], id: `p${i + 1}`, palletNo: i + 1, cartonNo: String(318 + i).padStart(6, '0'),
      onThisVehicle: i < 12, status: i < 12 ? 'loaded' : 'created',
      weighing: i === 0 ? weighing : i === 1 ? { ...weighing, ok: false, diffKg: -12 } : i === 2 ? undefined : null,
      items: [{ qty: 10, kgPerUnit: 30, recipeName: 'KIRMIZI', packagingName: '80 cm' }],
    }))
    s.migawka = { ...MIGAWKA, orders: [{ ...MIGAWKA.orders[0], pallets }],
      totals: { ...MIGAWKA.totals, totalPallets: 17, loadedPallets: 12, loadedKg: 7440 } }
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    await screen.findByText('SOLÓWKA')
    const rows = screen.getAllByTestId('kafel-zaladunku')
    expect(rows).toHaveLength(17)
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('12')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuemax')).toBe('17')
    expect(within(rows[0]).getByText('Zważony')).toBeTruthy()
    expect(within(rows[0]).getByText('655,5 kg brutto')).toBeTruthy()
    expect(within(rows[0]).getByText('620 kg')).toBeTruthy()
    expect(within(rows[1]).getByText('Waga niezgodna · −12 kg')).toBeTruthy()
    expect(within(rows[2]).getByText('Brak danych ważenia')).toBeTruthy()
    expect(within(rows[3]).getByText('Nie zważony')).toBeTruthy()
    expect(within(rows[3]).getByText('✓ Na aucie')).toBeTruthy() // to dwa różne statusy!
    expect(within(rows[16]).getByText('10 × 30 kg KIRMIZI')).toBeTruthy()
    expect(screen.getByTestId('postep-zaladunku').textContent).toContain('Zważone: 2/17 · niezgodne: 1 · brak danych: 1')
  })

  it('stałe potwierdzenie dopiero z zapisanego skanu; odmowa nie zostawia zielonego komunikatu', async () => {
    let finish!: (s: any) => void
    s.scan.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    await screen.findByText('SOLÓWKA')
    skan('PAL|polat|1')
    await waitFor(() => expect(s.skany).toHaveLength(1))
    const banner = screen.getByTestId('potwierdzenie-zaladunku')
    expect(banner.textContent).not.toContain('zapisano na aucie')
    loaded()
    await act(async () => { finish({ ...s.wynik, id: 'p1', vehicleState: s.migawka }) })
    expect(banner.textContent).toContain('Karton 000318 · POLAT')
    expect(banner.textContent).toContain('zapisano na aucie')
    s.odmowa = Object.assign(new Error('obce'), { code: 'WRONG_ORDER' })
    skan('PAL|obce|1')
    await waitFor(() => expect(s.skany).toHaveLength(2))
    expect(banner.textContent).not.toContain('zapisano na aucie')
  })

  it('cofnięcie usuwa potwierdzenie z paska i nadal używa adresu kartonu magazynowego', async () => {
    loaded()
    s.migawka.orders[0].pallets[0].scanCode = 'SCARTON|abcdef12345678901234'
    s.wynik = { ...s.wynik, id: 'p1', vehicleState: s.migawka }
    render(<EkranZaladunku vehicleId="v1" onAlarm={vi.fn()} onKoniec={vi.fn()} />)
    await screen.findByText('SOLÓWKA')
    skan('PAL|polat|1')
    await screen.findByText('Ostatni potwierdzony skan')
    fireEvent.click(screen.getByRole('button', { name: 'Cofnij Karton 000318' }))
    await waitFor(() => expect(s.scan).toHaveBeenLastCalledWith('SCARTON|abcdef12345678901234', 'undo', '', 'v1'))
    expect(screen.getByTestId('potwierdzenie-zaladunku').textContent).not.toContain('zapisano na aucie')
  })
})

describe('karton z ujętymi sztukami', () => {
  const u = { id: 'u1', tryb: 'dorob', qty: 3, kgPerUnit: 25, recipeName: 'HINDI', packagingName: '', dlaKlienta: 'TESTOWY', kiedy: '' }
  const detail = { code: 'ERROR', cartonNo: '000318', clientName: 'KLIENT', orderNo: 'T/1', qty: 24, kg: 600, ujecia: [u] }
  const otworz = async (alarm = vi.fn()) => {
    s.odmowa = Object.assign(new Error('brakuje'), { code: 'ERROR', detail })
    render(<EkranZaladunku vehicleId="v1" onAlarm={alarm} onKoniec={() => {}} />)
    await screen.findAllByText(/POLAT/)
    skan('PAL|polat|1')
    return within(await screen.findByRole('dialog', { name: 'Karton niepełny' }))
  }

  it('dołożone idzie razem ze skanem; odmowa zostaje w oknie', async () => {
    const alarm = vi.fn(), okno = await otworz(alarm)
    expect(alarm).not.toHaveBeenCalled()
    fireEvent.click(okno.getByRole('radio', { name: /Dołożone/ }))
    s.odmowa = Object.assign(new Error('odmowa serwera'), { code: '' })
    fireEvent.click(okno.getByRole('button', { name: 'Zatwierdź i na auto' }))
    expect(await okno.findByRole('alert')).toBeTruthy()
    s.odmowa = null
    fireEvent.click(okno.getByRole('button', { name: 'Zatwierdź i na auto' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Karton niepełny' })).toBeNull())
    expect(s.scan).toHaveBeenLastCalledWith('PAL|polat|1', 'loaded', '', 'v1', true, 'dolozone')
  })

  it('nie ma z czego: karton maleje, idzie na wagę i dopiero wtedy na auto', async () => {
    const okno = await otworz()
    s.zmniejsz.mockResolvedValue({ result: 'OK', qty: 21, netKg: 525, nowaKartka: true, ujecia: [{ ...u, tryb: 'mniejszy' }] })
    fireEvent.click(okno.getByRole('radio', { name: /Nie ma z czego/ }))
    fireEvent.click(okno.getByRole('button', { name: 'Zmniejsz karton o 3 szt.' }))
    const zwaz = await okno.findByRole('button', { name: 'Zważ karton i na auto' })
    expect(s.zmniejsz).toHaveBeenCalledWith('PAL|polat|1')
    expect(s.skany).toHaveLength(1)                                    // sam z siebie nie wjechał
    expect(okno.getByText('biuro jeszcze jej nie wydrukowało')).toBeTruthy()
    await waitFor(() => expect(okno.getByText(/wydrukowana, ma być na niej 21 szt/)).toBeTruthy(), { timeout: 7000 })
    s.odmowa = null
    fireEvent.click(zwaz)
    fireEvent.click(await screen.findByRole('button', { name: /EURO/ }))
    fireEvent.change(screen.getByLabelText('Brutto ręcznie'), { target: { value: '560' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zatwierdź, drukuj etykietę i na auto' }))
    await waitFor(() => expect(s.skany).toHaveLength(2))
    expect(s.wazenie).toHaveBeenCalledWith(expect.objectContaining({ grossKg: 560, palletTypeId: 'euro' }))
    expect(s.scan).toHaveBeenLastCalledWith('PAL|polat|1', 'loaded', '', 'v1', true, undefined)
  }, 15000)
})
