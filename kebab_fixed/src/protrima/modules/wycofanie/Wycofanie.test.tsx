// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import { SPRAWA } from './daneTestowe.fixture'

const wy = vi.hoisted(() => ({ lista: vi.fn(), sprawa: vi.fn(), zaloz: vi.fn(), zmien: vi.fn(), zmienOdbiorce: vi.fn(), dopisz: vi.fn(), zakoncz: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), wycofanieApi: wy }))
vi.mock('../../zaklad/firma', () => ({ useFirma: () => ({ name: 'Zakład Testowy' }) }))
import { WycofanieModule } from './WycofanieModule'

const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'dol', appRef: { current: null }, scale: 1, openModule: vi.fn() } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><div className="app"><WycofanieModule active setCtx={vi.fn()} setCmds={vi.fn()} /></div></AppCtx.Provider>)
const LISTA = [{ id: 's1', number: 'W/1/26', kind: 'wycofanie', status: 'otwarta', startKlucz: '271126 743', productName: 'KEBAB UDO KIRMIZI', startedAt: '2026-11-29T10:00:00Z', closedAt: null, odbiorcow: 2 }]

describe('Wycofanie z rynku — ekran', () => {
  afterEach(cleanup)
  beforeEach(() => { Object.values(wy).forEach(f => f.mockReset()); sessionStorage.clear(); wy.lista.mockResolvedValue(LISTA); wy.sprawa.mockResolvedValue(SPRAWA) })

  it('lista spraw i otwarcie sprawy', async () => {
    mount()
    fireEvent.click(await screen.findByText('W/1/26'))
    const s = await screen.findByLabelText('Sprawa wycofania')
    expect(within(s).getByText('KEBAB UDO KIRMIZI')).toBeTruthy()
    expect(within(s).getByText('Klient Testowy')).toBeTruthy()
  })

  it('otwiera sprawę przekazaną z modułu śledzenia', async () => {
    sessionStorage.setItem('wycofanie:otworz', 's1')
    mount()
    expect(await screen.findByLabelText('Sprawa wycofania')).toBeTruthy()
    expect(wy.sprawa).toHaveBeenCalledWith('s1')
  })

  it('potwierdzenie jednym kliknięciem z nazwiskiem', async () => {
    wy.zmienOdbiorce.mockResolvedValue(SPRAWA)
    mount(); fireEvent.click(await screen.findByText('W/1/26'))
    const wiersz = (await screen.findByText('Klient Testowy')).closest('tr')!
    fireEvent.click(within(wiersz).getByRole('button', { name: /Potwierdzono/ }))
    fireEvent.change(await screen.findByLabelText('Kto potwierdził'), { target: { value: 'p. Nowak' } })
    fireEvent.click(screen.getByRole('button', { name: /Zapisz potwierdzenie/ }))
    await waitFor(() => expect(wy.zmienOdbiorce).toHaveBeenCalled())
    const [id, rid, dto] = wy.zmienOdbiorce.mock.calls[0]
    expect([id, rid, dto.confirmedBy]).toEqual(['s1', 'o1', 'p. Nowak'])
    expect(typeof dto.confirmedAt).toBe('string')
  })

  it('po terminie 24 h i brak kontaktu są widoczne', async () => {
    mount(); fireEvent.click(await screen.findByText('W/1/26'))
    const wiersz = (await screen.findByText('Odbiorca Bez Kontaktu')).closest('tr')!
    expect(wiersz.className).toMatch(/wy-po-terminie/)
    expect(within(wiersz).getByText(/ponów komunikat/)).toBeTruthy()
    expect(within(wiersz).getByText(/brak kontaktu/)).toBeTruthy()
    expect(within(wiersz).getByText(/bez HDI/)).toBeTruthy()
  })

  it('komunikat do skopiowania', async () => {
    mount(); fireEvent.click(await screen.findByText('W/1/26'))
    const wiersz = (await screen.findByText('Klient Testowy')).closest('tr')!
    fireEvent.click(within(wiersz).getByRole('button', { name: /Komunikat/ }))
    const okno = await screen.findByRole('dialog')
    expect((within(okno).getByLabelText('Treść komunikatu') as HTMLTextAreaElement).value).toMatch(/PILNE WYCOFANIE/)
  })

  it('ilość zwrócona zapisuje się po wyjściu z pola', async () => {
    wy.zmienOdbiorce.mockResolvedValue(SPRAWA)
    mount(); fireEvent.click(await screen.findByText('W/1/26'))
    const pole = await screen.findByLabelText('Zwrócono: Klient Testowy')
    fireEvent.change(pole, { target: { value: '12' } }); fireEvent.blur(pole)
    await waitFor(() => expect(wy.zmienOdbiorce).toHaveBeenCalledWith('s1', 'o1', { returnedSzt: 12 }))
  })

  it('bilans i zakończenie z wyjaśnieniem przy nierozliczonych', async () => {
    const odmowa = Object.assign(new Error('409'), { status: 409, detail: { nierozliczone: 30, wymaga_uwag: true } })
    wy.zakoncz.mockRejectedValueOnce(odmowa).mockResolvedValueOnce({ ...SPRAWA, status: 'zakonczona', closedAt: '2026-11-29T11:00:00Z' })
    mount(); fireEvent.click(await screen.findByText('W/1/26'))
    expect(within(await screen.findByLabelText('Bilans wycofania')).getByText(/nierozliczone/i).closest('div')!.textContent).toMatch(/30/)
    fireEvent.click(screen.getByRole('button', { name: /Zakończ sprawę/ }))
    const okno = await screen.findByRole('dialog')
    fireEvent.change(within(okno).getByLabelText('Wyjaśnienie'), { target: { value: 'towar skonsumowany' } })
    fireEvent.click(within(okno).getByRole('button', { name: /Zakończ z wyjaśnieniem/ }))
    await waitFor(() => expect(wy.zakoncz).toHaveBeenLastCalledWith('s1', 'towar skonsumowany'))
  })

  it('przypomina o teście, gdy ostatni był ponad 11 miesięcy temu', async () => {
    wy.lista.mockResolvedValue([{ ...LISTA[0], id: 't1', number: 'T/1/25', kind: 'test', status: 'zakonczona', startedAt: '2025-11-01T10:00:00Z', closedAt: '2025-11-01T12:00:00Z' }])
    mount()
    expect(await screen.findByText(/Ostatni test wycofania był/)).toBeTruthy()
  })
})
