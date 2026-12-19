// @vitest-environment jsdom
/**
 * Bramka wagi przypraw — to ona pilnuje, żeby nic nie „odważyło się" samo.
 *
 * Dwa wymagania hali (17.09.2026, właściciel): działka wagi przypraw to 100 g,
 * a pojemnik stoi na wadze przez całe ważenie — więc między składnikami wagę
 * się TARUJE. Bez tego odczyt poprzedniej przyprawy potrafi trafić w okno
 * następnej i zapisać ją bez dosypania choćby grama.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'

const waga = vi.hoisted(() => ({
  gross: 0, stable: true, connected: true, available: true, tare: vi.fn(),
}))

vi.mock('@/features/deboning/useScale', () => ({
  useScale: () => ({ ...waga }),
}))

import { SpiceWeighing } from './components/SpiceWeighing'
import type { SpiceItem } from './spiceCheck'

const PRZYPRAWY: SpiceItem[] = [
  { seq: 0, name: 'Sól', unit: 'kg', qty: 2 },
  { seq: 1, name: 'Papryka', unit: 'kg', qty: 2 },
]

/** Panel odlicza DWELL_MS = 800 ms spokojnego odczytu przed zapisem. */
const ODCZEKAJ = () => act(() => { vi.advanceTimersByTime(1200) })

function ekran(props: Partial<Parameters<typeof SpiceWeighing>[0]> = {}) {
  const onWeigh = vi.fn()
  const view = render(
    <SpiceWeighing items={PRZYPRAWY} weighed={{}}
      onWeigh={onWeigh} onDone={vi.fn()} onBack={vi.fn()} {...props} />,
  )
  return { onWeigh, view }
}

beforeEach(() => {
  vi.useFakeTimers()
  waga.gross = 0
  waga.stable = true
  waga.connected = true
  waga.tare = vi.fn()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('bramka wagi przypraw', () => {
  it('zapisuje przyprawę, gdy odczyt ustoi się w oknie', () => {
    const { onWeigh, view } = ekran()
    waga.gross = 2
    view.rerender(
      <SpiceWeighing items={PRZYPRAWY} weighed={{}}
        onWeigh={onWeigh} onDone={vi.fn()} onBack={vi.fn()} />,
    )
    ODCZEKAJ()
    expect(onWeigh).toHaveBeenCalledTimes(1)
    expect(onWeigh.mock.calls[0][0].name).toBe('Sól')
  })

  it('NIE zapisuje kolejnej przyprawy, dopóki poprzednia leży na wadze', () => {
    const onWeigh = vi.fn()
    // Sól już odważona; na wadze nadal stoi pojemnik z solą (2 kg), a papryka
    // ma dokładnie tyle samo — bez tary panel „odważyłby" ją sam.
    waga.gross = 2
    render(
      <SpiceWeighing items={PRZYPRAWY} weighed={{ 0: { weighed: 2, manual: false } }}
        onWeigh={onWeigh} onDone={vi.fn()} onBack={vi.fn()} />,
    )
    ODCZEKAJ()
    expect(onWeigh).not.toHaveBeenCalled()
    expect(screen.getByText(/Wyzeruj wagę pod kolejną przyprawę/i)).toBeInTheDocument()
  })

  it('po wyzerowaniu wagi bramka znów przyjmuje odczyt', () => {
    const onWeigh = vi.fn()
    const props = { items: PRZYPRAWY, weighed: { 0: { weighed: 2, manual: false } },
      onWeigh, onDone: vi.fn(), onBack: vi.fn() }
    waga.gross = 2
    const view = render(<SpiceWeighing {...props} />)
    ODCZEKAJ()

    waga.gross = 0            // operator wcisnął tarę
    view.rerender(<SpiceWeighing {...props} />)
    ODCZEKAJ()
    expect(onWeigh).not.toHaveBeenCalled()  // pusta waga to nie odważona przyprawa

    waga.gross = 2            // dosypał paprykę
    view.rerender(<SpiceWeighing {...props} />)
    ODCZEKAJ()
    expect(onWeigh).toHaveBeenCalledTimes(1)
    expect(onWeigh.mock.calls[0][0].name).toBe('Papryka')
  })

  it('pusta waga nie zalicza drobnej przyprawy mieszczącej się w tolerancji', () => {
    const onWeigh = vi.fn()
    waga.gross = 0
    render(
      <SpiceWeighing items={[{ seq: 0, name: 'Kmin', unit: 'kg', qty: 0.1 }]} weighed={{}}
        onWeigh={onWeigh} onDone={vi.fn()} onBack={vi.fn()} />,
    )
    ODCZEKAJ()
    expect(onWeigh).not.toHaveBeenCalled()
  })

  it('przycisk zerowania wysyła tarę do miernika', () => {
    ekran()
    fireEvent.click(screen.getByRole('button', { name: /Wyzeruj wagę/i }))
    expect(waga.tare).toHaveBeenCalled()
  })

  it('bez wagi nie ma czego zerować — zostaje wpis ręczny', () => {
    waga.connected = false
    ekran()
    expect(screen.queryByRole('button', { name: /Wyzeruj wagę/i })).toBeNull()
    expect(screen.getByRole('button', { name: /Zatwierdź ręcznie/ })).toBeInTheDocument()
  })
})

/**
 * Tarowanie przez program (właściciel 19.12.2026: „aby system tarował wagę po
 * zważeniu jednego składnika”). Po zapisie panel zapamiętuje wskazanie wagi
 * i liczy już tylko to, co dosypano — bez dotykania ekranu.
 */
describe('program sam taruje wagę między składnikami', () => {
  const props = (weighed: Record<number, { weighed: number; manual: boolean }>, onWeigh = vi.fn()) =>
    ({ items: PRZYPRAWY, weighed, onWeigh, onDone: vi.fn(), onBack: vi.fn() })

  it('po zapisie soli papryka liczy się od zera, bez „Wyzeruj wagę”', () => {
    const onWeigh = vi.fn()
    const view = render(<SpiceWeighing {...props({}, onWeigh)} />)
    waga.gross = 2; view.rerender(<SpiceWeighing {...props({}, onWeigh)} />); ODCZEKAJ()
    expect(onWeigh).toHaveBeenCalledTimes(1)

    // Rodzic zapisał sól; pojemnik z solą dalej stoi na wadze (2 kg).
    view.rerender(<SpiceWeighing {...props({ 0: { weighed: 2, manual: false } }, onWeigh)} />); ODCZEKAJ()
    expect(onWeigh).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Wyzeruj wagę pod kolejną przyprawę/i)).toBeNull()
    expect(screen.getByText(/Waga wyzerowana — sypiesz/i)).toBeInTheDocument()

    waga.gross = 4.01; view.rerender(<SpiceWeighing {...props({ 0: { weighed: 2, manual: false } }, onWeigh)} />); ODCZEKAJ()
    expect(onWeigh).toHaveBeenCalledTimes(2)
    expect(onWeigh.mock.calls[1][0].name).toBe('Papryka')
    expect(onWeigh.mock.calls[1][1]).toBeCloseTo(2.01, 3)
    expect(waga.tare).not.toHaveBeenCalled()
  })

  it('„Wyzeruj wagę” zeruje w programie, nawet gdy miernik nie przyjmie komendy', () => {
    const onWeigh = vi.fn()
    waga.gross = 0.4   // worek z resztką na wadze
    const view = render(<SpiceWeighing {...props({}, onWeigh)} />); ODCZEKAJ()
    expect(screen.getByText(/Wyzeruj wagę pod kolejną przyprawę/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Wyzeruj wagę/i }))
    expect(waga.tare).toHaveBeenCalled()
    waga.gross = 2.4; view.rerender(<SpiceWeighing {...props({}, onWeigh)} />); ODCZEKAJ()
    expect(onWeigh).toHaveBeenCalledTimes(1)
    expect(onWeigh.mock.calls[0][1]).toBeCloseTo(2, 3)
  })

  it('tara wciśnięta na mierniku (waga spada do zera) nie robi ujemnego odczytu', () => {
    const onWeigh = vi.fn()
    const view = render(<SpiceWeighing {...props({}, onWeigh)} />)
    waga.gross = 2; view.rerender(<SpiceWeighing {...props({}, onWeigh)} />); ODCZEKAJ()
    view.rerender(<SpiceWeighing {...props({ 0: { weighed: 2, manual: false } }, onWeigh)} />)
    waga.gross = 0; view.rerender(<SpiceWeighing {...props({ 0: { weighed: 2, manual: false } }, onWeigh)} />); ODCZEKAJ()
    waga.gross = 2; view.rerender(<SpiceWeighing {...props({ 0: { weighed: 2, manual: false } }, onWeigh)} />); ODCZEKAJ()
    expect(onWeigh).toHaveBeenCalledTimes(2)
    expect(onWeigh.mock.calls[1][1]).toBeCloseTo(2, 3)
  })
})

describe('pasek dosypywania', () => {
  it('mówi, ile jeszcze dosypać, a po przekroczeniu — ile zdjąć', () => {
    const items = [{ seq: 0, name: 'Sól', unit: 'kg', qty: 6 }]
    const p = { items, weighed: {}, onWeigh: vi.fn(), onDone: vi.fn(), onBack: vi.fn() }
    const view = render(<SpiceWeighing {...p} />); ODCZEKAJ()
    waga.gross = 4.76; view.rerender(<SpiceWeighing {...p} />)
    expect(screen.getByText('Dosyp jeszcze 1,24 kg')).toBeInTheDocument()
    expect(screen.getByTestId('pasek-dosypu')).toBeInTheDocument()
    waga.gross = 6.12; view.rerender(<SpiceWeighing {...p} />)
    expect(screen.getByText('Za dużo o 120 g — zdejmij')).toBeInTheDocument()
  })
})

describe('wyjście z ważenia', () => {
  it('z odważonymi pozycjami „Wróć” pyta, zanim je wyrzuci', () => {
    const onBack = vi.fn()
    render(<SpiceWeighing items={PRZYPRAWY} weighed={{ 0: { weighed: 2, manual: false } }}
      onWeigh={vi.fn()} onDone={vi.fn()} onBack={onBack} />)
    fireEvent.click(screen.getByRole('button', { name: /Wróć/ }))
    expect(onBack).not.toHaveBeenCalled()
    expect(screen.getByText(/Przerwać ważenie\?/)).toBeInTheDocument()
    expect(screen.getByText(/Odważone 1 z 2 przepadną/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ważę dalej' }))
    expect(screen.queryByText(/Przerwać ważenie\?/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Wróć/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Przerwij ważenie' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('bez odważonych pozycji „Wróć” wychodzi od razu', () => {
    const onBack = vi.fn()
    render(<SpiceWeighing items={PRZYPRAWY} weighed={{}} onWeigh={vi.fn()} onDone={vi.fn()} onBack={onBack} />)
    fireEvent.click(screen.getByRole('button', { name: /Wróć/ }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
