/**
 * useNaZywo — ekran odświeża się w chwili zmiany na serwerze (spec 2026-11-29).
 *
 * Sygnał tematu → odświeżenie od razu, najwyżej raz na `minOdstepMs` (seria ważeń
 * daje jedno odświeżenie od razu i jedno na końcu). Zapas: co `zapasMs` także bez
 * sygnału (zerwane Wi-Fi); `zapasMs: 0` = bez zapasu (ekran odpytuje sam, np. hala).
 * Powrót na kartę (nieaktywny → aktywny) odświeża od razu.
 */
import { useEffect, useRef, useState } from 'react'
import { live as liveDomyslny, type Live, type StanLive, type TematLive } from '@/lib/live'

export function useNaZywo(
  tematy: TematLive[],
  refetch: () => void,
  opts: { aktywny: boolean; zapasMs?: number; minOdstepMs?: number; live?: Live },
): StanLive {
  const { aktywny, zapasMs = 60_000, minOdstepMs = 1000 } = opts
  const l = opts.live ?? liveDomyslny
  const ref = useRef(refetch)
  ref.current = refetch
  const [stan, setStan] = useState<StanLive>(l.stan())
  const klucz = tematy.join(',')
  const bylAktywny = useRef(aktywny)

  useEffect(() => {
    if (aktywny && !bylAktywny.current) ref.current()
    bylAktywny.current = aktywny
  }, [aktywny])

  useEffect(() => {
    if (!aktywny) return
    let ostatnio = -Infinity
    let koncowe: ReturnType<typeof setTimeout> | null = null
    const odswiez = () => { ostatnio = Date.now(); ref.current() }
    const sygnal = () => {
      const zostalo = ostatnio + minOdstepMs - Date.now()
      if (zostalo <= 0) odswiez()
      else if (!koncowe) koncowe = setTimeout(() => { koncowe = null; odswiez() }, zostalo)
    }
    const offs = klucz.split(',').map(t => l.subscribe(t as TematLive, sygnal))
    const offStan = l.onStan(setStan)
    setStan(l.stan())
    const zapas = zapasMs > 0 ? setInterval(odswiez, zapasMs) : null
    return () => {
      offs.forEach(o => o()); offStan()
      if (zapas) clearInterval(zapas)
      if (koncowe) clearTimeout(koncowe)
    }
  }, [aktywny, klucz, zapasMs, minOdstepMs, l])

  return stan
}
