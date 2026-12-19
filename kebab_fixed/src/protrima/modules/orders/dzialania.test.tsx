// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import React from 'react'
import type { Cmd } from '../../shell/context'
import type { Akcja } from '../../ui/Akcje'
import { menuDzialan, DzialaniaProvider, useDzialaniaZakladki, useZgloszoneDzialania } from './dzialania'

afterEach(cleanup)

const cmds: Cmd[] = [
  { id: 'edit', group: 2, label: 'Edytuj', run: vi.fn() },
  { id: 'confirm', group: 2, label: 'Potwierdź', disabled: true, run: vi.fn() },
  { id: 'pallets', group: 3, label: 'Palety', run: vi.fn() },
  { id: 'docs', group: 3, label: 'Dokumenty', menu: [{ label: 'Wystaw WZ…', onSelect: vi.fn() }] },
  { id: 'print', group: 4, label: 'Drukuj', menuOnly: true, menu: [{ label: 'Kartki palet', onSelect: vi.fn() }] },
  { id: 'done', group: 8, label: 'Oznacz jako zrealizowane…', menuOnly: true, run: vi.fn() },
  { id: 'cancel', group: 9, label: 'Anuluj zamówienie…', menuOnly: true, danger: true, run: vi.fn() },
  { id: 'delete', group: 9, label: 'Usuń zamówienie…', menuOnly: true, danger: true, run: vi.fn() },
]
const A = (id: string, extra: Partial<Akcja> = {}): Akcja => ({ id, label: `Akcja ${id}`, run: vi.fn(), ...extra })
const naglowki = (items: ReturnType<typeof menuDzialan>) => items.filter(i => i.header).map(i => i.header)
const etykiety = (items: ReturnType<typeof menuDzialan>) => items.filter(i => !i.header && !i.sep).map(i => i.label)

describe('menuDzialan', () => {
  it('kolejność grup', () => {
    const m = menuDzialan(cmds, { nazwa: 'Palety', akcje: [A('1')] })
    expect(naglowki(m)).toEqual(['Zamówienie', 'Ta zakładka: Palety', 'Drukuj', 'Dokumenty', 'Niebezpieczne'])
    expect(etykiety(m)).toEqual(['Edytuj', 'Potwierdź', 'Oznacz jako zrealizowane…', 'Akcja 1', 'Kartki palet', 'Wystaw WZ…', 'Anuluj zamówienie…', 'Usuń zamówienie…'])
    expect(m.find(i => i.label === 'Usuń zamówienie…')!.danger).toBe(true)
    expect(m.find(i => i.label === 'Potwierdź')!.disabled).toBe(true)
  })
  it('dymki (powód wyszarzenia) przechodzą do menu', () => {
    const m = menuDzialan([{ id: 'edit', group: 2, label: 'Edytuj', disabled: true, tip: 'Edytować można szkic albo potwierdzone' }], { nazwa: 'Palety', akcje: [A('1', { disabled: true, tip: 'Zaznacz palety ptaszkiem' })] })
    expect(m.find(i => i.label === 'Edytuj')!.tip).toBe('Edytować można szkic albo potwierdzone')
    expect(m.find(i => i.label === 'Akcja 1')!.tip).toBe('Zaznacz palety ptaszkiem')
  })
  it('bez zakładki brak grupy "Ta zakładka"', () => {
    expect(naglowki(menuDzialan(cmds, null))).not.toContain('Ta zakładka: Palety')
    expect(naglowki(menuDzialan(cmds, { nazwa: 'X', akcje: [] }))).toEqual(['Zamówienie', 'Drukuj', 'Dokumenty', 'Niebezpieczne'])
  })
  it('ukryte pominięte, disabled zachowane, duplikaty raz', () => {
    const m = menuDzialan([], { nazwa: 'Palety', akcje: [A('1'), A('2', { ukryta: true }), A('3', { disabled: true }), A('1')] })
    expect(etykiety(m)).toEqual(['Akcja 1', 'Akcja 3'])
    expect(m.find(i => i.label === 'Akcja 3')!.disabled).toBe(true)
  })
})

describe('useDzialaniaZakladki', () => {
  function Zakladka() { useDzialaniaZakladki('Palety', [A('1')]); return null }
  function Podglad() { const z = useZgloszoneDzialania(); return <span data-testid="z">{z ? `${z.nazwa}:${z.akcje.length}` : 'brak'}</span> }
  function T({ pokaz }: { pokaz: boolean }) { return <DzialaniaProvider><Podglad />{pokaz && <Zakladka />}</DzialaniaProvider> }
  it('po odmontowaniu zakładki grupa znika', () => {
    const { rerender } = render(<T pokaz />)
    expect(screen.getByTestId('z').textContent).toBe('Palety:1')
    rerender(<T pokaz={false} />)
    expect(screen.getByTestId('z').textContent).toBe('brak')
  })
})
