/** Produkcja i sprzedaż: okresy, wiersze i zdania wspólne dla biura i telefonu (właściciel 25.12.2026). */
import type { RuchWyrobu, WyrobRuch } from '@/lib/api'

export type Skrot = 'dzis' | '7dni' | 'miesiac' | 'rok'
export type Krok = Skrot | 'zakres'
export interface OkresRuchu { od: string; do: string; krok: Krok }
export const SKROTY: Skrot[] = ['dzis', '7dni', 'miesiac', 'rok']
export const NAZWA_SKROTU: Record<Skrot, string> = { dzis: 'Dziś', '7dni': '7 dni', miesiac: 'Miesiąc', rok: 'Od 1 stycznia' }

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const zIso = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const plus = (s: string, n: number) => { const d = zIso(s); d.setDate(d.getDate() + n); return iso(d) }
const wczesniejszy = (a: string, b: string) => a < b ? a : b

export function okresSkrotu(k: Skrot, teraz: Date): OkresRuchu {
  const d = iso(teraz)
  return { krok: k, do: d, od: k === 'dzis' ? d : k === '7dni' ? plus(d, -6) : k === 'miesiac' ? `${d.slice(0, 7)}-01` : `${d.slice(0, 4)}-01-01` }
}
/** Od Nowego Roku 2027 ekran otwiera się na „Od 1 stycznia”; wcześniej rok byłby niepełny. */
export const okresStartowy = (teraz: Date) => okresSkrotu(teraz.getFullYear() >= 2027 ? 'rok' : 'miesiac', teraz)
export const miesiac = (m: string, teraz: Date): OkresRuchu => {
  const [y, mm] = m.split('-').map(Number)
  return { krok: 'miesiac', od: `${m}-01`, do: wczesniejszy(iso(new Date(y, mm, 0)), iso(teraz)) }
}

/** Strzałka: o dzień, tydzień, cały miesiąc albo rok; nigdy poza dziś (wtedy null). */
export function przesunOkres(o: OkresRuchu, k: -1 | 1, teraz: Date): OkresRuchu | null {
  const dzis = iso(teraz)
  let n: OkresRuchu
  if (o.krok === 'miesiac') { const d = zIso(o.od); n = miesiac(iso(new Date(d.getFullYear(), d.getMonth() + k, 1)).slice(0, 7), teraz) }
  else if (o.krok === 'rok') { const r = Number(o.od.slice(0, 4)) + k; n = { krok: 'rok', od: `${r}-01-01`, do: wczesniejszy(`${r}-12-31`, dzis) } }
  else {
    const dni = Math.round((zIso(o.do).getTime() - zIso(o.od).getTime()) / 86_400_000) + 1
    n = { krok: o.krok, od: plus(o.od, k * dni), do: plus(o.do, k * dni) }
    if (n.do > dzis) return null
  }
  return n.od > dzis ? null : n
}

export const tenSam = (a: OkresRuchu, b: OkresRuchu) => a.od === b.od && a.do === b.do
export const naBiezaco = (o: OkresRuchu, teraz: Date) => o.od <= iso(teraz) && iso(teraz) <= o.do

const krotko = (s: string) => `${s.slice(8)}.${s.slice(5, 7)}`
export const nazwaMiesiaca = (m: string) => { const t = zIso(`${m}-01`).toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' }); return t[0].toUpperCase() + t.slice(1) }
export const nazwaDnia = (d: string) => `${zIso(d).toLocaleDateString('pl-PL', { weekday: 'short' }).replace('.', '')} ${krotko(d)}`
export const opis = (o: OkresRuchu) => o.od === o.do ? zIso(o.od).toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' })
  : `${krotko(o.od)} – ${krotko(o.do)}.${o.do.slice(0, 4)}`

export const liczba = (n: number) => n.toLocaleString('pl-PL', { maximumFractionDigits: 0, useGrouping: 'always' } as unknown as Intl.NumberFormatOptions).replace(/\s/g, '\u00a0')
export const kgT = (n: number) => `${liczba(n)}\u00a0kg`

export const wydano = (r: RuchWyrobu) => r.faktury.kg + r.wz.kg + r.usluga.kg + r.bezPodzialu.kg + r.bezDokumentow.kg
/** Ile ze sprzedaży poszło daną drogą; usługa to towar klienta, więc się nie liczy. */
export function procent(r: RuchWyrobu, k: 'faktury' | 'wz'): string {
  const s = r.faktury.kg + r.wz.kg
  if (!s) return ''
  const fv = Math.round(r.faktury.kg / s * 100)
  return `${k === 'faktury' ? fv : 100 - fv}%`
}

export interface Wiersz { klucz: string; nazwa: string; r: RuchWyrobu; okres: OkresRuchu | null }
const MIARY = ['produkcja', 'faktury', 'wz', 'usluga', 'bezPodzialu', 'bezDokumentow'] as const
/** Do 45 dni po dniach, dłużej po miesiącach. Wiersz prowadzi do swojego dnia albo miesiąca. */
export function wiersze(d: WyrobRuch, teraz: Date): Wiersz[] {
  const dni = Math.round((zIso(d.do).getTime() - zIso(d.od).getTime()) / 86_400_000) + 1
  if (dni <= 45) return d.dni.map(x => ({ klucz: x.data, nazwa: nazwaDnia(x.data), r: x, okres: dni === 1 ? null : { krok: 'dzis', od: x.data, do: x.data } }))
  const m = new Map<string, RuchWyrobu>()
  for (const x of d.dni) {
    const k = x.data.slice(0, 7)
    if (!m.has(k)) m.set(k, Object.fromEntries(MIARY.map(i => [i, { kg: 0, szt: 0 }])) as unknown as RuchWyrobu)
    for (const i of MIARY) { m.get(k)![i].kg += x[i].kg; m.get(k)![i].szt += x[i].szt }
  }
  return [...m].map(([k, r]) => ({ klucz: k, nazwa: nazwaMiesiaca(k), r, okres: miesiac(k, teraz) }))
}

/** Rzeczy poza głównymi liczbami; pokazujemy tylko te, które naprawdę są. */
export function uwagi(d: WyrobRuch): Array<{ k: string; nazwa: string; kg: number; opis: string; pilne: boolean }> {
  const r = d.razem, n = d.bezFaktury.wysylki
  return [
    { k: 'bezFaktury', nazwa: 'Czeka na fakturę', kg: d.bezFaktury.kg, opis: `${n} ${n === 1 ? 'wysyłka' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'wysyłki' : 'wysyłek'}, już policzone w „Na faktury”`, pilne: true },
    { k: 'bezDokumentow', nazwa: 'Wyjechało bez dokumentów', kg: r.bezDokumentow.kg, opis: 'biuro nie wystawiło jeszcze papierów kursu', pilne: true },
    { k: 'bezPodzialu', nazwa: 'Bez podziału', kg: r.bezPodzialu.kg, opis: 'nie zapisano, ile na fakturę, a ile na WZ', pilne: true },
    { k: 'usluga', nazwa: 'Usługowo', kg: r.usluga.kg, opis: 'towar klienta, bez faktury za wyrób i bez WZ', pilne: false },
  ].filter(x => x.kg > 0)
}
