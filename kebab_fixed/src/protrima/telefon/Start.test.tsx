// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Start } from './Start'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })
const mija = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const znak = () => screen.queryByRole('img', { name: 'PROTRIMA' })

it('znika po animacji, gdy program już się wczytał', () => {
  render(<Start laczy={false} />)
  mija(1000); expect(znak()).toBeTruthy()
  mija(300); mija(200); expect(znak()).toBeNull()
})
it('czeka na serwer i po chwili mówi, na co czeka', () => {
  const { rerender } = render(<Start laczy />)
  expect(screen.queryByText('Łączenie z serwerem…')).toBeNull()
  mija(3000); expect(screen.getByText('Łączenie z serwerem…')).toBeTruthy()
  rerender(<Start laczy={false} />); mija(200); expect(znak()).toBeNull()
})
it('dotknięcie zamyka animację od razu', () => {
  render(<Start laczy={false} />)
  fireEvent.pointerDown(znak()!); mija(200); expect(znak()).toBeNull()
})
