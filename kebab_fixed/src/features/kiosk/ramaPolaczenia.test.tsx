// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RamaPolaczenia } from './RamaPolaczenia'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('pokazuje i chowa pasek braku połączenia', async () => {
  vi.useFakeTimers()
  let dziala = false
  vi.stubGlobal('fetch', vi.fn(async () => { if (!dziala) throw new TypeError('Failed to fetch'); return new Response('{}') }))
  render(<RamaPolaczenia><p>ekran pracy</p></RamaPolaczenia>)
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  expect(screen.getByRole('alert').textContent).toMatch(/Brak połączenia z serwerem/)
  expect(screen.getByText('ekran pracy')).toBeTruthy()
  dziala = true
  await act(async () => { await vi.advanceTimersByTimeAsync(10_100) })
  expect(screen.queryByRole('alert')).toBeNull()
})
it('milczący serwer to też brak połączenia', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn((_u: string, o: RequestInit) => new Promise((_r, x) => o.signal?.addEventListener('abort', () => x(new Error('abort'))))))
  render(<RamaPolaczenia><p>x</p></RamaPolaczenia>)
  await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
  expect(screen.getByRole('alert')).toBeTruthy()
})
