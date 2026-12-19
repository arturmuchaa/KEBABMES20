// @vitest-environment jsdom
/**
 * Ważalnia (19.12.2026): przy każdej przyprawie dostawa DF. Program podpowiada
 * najstarszą, pracownik może wziąć inną — wtedy podaje powód.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'

const waga = vi.hoisted(() => ({
  gross: 0, stable: true, connected: true, available: true, tare: vi.fn(),
}))
vi.mock('@/features/deboning/useScale', () => ({ useScale: () => ({ ...waga }) }))

import { SpiceWeighing } from './components/SpiceWeighing'
import { WyborDostawy, POWODY_INNEJ_DOSTAWY, type DostawaPrzyprawy } from './components/WyborDostawy'
import type { SpiceItem } from './spiceCheck'

const D = (lotId: string, dfNo: string, qty: number, podpowiedz = false): DostawaPrzyprawy => ({
  lotId, dfNo, receivedDate: '2026-12-01', expiryDate: '2027-06-30', qtyAvailable: qty,
  supplierBatchNo: null, podpowiedz,
})
const SOL: SpiceItem = { seq: 0, name: 'Sól', unit: 'kg', qty: 1.2, ingredientId: 'ing-sol' }

beforeEach(() => { vi.useFakeTimers(); waga.gross = 0; waga.stable = true; waga.connected = true })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('WyborDostawy', () => {
  it('podpowiada najstarszą dostawę na górze z napisem „podpowiedź”', () => {
    render(<WyborDostawy dostawy={[D('a', 'DF/3/11', 4, true), D('b', 'DF/1/12', 9)]} potrzeba={1.2} onWybierz={vi.fn()} />)
    const kafle = screen.getAllByRole('button', { name: /DF\// })
    expect(kafle[0]).toHaveTextContent('DF/3/11')
    expect(kafle[0]).toHaveTextContent('podpowiedź')
    expect(kafle[1]).not.toHaveTextContent('podpowiedź')
    expect(kafle[0]).toHaveTextContent('01.12.2026')
  })

  it('podpowiedziana dostawa bez pytania o powód', () => {
    const onWybierz = vi.fn()
    render(<WyborDostawy dostawy={[D('a', 'DF/3/11', 4, true), D('b', 'DF/1/12', 9)]} potrzeba={1.2} onWybierz={onWybierz} />)
    fireEvent.click(screen.getByRole('button', { name: /DF\/3\/11/ }))
    expect(onWybierz).toHaveBeenCalledWith({ lotId: 'a' })
  })

  it('inna dostawa pyta o powód — bez powodu nie przechodzi', () => {
    const onWybierz = vi.fn()
    render(<WyborDostawy dostawy={[D('a', 'DF/3/11', 4, true), D('b', 'DF/1/12', 9)]} potrzeba={1.2} onWybierz={onWybierz} />)
    fireEvent.click(screen.getByRole('button', { name: /DF\/1\/12/ }))
    expect(onWybierz).not.toHaveBeenCalled()
    expect(POWODY_INNEJ_DOSTAWY).toEqual(['Najstarsza zastawiona / niedostępna', 'Otwarty worek z innej dostawy', 'Inny powód'])
    for (const p of POWODY_INNEJ_DOSTAWY) expect(screen.getByRole('button', { name: p })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Otwarty worek z innej dostawy' }))
    expect(onWybierz).toHaveBeenCalledWith({ lotId: 'b', powod: 'Otwarty worek z innej dostawy' })
  })
})

function ekran(dostawy: Record<string, DostawaPrzyprawy[]> | undefined) {
  const onWeigh = vi.fn()
  const props = { items: [SOL], weighed: {}, onWeigh, onDone: vi.fn(), onBack: vi.fn(), dostawy }
  const view = render(<SpiceWeighing {...props} />)
  const odczyt = (kg: number) => {
    waga.gross = 0; view.rerender(<SpiceWeighing {...props} />)
    act(() => { vi.advanceTimersByTime(50) })
    waga.gross = kg; view.rerender(<SpiceWeighing {...props} />)
    act(() => { vi.advanceTimersByTime(1200) })
  }
  return { onWeigh, odczyt }
}

describe('ważenie z dostawą', () => {
  it('dostawa bez numeru DF opisana datą przyjęcia, bez „z dostawy dostawa”', () => {
    ekran({ 'ing-sol': [{ ...D('a', '', 4, true), receivedDate: '2026-06-19' }] })
    expect(screen.getByText(/z dostawy bez numeru, przyjętej 19\.06\.2026/)).toBeInTheDocument()
    expect(screen.queryByText(/z dostawy dostawa/)).not.toBeInTheDocument()
  })

  it('domyślnie bierze najstarszą — waga zapisuje bez dotykania ekranu', () => {
    const { onWeigh, odczyt } = ekran({ 'ing-sol': [D('a', 'DF/3/11', 4, true), D('b', 'DF/1/12', 9)] })
    expect(screen.queryByText('Z której dostawy bierzesz?')).not.toBeInTheDocument()
    expect(screen.getByText(/z dostawy DF\/3\/11/)).toBeInTheDocument()
    expect(screen.getByText('najstarsza')).toBeInTheDocument()
    odczyt(1.2)
    expect(onWeigh).toHaveBeenCalledWith(SOL, 1.2, false,
      { lots: [{ lotId: 'a', kg: 1.2 }], suggestedLotId: 'a', overrideReason: undefined })
  })

  it('„Zmień dostawę” otwiera listę; inna dostawa idzie z powodem', () => {
    const { onWeigh, odczyt } = ekran({ 'ing-sol': [D('a', 'DF/3/11', 4, true), D('b', 'DF/1/12', 9)] })
    fireEvent.click(screen.getByRole('button', { name: 'Zmień dostawę' }))
    expect(screen.getByText('Z której dostawy bierzesz?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /DF\/1\/12/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Najstarsza zastawiona / niedostępna' }))
    expect(screen.getByText(/z dostawy DF\/1\/12/)).toBeInTheDocument()
    odczyt(1.2)
    expect(onWeigh).toHaveBeenCalledWith(SOL, 1.2, false,
      { lots: [{ lotId: 'b', kg: 1.2 }], suggestedLotId: 'a', overrideReason: 'Najstarsza zastawiona / niedostępna' })
  })

  it('lista otwarta przez pomyłkę — „Zostaw najstarszą” wraca bez zmiany', () => {
    const { onWeigh, odczyt } = ekran({ 'ing-sol': [D('a', 'DF/3/11', 4, true), D('b', 'DF/1/12', 9)] })
    fireEvent.click(screen.getByRole('button', { name: 'Zmień dostawę' }))
    odczyt(1.2)
    expect(onWeigh).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Zostaw najstarszą/ }))
    expect(screen.getByText(/z dostawy DF\/3\/11/)).toBeInTheDocument()
  })

  it('gdy dostawa ma mniej niż potrzeba, resztę bierze z następnej i zapisuje dwie dostawy', () => {
    const { onWeigh, odczyt } = ekran({ 'ing-sol': [D('a', 'DF/3/11', 0.8, true), D('b', 'DF/1/12', 9)] })
    expect(screen.getByText(/0,8 kg z DF\/3\/11, reszta z DF\/1\/12/)).toBeInTheDocument()
    odczyt(1.2)
    expect(onWeigh.mock.calls[0][3].lots).toEqual([{ lotId: 'a', kg: 0.8 }, { lotId: 'b', kg: 0.4 }])
  })

  it('brak dostaw w systemie — komunikat i blokada pozycji', () => {
    const { onWeigh, odczyt } = ekran({ 'ing-sol': [] })
    expect(screen.getByText('Brak przyprawy Sól na stanie — przyjmij dostawę w biurze')).toBeInTheDocument()
    odczyt(1.2)
    expect(onWeigh).not.toHaveBeenCalled()
  })

  it('bez listy dostaw (tryb Oba) waży jak dotąd', () => {
    const { onWeigh, odczyt } = ekran(undefined)
    odczyt(1.2)
    expect(onWeigh).toHaveBeenCalledWith(SOL, 1.2, false, undefined)
  })
})

describe('wczytywanie dostaw', () => {
  it('lista jeszcze nie przyszła — „Wczytuję dostawy…”, nie „brak”', () => {
    const { onWeigh, odczyt } = ekran({})
    expect(screen.getByText('Wczytuję dostawy…')).toBeInTheDocument()
    expect(screen.queryByText(/Brak przyprawy/)).not.toBeInTheDocument()
    odczyt(1.2)
    expect(onWeigh).not.toHaveBeenCalled()
  })
})

describe('lista odważonych', () => {
  it('przy odważonej przyprawie widać dostawę, z której poszła', () => {
    render(<SpiceWeighing items={[SOL, { ...SOL, seq: 1, name: 'Papryka', ingredientId: 'ing-pap' }]}
      weighed={{ 0: { weighed: 1.2, manual: false,
        dostawa: { lots: [{ lotId: 'a', kg: 1.2 }], suggestedLotId: 'a', overrideReason: undefined } } }}
      onWeigh={vi.fn()} onDone={vi.fn()} onBack={vi.fn()}
      dostawy={{ 'ing-sol': [D('a', 'DF/3/11', 4, true)], 'ing-pap': [D('p', 'DF/9/12', 4, true)] }} />)
    expect(screen.getByTestId('odwazona-0')).toHaveTextContent('DF/3/11')
  })
})
