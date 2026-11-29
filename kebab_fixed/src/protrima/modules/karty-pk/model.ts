import type { DostawaDoWyboru, KartaPk, WierszKarty } from '@/lib/api'

export type StatusKarty = 'zatwierdzona' | 'brak-dostawy' | 'do-zatwierdzenia' | 'blad'

// pl-PL nie grupuje liczb 4-cyfrowych („1871”); w tabelach karty chcemy „1 871”.
const GRUPUJ = { useGrouping: 'always' } as unknown as Intl.NumberFormatOptions
const nf = (miejsc: number) => new Intl.NumberFormat('pl-PL', { minimumFractionDigits: miejsc, maximumFractionDigits: miejsc, ...GRUPUJ })

/** Liczba po polsku z ustaloną liczbą miejsc (kg mięsa 1, przyprawy 2). */
export function fmtKg(n: number, miejsc = 1): string {
  return nf(miejsc).format(n)
}

/** Liczba bez zbędnych zer: 5 → „5”, 12,4 → „12,4”. */
export function fmtIle(n: number): string {
  return new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 3, ...GRUPUJ }).format(n)
}

export function wiersze(k: KartaPk): WierszKarty[] {
  return [...k.skladniki, ...k.opakowania]
}

export function sumaRozpisu(w: WierszKarty): number {
  return Math.round(w.rozpis.reduce((s, r) => s + Number(r.qty || 0), 0) * 1000) / 1000
}

/** Wiersze, które blokują zatwierdzenie: brak jakiegokolwiek numeru dostawy. */
export function brakujaceWiersze(k: KartaPk): WierszKarty[] {
  return wiersze(k).filter(w => !w.bezDostawy && (w.rozpis.length === 0 || w.rozpis.some(r => !r.dfNo.trim())))
}

export function statusKarty(k: KartaPk): StatusKarty {
  if (k.status === 'zatwierdzona') return 'zatwierdzona'
  if (k.mieso.some(m => !m.znaleziona) || k.ostrzezenia.some(o => o.includes('nie istnieje w przyjęciach'))) return 'blad'
  if (brakujaceWiersze(k).length > 0) return 'brak-dostawy'
  return 'do-zatwierdzenia'
}

/** „05.2027” z daty ISO. */
function miesiacRok(iso: string): string {
  const [y, m] = iso.slice(0, 10).split('-')
  return `${m}.${y}`
}

export function dataPl(iso?: string | null): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  return d && m && y ? `${d}.${m}.${y}` : iso
}

export function etykietaDostawy(d: DostawaDoWyboru, unit: string): string {
  return [
    d.dfNo,
    d.supplierName,
    d.supplierBatchNo ? `partia ${d.supplierBatchNo}` : null,
    d.expiryDate ? `ważna do ${miesiacRok(d.expiryDate)}` : null,
    `zostało ${fmtIle(d.zostalo)} ${unit}`,
  ].filter(Boolean).join(' · ')
}
