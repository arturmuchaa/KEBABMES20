// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import React from 'react'

const lista = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (orig) => { const o = await orig() as Record<string, unknown>; return { ...o, orderPalletsApi: { ...(o.orderPalletsApi as object), list: lista } } })
import { mapClientOrder, type OrderPallet } from '@/lib/api'
import { mapujZamowienie } from '../../../data/mapuj'
import { WyslanePalety } from './WyslanePalety'

/** Zakończone zamówienie (syntetyczne) — palety doczytywane na żądanie. */
const order = () => ({ ...mapujZamowienie(mapClientOrder({ id: 'o1', order_no: 'T/Z/1', client_name: 'T', status: 'done', lines: [] }),
  { clients: [], pallets: {}, wz: [], planByLine: {} }), zaladunek: { plate: 'KR 12345' } })
const it30 = { orderLineId: 'a', qty: 10, kgPerUnit: 30, productTypeName: 'KEBAB UDO', recipeName: 'KIRMIZI', packagingName: 'METAL 65CM' }
const P: OrderPallet[] = [
  { id: 'p1', palletNo: 1, cartonNo: '000001', notes: '', status: 'loaded', loadedAt: '2026-12-10T08:15:00Z', items: [it30],
    weighing: { grossKg: 378.4, netKg: 351.2, diffKg: 2.4, ok: true, palletType: 'EURO', operator: 'Jan', at: '2026-12-09T14:00:00Z' } },
  { id: 'p2', palletNo: 2, cartonNo: '000002', notes: '', status: 'loaded', loadedAt: null, items: [{ ...it30, qty: 4, kgPerUnit: 15 }], weighing: null },
]
const mount = () => render(<WyslanePalety order={order()} />)
afterEach(cleanup)
beforeEach(() => { lista.mockReset() })

describe('wysłane palety zakończonego zamówienia', () => {
  it('ważenie bez zapisanej różnicy nie udaje „0,0 kg w normie”', async () => {
    lista.mockResolvedValue([{ ...P[0], weighing: { ...P[0].weighing!, diffKg: null } }])
    mount()
    const w = (await screen.findByText('000001')).closest('.pal')!
    expect(w.textContent).toMatch(/netto 351,2 kg/)
    expect(w.textContent).not.toMatch(/0,0 kg|w normie/)
  })

  it('paleta, która nie pojechała, oznaczona „nie załadowano”', async () => {
    lista.mockResolvedValue([{ ...P[1], status: 'cold_storage' }])
    mount()
    expect((await screen.findByText('000002')).closest('.pal')!.textContent).toMatch(/nie załadowano/)
  })

  it('pokazuje ile palet i co w nich było', async () => {
    lista.mockResolvedValue(P)
    mount()
    expect(await screen.findByText('000001')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Wysłane palety' }).parentElement!.textContent).toMatch(/2 palety · 14 szt\. · 360 kg.*KR 12345/)
    const k = (screen.getByText('000001').closest('.pal')!.textContent ?? '').replace(/\u00a0/g, ' ')
    for (const x of ['Paleta 1', '10 × 30 kg KIRMIZI', 'UDO', 'METAL 65CM', '10 szt.', '300 kg']) expect(k).toContain(x)
    expect(lista).toHaveBeenCalledWith('o1')
  })

  it('pokazuje ważenie z hali; bez ważenia „nie ważono”', async () => {
    lista.mockResolvedValue(P)
    mount()
    const w1 = (await screen.findByText('000001')).closest('.pal')!
    expect(w1.textContent).toMatch(/netto 351,2 kg · brutto 378,4 kg/)
    expect(w1.textContent).toMatch(/\+2,4 kg.*w normie/)
    expect(w1.textContent).toMatch(/Jan/)
    expect(screen.getByText('000002').closest('.pal')!.textContent).toMatch(/nie ważono/)
  })

  it('pomija puste rekordy palet', async () => {
    lista.mockResolvedValue([...P, { id: 'p3', palletNo: 3, cartonNo: '000003', notes: '', status: 'created', items: [{ ...it30, qty: 0 }] }])
    mount()
    await screen.findByText('000001')
    expect(screen.queryByText('000003')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Wysłane palety' }).parentElement!.textContent).toMatch(/2 palety/)
  })

  it('brak palet → komunikat', async () => {
    lista.mockResolvedValue([])
    mount()
    expect(await screen.findByText('Brak palet w tym zamówieniu')).toBeTruthy()
  })

  it('błąd pobrania → komunikat', async () => {
    lista.mockRejectedValue(new Error('x'))
    mount()
    expect(await screen.findByText(/Nie udało się wczytać palet/)).toBeTruthy()
  })

  it('bez przycisków akcji', async () => {
    lista.mockResolvedValue(P)
    mount()
    const t = (await screen.findByText('000001')).closest('.pal-grid')!
    expect(within(t as HTMLElement).queryAllByRole('button')).toHaveLength(0)
  })
})
