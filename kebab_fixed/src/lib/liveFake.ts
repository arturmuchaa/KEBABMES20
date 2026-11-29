import type { Live, StanLive } from './live'

/** Atrapa kanału „na żywo” do testów ekranów: `emit(temat)`, `ustawStan(s)`. Tylko dla testów. */
export function fakeLive() {
  const subs = new Map<string, Set<() => void>>()
  const stanCb = new Set<(s: StanLive) => void>()
  let stan: StanLive = 'online'
  const l: Live & { emit: (t: string) => void; ustawStan: (s: StanLive) => void; ile: (t: string) => number; reset: () => void } = {
    subscribe: (t, cb) => { if (!subs.has(t)) subs.set(t, new Set()); subs.get(t)!.add(cb); return () => { subs.get(t)!.delete(cb) } },
    onStan: cb => { stanCb.add(cb); return () => { stanCb.delete(cb) } },
    stan: () => stan,
    emit: t => subs.get(t)?.forEach(cb => cb()),
    ustawStan: s => { stan = s; stanCb.forEach(cb => cb(s)) },
    ile: t => subs.get(t)?.size ?? 0,
    reset: () => { subs.clear(); stanCb.clear(); stan = 'online' },
  }
  return l
}
