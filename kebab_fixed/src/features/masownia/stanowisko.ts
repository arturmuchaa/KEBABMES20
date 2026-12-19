/**
 * Tryb stanowiska programu Masowanie (19.12.2026, droga A): ważenie przypraw
 * i masowanie są w dwóch pomieszczeniach, a program jeden. Każdy komputer
 * ustawia się raz w menu serwisowym; pamięć jest na urządzeniu.
 * Domyślnie „oba” — po aktualizacji hala pracuje jak dotąd.
 */
import { useSyncExternalStore } from 'react'

export type Stanowisko = 'oba' | 'wazalnia' | 'masownia'
export const STANOWISKA: Stanowisko[] = ['oba', 'wazalnia', 'masownia']
export const STANOWISKA_OPIS: Record<Stanowisko, string> = {
  oba: 'Oba tory (jak dotąd)',
  wazalnia: 'Ważalnia przypraw',
  masownia: 'Masownia',
}

const KEY = 'masowanie_stanowisko'
const sluchacze = new Set<() => void>()

export function czytajStanowisko(): Stanowisko {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'wazalnia' || v === 'masownia' || v === 'oba' ? v : 'oba'
  } catch {
    return 'oba'
  }
}

export function ustawStanowisko(s: Stanowisko): void {
  try { localStorage.setItem(KEY, s) } catch { /* brak pamięci — zostaje w sesji */ }
  for (const l of sluchacze) l()
}

function subskrybuj(l: () => void) {
  sluchacze.add(l)
  return () => { sluchacze.delete(l) }
}

export function useStanowisko(): [Stanowisko, (s: Stanowisko) => void] {
  const s = useSyncExternalStore(subskrybuj, czytajStanowisko, () => 'oba' as Stanowisko)
  return [s, ustawStanowisko]
}
