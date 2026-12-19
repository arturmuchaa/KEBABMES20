// @vitest-environment jsdom
/** Masownia (19.12.2026): paczka i mięso ze skanu albo z listy; ważalnia drukuje kod paczki. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

import { kodPaczki, czytajKodPaczki } from './kodPaczki'
import { zplPaczki } from './mixingLabelZpl'
import { PackPicker } from './components/PackPicker'
import { MeatPicker } from './components/MeatPicker'
import { StanowiskoPanel } from './components/StanowiskoPanel'
import type { SpiceCart } from './useMasowniaData'

afterEach(() => { cleanup(); localStorage.clear() })

const skanuj = (kod: string) => {
  const pole = screen.getByLabelText(/Skanuj/)
  fireEvent.change(pole, { target: { value: kod } })
  fireEvent.keyDown(pole, { key: 'Enter' })
}

describe('kod paczki', () => {
  it('PRZ i numer, w obie strony', () => {
    expect(kodPaczki(12)).toBe('PRZ12')
    expect(czytajKodPaczki('PRZ12')).toBe(12)
    expect(czytajKodPaczki(' prz12 ')).toBe(12)
    expect(czytajKodPaczki('U0123')).toBeNull()
  })
  it('etykieta paczki ma DataMatrix z kodem, recepturę, wsad i worki', () => {
    const z = zplPaczki({ cartNo: 7, recipeName: 'KIRMIZI', orderNo: 'MAS/19/12/26', kgTarget: 200, bags: 1,
      weighedBy: 'Mehmet', weighedAt: '2026-12-19T10:00:00Z' })
    expect(z).toContain('^BX')
    expect(z).toContain('PRZ7')
    expect(z).toContain('KIRMIZI')
    expect(z).toContain('200 kg')
  })
})

const C = (id: string, nr: number, order: string, kg: number): SpiceCart => ({
  id, cart_no: nr, order_id: order, order_no: order === 'o1' ? 'MAS/1' : 'MAS/2', kg_target: kg, bags: 1,
  recipe_name: 'KIRMIZI', status: 'prepared', ingredients: [],
})

describe('paczka w masowni', () => {
  const ekran = (props: Partial<Parameters<typeof PackPicker>[0]> = {}) => {
    const onPick = vi.fn()
    render(<PackPicker carts={[C('c1', 7, 'o1', 200), C('c2', 8, 'o2', 200), C('c3', 9, 'o1', 600)]}
      machineId={1} maxKg={250} orderId="o1" onPick={onPick} onWeighNow={vi.fn()} onBack={vi.fn()} {...props} />)
    return onPick
  }
  it('skan właściwej paczki wybiera ją', () => {
    const onPick = ekran(); skanuj('PRZ7')
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }))
  })
  it('skan paczki innego zlecenia odrzucony', () => {
    const onPick = ekran(); skanuj('PRZ8')
    expect(onPick).not.toHaveBeenCalled()
    expect(screen.getAllByText('Ta paczka jest do zlecenia MAS/2').length).toBeGreaterThan(0)
  })
  it('skan paczki za dużej na tę masownicę odrzucony', () => {
    const onPick = ekran(); skanuj('PRZ9')
    expect(onPick).not.toHaveBeenCalled()
    expect(screen.getAllByText('Paczka na 600 kg — masownica 1 bierze najwyżej 250 kg').length).toBeGreaterThan(0)
  })
  it('nieznany kod', () => {
    ekran(); skanuj('PRZ99')
    expect(screen.getByText('Nie znam takiej paczki')).toBeInTheDocument()
  })
  it('tryb masownia nie pozwala ważyć przy maszynie', () => {
    ekran({ bezWazenia: true })
    expect(screen.queryByRole('button', { name: /Odważ teraz przy maszynie/ })).not.toBeInTheDocument()
  })
})

describe('mięso ze skanu', () => {
  const meat = {
    pallets: [
      { id: 'p1', palletNo: '11', kgNet: 200, expiryDate: '2026-12-30', lots: [{ lotNo: '743', kg: 200 }] },
      { id: 'p2', palletNo: '12', kgNet: 200, expiryDate: '2026-12-30', lots: [{ lotNo: '744', kg: 200 }] },
    ],
    lots: [
      { meatStockId: 'm1', lotNo: '743', materialName: 'Mięso z/s', materialTypeId: 'mat-mieso-zs', kgFree: 200, expiryDate: '2026-12-30' },
      { meatStockId: 'm2', lotNo: '744', materialName: 'Mięso z/s', materialTypeId: 'mat-mieso-zs', kgFree: 200, expiryDate: '2026-12-30' },
    ], taken: {},
  }
  const ekran = () => render(<MeatPicker meat={meat as any} orderId="o1" orderLots={[{ meatLotNo: '743' }]}
    targetKg={200} maxKg={250} onConfirm={vi.fn()} onBack={vi.fn()} />)
  it('skan palety spoza partii biura zatrzymany', () => {
    ekran(); skanuj('12')
    expect(screen.getByRole('alert')).toHaveTextContent(/744/)
  })
  it('skan palety z partii biura ją bierze', () => {
    ekran(); skanuj('11')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Załaduj/ })).toBeEnabled()
  })
})

describe('menu serwisowe', () => {
  it('przełącza stanowisko', () => {
    render(<StanowiskoPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Ważalnia przypraw' }))
    expect(localStorage.getItem('masowanie_stanowisko')).toBe('wazalnia')
    expect(screen.getByRole('button', { name: 'Ważalnia przypraw' })).toHaveAttribute('aria-pressed', 'true')
  })
})
