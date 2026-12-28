// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppCtx } from '../../shell/context'

const api = vi.hoisted(() => ({ stan: vi.fn(), zmien: vi.fn(), numer: vi.fn(), rozklad: vi.fn() }))
vi.mock('@/lib/api', async o => { const m = await o<typeof import('@/lib/api')>(); return { ...m, podzialApi: { ...m.podzialApi, stan: api.stan, zmien: api.zmien, numer: api.numer }, przedZaladunkiemApi: { ...m.przedZaladunkiemApi, rozklad: api.rozklad } } })
import { PoZmianiePodzialu, ZmienPodzialDialog } from './ZmienPodzial'

// Dane fikcyjne.
const P: any = { order_id: 'o1', order_no: 'T/1', client_name: 'TESTOWY', wz_status: 'wystawiony', kg_zaladowane: 3000, zaladowano: [], wz: [], hdi: [], cmr: [] }
const linie = [{ id: 'u', nazwa: 'UDO', rodzaj: 'u|b', kg_per_unit: 25, qty: 100, qty_invoice: 80 }, { id: 'h', nazwa: 'HINDI', rodzaj: 'h|b', kg_per_unit: 25, qty: 20, qty_invoice: 0 }]
const stan = (x = {}) => ({ linie, kg: 3000, kg_fv: 2000, faktura: 'FS 1/12/2026', przeszkoda: null, cennik: { waluta: 'EUR', ceny: { EUR: { 'u|b': 3.2, 'h|b': 3.35 }, PLN: {} } }, wz: null, ...x })
const toast = vi.fn(), onZmiana = vi.fn(async () => undefined), onClose = vi.fn()
const pokaz = (el: React.ReactElement) => render(<AppCtx.Provider value={{ toast } as any}>{el}</AppCtx.Provider>)
beforeEach(() => { vi.clearAllMocks(); api.stan.mockResolvedValue(stan()); api.zmien.mockResolvedValue({}); api.rozklad.mockResolvedValue({ szt: { u: 40, h: 0 } }) })
afterEach(cleanup)

describe('Zmień podział po wystawieniu', () => {
  it('wysyła sztuki i ceny dopiero po potwierdzeniu korekty starej faktury', async () => {
    pokaz(<ZmienPodzialDialog p={P} kursId="k" onClose={onClose} onZmiana={onZmiana} />)
    const zmien = await screen.findByRole('button', { name: 'Zmień dokumenty' })
    expect(zmien).toHaveProperty('disabled', true)
    const pole = screen.getByLabelText('kg na fakturę, TESTOWY')
    fireEvent.change(pole, { target: { value: '1000' } })
    const zgoda = await screen.findByRole('checkbox', { name: /FS 1\/12\/2026/ })
    await waitFor(() => expect(api.rozklad).toHaveBeenLastCalledWith('k', 'o1', 1000, { h: 0 }))
    expect(zmien).toHaveProperty('disabled', true)
    fireEvent.click(zgoda)
    await waitFor(() => expect(zmien).toHaveProperty('disabled', false))
    fireEvent.click(zmien)
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(api.zmien).toHaveBeenCalledWith('k', expect.objectContaining({ order_id: 'o1', cel_kg: 1000, szt_fv: { u: 40, h: 0 }, ceny_wz: { waluta: 'EUR', ceny: { 'u|b': 3.2, 'h|b': 3.35 } } }), true)
    expect(onZmiana).toHaveBeenCalled()
  })

  it('odmowa serwera zostaje w oknie', async () => {
    api.stan.mockResolvedValue(stan({ faktura: '' })); api.zmien.mockRejectedValue(new Error('Papiery są zajęte'))
    pokaz(<ZmienPodzialDialog p={P} kursId="k" onClose={onClose} onZmiana={onZmiana} />)
    fireEvent.click(await screen.findByRole('group', { name: 'Faktura i WZ, TESTOWY' }).then(g => g.querySelectorAll('button')[2]))
    fireEvent.click(screen.getByRole('button', { name: 'Zmień dokumenty' }))
    expect(await screen.findByText('Papiery są zajęte')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('faktura w trakcie wystawiania: nie ma czego zmieniać', async () => {
    api.stan.mockResolvedValue(stan({ przeszkoda: 'Faktura jest w trakcie wystawiania' }))
    pokaz(<ZmienPodzialDialog p={P} kursId="k" onClose={onClose} onZmiana={onZmiana} />)
    expect(await screen.findByText('Faktura jest w trakcie wystawiania')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Zmień dokumenty' })).toBeNull()
  })

  it('po zmianie mówi, co skorygować, i przyjmuje numer nowej faktury', async () => {
    api.numer.mockResolvedValue({})
    const f: any = { lista: [{ id: 'f', orderId: 'o1', status: 'korygowana', invoiceNo: 'FS 1/12/2026' }], stan: { wlaczone: true, skonfigurowany: true, polaczony: true }, odswiez: async () => undefined }
    pokaz(<PoZmianiePodzialu z={{ stare: ['FS 1/12/2026'], szt: { u: 40, h: 0 }, kg: 1000, czeka: true }} p={P} kursId="k" faktury={f} onZmiana={onZmiana} />)
    expect(screen.getByText(/FS 1\/12\/2026 skoryguj do zera/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Wystaw fakturę w Subiekcie, TESTOWY' })).toHaveProperty('disabled', false)
    fireEvent.change(screen.getByLabelText('Numer nowej faktury, TESTOWY'), { target: { value: 'FS 2/12/2026' } }); fireEvent.click(screen.getByRole('button', { name: 'Zapisz numer' }))
    expect(api.numer).toHaveBeenCalledWith('k', 'o1', 'FS 2/12/2026')
    await waitFor(() => expect(onZmiana).toHaveBeenCalled())
  })
})
