import { computeHours, parseTime } from '@/lib/workHours'
import type { DzienPlacy, GrupaPracy, OsobaPlacy, PodstawaPlacy, PotraceniePlacy, WpisGodzin } from '@/lib/api'

export const GRUPA: Record<GrupaPracy, string> = { WORKER_DEBONING: 'Rozbiór', WORKER_PRODUCTION: 'Produkcja', WORKER_GENERAL: 'Na godziny' }
export const JM: Record<PodstawaPlacy, string> = { kg: 'kg', hours: 'h', daily: 'dni' }
export const zl = (n: number) => `${n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' } as unknown as Intl.NumberFormatOptions)} zł`
export const liczba = (n: number) => n.toLocaleString('pl-PL', { maximumFractionDigits: 2, useGrouping: 'always' } as unknown as Intl.NumberFormatOptions)
const D = (iso: string) => new Date(`${iso}T12:00:00`)
export const dzienTyg = (iso: string) => D(iso).toLocaleDateString('pl-PL', { weekday: 'short' }).replace('.', '')
export const krotko = (iso: string) => iso.slice(5).split('-').reverse().join('.')
export const dataPl = (iso: string) => iso.slice(0, 10).split('-').reverse().join('.')
export const dzisIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
export const dodajDni = (iso: string, n: number) => { const d = D(iso); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
export const zakresPl = (od: string, do_: string) => {
  const m = (iso: string, o: Intl.DateTimeFormatOptions) => D(iso).toLocaleDateString('pl-PL', o)
  return od.slice(0, 7) === do_.slice(0, 7) ? `${Number(od.slice(8))}–${m(do_, { day: 'numeric', month: 'long', year: 'numeric' })}`
    : `${m(od, { day: 'numeric', month: 'long' })} – ${m(do_, { day: 'numeric', month: 'long', year: 'numeric' })}`
}

// ─── Godziny: jeden wpis na dzień ─────────────────────────────
export const STATUS: Record<string, string> = { work: 'obecny', off: 'wolne', vacation: 'urlop', sick: 'chorobowe', absent: 'nieobecność' }
const SKROTY: Record<string, string> = { w: 'off', wolne: 'off', u: 'vacation', urlop: 'vacation', c: 'sick', ch: 'sick', l4: 'sick', chorobowe: 'sick', n: 'absent', 'nieobecność': 'absent', nieobecny: 'absent' }
export type Dzien = { status: string; zmiany: Array<{ od: string; do: string }> }

/** „6-14,5” · „7:30-15, 18-20” · „6-” (bez końca) · w / u / ch / n · puste = wyczyść. */
export function czytajDzien(tekst: string, dniowka = false): Dzien | { blad: string } {
  const t = tekst.trim().toLowerCase()
  if (!t) return { status: '', zmiany: [] }
  if (SKROTY[t]) return { status: SKROTY[t], zmiany: [] }
  if (dniowka) return ['o', 'x', '1', 'obecny', 'obecna'].includes(t) ? { status: 'work', zmiany: [] } : { blad: 'Wpisz „o” (obecny), „w”, „u”, „ch” albo „n”' }
  const czesci = t.replace(/[–—]/g, '-').replace(/\s*-\s*/g, '-').split(/\s*[;+]\s*|,\s+|\s+|,(?=\d{1,2}(?::\d{2})?-)/).filter(Boolean)
  const zmiany = []
  let koniec = -1
  for (const [i, c] of czesci.entries()) {
    const m = /^([\d:.,]+)(?:-([\d:.,]*))?$/.exec(c)
    const a = m ? parseTime(m[1]) : null, b = m?.[2] ? parseTime(m[2]) : null
    if (!m || a === null || (m[2] && b === null) || a === b) return { blad: 'Wpisz np. 6-14 albo 7:30-15, 18-20' }
    if (a <= koniec || (i < czesci.length - 1 && (b === null || b < a))) return { blad: 'Zmiany nachodzą na siebie' }
    koniec = b ?? a
    zmiany.push({ od: m[1], do: m[2] ?? '' })
  }
  return { status: 'work', zmiany }
}
export const godzinDnia = (d: Dzien) => Math.round(d.zmiany.reduce((s, z) => s + (computeHours(z.od, z.do) ?? 0), 0) * 100) / 100
const bezZer = (g: string) => g.replace(/:00$/, '')
export function piszDzien(w: WpisGodzin[]): string {
  if (!w.length) return ''
  if (w[0].status !== 'work' || !w[0].timeFrom) return STATUS[w[0].status] ?? w[0].status
  return w.map(z => `${bezZer(z.timeFrom)}–${bezZer(z.timeTo)}`).join(', ')
}

// ─── Wypłaty ──────────────────────────────────────────────────
export interface Wybor { dni: string[]; potracenia: string[] }
export const doZaplaty = (d: DzienPlacy) => !d.rozliczony && !d.otwarty && d.ile > 0
/** Domyślnie: dni i potrącenia tego okresu. Zaległe dołącza biuro. */
export const domyslny = (o: OsobaPlacy): Wybor => ({ dni: o.dni.filter(doZaplaty).map(d => d.data), potracenia: o.potracenia.map(p => p.id) })
const zaokr = (n: number, m = 100) => Math.round((n + Number.EPSILON * Math.sign(n)) * m) / m

/** Ten sam wzór co serwer; serwer i tak liczy sam i odmówi, gdy wyjdzie inaczej. */
export function policz(o: OsobaPlacy, w: Wybor) {
  const dni = [...o.zalegle, ...o.dni].filter(d => w.dni.includes(d.data) && doZaplaty(d))
  const potr = [...o.zaleglePotracenia, ...o.potracenia].filter(p => w.potracenia.includes(p.id))
  const suma = (f: (d: DzienPlacy) => boolean) => zaokr(dni.filter(f).reduce((s, d) => s + d.ile, 0), 1000)
  const ile = suma(() => true), sob = suma(d => D(d.data).getDay() === 6), nd = suma(d => D(d.data).getDay() === 0)
  const premia = zaokr(sob * o.dodatekSob + nd * o.dodatekNd)
  const brutto = zaokr(ile * o.stawka + sob * o.dodatekSob + nd * o.dodatekNd)
  const kwota = (k: PotraceniePlacy['kind']) => zaokr(potr.filter(p => p.kind === k).reduce((s, p) => s + p.amount, 0))
  const minus = kwota('deduction'), plus = kwota('credit')
  return { dni, ile, sob, nd, premia, brutto, minus, plus, netto: zaokr(brutto - minus + plus) }
}
export type Wynik = ReturnType<typeof policz>
/** Dlaczego osoby nie da się teraz rozliczyć albo nie zaznaczamy jej sami. */
export function przeszkoda(o: OsobaPlacy, w: Wynik): string | null {
  if (!w.dni.length) return 'nic do zapłaty'
  if (w.netto < 0) return 'potrącenia większe niż zarobek'
  return null
}
export const bezKonca = (o: OsobaPlacy) => o.dni.filter(d => d.otwarty)
/** „1 osobę”, „3 osoby”, „13 osób” */
export const ileOsob = (n: number) => `${n} ${n === 1 ? 'osobę' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'osoby' : 'osób'}`

export type Tryb = 'tydzien' | 'miesiac'
export const poczMies = (iso: string) => `${iso.slice(0, 7)}-01`
/** Ostatni dzień okresu, który zaczyna się w `od`. */
export const koniec = (od: string, t: Tryb) => (t === 'tydzien' ? dodajDni(od, 6) : dodajDni(poczMies(dodajDni(od, 31)), -1))
export const przesun = (od: string, t: Tryb, ile: 1 | -1) => (t === 'tydzien' ? dodajDni(od, 7 * ile) : ile > 0 ? dodajDni(koniec(od, t), 1) : poczMies(dodajDni(od, -1)))
export const nazwaOkresu = (od: string, t: Tryb) => (t === 'tydzien' ? zakresPl(od, koniec(od, t)) : D(od).toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' }))
