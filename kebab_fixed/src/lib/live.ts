/**
 * Na żywo (spec 2026-11-29): jedno połączenie SSE na okno do `/api/live/zmiany`.
 *
 * fetch + strumień zamiast EventSource, bo EventSource nie wysyła nagłówka
 * `Authorization: Bearer`. Kanał niesie tylko nazwy tematów — dane ekran pobiera
 * jak dotąd przez REST. Po zerwaniu wznawia się sam (1 → 2 → 5 → 15 s), a po
 * wznowieniu wysyła sygnał do wszystkich tematów, żeby nadrobić zmiany z przerwy.
 */
import { BASE } from './api'
import { tokenStore } from '@/features/auth/storage'

export type TematLive = 'rozbior' | 'zaladunek' | 'zamowienia' | 'wyrob' | 'plan' | 'przyjecia' | 'zaloga' | 'opakowania' | 'wyjazdy' | 'druk'
export type StanLive = 'laczy' | 'online' | 'offline'
export interface Live {
  subscribe: (temat: TematLive, cb: () => void) => () => void
  onStan: (cb: (s: StanLive) => void) => () => void
  stan: () => StanLive
}

const PRZERWY = [1000, 2000, 5000, 15000]

export function createLive(deps: { url: string | (() => string); token: () => string | null; fetch: typeof fetch }): Live {
  const subs = new Map<string, Set<() => void>>()
  const stanCb = new Set<(s: StanLive) => void>()
  let stan: StanLive = 'offline'
  let ctrl: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let proba = 0
  let bylOnline = false

  const ustaw = (s: StanLive) => { if (s !== stan) { stan = s; stanCb.forEach(cb => cb(s)) } }
  const ile = () => [...subs.values()].reduce((a, s) => a + s.size, 0)
  const wyslij = (t: string) => {
    if (t === '*') subs.forEach(s => s.forEach(cb => cb()))
    else subs.get(t)?.forEach(cb => cb())
  }

  const zaplanuj = () => {
    if (timer || ile() === 0) return
    const ms = PRZERWY[Math.min(proba, PRZERWY.length - 1)]
    proba++
    timer = setTimeout(() => { timer = null; void polacz() }, ms)
  }

  const zdarzenie = (blok: string) => {
    let ev = 'message'; const dane: string[] = []
    for (const linia of blok.split('\n')) {
      if (linia.startsWith('event:')) ev = linia.slice(6).trim()
      else if (linia.startsWith('data:')) dane.push(linia.slice(5).trim())
    }
    if (ev === 'hello') {
      proba = 0
      ustaw('online')
      if (bylOnline) wyslij('*')
      bylOnline = true
    } else if (ev === 'message' && dane.length) {
      wyslij(dane.join('\n'))
    }
  }

  async function polacz() {
    if (ctrl || ile() === 0) return
    const c = new AbortController(); ctrl = c
    if (stan !== 'online') ustaw('laczy')
    const od = Date.now()
    let czysto = false
    try {
      const tok = deps.token()
      const url = typeof deps.url === 'function' ? deps.url() : deps.url
      const res = await deps.fetch(url, {
        headers: { Accept: 'text/event-stream', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
        signal: c.signal, cache: 'no-store',
      })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let bufor = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) { czysto = true; break }
        bufor += dec.decode(value, { stream: true }).replace(/\r/g, '')
        let i
        while ((i = bufor.indexOf('\n\n')) >= 0) {
          zdarzenie(bufor.slice(0, i)); bufor = bufor.slice(i + 2)
        }
      }
    } catch { /* zerwane albo odrzucone — niżej wznowienie */ }
    if (ctrl === c) {
      ctrl = null
      // Serwer sam zamknął długie połączenie (odnowienie co 5 min, restart) — od razu
      // nowe, bez „offline”. Krótkie albo zerwane → „offline” i wznowienie z przerwą.
      if (czysto && stan === 'online' && Date.now() - od > 5000) { void polacz(); return }
      ustaw('offline')
      zaplanuj()
    }
  }

  return {
    subscribe(temat, cb) {
      if (!subs.has(temat)) subs.set(temat, new Set())
      subs.get(temat)!.add(cb)
      void polacz()
      return () => {
        subs.get(temat)?.delete(cb)
        if (ile() === 0) {
          if (timer) { clearTimeout(timer); timer = null }
          const c = ctrl; ctrl = null; c?.abort()
          proba = 0; bylOnline = false
          ustaw('offline')
        }
      }
    },
    onStan(cb) { stanCb.add(cb); return () => { stanCb.delete(cb) } },
    stan: () => stan,
  }
}

export const live: Live = createLive({
  // Adres odczytywany przy łączeniu, nie przy imporcie modułu.
  url: () => `${BASE}/live/zmiany`,
  token: () => tokenStore.get(),
  fetch: (input, init) => fetch(input, init),
})
