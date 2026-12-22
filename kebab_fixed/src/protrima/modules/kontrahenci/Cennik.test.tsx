// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

/** Właściciel 22.12.2026: ceny klienta na rodzaj kebabu, do zmiany przy fakturze. Dane fikcyjne. */
const api = vi.hoisted(() => ({ get: vi.fn(), zapisz: vi.fn(), historia: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), cennikApi: api,
  productTypesApi: { list: () => Promise.resolve([{ id: 't1', name: 'KEBAB MIX' }, { id: 't2', name: 'KEBAB YAPRAK' }]) },
  recipesApi: { list: () => Promise.resolve([{ id: 'r1', name: 'CZERWONA' }, { id: 'r2', name: 'BIALA' }]) } }))
import { CennikZakladka, cenaZPola, doPolaCeny } from './Cennik'

const toast = vi.fn()
const poz = (t: string, r: string, price: number | null) => ({ productTypeId: t, recipeId: r, productTypeName: t, recipeName: r, name: `KEBAB ${t} ${r}`, lastOrderedAt: '2026-12-20T10:00:00Z', price, updatedAt: null, updatedBy: '' })
const mount = () => render(<AppCtx.Provider value={{ toast } as unknown as AppApi}><CennikZakladka clientId="c1" /></AppCtx.Provider>)
const pole = (n: string) => screen.findByLabelText(`Cena za kg: ${n}`) as Promise<HTMLInputElement>
afterEach(cleanup)
beforeEach(() => {
  toast.mockReset(); Object.values(api).forEach(f => f.mockReset())
  api.get.mockResolvedValue({ clientId: 'c1', currency: 'EUR', items: [poz('t1', 'r1', 2.85), poz('t1', 'r2', null)] })
  api.historia.mockResolvedValue([])
  api.zapisz.mockImplementation(async (_c: string, currency: string) => ({ clientId: 'c1', currency, items: [poz('t1', 'r1', 2.95), poz('t1', 'r2', null)] }))
})

describe('Ceny klienta', () => {
  it('wpis z przecinkiem, puste i błędne pole', () => {
    expect([cenaZPola('2,85'), cenaZPola(' '), cenaZPola('abc'), cenaZPola('0'), cenaZPola('2,12345'), cenaZPola('-1')]).toEqual([2.85, null, undefined, undefined, undefined, undefined])
    expect([doPolaCeny(2.9), doPolaCeny(2.8555), doPolaCeny(12), doPolaCeny(null)]).toEqual(['2,90', '2,8555', '12,00', ''])
  })
  it('zapisuje tylko zmienione pozycje', async () => {
    mount()
    const p = await pole('KEBAB t1 r1')
    expect(p.value).toBe('2,85')
    expect(screen.getByText('bez ceny: 1 z 2')).toBeTruthy()
    fireEvent.change(p, { target: { value: '2,95' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz ceny (1)' }))
    await waitFor(() => expect(api.zapisz).toHaveBeenCalledWith('c1', 'EUR', [{ productTypeId: 't1', recipeId: 'r1', price: 2.95 }]))
    await waitFor(() => expect(p.value).toBe('2,95'))
  })
  it('błędna cena blokuje zapis, wyczyszczenie usuwa cenę', async () => {
    mount()
    const p = await pole('KEBAB t1 r1')
    fireEvent.change(p, { target: { value: '2,x' } })
    expect((screen.getByRole('button', { name: /Zapisz ceny/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(p, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz ceny (1)' }))
    await waitFor(() => expect(api.zapisz).toHaveBeenCalledWith('c1', 'EUR', [{ productTypeId: 't1', recipeId: 'r1', price: null }]))
  })
  it('nie zmienia waluty, gdy są niezapisane ceny', async () => {
    mount()
    const p = await pole('KEBAB t1 r1')
    fireEvent.change(p, { target: { value: '3' } })
    expect((screen.getByRole('button', { name: 'PLN' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(p, { target: { value: '2,85' } })
    fireEvent.click(screen.getByRole('button', { name: 'PLN' }))
    await waitFor(() => expect(api.zapisz).toHaveBeenCalledWith('c1', 'PLN', []))
  })
  it('nazwa u klienta zmienia się tylko przy tym jednym rodzaju', async () => {
    mount()
    await pole('KEBAB t1 r1')
    fireEvent.click(screen.getByRole('button', { name: 'Zmień nazwę: KEBAB t1 r1' }))
    const n = screen.getByLabelText('Nazwa u klienta: KEBAB t1 r1') as HTMLInputElement
    expect((screen.getByRole('button', { name: 'Zapisz ceny' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(n, { target: { value: 'kebab tavuk czerwony' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz zmiany (1)' }))
    await waitFor(() => expect(api.zapisz).toHaveBeenCalledWith('c1', 'EUR', [{ productTypeId: 't1', recipeId: 'r1', price: 2.85, name: 'KEBAB TAVUK CZERWONY' }]))
  })
  it('dodaje rodzaj, którego klient jeszcze nie zamawiał', async () => {
    mount()
    await pole('KEBAB t1 r1')
    fireEvent.click(screen.getByRole('button', { name: /Dodaj rodzaj/ }))
    await screen.findByRole('option', { name: 'KEBAB YAPRAK' })
    fireEvent.change(screen.getByLabelText('Rodzaj'), { target: { value: 't2' } })
    fireEvent.change(await screen.findByLabelText('Receptura'), { target: { value: 'r2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj' }))
    fireEvent.change(await pole('KEBAB YAPRAK BIALA'), { target: { value: '3,10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz ceny (1)' }))
    await waitFor(() => expect(api.zapisz).toHaveBeenCalledWith('c1', 'EUR', [{ productTypeId: 't2', recipeId: 'r2', price: 3.1 }]))
  })
})
