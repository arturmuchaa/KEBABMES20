/**
 * Co WZ pokazuje na wydruku (właściciel 24.12.2026): zbiorczo wg mięsa
 * („Kebab mrożony kurczak”) albo wszystkie pozycje (kebab mix, 15 kg, 20 szt, 300 kg),
 * w obu wersjach z nazwą wpisaną przez biuro. Jedno miejsce dla wydruku i okna wyboru.
 */
import type { TrybWydruku, WydrukWz, WzLine } from '@/lib/api'
import { scalPozycjeWz } from './wzLineMerge'
import { bezPowtorzonychSlow, nazwaBezWagi } from './nazwaWyrobu'

export type WierszWydruku = WzLine & {
  /** Nazwa z programu — po niej pamiętamy nazwę własną. */
  klucz: string
  /** To, co idzie na papier. */
  nazwa: string
  /** Pozycja zbiorcza: „polska / angielska” rozkłada się na dwa wiersze. */
  zbiorcza: boolean
}

const gr = (n: number) => Math.round(n * 100) / 100

/** Pozycja zbiorcza → osobno każda waga; suma wartości zostaje co do grosza. */
function rozbij(l: WzLine): WzLine[] {
  const sz = l.szczegoly
  // Rozbicie, które nie zgadza się z ilością dokumentu, kłamałoby na papierze.
  if (!sz?.length || sz.reduce((s, d) => s + d.qty, 0) !== Number(l.qty)) return [l]
  let zostalo = l.value == null ? null : Number(l.value)
  return sz.map((d, i) => {
    let value: number | null = null
    if (zostalo != null) {
      value = i === sz.length - 1 ? gr(zostalo) : gr((d.total_kg || d.qty) * Number(l.price ?? 0))
      zostalo = gr(zostalo - value)
    }
    return { ...l, name: d.name, qty: d.qty, kg_per_unit: d.kg_per_unit, total_kg: d.total_kg, value }
  })
}

export function pozycjeWydruku(lines: readonly WzLine[], wydruk?: WydrukWz | null) {
  const nazwaZb = (l: WzLine, jawnie: boolean) => l.invoice_name || (jawnie ? l.nazwa_zbiorcza : null) || null
  const tryb: TrybWydruku = wydruk?.tryb ?? (lines.some(l => l.invoice_name) ? 'zbiorczo' : 'wszystkie')
  const wlasne = new Map((wydruk?.nazwy ?? []).filter(n => n.tryb === tryb).map(n => [n.klucz, n.nazwa]))
  const zrodlo = tryb === 'wszystkie'
    ? lines.flatMap(rozbij).map(l => ({ ...l, zbiorcza: false }))
    : lines.map(l => {
      const n = nazwaZb(l, wydruk?.tryb === 'zbiorczo')
      // Zbiorcza linia opisuje kilka wag naraz, więc wagi sztuki nie pokazuje.
      return n ? { ...l, name: n, kg_per_unit: undefined, zbiorcza: true } : { ...l, zbiorcza: false }
    })
  const wiersze: WierszWydruku[] = scalPozycjeWz(zrodlo).map(l => {
    const klucz = l.zbiorcza ? l.name : nazwaBezWagi(bezPowtorzonychSlow(l.name), l.kg_per_unit)
    return { ...l, klucz, nazwa: wlasne.get(klucz) ?? klucz }
    // Towar dopisany z ręki (jogurt) na końcu, nie między kebabami.
  }).sort((a, b) => Number(a.stock_type === 'reczna') - Number(b.stock_type === 'reczna'))
  return {
    tryb, wiersze,
    mozeZbiorczo: lines.some(l => l.invoice_name || l.nazwa_zbiorcza),
    /** Zbiorcza pozycja bez zapisanych wag (starsza WZ) — „wszystkie” pokaże ją w całości. */
    brakRozbicia: lines.some(l => l.invoice_name && !(l.kg_per_unit) && rozbij(l).length === 1 && !l.szczegoly?.length),
  }
}
