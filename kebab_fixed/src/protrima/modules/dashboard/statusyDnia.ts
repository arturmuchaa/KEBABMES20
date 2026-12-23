import type { StanDzialu, StatusDzialu } from '@/lib/api'

const godz = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })

export const STAN_DZIALU: Record<StanDzialu, string> = { trwa: 'w trakcie', przerwa: 'przerwa', koniec: 'zakończone', czeka: 'nie rozpoczęte' }

/** Zdanie pod nazwą etapu: „w trakcie od 06:05”. Przyjęcie to pojedyncze dostawy, więc mówi o ostatniej. */
export function opisStatusu(klucz: string, s: StatusDzialu | undefined): string {
  if (!s) return ''
  if (s.stan === 'czeka' || !s.od || !s.ostatnio) return klucz === 'przyjecia' ? 'dziś bez dostaw' : STAN_DZIALU.czeka
  if (klucz === 'przyjecia') return `ostatnia dostawa ${godz(s.ostatnio)}`
  return s.stan === 'trwa' ? `w trakcie od ${godz(s.od)}` : s.stan === 'przerwa' ? `przerwa od ${godz(s.ostatnio)}` : `zakończone ${godz(s.ostatnio)}`
}
