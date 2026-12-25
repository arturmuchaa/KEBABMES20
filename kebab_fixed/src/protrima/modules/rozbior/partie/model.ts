/** Lista partii surowca — czysta logika (bez Reacta). */
import type { PartiaSurowca } from '@/lib/api'
import { bezOgonkow } from '../../orders/wz/PozycjaDodatkowa'

export type Zakres = 'magazyn' | '30' | '90' | 'wszystko'
export type Kolumna = 'przyjecie' | 'partia' | 'dostawca' | 'surowiec' | 'przyszloKg' | 'miesoPct' | 'grzbietyPct' | 'kosciPct' | 'zostaloDoRozbioruKg' | 'magazynKg'
export interface Sort { k: Kolumna; dir: 1 | -1 }
export const NAJNOWSZE: Sort = { k: 'przyjecie', dir: -1 }
/** Pierwsze kliknięcie: teksty od A, liczby od największej. */
export const pierwszyKierunek = (k: Kolumna): 1 | -1 => k === 'dostawca' || k === 'surowiec' ? 1 : -1
export const zmienSort = (s: Sort, k: Kolumna): Sort => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : pierwszyKierunek(k) })

const dzien = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000
export const naStanie = (p: PartiaSurowca) => p.magazynKg + (p.zostaloDoRozbioruKg ?? 0) > 0.05

/** Szukanie idzie po wszystkich partiach: numer sprzed roku ma się znaleźć bez przestawiania okresu. */
export function filtruj(l: PartiaSurowca[], f: { zakres: Zakres; szukaj: string }, dzis: string): PartiaSurowca[] {
  const slowa = bezOgonkow(f.szukaj).split(/\s+/).filter(Boolean)
  if (slowa.length) return l.filter(p => slowa.every(s => bezOgonkow(`${p.partia} ${p.przyjecie} ${p.dostawca} ${p.surowiec}`).includes(s)))
  if (f.zakres === 'wszystko') return l
  if (f.zakres === 'magazyn') return l.filter(naStanie)
  return l.filter(p => p.data != null && dzien(dzis) - dzien(p.data) < Number(f.zakres))
}

const kolejnosc = (s: string) => s.startsWith('Ćwiartka') ? 0 : s.startsWith('Mięso') ? 1 : 2
export const porownajSurowiec = (a: string, b: string) => kolejnosc(a) - kolejnosc(b) || a.localeCompare(b, 'pl')

/** Dane z serwera są już od najnowszego przyjęcia; sortowanie jest stabilne, więc przy równych zostaje ta kolejność. */
export function posortuj(l: PartiaSurowca[], { k, dir }: Sort): PartiaSurowca[] {
  if (k === 'przyjecie') {
    if (dir === -1) return l
    const g = new Map<string, PartiaSurowca[]>()
    for (const p of l) g.set(p.przyjecieId, [...(g.get(p.przyjecieId) ?? []), p])
    return [...g.values()].reverse().flat()
  }
  if (k === 'surowiec') return [...l].sort((a, b) => dir * porownajSurowiec(a.surowiec, b.surowiec))
  if (k === 'dostawca') return [...l].sort((a, b) => dir * a.dostawca.localeCompare(b.dostawca, 'pl'))
  if (k === 'partia') return [...l].sort((a, b) => dir * a.partia.localeCompare(b.partia, 'pl', { numeric: true }))
  return [...l].sort((a, b) => { const x = a[k], y = b[k]; return x == null ? (y == null ? 0 : 1) : y == null ? -1 : dir * (x - y) })
}

/** Ile rzędów obejmuje numer przyjęcia; 0 = rząd pod wspólnym numerem. */
export const scalenia = (l: PartiaSurowca[]) => l.map((p, i) => {
  const ten = (j: number) => l[j]?.przyjecieId === p.przyjecieId
  if (ten(i - 1)) return 0
  let n = 1
  while (ten(i + n)) n++
  return n
})

export interface Suma { partii: number; przyszloKg: number; miesoKg: number; grzbietyKg: number; kosciKg: number; doRozbioruKg: number; magazynKg: number; rozebrane: boolean; miesoPct: number | null; grzbietyPct: number | null; kosciPct: number | null }
/** Procenty tylko z partii, w których daną część zważono; inaczej niezważone kości zaniżałyby wynik. */
export function suma(l: PartiaSurowca[]): Suma {
  const s = (f: (p: PartiaSurowca) => number | null) => l.reduce((a, p) => a + (f(p) ?? 0), 0)
  const proc = (k: 'miesoKg' | 'grzbietyKg' | 'kosciKg') => { const x = l.filter(p => p[k] != null), q = x.reduce((a, p) => a + (p.rozebranoKg ?? 0), 0); return q ? x.reduce((a, p) => a + p[k]!, 0) / q * 100 : null }
  return { partii: l.length, przyszloKg: s(p => p.przyszloKg), miesoKg: s(p => p.miesoKg), grzbietyKg: s(p => p.grzbietyKg), kosciKg: s(p => p.kosciKg),
    doRozbioruKg: s(p => p.zostaloDoRozbioruKg), magazynKg: s(p => p.magazynKg), rozebrane: l.some(p => p.miesoKg != null), miesoPct: proc('miesoKg'), grzbietyPct: proc('grzbietyKg'), kosciPct: proc('kosciKg') }
}

export const surowce = (l: PartiaSurowca[]) => { const m = new Map<string, number>(); for (const p of l) m.set(p.surowiec, (m.get(p.surowiec) ?? 0) + 1); return [...m].sort(([a], [b]) => porownajSurowiec(a, b)) }
