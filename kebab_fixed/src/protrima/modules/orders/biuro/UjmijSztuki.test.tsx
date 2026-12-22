// @vitest-environment jsdom
/** Ujęcie sztuk ze spakowanego kartonu w biurze (22.12.2026). Dane fikcyjne. */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppCtx, type AppApi } from '../../../shell/context'
const biuro = vi.hoisted(() => ({ ujecieOpcje: vi.fn(), ujmij: vi.fn(), ujecieDecyzja: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), biuroApi: biuro }))
vi.mock('../../../data/store', () => ({ useOrders: () => ({ refresh: () => Promise.resolve() }) }))
import { UjmijSztukiDialog } from './UjmijSztuki'

const it1 = { lineId: 'l1', recipeId: 'r', recipeName: 'HINDI', productTypeId: '', productTypeName: '', packagingId: '', packagingName: 'METAL 80', kgPerUnit: 25, qty: 12 }
const O = { palletId: 'p1', palletNo: 2, cartonNo: '000931', status: 'cold_storage', orderId: 'o1', orderNo: 'T/1', clientName: 'PIERWSZY', items: [it1],
  orders: [{ orderId: 'o2', orderNo: 'T/2', clientName: 'TESTOWY', delivery: null, brakuje: { l1: 3 } }] }
const toast = vi.fn(), zamknij = vi.fn(), printPallets = vi.fn()
const mount = async () => { render(<AppCtx.Provider value={{ toast, printPallets } as unknown as AppApi}><UjmijSztukiDialog palletId="p1" onClose={zamknij} /></AppCtx.Provider>); fireEvent.click(await screen.findByRole('option', { name: /TESTOWY/ })) }
const pole = () => screen.getByLabelText('Wyjmij sztuk: HINDI 25 kg') as HTMLInputElement
afterEach(cleanup)
beforeEach(() => { toast.mockReset(); printPallets.mockReset(); zamknij.mockReset(); biuro.ujecieOpcje.mockReset().mockResolvedValue(O); biuro.ujmij.mockReset().mockResolvedValue({ ok: true, cartonNo: '000931', qty: 3, targetOrderNo: 'T/2' }) })

describe('Ujmij sztuki z kartonu', () => {
  it('podpowiada brak zamówienia i wymaga decyzji o kartonie', async () => {
    await mount()
    expect(pole().value).toBe('3')
    expect((screen.getByRole('button', { name: 'Ujmij 3 szt.' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /Karton zostaje mniejszy: 9 szt/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Ujmij 3 szt. i drukuj kartkę' }))
    await waitFor(() => expect(zamknij).toHaveBeenCalled())
    expect(biuro.ujmij).toHaveBeenCalledWith('p1', { targetOrderId: 'o2', tryb: 'mniejszy', items: [{ lineId: 'l1', qty: 3 }] })
    expect(printPallets).toHaveBeenCalledWith('o1', [2])
  })
  it('nie pozwala wziąć więcej, niż brakuje; odmowa serwera zostaje na ekranie', async () => {
    await mount()
    fireEvent.click(screen.getByRole('radio', { name: /Dorobimy/ }))
    fireEvent.change(pole(), { target: { value: '4' } })
    expect(screen.getByText('Zamówieniu brakuje 3 szt.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Ujmij 4 szt.' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(pole(), { target: { value: '2' } })
    biuro.ujmij.mockRejectedValue(new Error('ma wystawione dokumenty'))
    fireEvent.click(screen.getByRole('button', { name: 'Ujmij 2 szt.' }))
    expect((await screen.findByRole('alert')).textContent).toContain('ma wystawione dokumenty')
    expect(zamknij).not.toHaveBeenCalled()
  })
})
