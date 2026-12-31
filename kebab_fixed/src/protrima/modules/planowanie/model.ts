import type { PlanWyjazd } from '@/lib/api'
import { ile } from '../../data/tekst'

/** Planowanie — pomocnicze czyste funkcje widoku (19.12.2026). */
export const DNI_TYG = ['niedz.', 'pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.']
export const DNI_KROTKO = ['nd', 'pn', 'wt', 'śr', 'cz', 'pt', 'sb']

export const isoDnia = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const zIso = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d) }
export const dodajDni = (iso: string, n: number) => { const d = zIso(iso); d.setDate(d.getDate() + n); return isoDnia(d) }
export const dzienTyg = (iso: string) => DNI_TYG[zIso(iso).getDay()]
export const ddmm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`

/** „12 450 kg” — tysiące odstępem. */
export const kg = (n: number | null | undefined) =>
  `${String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} kg`
export const proc = (x: number | null | undefined) => (x == null ? '—' : `${Math.round(x * 100)}%`)

/** Szerokości pasków masowania względem maksimum (zaplanowane, do zaplanowania, znacznik celu). */
export function paskiMasowania(zaplanowane: number, doZaplanowania: number, cel: number, maks: number) {
  const skala = Math.max(maks, zaplanowane + doZaplanowania, 1)
  return {
    zaplanowane: Math.min(100, (zaplanowane / skala) * 100),
    doZaplanowania: Math.min(100, (doZaplanowania / skala) * 100),
    cel: (cel / skala) * 100,
    maks: (maks / skala) * 100,
    razem: zaplanowane + doZaplanowania,
  }
}

export const WAGA: Record<number, { kolor: string; tlo: string; etykieta: string }> = {
  3: { kolor: 'var(--crit-ink)', tlo: 'var(--crit-tint)', etykieta: 'Pilne' },
  2: { kolor: 'var(--warn-ink)', tlo: 'var(--warn-tint)', etykieta: 'Uwaga' },
  1: { kolor: 'var(--ink-2)', tlo: 'var(--info-tint)', etykieta: 'Info' },
}

export const DZIALY_ETYKIETY: Array<[import('@/lib/api').Dzial, string]> = [
  ['masownia', 'Masownia'], ['produkcja', 'Produkcja'], ['magazyn', 'Magazyn (pakowanie)'], ['wyjazdy', 'Wyjazdy'],
]

export interface AkcjaWyjazdu { tekst: string; ton: 'zle' | 'uwaga' | 'dobrze' | 'cicho' }

/** Czy przy wyjeździe jest co robić (gotowe, na aucie i wysłane nie mają przycisku). */
export const jestCoRobic = (w: PlanWyjazd) => akcjeWyjazdu(w).some(a => a.ton === 'zle' || a.ton === 'uwaga')

/** Co trzeba zrobić, żeby zamówienie mogło wyjechać; bez zaległości: jedno słowo o stanie. */
export function akcjeWyjazdu(w: PlanWyjazd): AkcjaWyjazdu[] {
  if (w.status === 'done') return [{ tekst: 'wysłane', ton: 'cicho' }]
  const s = w.stan
  if (!s) return []
  // Twarde spacje: w wąskiej kolumnie dnia liczba nie łamie się w środku.
  const razem = (t: string) => t.replace(/ /g, '\u00A0'), wagi = (n: number) => razem(kg(n))
  const kartonow = (n: number) => razem(ile(n, 'karton', 'kartony', 'kartonów'))
  const out: AkcjaWyjazdu[] = []
  if (s.brakKg > 0) out.push({ tekst: `brak ${wagi(s.brakKg)}`, ton: 'zle' })
  if (s.doSpakowaniaKg > 0) out.push({ tekst: `do spakowania ${wagi(s.doSpakowaniaKg)} (${kartonow(s.doSpakowaniaKartonow)})`, ton: 'uwaga' })
  if (s.bezRozpisuKg > 0) out.push({ tekst: `rozpisz na kartony ${wagi(s.bezRozpisuKg)}`, ton: 'uwaga' })
  if (s.doPoprawyKartonow > 0) out.push({ tekst: `do poprawy ${kartonow(s.doPoprawyKartonow)}`, ton: 'uwaga' })
  if (s.doMrozniKartonow > 0) out.push({ tekst: `do zważenia ${kartonow(s.doMrozniKartonow)}`, ton: 'uwaga' })
  return out.length ? out : [{ tekst: s.naAucie ? 'na aucie' : 'gotowe do załadunku', ton: 'dobrze' }]
}
