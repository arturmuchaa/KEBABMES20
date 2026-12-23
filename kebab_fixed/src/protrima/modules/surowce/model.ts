/** Stan surowca — czysta logika (bez Reacta). */
import type { PozycjaSurowca } from '@/lib/api'
import { bezOgonkow } from '../orders/wz/PozycjaDodatkowa'

export type WidokStanu = 'stan' | 'po' | 'zuzyte'
export interface Filtr { widok: WidokStanu; towar: string | null; szukaj: string }

const dzien = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000
export const dniDo = (termin: string, dzis: string) => dzien(termin) - dzien(dzis)
export function terminOpis(termin: string | null, dzis: string): { tekst: string; uwaga: boolean } {
  if (!termin) return { tekst: '', uwaga: false }
  const n = dniDo(termin, dzis), dni = (x: number) => `${x} ${x === 1 ? 'dzień' : 'dni'}`
  if (n < 0) return { tekst: `${dni(-n)} po`, uwaga: true }
  return n === 0 ? { tekst: 'dziś', uwaga: true } : n === 1 ? { tekst: 'jutro', uwaga: true } : { tekst: dni(n), uwaga: false }
}

export function filtruj(poz: PozycjaSurowca[], f: Filtr): PozycjaSurowca[] {
  const slowa = bezOgonkow(f.szukaj).split(/\s+/).filter(Boolean)
  return poz.filter(p => (f.widok === 'zuzyte' || p.poTerminie === (f.widok === 'po')) && (!f.towar || p.towar === f.towar)
    && (!slowa.length || slowa.every(s => bezOgonkow(`${p.partia} ${p.dostawca}`).includes(s))))
}

const suma = (poz: PozycjaSurowca[]) => Math.round(poz.reduce((a, p) => a + p.stanKg, 0) * 1000) / 1000
export interface GrupaTowaru { towar: string; kg: number; poz: PozycjaSurowca[] }
/** Grupy w kolejności z serwera (ćwiartka, mięso, … , kości). */
export function grupy(poz: PozycjaSurowca[]): GrupaTowaru[] {
  const m = new Map<string, PozycjaSurowca[]>()
  for (const p of poz) m.set(p.towar, [...(m.get(p.towar) ?? []), p])
  return [...m].map(([towar, x]) => ({ towar, kg: suma(x), poz: x }))
}
export const listaTowarow = (poz: PozycjaSurowca[]) => grupy(poz).map(g => ({ towar: g.towar, kg: g.kg, partii: g.poz.length }))
export const sumaKg = suma
export const najkrotszyTermin = (poz: PozycjaSurowca[]) => poz.reduce<string | null>((a, p) => p.termin && (!a || p.termin < a) ? p.termin : a, null)
export const rozchod = (p: PozycjaSurowca) => {
  const r = p.przychodKg == null ? 0 : Math.round((p.przychodKg - p.stanKg) * 1000) / 1000
  return r > .0005 ? r : null
}

/** Kartoteka partii `/wz/stock/raw/card`. */
export interface Ruch {
  id: string; date: string; movement_type: 'IN' | 'OUT' | 'TRANSFORM' | 'ADJUST' | 'CANCEL'; qty: number; source_type: string; label: string
  number?: string | null; detail?: string | null; ref_kind?: string | null; ref_id?: string | null
}
export interface Karta {
  stock_type: string; header: { batch_no: string | null; name: string; supplier_name?: string | null }
  identity: Record<string, string | null>; stock: { kg_initial: number | null; kg_available: number; kg_reserved: number | null }
  chain: { stage: string; title: string; batch_no?: string | null; date?: string | null; kg?: number | null; note?: string | null; current?: boolean }[]
  movements: Ruch[]
}
/** OUT zdejmuje; ADJUST ma swój znak; reszta przychodzi. */
const zmiana = (m: Ruch) => m.movement_type === 'OUT' ? -Math.abs(m.qty) : m.movement_type === 'ADJUST' ? m.qty : Math.abs(m.qty)

/** Ruchy od najnowszego; „stan po” cofany od stanu bieżącego, więc zawsze zgadza się z magazynem. */
export function zSaldem(ruchy: Ruch[], stan: number) {
  let s = stan
  return [...ruchy].reverse().map(m => {
    const z = zmiana(m), po = Math.round(s * 1000) / 1000
    s -= z
    return { ...m, przychod: z > 0 ? z : null, rozchod: z < 0 ? -z : null, po }
  })
}

/** Różnica do zapisania po przeliczeniu; null = nie wpisano poprawnej liczby. */
export function korektaKg(policzone: string, zapisane: number): number | null {
  const t = policzone.replace(/\s/g, '').replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(t)) return null
  return Math.round((Number(t) - zapisane) * 1000) / 1000
}

const dataPl = (iso: string | null) => iso ? iso.slice(0, 10).split('-').reverse().join('.') : ''
const l = (n: number | null) => n == null ? '' : String(Math.round(n * 100) / 100).replace('.', ',')
/** Tekst zaczynający się jak formuła Excel by wykonał — apostrof robi z niego zwykły tekst. */
const pole = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`
export function csv(poz: PozycjaSurowca[], dzis: string): string {
  const w = [['Towar', 'Partia', 'Dostawca', 'Przyjęto', 'Termin', 'Zostało dni', 'Przychód kg', 'Rozchód kg', 'Stan kg', 'Zarezerwowano kg', 'Pojemniki', 'Cena zł/kg'].map(pole).join(';')]
  for (const p of poz) {
    const dni = p.termin ? String(dniDo(p.termin, dzis)) : ''
    w.push([...[p.towar, String(p.partia ?? ''), p.dostawca, dataPl(p.przyjeto), dataPl(p.termin)].map(pole),
      ...[dni, l(p.przychodKg), l(rozchod(p)), l(p.stanKg), l(p.zarezerwowanoKg), l(p.pojemniki), l(p.cena)].map(v => `"${v}"`)].join(';'))
  }
  return w.join('\r\n')
}
