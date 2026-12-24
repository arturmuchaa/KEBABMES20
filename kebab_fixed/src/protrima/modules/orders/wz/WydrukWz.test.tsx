// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

const wz = vi.hoisted(() => ({ byId: vi.fn(), ustawWydruk: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), wzApi: wz }))
import { WydrukWz } from './WydrukWz'

const KUR = 'Kebab mrożony kurczak / Frozen kebab chicken'
const DOC = { id: 'w', number: 'WZ/1', lines: [{ name: 'KEBAB MIX', qty: 50, unit: 'szt', price: null, value: null, total_kg: 900, invoice_name: KUR,
  szczegoly: [{ name: 'KEBAB MIX 15kg', qty: 20, kg_per_unit: 15, total_kg: 300 }, { name: 'KEBAB MIX 20kg', qty: 30, kg_per_unit: 20, total_kg: 600 }] }] }
afterEach(cleanup)
beforeEach(() => { wz.byId.mockReset().mockResolvedValue(DOC); wz.ustawWydruk.mockReset().mockImplementation(async (_: string, tryb: string, nazwy: object[]) => ({ ...DOC, wydruk: { tryb, nazwy: nazwy.map(n => ({ tryb, ...n })) } })) })

describe('Na wydruku', () => {
  it('przełączenie na wszystkie pozycje i własna nazwa — po kolei, bez gubienia', async () => {
    const zmiana = vi.fn()
    render(<WydrukWz wzId="w" odswiez={0} onZmiana={zmiana} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Wszystkie pozycje' }))
    const pole = await screen.findByLabelText('Nazwa na wydruku: KEBAB MIX')
    expect(screen.getByText('15 kg, 20 szt, razem 300 kg')).toBeTruthy()
    fireEvent.change(pole, { target: { value: ' Kebab  domowy ' } }); fireEvent.blur(pole)
    fireEvent.click(screen.getByRole('button', { name: 'Zbiorczo' }))
    await waitFor(() => expect(wz.ustawWydruk.mock.calls).toEqual([['w', 'wszystkie', []], ['w', 'wszystkie', [{ klucz: 'KEBAB MIX', nazwa: 'Kebab domowy' }]], ['w', 'zbiorczo', []]]))
    await waitFor(() => expect(zmiana).toHaveBeenCalledTimes(3))
  })
  it('puste pole wraca do nazwy z programu bez zapisu; błąd zapisu widać', async () => {
    render(<WydrukWz wzId="w" odswiez={0} onZmiana={vi.fn()} />)
    const pole = await screen.findByLabelText(`Nazwa na wydruku: ${KUR}`) as HTMLInputElement
    fireEvent.change(pole, { target: { value: '' } }); fireEvent.blur(pole)
    expect(pole.value).toBe(KUR); expect(wz.ustawWydruk).not.toHaveBeenCalled()
    wz.ustawWydruk.mockRejectedValue(new Error('Dokument jest anulowany'))
    fireEvent.change(pole, { target: { value: 'X' } }); fireEvent.blur(pole)
    expect(await screen.findByText('Dokument jest anulowany')).toBeTruthy()
  })
})
