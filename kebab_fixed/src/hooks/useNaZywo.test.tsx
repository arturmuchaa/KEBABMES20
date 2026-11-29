// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useNaZywo } from './useNaZywo'
import type { Live } from '@/lib/live'

/** Hook ekranów: odświeża od razu po sygnale, najwyżej raz na 1 s, zapas co 60 s. */
function fakeLive() {
  const subs = new Map<string, Set<() => void>>()
  const l: Live & { emit: (t: string) => void; ile: (t: string) => number } = {
    subscribe: (t, cb) => { if (!subs.has(t)) subs.set(t, new Set()); subs.get(t)!.add(cb); return () => { subs.get(t)!.delete(cb) } },
    onStan: () => () => {}, stan: () => 'online',
    emit: t => subs.get(t)?.forEach(cb => cb()), ile: t => subs.get(t)?.size ?? 0,
  }
  return l
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('useNaZywo', () => {
  it('sygnał → odświeżenie od razu; seria w 1 s → jedno od razu + jedno na końcu', () => {
    const l = fakeLive(), refetch = vi.fn()
    renderHook(() => useNaZywo(['rozbior'], refetch, { aktywny: true, live: l }))
    act(() => l.emit('rozbior'))
    expect(refetch).toHaveBeenCalledTimes(1)
    act(() => { l.emit('rozbior'); l.emit('rozbior'); l.emit('rozbior') })
    expect(refetch).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(refetch).toHaveBeenCalledTimes(2)
  })

  it('nieaktywny: nie słucha i nie odpytuje', () => {
    const l = fakeLive(), refetch = vi.fn()
    renderHook(() => useNaZywo(['rozbior'], refetch, { aktywny: false, live: l }))
    expect(l.ile('rozbior')).toBe(0)
    act(() => { vi.advanceTimersByTime(120_000) })
    expect(refetch).not.toHaveBeenCalled()
  })

  it('zapas: odświeża co 60 s nawet bez sygnałów', () => {
    const l = fakeLive(), refetch = vi.fn()
    renderHook(() => useNaZywo(['zaladunek'], refetch, { aktywny: true, live: l }))
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('powrót na kartę (nieaktywny → aktywny) odświeża od razu', () => {
    const l = fakeLive(), refetch = vi.fn()
    const { rerender } = renderHook(({ a }) => useNaZywo(['rozbior'], refetch, { aktywny: a, live: l }), { initialProps: { a: false } })
    rerender({ a: true })
    expect(refetch).toHaveBeenCalledTimes(1)
  })
  it('zapasMs: 0 — bez własnego odpytywania (ekran ma swoje, hala), tylko sygnały', () => {
    const l = fakeLive(), refetch = vi.fn()
    renderHook(() => useNaZywo(['wyrob'], refetch, { aktywny: true, live: l, zapasMs: 0 }))
    act(() => { vi.advanceTimersByTime(300_000) })
    expect(refetch).not.toHaveBeenCalled()
    act(() => l.emit('wyrob'))
    expect(refetch).toHaveBeenCalledTimes(1)
  })
})
