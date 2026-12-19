// @vitest-environment jsdom
/** Ustawienia palet: ptaszek „zwrotna” i rodzaj w saldzie palet (spec 2026-12-19). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ lista: [] as any[], zapis: vi.fn() }))
vi.mock('@/lib/api', () => ({ magazynApi: {
  paletyMrozni: () => Promise.resolve(JSON.parse(JSON.stringify(api.lista))),
  zapiszPaletyMrozni: api.zapis,
} }))

import { PaletyMrozniCard } from './PaletyMrozniCard'

beforeEach(() => {
  api.lista = [
    { id: 'jednorazowa', name: 'Drewniana', tareMinKg: 20, tareMaxKg: 30, marginPct: 1, returnable: false, assetType: '' },
    { id: 'euro', name: 'EURO', tareMinKg: 33.25, tareMaxKg: 36.75, marginPct: 1, returnable: true, assetType: 'pallet_euro' },
  ]
  api.zapis.mockReset(); api.zapis.mockImplementation((p: unknown) => Promise.resolve(p))
})
afterEach(cleanup)

describe('PaletyMrozniCard — palety zwrotne', () => {
  it('ptaszek zwrotna i rodzaj w saldzie idą w zapisie', async () => {
    render(<PaletyMrozniCard />)
    const zwrotne = await screen.findAllByRole('checkbox', { name: 'Zwrotna' }) as HTMLInputElement[]
    expect(zwrotne.map(c => c.checked)).toEqual([false, true])
    const rodzaje = screen.getAllByRole('combobox', { name: 'Rodzaj w saldzie' }) as HTMLSelectElement[]
    expect(rodzaje[0].disabled).toBe(true)
    expect(rodzaje[1].value).toBe('pallet_euro')
    fireEvent.click(zwrotne[0])
    fireEvent.change(rodzaje[0], { target: { value: 'pallet_wood' } })
    fireEvent.click(screen.getByRole('button', { name: /Zapisz palety/ }))
    await waitFor(() => expect(api.zapis).toHaveBeenCalled())
    const wyslane = api.zapis.mock.calls[0][0]
    expect(wyslane.map((p: any) => [p.id, p.returnable, p.assetType])).toEqual([
      ['jednorazowa', true, 'pallet_wood'], ['euro', true, 'pallet_euro']])
  })

  it('zaznaczona zwrotna bez wyboru rodzaju idzie jako „inna” — nie podszywa się pod EURO', async () => {
    render(<PaletyMrozniCard />)
    const zwrotne = await screen.findAllByRole('checkbox', { name: 'Zwrotna' })
    fireEvent.click(zwrotne[0])
    expect((screen.getAllByRole('combobox', { name: 'Rodzaj w saldzie' })[0] as HTMLSelectElement).value).toBe('pallet_other')
    fireEvent.click(screen.getByRole('button', { name: /Zapisz palety/ }))
    await waitFor(() => expect(api.zapis).toHaveBeenCalled())
    expect(api.zapis.mock.calls[0][0][0]).toMatchObject({ returnable: true, assetType: 'pallet_other' })
  })

  it('nowa paleta „Plastikowa zwrotna” z rodzajem plastikowa', async () => {
    render(<PaletyMrozniCard />)
    await screen.findAllByRole('checkbox', { name: 'Zwrotna' })
    fireEvent.click(screen.getByRole('button', { name: /Dodaj paletę/ }))
    const nazwy = screen.getAllByLabelText('Nazwa palety')
    fireEvent.change(nazwy[2], { target: { value: 'Plastikowa zwrotna' } })
    fireEvent.change(screen.getAllByLabelText('Tara od')[2], { target: { value: '20' } })
    fireEvent.change(screen.getAllByLabelText('Tara do')[2], { target: { value: '25' } })
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Zwrotna' })[2])
    fireEvent.change(screen.getAllByRole('combobox', { name: 'Rodzaj w saldzie' })[2], { target: { value: 'pallet_plastic' } })
    fireEvent.click(screen.getByRole('button', { name: /Zapisz palety/ }))
    await waitFor(() => expect(api.zapis).toHaveBeenCalled())
    expect(api.zapis.mock.calls[0][0][2]).toMatchObject({ name: 'Plastikowa zwrotna', returnable: true, assetType: 'pallet_plastic' })
  })
})
