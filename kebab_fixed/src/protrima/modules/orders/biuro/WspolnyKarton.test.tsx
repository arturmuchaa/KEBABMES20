// @vitest-environment jsdom
/** Wspólny karton w biurze (30.12.2026). Dane fikcyjne. */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppCtx, type AppApi } from '../../../shell/context'
const biuro = vi.hoisted(() => ({ przeniesienieOpcje: vi.fn(), dolozKlienta: vi.fn(), rozdzielKarton: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), biuroApi: biuro }))
vi.mock('../../../data/store', () => ({ useOrders: () => ({ refresh: () => Promise.resolve() }) }))
import { DolozKlientaDialog, RozdzielKartonDialog } from './WspolnyKarton'
import type { Order, Pallet } from '../../../data/model'

const poz = (lineId: string, qty: number, tuleja = '65') => ({ lineId, recipeId: 'r', recipeName: 'KIRMIZI', productTypeId: 't', productTypeName: 'KEBAB UDO', packagingId: tuleja, packagingName: `KARTON ${tuleja}CM`, kgPerUnit: 40, qty })
const czesc = (palletId: string, clientName: string, qty: number) => ({ palletId, orderId: `o-${palletId}`, orderNo: `${clientName}/1`, clientId: palletId, clientName, palletNo: 1, cartonNo: '001308', status: 'cold_storage', vehicleId: null, qty, kg: qty * 40,
  lines: [{ qty, kgPerUnit: 40, recipeId: 'r', recipeName: 'KIRMIZI', productTypeId: 't', productTypeName: 'KEBAB UDO', packagingName: 'KARTON 65CM' }] })
const opcje = (tuleja = '65') => ({ palletId: 'pa', palletNo: 1, cartonNo: '001308', status: 'cold_storage', orderId: 'oa', orderNo: 'ALFA/1', clientId: 'a', clientName: 'ALFA', items: [poz('la', 20)],
  orders: [{ orderId: 'ob', orderNo: 'BETA/1', clientId: 'b', clientName: 'BETA', delivery: null, lines: [{ ...poz('lb', 9, tuleja), free: 9 }] }] })
const P = (status: Pallet['status'], wspolny?: Pallet['wspolny']) => ({ id: 'pa', no: 1, carton: '001308', status, items: [], readyQty: 20, batches: [], wspolny }) as Pallet
const printPallets = vi.fn(), toast = vi.fn(), zamknij = vi.fn()
const daj = (el: React.ReactElement) => render(<AppCtx.Provider value={{ toast, printPallets } as unknown as AppApi}>{el}</AppCtx.Provider>)
const zrob = () => fireEvent.click(screen.getByRole('button', { name: 'Zrób wspólny karton' }))

afterEach(cleanup)
beforeEach(() => { vi.clearAllMocks()
  biuro.przeniesienieOpcje.mockResolvedValue(opcje())
  biuro.dolozKlienta.mockResolvedValue({ ok: true, cartonNo: '001308', withdrawnFromColdStorage: false, wspolny: [czesc('pa', 'ALFA', 11), czesc('pb', 'BETA', 9)] }) })

describe('Dołóż innego klienta', () => {
  it('gotowy karton: sztuki już w nim leżą, po zapisie jedna wspólna kartka', async () => {
    daj(<DolozKlientaDialog p={P('cold')} onClose={zamknij} />)
    fireEvent.click(await screen.findByRole('option', { name: /BETA/ }))
    expect(screen.getByRole('radio', { name: 'Już leżą w tym kartonie' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.change(screen.getByLabelText('Sztuk: KIRMIZI 40 kg'), { target: { value: '9' } })
    zrob()
    await screen.findByText('Karton 001308 jest wspólny')
    expect(biuro.dolozKlienta).toHaveBeenCalledWith('pa', { targetOrderId: 'ob', sposob: 'z_kartonu', zrodlo: 'zmniejsz', items: [{ lineId: 'la', qty: 9, targetLineId: 'lb', changePackaging: false }] })
    expect(screen.getByText('Razem 20 szt.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Drukuj wspólną kartkę' }))
    expect(printPallets).toHaveBeenCalledWith('o-pa', [1])
  })
  it('planowanie: podpowiada nierozpisane sztuki drugiego klienta', async () => {
    daj(<DolozKlientaDialog p={P('created')} onClose={zamknij} />)
    fireEvent.click(await screen.findByRole('option', { name: /BETA/ }))
    await waitFor(() => expect((screen.getByLabelText('Sztuk: KIRMIZI 40 kg') as HTMLInputElement).value).toBe('9'))
    zrob()
    await waitFor(() => expect(biuro.dolozKlienta).toHaveBeenCalledWith('pa', { targetOrderId: 'ob', sposob: 'dokladam', zrodlo: 'zmniejsz', items: [{ lineId: 'lb', qty: 9, targetLineId: '', changePackaging: false }] }))
  })
  it('inna tuleja wymaga wyboru pozycji; cały karton odsyła do „Przenieś sztuki…”', async () => {
    biuro.przeniesienieOpcje.mockResolvedValue(opcje('80'))
    daj(<DolozKlientaDialog p={P('cold')} onClose={zamknij} />)
    fireEvent.click(await screen.findByRole('option', { name: /BETA/ }))
    const pole = screen.getByLabelText('Sztuk: KIRMIZI 40 kg')
    fireEvent.change(pole, { target: { value: '9' } })
    zrob()
    expect(screen.getByText(/Tuleja jest inna/)).toBeTruthy()
    fireEvent.change(pole, { target: { value: '20' } })
    expect(screen.getByText(/To cała zawartość kartonu/)).toBeTruthy()
    zrob()
    expect(biuro.dolozKlienta).not.toHaveBeenCalled()
  })
  it('odmowa serwera zostaje na ekranie', async () => {
    biuro.dolozKlienta.mockRejectedValue(new Error('ma wystawione dokumenty'))
    daj(<DolozKlientaDialog p={P('created')} onClose={zamknij} />)
    fireEvent.click(await screen.findByRole('option', { name: /BETA/ }))
    await waitFor(() => expect((screen.getByLabelText('Sztuk: KIRMIZI 40 kg') as HTMLInputElement).value).toBe('9'))
    zrob()
    expect((await screen.findByRole('alert')).textContent).toContain('ma wystawione dokumenty')
  })
})

describe('Rozdziel karton', () => {
  it('mówi, kto zachowuje numer, i drukuje kartkę każdemu', async () => {
    biuro.rozdzielKarton.mockResolvedValue({ ok: true, cartonNo: '001308', orderId: 'oa', palletNo: 1, withdrawnFromColdStorage: true, nowe: [{ palletId: 'pb', palletNo: 3, orderId: 'ob', orderNo: 'BETA/1', clientName: 'BETA', cartonNo: '001400' }] })
    daj(<RozdzielKartonDialog order={{ id: 'oa' } as Order} p={P('cold', [czesc('pa', 'ALFA', 11), czesc('pb', 'BETA', 9)])} onClose={zamknij} />)
    expect(screen.getByText(/Karton wyjedzie z mroźni/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Rozdziel karton' }))
    fireEvent.click(await screen.findByRole('button', { name: /Kartka 001400/ }))
    expect(printPallets).toHaveBeenCalledWith('ob', [3])
  })
})
