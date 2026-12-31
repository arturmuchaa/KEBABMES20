/**
 * Na co magazyn ma dzwonek: wyjazdy sztuk i auta, które podjechały (właściciel 31.12.2026).
 * Sygnał przychodzi od razu, odpytywanie co 15 s jest zapasem. Gong powtarza się co 30 s, dopóki
 * ktoś nie otworzy wyjazdu albo auta. Zmiana ilości przez biuro ma nowy `dzwonek`, więc dzwoni od nowa.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { magazynApi, type WezwanieAuta, type WyjazdSztuk } from '@/lib/api'
import { useNaZywo } from '@/hooks/useNaZywo'
import { grajDostawa } from '../dzwiek'

const POWTORKA_MS = 30_000
const PAMIEC = 'magazyn.wyjazdy.widziane'
const wczytajWidziane = (): string[] => { try { const x = JSON.parse(localStorage.getItem(PAMIEC) ?? '[]'); return Array.isArray(x) ? x : [] } catch { return [] } }

export function useWyjazdy() {
  const [stan, setStan] = useState<{ sztuki: WyjazdSztuk[]; auta: WezwanieAuta[] }>({ sztuki: [], auta: [] })
  const [widziane, setWidziane] = useState(wczytajWidziane)
  const zywy = useRef(true)
  const nr = useRef(0)

  const odswiez = useCallback(async () => {
    const moj = ++nr.current
    try {
      const d = await magazynApi.wyjazdy()
      if (zywy.current && moj === nr.current) setStan({ sztuki: d?.sztuki ?? [], auta: d?.auta ?? [] })
    } catch { /* brak sieci pokazuje reszta kiosku; lista zostaje, jaka była */ }
  }, [])
  useEffect(() => {
    zywy.current = true
    void odswiez()
    const t = setInterval(() => void odswiez(), 15_000)
    return () => { zywy.current = false; clearInterval(t) }
  }, [odswiez])
  useNaZywo(['wyjazdy'], () => void odswiez(), { aktywny: true, zapasMs: 0 })

  /** Magazynier zobaczył wyjazd w tym kształcie — przestań dzwonić. */
  const zobaczone = useCallback((dzwonek: string) => setWidziane(w => {
    if (w.includes(dzwonek)) return w
    const n = [...w, dzwonek].slice(-200)
    try { localStorage.setItem(PAMIEC, JSON.stringify(n)) } catch { /* pamięć pełna: najwyżej zadzwoni jeszcze raz */ }
    return n
  }), [])

  const nowe = stan.sztuki.filter(w => !widziane.includes(w.dzwonek))
  const klucz = [...nowe.map(w => w.dzwonek), ...stan.auta.map(a => a.id)].join(',')
  useEffect(() => {
    if (!klucz) return
    grajDostawa()
    const t = setInterval(grajDostawa, POWTORKA_MS)
    return () => clearInterval(t)
  }, [klucz])

  return { ...stan, nowe, widziane, zobaczone, odswiez }
}
