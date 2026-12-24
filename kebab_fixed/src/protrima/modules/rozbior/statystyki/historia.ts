/**
 * Cena 1 kg mięsa i wydajność na tle historii — czysta logika (bez Reacta):
 * zdania na górze ekranu, porównania w groszach, rozrzut z ostatnich dni pracy.
 */
import type { RozbiorHistoria, RozbiorOkres, RozbiorWycinek } from '@/lib/api'
import { num } from '../../../data/model'

const MIES = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień']
const W_MIES = ['styczniu', 'lutym', 'marcu', 'kwietniu', 'maju', 'czerwcu', 'lipcu', 'sierpniu', 'wrześniu', 'październiku', 'listopadzie', 'grudniu']

const isoDnia = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const zIso = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const poprzedniaData = (s: string) => { const d = zIso(s); d.setDate(d.getDate() - 1); return isoDnia(d) }
const nrMies = (iso: string) => Number(iso.slice(5, 7)) - 1

/** 22.12 */
export const krotkaData = (iso: string) => `${Number(iso.slice(8, 10))}.${iso.slice(5, 7)}`
export const miesiacSlownie = (iso: string) => MIES[nrMies(iso)]
const zakres = (od: string, doo: string) => od === doo ? krotkaData(od)
  : od.slice(0, 7) === doo.slice(0, 7) ? `${Number(od.slice(8, 10))}–${krotkaData(doo)}` : `${krotkaData(od)}–${krotkaData(doo)}`

/** Zaokrąglenie połówek w górę — 1636,5 ma być 1637 na każdym ekranie. */
const zaokr = (v: number, m: number) => Math.sign(v) * Math.round(Math.abs(v) * 10 ** m + 1e-7) / 10 ** m
const zMiejscami = (v: number, m: number) => {
  const r = Math.abs(zaokr(v, m)), cale = Math.trunc(r + 1e-9)
  return num(cale) + (m ? `,${String(Math.round((r - cale) * 10 ** m)).padStart(m, '0')}` : '')
}
export const zl = (v: number | null | undefined) => v == null ? '–' : `${v < 0 ? '−' : ''}${zMiejscami(v, 2)}`
export const proc1 = (v: number | null | undefined) => v == null ? '–' : `${zaokr(v, 1) < 0 ? '−' : ''}${zMiejscami(v, 1)}`
export const kgC = (v: number | null | undefined) => v == null ? '–' : `${zaokr(v, 0) < 0 ? '−' : ''}${zMiejscami(v, 0)}`
/** Waga rozbioru idzie co 0,5 kg — miejsce po przecinku tylko, gdy jest potrzebne. */
export const kgP = (v: number) => zMiejscami(v, Math.abs(v - Math.round(v)) > .04 ? 1 : 0)
/** Ze znakiem, dla odchyleń: +10 / −3 / 0. */
export const zeZnakiem = (v: number, m = 0) => { const r = zaokr(v, m); return `${r > 0 ? '+' : r < 0 ? '−' : ''}${zMiejscami(v, m)}` }

export function roznicaCeny(a: number | null | undefined, b: number | null | undefined): string {
  if (a == null || b == null) return ''
  const gr = Math.round(zaokr(a, 2) * 100) - Math.round(zaokr(b, 2) * 100)
  if (!gr) return 'bez zmian'
  const ile = Math.abs(gr) >= 100 ? `${zMiejscami(Math.abs(gr) / 100, 2)} zł` : `${Math.abs(gr)} gr`
  return `${ile} ${gr > 0 ? 'drożej' : 'taniej'}`
}

export const jedenDzien = (h: Pick<RozbiorHistoria, 'od' | 'do'>) => h.od === h.do
const toDzis = (h: Pick<RozbiorHistoria, 'od' | 'do'>, dzis: Date) => jedenDzien(h) && h.do === isoDnia(dzis)
export const nazwaWybranego = (h: Pick<RozbiorHistoria, 'od' | 'do'>, dzis: Date) => toDzis(h, dzis) ? 'Dziś' : zakres(h.od, h.do)
export const okresKlucz = (h: RozbiorHistoria, klucz: string) => h.okresy.find(o => o.klucz === klucz)

const toWczoraj = (o: RozbiorOkres, h: RozbiorHistoria, dzis: Date) => toDzis(h, dzis) && o.do === poprzedniaData(h.od)

export function etykietaOkresu(o: RozbiorOkres, h: RozbiorHistoria, dzis: Date): string {
  if (o.klucz === 'poprzedni') return `${toWczoraj(o, h, dzis) ? 'Wczoraj' : 'Poprzedni dzień pracy'}, ${krotkaData(o.do)}`
  if (o.klucz === 'tydzien') return `${toDzis(h, dzis) ? 'Ostatni tydzień' : '7 dni wcześniej'}, ${zakres(o.od, o.do)}`
  const m = miesiacSlownie(o.od)
  return m[0].toUpperCase() + m.slice(1)
}

/** Taniej = dobrze, drożej = źle; to samo zaokrąglenie do grosza co w `roznicaCeny`. */
export type Ton = 'dobrze' | 'uwaga' | 'zle' | 'zwykle'
export function tonCeny(a: number | null | undefined, b: number | null | undefined): Ton {
  if (a == null || b == null) return 'zwykle'
  const gr = Math.round(zaokr(a, 2) * 100) - Math.round(zaokr(b, 2) * 100)
  return gr < 0 ? 'dobrze' : gr > 0 ? 'zle' : 'zwykle'
}

export interface Zdanie { naglowek: string; opis: string; ton?: Ton }

/** Co bardziej ruszyło ceną mięsa: cena ćwiartki czy to, ile mięsa z niej wyszło. */
function powod(a: RozbiorWycinek, b: RozbiorWycinek): string {
  if (a.pricePerKg == null || b.pricePerKg == null || !a.avgYield || !b.avgYield || a.meatCostPerKg == null || b.meatCostPerKg == null) return ''
  const ya = a.avgYield / 100, yb = b.avgYield / 100
  const wynik = a.meatCostPerKg - b.meatCostPerKg
  const zCeny = (a.pricePerKg - b.pricePerKg) / yb
  const zUzysku = a.meatCostPerKg * ya * (1 / ya - 1 / yb)
  const zgodne = [['cena', zCeny], ['uzysk', zUzysku]].filter(([, v]) => (v as number) * wynik > 0) as [string, number][]
  zgodne.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))
  if (!zgodne.length) return ''
  if (zgodne[0][0] === 'cena') return zl(a.pricePerKg) === zl(b.pricePerKg) ? '' : `, bo ćwiartka była po ${zl(a.pricePerKg)} zł zamiast ${zl(b.pricePerKg)} zł`
  return proc1(a.avgYield) === proc1(b.avgYield) ? '' : `, bo z ćwiartki wyszło ${proc1(a.avgYield)}% mięsa zamiast ${proc1(b.avgYield)}%`
}

export function zdanieCeny(h: RozbiorHistoria, dzis: Date): Zdanie {
  const a = h.okres
  if (a.meatCostPerKg == null) return a.kgQuarter > 0
    ? { naglowek: 'Brak ceny ćwiartki', opis: 'Wpisz cenę w Przyjęciach surowca, wtedy policzy się 1 kg mięsa.' }
    : { naglowek: '', opis: '' }
  const cena = zl(a.meatCostPerKg)
  const naglowek = toDzis(h, dzis) ? `1 kg mięsa kosztuje dziś ${cena} zł`
    : jedenDzien(h) ? `1 kg mięsa kosztował ${krotkaData(h.do)} ${cena} zł` : `1 kg mięsa kosztował średnio ${cena} zł`
  const b = okresKlucz(h, jedenDzien(h) ? 'poprzedni' : 'miesiac1')
  if (!b || b.meatCostPerKg == null) return { naglowek, opis: '' }
  const kiedy = b.klucz !== 'poprzedni' ? `w ${W_MIES[nrMies(b.od)]}` : toWczoraj(b, h, dzis) ? 'wczoraj' : krotkaData(b.do)
  const r = roznicaCeny(a.meatCostPerKg, b.meatCostPerKg)
  return { naglowek, ton: tonCeny(a.meatCostPerKg, b.meatCostPerKg), opis: r === 'bez zmian' ? `Tyle samo co ${kiedy}.` : `${r} niż ${kiedy}${powod(a, b)}.` }
}

export type KluczRozrzutu = 'kgQuarter' | 'kgMeat' | 'kgBacks' | 'kgBones' | 'nadwyzka'
const kgPola = (w: RozbiorWycinek, k: KluczRozrzutu) => k === 'nadwyzka' ? -w.missingKg : w[k]
export const procPola = (w: RozbiorWycinek, k: KluczRozrzutu) => w.kgQuarter > 0 ? kgPola(w, k) / w.kgQuarter * 100 : null
export interface Rozrzut { min: number; max: number; srednio: number; dni: number }

/** Najniżej, najwyżej i średnio z dni pracy PRZED okresem. Ćwiartka w kg, reszta w % ćwiartki. */
export function rozrzut(h: RozbiorHistoria, k: KluczRozrzutu): Rozrzut | null {
  const d = h.dni.filter(x => x.data < h.od && x.kgQuarter > 0)
  if (!d.length) return null
  const q = d.reduce((a, x) => a + x.kgQuarter, 0)
  const v = d.map(x => k === 'kgQuarter' ? x.kgQuarter : procPola(x, k)!)
  const srednio = k === 'kgQuarter' ? q / d.length : d.reduce((a, x) => a + kgPola(x, k), 0) / q * 100
  return { min: Math.min(...v), max: Math.max(...v), srednio, dni: d.length }
}

/** Mniej mięsa: trochę = uwaga, dużo (od 1,5 punktu) = źle. */
const tonMiesa = (roz: number): Ton => roz > 0 ? 'dobrze' : roz > -1.5 ? 'uwaga' : 'zle'

/** Wynik słowami zamiast paska: „jak zwykle”, „trochę mniej”. Kolor ma tylko mięso — reszta to informacja. */
export function ocena(k: KluczRozrzutu, v: number | null, srednio: number): { tekst: string; ton: Ton } | null {
  if (v == null) return null
  const roz = k === 'kgQuarter' ? (srednio ? (v - srednio) / srednio * 100 : 0) : zaokr(v, 1) - zaokr(srednio, 1)
  if (Math.abs(roz) < (k === 'kgQuarter' ? 5 : .25)) return { tekst: 'jak zwykle', ton: 'zwykle' }
  const duzo = Math.abs(roz) >= (k === 'kgQuarter' ? 25 : 1.5)
  return { tekst: `${duzo ? 'dużo' : 'trochę'} ${roz > 0 ? 'więcej' : 'mniej'}`, ton: k === 'kgMeat' ? tonMiesa(roz) : 'zwykle' }
}

export const WIERSZE_BILANSU: [KluczRozrzutu, string][] = [['kgQuarter', 'Ćwiartka pobrana'], ['kgMeat', 'Mięso'], ['kgBacks', 'Grzbiety'], ['kgBones', 'Kości'], ['nadwyzka', 'Nadwyżka na wadze']]
export const procBilansu = (v: number | null, k: KluczRozrzutu) => v == null ? '–' : `${k === 'nadwyzka' && v > .05 ? '+' : ''}${proc1(v)}%`

/** Ćwiartka → mięso, grzbiety, kości: jedno liczenie dla tabeli w biurze i listy w telefonie. */
export function wierszeBilansu(h: RozbiorHistoria, wTrakcie: boolean) {
  const jeden = jedenDzien(h), w = h.okres
  return WIERSZE_BILANSU.map(([k, nazwa]) => {
    const r = rozrzut(h, k), cw = k === 'kgQuarter'
    const kg = k === 'nadwyzka' ? -w.missingKg : w[k]
    const brakuje = k === 'nadwyzka' && kg < -.5
    const v = cw ? w.kgQuarter : procPola(w, k)
    // Pobrana ćwiartka z dnia w toku albo z kilku dni nie porównuje się z całym zwykłym dniem.
    const oc = r && (!cw || (jeden && !wTrakcie)) && !(brakuje && wTrakcie) ? ocena(k, v, r.srednio) : null
    return { k, cw, r, v, oc, brakuje, kg: brakuje ? -kg : kg, nazwa: brakuje ? (wTrakcie ? 'Jeszcze niezważone' : 'Brakuje na wadze') : nazwa, proc: cw ? '' : brakuje ? `${proc1(-(v ?? 0))}%` : procBilansu(v, k) }
  })
}

const MIEJSCE = ['', 'drugi ', 'trzeci ']
export function zdanieMiesa(h: RozbiorHistoria): Zdanie {
  const p = procPola(h.okres, 'kgMeat'), r = rozrzut(h, 'kgMeat')
  if (p == null) return { naglowek: '', opis: '' }
  if (!r || r.dni < 5) return { naglowek: `Mięso: ${proc1(p)}% z ćwiartki`, opis: 'Za mało dni w historii, żeby porównać.' }
  const roz = zaokr(p, 1) - zaokr(r.srednio, 1), moc = Math.abs(roz)
  const kg = Math.abs((p - r.srednio) / 100 * h.okres.kgQuarter), strona = roz < 0 ? 'mniej' : 'więcej'
  if (moc < .25) return { ton: 'zwykle', naglowek: `Mięsa tyle co zwykle: ${proc1(p)}%`, opis: `Średnio z ${r.dni} dni pracy: ${proc1(r.srednio)}%.` }
  let miejsce = ''
  if (jedenDzien(h)) {
    const inne = h.dni.filter(x => x.data !== h.od && x.kgQuarter > 0).map(x => procPola(x, 'kgMeat')!)
    const przed = inne.filter(v => roz < 0 ? v < p - 1e-9 : v > p + 1e-9).length
    if (przed < 3) miejsce = ` To ${MIEJSCE[przed]}${roz < 0 ? 'najsłabszy' : 'najlepszy'} wynik z ${inne.length + 1} dni pracy.`
  }
  return {
    ton: tonMiesa(roz),
    naglowek: `Mięsa ${moc < 1.5 ? 'trochę' : 'dużo'} ${strona} niż zwykle: ${proc1(p)}% zamiast ${proc1(r.srednio)}%`,
    opis: `Z ${kgC(h.okres.kgQuarter)} kg ćwiartki to ${kgC(kg)} kg mięsa ${strona}.${miejsce}`,
  }
}
