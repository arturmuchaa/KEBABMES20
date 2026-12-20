import type { SekcjaSpisu, SpisWiersz } from '@/lib/api'

export const SEKCJE: Array<{ key: SekcjaSpisu; label: string; jednostka: string }> = [
  { key: 'surowiec', label: 'Surowiec', jednostka: 'kg' },
  { key: 'mieso', label: 'Mięso z rozbioru', jednostka: 'kg' },
  { key: 'przyprawione', label: 'Przyprawione', jednostka: 'kg' },
  { key: 'uboczne', label: 'Produkty uboczne', jednostka: 'kg' },
  { key: 'przyprawy', label: 'Przyprawy i dodatki', jednostka: 'kg' },
  { key: 'opakowania', label: 'Opakowania', jednostka: 'szt' },
  { key: 'wyrob', label: 'Wyrób gotowy', jednostka: 'szt' },
]
export const nazwaSekcji = (k: SekcjaSpisu) => SEKCJE.find(s => s.key === k)?.label ?? k

/** Liczba wpisana ręcznie z kartki: „12,5” → 12.5, „1 250” → 1250, puste → null, błędna lub ujemna → NaN. */
export function parseLiczba(s: string): number | null {
  const t = s.replace(/[\s\u00a0]/g, '').replace(',', '.')
  if (!t) return null
  if (!/^\d+(\.\d+)?$/.test(t)) return NaN
  return Number(t)
}

export const fmtIlosc = (n: number | null | undefined) =>
  n == null ? '' : n.toLocaleString('pl-PL', { maximumFractionDigits: 3 })
export const fmtRoznica = (n: number) => {
  const r = Math.round(n * 1000) / 1000
  return r > 0 ? `+${fmtIlosc(r)}` : r < 0 ? `−${fmtIlosc(-r)}` : '0'
}
export const roznica = (w: SpisWiersz) => (w.policzono == null ? null : Math.round((w.policzono - w.stanSystemu) * 1000) / 1000)
export const dataPl = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '')
export const dzisIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
