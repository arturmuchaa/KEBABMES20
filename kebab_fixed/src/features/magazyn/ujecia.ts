import type { UjecieKartonu } from '@/lib/api'
import { kgPl } from './wazenieMrozni'

// Sztuki ujęte ze spakowanego kartonu dla innego zamówienia (właściciel 22.12.2026).

/** Dopełniacz: „brakuje 1 sztuki”, „brakuje 3 sztuk”. */
export const brakSztuk = (n: number) => `${n} ${n === 1 ? 'SZTUKI' : 'SZTUK'}`
/** Biernik: „o 1 sztukę”, „o 3 sztuki”, „o 5 sztuk”. */
export const oSztuk = (n: number) => `${n} ${n === 1 ? 'SZTUKĘ' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'SZTUKI' : 'SZTUK'}`

export function podsumujUjecia(ujecia: UjecieKartonu[] | undefined) {
  const wszystkie = ujecia ?? []
  const brak = wszystkie.filter(u => u.tryb === 'dorob')
  const pokaz = brak.length ? brak : wszystkie
  return {
    sa: wszystkie.length > 0, brakuje: brak.length > 0, pokaz,
    szt: pokaz.reduce((a, u) => a + u.qty, 0), kg: pokaz.reduce((a, u) => a + u.qty * u.kgPerUnit, 0),
  }
}

export function kiedyKto(u: UjecieKartonu): string {
  const d = new Date(u.kiedy)
  const kiedy = Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  return `Zabrane dla: ${u.dlaKlienta || u.dlaZamowienia}${kiedy ? `, ${kiedy}` : ''}${u.kto ? `, ${u.kto}` : ''}`
}
