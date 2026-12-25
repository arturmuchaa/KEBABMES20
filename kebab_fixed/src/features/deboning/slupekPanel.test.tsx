// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NajpierwLaczony, SkladSlupkaOkno, SlupekPanel } from './SlupekPanel'

afterEach(cleanup)
const wolne = [{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 296 }]
const panel = (netKg: number, w = wolne) => render(
  <SlupekPanel netKg={netKg} stable partia="901" wolne={w} busy={false} onEtykieta={() => {}} />)
const okno = (onDrukuj = vi.fn(), netKg = 200, w = wolne, reszty: typeof wolne = []) => {
  render(<SkladSlupkaOkno reszty={reszty} netKg={netKg} partia="901" wolne={w} onDrukuj={onDrukuj} onZamknij={() => {}} />); return onDrukuj
}

describe('SlupekPanel', () => {
  it('pokazuje mięso bez etykiety i ile brakuje do 200 kg', () => {
    panel(156.5)
    expect(screen.getByTestId('bez-etykiety').textContent).toContain('Partia 90050')
    expect((screen.getByRole('button', { name: /Brakuje 43,5 kg/ }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('199,9 kg nie dostaje etykiety, 200,0 kg dostaje', () => {
    panel(199.9); expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true); cleanup()
    panel(200); expect((screen.getByRole('button', { name: /Etykieta słupka 200 kg/ }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('po wydruku', () => {
  it('ten sam słupek nie dostanie drugiej etykiety, dopóki stoi na wadze', () => {
    render(<SlupekPanel netKg={200} stable zjedz partia="901" wolne={wolne} busy={false} onEtykieta={() => {}} />)
    expect((screen.getByRole('button', { name: /zjedź z wagi/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('SkladSlupkaOkno', () => {
  it('reszta starej partii wchodzi w całości: nie da się jej zmniejszyć ani pominąć', () => {
    const d = okno(vi.fn(), 200, wolne, [wolne[0]])
    expect(screen.queryByRole('button', { name: /z partii 900/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Tylko partia/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Zgadza się/ }))
    expect(d.mock.calls[0][0].lots).toEqual([{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 150 }])
  })
  it('partie rozbierane równolegle: operator dodaje kilogramy drugiej partii', () => {
    const d = okno(); fireEvent.click(screen.getByRole('button', { name: 'Dodaj 10 kg z partii 900' }))
    fireEvent.click(screen.getByRole('button', { name: /Zgadza się/ }))
    expect(d.mock.calls[0][0].lots).toEqual([{ lotNo: '900', kg: 10 }, { lotNo: '901', kg: 190 }])
  })
  it('więcej na wadze, niż zważono: nie drukuje i mówi o ile', () => {
    okno(vi.fn(), 200, [{ lotNo: '901', kg: 182 }])
    expect(screen.getByRole('alert').textContent).toContain('o 18,0 kg więcej')
    expect((screen.getByRole('button', { name: /Zgadza się/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('NajpierwLaczony', () => {
  it('mówi, ile świeżego mięsa dołożyć do reszty', () => {
    render(<NajpierwLaczony partia="901" wolne={wolne} reszty={[wolne[0]]} onBrakReszty={() => {}} />)
    const t = screen.getByRole('alert').textContent
    expect(t).toContain('Partia 900reszta, całość50,0 kg'); expect(t).toContain('Partia 901świeże mięso150,0 kg')
  })
})
