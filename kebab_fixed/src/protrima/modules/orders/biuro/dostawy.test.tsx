// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'
import type { Order, Pallet } from '../../../data/model'

/** Część D (19.12.2026): podział na dostawy, odłożenie na magazyn, pytanie o tuleję. */
const biuro = vi.hoisted(() => ({ podziel: vi.fn(), naMagazyn: vi.fn(), propozycjeMagazynu: vi.fn(), przypiszZMagazynu: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), biuroApi: biuro }))
const refresh = vi.fn(() => Promise.resolve())
vi.mock('../../../data/store', () => ({ useOrders: () => ({ refresh }) }))
import { PodzielDostawyDialog } from './PodzielDostawy'
import { NaMagazynDialog } from './NaMagazyn'
import { PropozycjeMagazynu } from './PropozycjeMagazynu'

afterEach(() => { cleanup(); vi.clearAllMocks() })
const app = { toast: vi.fn(), openOrder: vi.fn() } as unknown as AppApi
const wrap = (el: React.ReactElement) => render(<AppCtx.Provider value={app}>{el}</AppCtx.Provider>)

const pal = (no: number, qty: number): Pallet =>
  ({ id: `p${no}`, no, carton: String(1200 + no).padStart(6, '0'), status: 'cold', items: [{ lineId: 'l1', qty }], readyQty: qty } as Pallet)
const Z4 = {
  id: 'z4', no: 'YALCIN/Z/4/12/26', client: { id: 'yal', name: 'YALCIN' }, delivery: new Date(2026, 11, 20), status: 'confirmed',
  lines: [{ id: 'l1', lp: 1, qty: 25, kgPerUnit: 30, recipe: 'KIRMIZI', product: 'KEBAB UDO 100%', packaging: 'METAL 55CM' }],
  pallets: [pal(1, 10), pal(2, 10)], retiredPalletNos: [], history: [], docs: [],
} as unknown as Order

describe('podział na dostawy', () => {
  it('zaznaczone palety + nierozpisane sztuki + data → jedno wywołanie', async () => {
    biuro.podziel.mockResolvedValue({ ok: true, targetOrderId: 'z5', targetOrderNo: 'YALCIN/Z/5/12/26', pallets: [], units: 15 })
    const onClose = vi.fn()
    wrap(<PodzielDostawyDialog order={Z4} pallets={[Z4.pallets[1]]} onClose={onClose} />)
    const sztuki = screen.getByLabelText('Na następną dostawę: KIRMIZI 30 kg') as HTMLInputElement
    expect(sztuki.value).toBe('5')
    fireEvent.click(screen.getByRole('button', { name: /Podziel/ }))
    await waitFor(() => expect(biuro.podziel).toHaveBeenCalledWith('z4', { palletIds: ['p2'], lines: [{ lineId: 'l1', qty: 5 }], deliveryDate: '2026-12-21' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(refresh).toHaveBeenCalled()
  })

  it('bez daty przycisk nieaktywny', () => {
    wrap(<PodzielDostawyDialog order={Z4} pallets={[Z4.pallets[1]]} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Data wyjazdu następnej dostawy'), { target: { value: '' } })
    expect((screen.getByRole('button', { name: /Podziel/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('odmowę serwera pokazuje jego słowami', async () => {
    biuro.podziel.mockRejectedValue(new Error('To całe zamówienie — zmień datę wyjazdu zamiast dzielić'))
    wrap(<PodzielDostawyDialog order={Z4} pallets={Z4.pallets} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /Podziel/ }))
    expect(await screen.findByText(/To całe zamówienie — zmień datę wyjazdu zamiast dzielić/)).toBeTruthy()
  })
})

describe('odłożenie na magazyn', () => {
  it('wybór „zmniejsz/dorób” obowiązkowy, potem wywołanie', async () => {
    biuro.naMagazyn.mockResolvedValue({ ok: true, parked: 1 })
    const onClose = vi.fn()
    wrap(<NaMagazynDialog order={Z4} pallets={[Z4.pallets[0]]} onClose={onClose} />)
    const btn = screen.getByRole('button', { name: /Odłóż/ }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(screen.getByLabelText(/Zmniejsz zamówienie/))
    fireEvent.click(btn)
    await waitFor(() => expect(biuro.naMagazyn).toHaveBeenCalledWith('z4', { palletIds: ['p1'], zrodlo: 'zmniejsz' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})

describe('karton z magazynu z inną tuleją', () => {
  const prop = { orphanId: 'o9', cartonNo: 1174, palletNo: 3, sourceOrderNo: 'YALCIN/Z/1/12/26', lineId: 'l1', linePackaging: 'METAL 55CM',
    items: [{ recipeName: 'KIRMIZI', kgPerUnit: 30, qty: 10, packagingName: 'METAL 60CM' }] }

  it('pyta wyraźnie i „Tak, przypisz” woła przypisanie', async () => {
    biuro.propozycjeMagazynu.mockResolvedValueOnce([prop]).mockResolvedValue([])
    biuro.przypiszZMagazynu.mockResolvedValue({ ok: true, palletNo: 3, cartonNo: 1174 })
    wrap(<PropozycjeMagazynu order={Z4} />)
    expect(await screen.findByText(/Na magazynie czeka karton 001174: tuleja METAL 60CM, w zamówieniu METAL 55CM — przypisać\?/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tak, przypisz' }))
    await waitFor(() => expect(biuro.przypiszZMagazynu).toHaveBeenCalledWith('z4', { orphanId: 'o9', lineId: 'l1' }))
    await waitFor(() => expect(screen.queryByText(/Na magazynie czeka karton/)).toBeNull())
    expect(refresh).toHaveBeenCalled()
  })

  it('„Nie” chowa pytanie', async () => {
    biuro.propozycjeMagazynu.mockResolvedValue([prop])
    wrap(<PropozycjeMagazynu order={Z4} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Nie' }))
    expect(screen.queryByText(/Na magazynie czeka karton/)).toBeNull()
    expect(biuro.przypiszZMagazynu).not.toHaveBeenCalled()
  })
})
