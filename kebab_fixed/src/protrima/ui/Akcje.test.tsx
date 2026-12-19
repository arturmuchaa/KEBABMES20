// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../shell/context'
import { PasekAkcji, PasekZaznaczenia, AkcjeRzeczy, poziomPaska, type Akcja } from './Akcje'

const app = { appRef: { current: null }, scale: 1 } as unknown as AppApi
const r = (el: React.ReactElement) => render(<AppCtx.Provider value={app}>{el}</AppCtx.Provider>)
const A = (id: string, extra: Partial<Akcja> = {}): Akcja => ({ id, label: `Akcja ${id}`, run: vi.fn(), ...extra })
const przyciski = (c: HTMLElement) => within(c).getAllByRole('button').map(b => b.textContent)

afterEach(cleanup)

describe('PasekAkcji', () => {
  it('główna ostatnia, max 3 widoczne, reszta w Więcej', () => {
    const { container } = r(<PasekAkcji akcje={[A('1'), A('g', { glowna: true }), A('2'), A('3'), A('4')]} />)
    expect(przyciski(container)).toEqual(['Akcja 1', 'Akcja 2', 'Więcej', 'Akcja g'])
    expect(screen.getByText('Akcja g').closest('button')!.className).toContain('primary')
    fireEvent.click(screen.getByRole('button', { name: /Więcej/ }))
    const menu = screen.getByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map(b => b.textContent)).toEqual(['Akcja 3', 'Akcja 4'])
  })
  it('3 akcje bez Więcej', () => {
    const { container } = r(<PasekAkcji akcje={[A('1'), A('2'), A('g', { glowna: true })]} />)
    expect(przyciski(container)).toEqual(['Akcja 1', 'Akcja 2', 'Akcja g'])
  })
  it('wMenu zawsze w Więcej', () => {
    const { container } = r(<PasekAkcji akcje={[A('1'), A('m', { wMenu: true }), A('g', { glowna: true })]} />)
    expect(przyciski(container)).toEqual(['Akcja 1', 'Więcej', 'Akcja g'])
  })
  it('przygaszona główna: ostatnia, bez primary', () => {
    r(<PasekAkcji akcje={[A('g', { glowna: true, przygaszona: true }), A('1')]} />)
    expect(screen.getByRole('button', { name: 'Akcja g' }).className).not.toContain('primary')
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Akcja 1', 'Akcja g'])
  })
  it('ukryte pominięte', () => {
    const { container } = r(<PasekAkcji akcje={[A('1'), A('x', { ukryta: true })]} />)
    expect(przyciski(container)).toEqual(['Akcja 1'])
  })
  it('wyszarzona pozycja w Więcej mówi dlaczego (dymek)', () => {
    r(<PasekAkcji akcje={[A('1'), A('m', { wMenu: true, disabled: true, tip: 'Zaznacz palety ptaszkiem' })]} />)
    fireEvent.click(screen.getByRole('button', { name: /Więcej/ }))
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Akcja m' }).getAttribute('data-tip')).toBe('Zaznacz palety ptaszkiem')
  })
  it('Esc zamyka menu Więcej', () => {
    r(<PasekAkcji akcje={[A('1'), A('2'), A('3'), A('4')]} />)
    fireEvent.click(screen.getByRole('button', { name: /Więcej/ }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('poziomPaska', () => {
  it('progi', () => {
    expect(poziomPaska(800, 600, 400)).toBe('pelny')
    expect(poziomPaska(500, 600, 400)).toBe('krotki')
    expect(poziomPaska(300, 600, 400)).toBe('menu')
  })
})

describe('PasekZaznaczenia', () => {
  const R: [string, string, string] = ['paletę', 'palety', 'palet']
  it('nic gdy 0', () => {
    const { container } = r(<PasekZaznaczenia ile={0} rzeczownik={R} akcje={[A('1')]} onOdznacz={vi.fn()} />)
    expect(container.textContent).toBe('')
  })
  it('odmiana', () => {
    r(<PasekZaznaczenia ile={2} rzeczownik={R} akcje={[A('1')]} onOdznacz={vi.fn()} />)
    expect(screen.getByText('Zaznaczono 2 palety')).toBeTruthy(); cleanup()
    r(<PasekZaznaczenia ile={5} rzeczownik={R} akcje={[A('1')]} onOdznacz={vi.fn()} />)
    expect(screen.getByText('Zaznaczono 5 palet')).toBeTruthy(); cleanup()
    r(<PasekZaznaczenia ile={1} rzeczownik={R} akcje={[A('1')]} onOdznacz={vi.fn()} />)
    expect(screen.getByText('Zaznaczono 1 paletę')).toBeTruthy()
  })
  it('poziom krotki — krótkie etykiety', () => {
    const { container } = r(<PasekZaznaczenia ile={2} rzeczownik={R} poziom="krotki" akcje={[A('1', { krotko: 'K1' }), A('2')]} onOdznacz={vi.fn()} />)
    expect(container.querySelector('[data-poziom="krotki"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'K1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Akcja 2' })).toBeTruthy()
  })
  it('poziom menu — 2 widoczne + Więcej', () => {
    const { container } = r(<PasekZaznaczenia ile={2} rzeczownik={R} poziom="menu" akcje={[A('1'), A('2'), A('3'), A('4')]} onOdznacz={vi.fn()} />)
    expect(container.querySelector('[data-poziom="menu"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Akcja 3/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Więcej/ }))
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(b => b.textContent)).toEqual(['Akcja 3', 'Akcja 4'])
  })
  it('pełny poziom domyślnie', () => {
    const { container } = r(<PasekZaznaczenia ile={2} rzeczownik={R} akcje={[A('1')]} onOdznacz={vi.fn()} />)
    expect(container.querySelector('[data-poziom="pelny"]')).toBeTruthy()
  })
  it('przemierza, gdy akcja przestaje być ukryta przy tej samej liczbie akcji', () => {
    const obs: Array<() => void> = []
    const RO = class { constructor(f: () => void) { obs.push(f) } observe() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', RO)
    try {
    const { rerender } = r(<PasekZaznaczenia ile={2} rzeczownik={R} akcje={[A('1'), A('2', { ukryta: true })]} onOdznacz={vi.fn()} />)
    const przed = obs.length
    rerender(<AppCtx.Provider value={app}><PasekZaznaczenia ile={2} rzeczownik={R} akcje={[A('1'), A('2')]} onOdznacz={vi.fn()} /></AppCtx.Provider>)
    expect(obs.length).toBeGreaterThan(przed)
    } finally { vi.unstubAllGlobals() }
  })
  it('✕ woła onOdznacz', () => {
    const on = vi.fn()
    r(<PasekZaznaczenia ile={2} rzeczownik={R} akcje={[A('1')]} onOdznacz={on} />)
    fireEvent.click(screen.getByRole('button', { name: 'Odznacz wszystko' }))
    expect(on).toHaveBeenCalled()
  })
  it('dodatki po lewej akcji', () => {
    r(<PasekZaznaczenia ile={1} rzeczownik={R} akcje={[A('1')]} onOdznacz={vi.fn()} dodatki={<label>saldo</label>} />)
    expect(screen.getByText('saldo')).toBeTruthy()
  })
})

describe('AkcjeRzeczy', () => {
  it('danger osobno, na końcu', () => {
    const { container } = r(<AkcjeRzeczy tytul="Działania na palecie 1" akcje={[A('u', { danger: true, label: 'Usuń' }), A('1'), A('2')]} />)
    expect(screen.getByText('Działania na palecie 1')).toBeTruthy()
    expect(przyciski(container)).toEqual(['Akcja 1', 'Akcja 2', 'Usuń'])
    const u = screen.getByRole('button', { name: 'Usuń' })
    expect(u.className).toContain('danger')
    expect(u.closest('.akcje-rzeczy-danger')).toBeTruthy()
  })
  it('klik woła run', () => {
    const a = A('1')
    r(<AkcjeRzeczy tytul="t" akcje={[a]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Akcja 1' }))
    expect(a.run).toHaveBeenCalled()
  })
})
