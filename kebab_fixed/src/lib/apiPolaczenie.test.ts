// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const lokalizacja = (pathname: string) => {
  const l = { pathname, search: '', href: '', reload: vi.fn() }
  vi.stubGlobal('location', l)
  return l
}
beforeEach(() => { vi.resetModules() })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('wygasła sesja', () => {
  it.each(['/magazyn.html', '/telefon.html', '/masowanie.html', '/produkcja.html', '/rozbior-v10.html', '/protrima.html'])(
    '%s zostaje u siebie', async p => {
      const l = lokalizacja(p)
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
      const { usersApi } = await import('./api')
      await expect(usersApi.list()).rejects.toThrow('Sesja wygasła')
      expect(l.reload).toHaveBeenCalled()
      expect(l.href).toBe('')
    })
})

describe('serwer milczy', () => {
  const cisza = () => vi.stubGlobal('fetch', vi.fn((_u: string, o: RequestInit) => new Promise((_r, odrzuc) => {
    o.signal?.addEventListener('abort', () => odrzuc(new DOMException('Aborted', 'AbortError')))
  })))
  it('odczyt kończy się błędem połączenia', async () => {
    vi.useFakeTimers(); lokalizacja('/magazyn.html'); cisza()
    const { usersApi, isOfflineError } = await import('./api')
    const w = usersApi.list().catch(e => e)
    await vi.advanceTimersByTimeAsync(31_000)
    expect(isOfflineError(await w)).toBe(true)
  })
  it('zapis mówi, że wynik jest nieznany', async () => {
    vi.useFakeTimers(); lokalizacja('/magazyn.html'); cisza()
    const { usersApi, isOfflineError } = await import('./api')
    const w = usersApi.setActive('w1', false).catch(e => e)
    await vi.advanceTimersByTimeAsync(66_000)
    const e = await w
    expect(e.message).toMatch(/Sprawdź, czy/)
    expect(isOfflineError(e)).toBe(false)
  })
})
