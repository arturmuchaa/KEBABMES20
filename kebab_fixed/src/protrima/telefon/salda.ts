import type { Kontrahent } from '../modules/rozrachunki/model'
import { dataPl } from '@/features/rozliczenia/druk'

export type KtoSaldo = 'zalegaja' | 'winni' | 'wszyscy'
const bezOgonkow = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase()

/** Kto zalega najdłużej, ten pierwszy; potem najbliższy termin; na końcu bez długu. */
export function listaSald(l: Kontrahent[], kto: KtoSaldo, szukaj: string): Kontrahent[] {
  const q = bezOgonkow(szukaj.trim())
  const dalej = (k: Kontrahent) => (k.winien > 0 ? k.najblizszyTerminDni ?? 9998 : 9999)
  return l.filter(k => (kto === 'wszyscy' || (kto === 'zalegaja' ? k.poTerminie > 0.004 : k.winien > 0.004)) && (!q || bezOgonkow(`${k.nazwa} ${k.nip}`).includes(q)))
    .sort((a, b) => (b.poTerminie > 0.004 ? b.najstarszaDni : 0) - (a.poTerminie > 0.004 ? a.najstarszaDni : 0) || dalej(a) - dalej(b) || a.nazwa.localeCompare(b.nazwa, 'pl'))
}

/** `Saldo FIRMA SP. Z O.O. 24.12.2026.pdf`: klient od razu widzi, czyje to saldo i z którego dnia. */
export const plikSalda = (nazwa: string, dzien: string) => `Saldo ${nazwa.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim() || 'klienta'} ${dataPl(dzien)}.pdf`

export const plikHistorii = (nazwa: string, od: string, do_: string) => plikSalda(nazwa, do_).replace(/^Saldo /, 'Rozliczenia ').replace(/ [\d.]+\.pdf$/, ` ${dataPl(od)}-${dataPl(do_)}.pdf`)

/** Dwóch klientów o tej samej nazwie nie może nadpisać sobie pliku. */
export function nazwyPlikow(klienci: { id: string; nazwa: string }[], dzien: string): Map<string, string> {
  const ile = new Map<string, number>()
  return new Map(klienci.map(k => {
    const p = plikSalda(k.nazwa, dzien), n = (ile.get(p.toLowerCase()) ?? 0) + 1
    ile.set(p.toLowerCase(), n)
    return [k.id, n === 1 ? p : p.replace(/\.pdf$/, ` (${n}).pdf`)]
  }))
}

/** Czego PDF nie policzy, choć klient jest to winien. Bez tego poszłoby do klienta za niskie saldo. */
export function brakiSalda(k: { rozliczeniaOtwarte: boolean; fvBezKwoty: number }, czekaNaCeny = 0): string[] {
  return [
    ...(!k.rozliczeniaOtwarte ? ['Nie wpisano salda otwarcia, dług może być większy'] : []),
    ...(k.fvBezKwoty > 0 ? [`Faktury bez kwoty: ${k.fvBezKwoty}, nie ma ich w saldzie`] : []),
    ...(czekaNaCeny > 0 ? [`WZ bez cen: ${czekaNaCeny}, nie ma ich w saldzie`] : []),
  ]
}
