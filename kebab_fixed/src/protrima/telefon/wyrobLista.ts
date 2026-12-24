import { posKg, type StockPos } from '../data/stock'

/** Magazyn wyrobu na telefonie: te same filtry co w biurze (rodzaj, receptura, waga, tuleja, klient) + grupy i kolejność. */
export type Grupuj = 'receptura' | 'klient' | 'waga' | 'rodzaj' | 'data'
export type Sortuj = 'waga' | 'kg' | 'szt' | 'stare'
export type Ktore = 'wszystko' | 'wolne' | 'zajete'
export type Cecha = 'receptura' | 'rodzaj' | 'waga' | 'tuleja' | 'klient'
export type Filtry = Partial<Record<Cecha, string[]>>

export const WOLNE = 'Wolne'
export const BEZ_DATY = 'bez daty'
export const wolna = (p: StockPos) => !p.orderNo && p.status !== 'blocked'
export const waga = (n: number) => `${n.toLocaleString('pl-PL')} kg`
/** Białe i żółte receptury, tak jak w Planowaniu. */
export const barwa = (receptura: string) => /beyaz/i.test(receptura) ? 'biala' : /kirmizi/i.test(receptura) ? 'zolta' : 'inna'
const dzien = (d?: Date) => d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : ''
const klient = (p: StockPos) => p.orderNo ? p.clientName || p.orderNo : p.status === 'blocked' ? 'Zablokowane' : WOLNE
const cecha: Record<Cecha, (p: StockPos) => string> = { receptura: p => p.recipe, rodzaj: p => p.product, waga: p => waga(p.kgPerUnit), tuleja: p => p.packaging || 'bez tulei', klient }
const bezOgonkow = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l')

export function filtrujWyrob(stock: StockPos[], ktore: Ktore, f: Filtry, szukaj: string, pomin?: Cecha): StockPos[] {
  const slowa = bezOgonkow(szukaj.trim()).split(/\s+/).filter(Boolean)
  return stock.filter(p => p.qty > 0
    && (ktore === 'wszystko' || (ktore === 'wolne' ? wolna(p) : !!p.orderNo))
    && (Object.keys(f) as Cecha[]).every(c => c === pomin || !f[c]?.length || f[c]!.includes(cecha[c](p)))
    && (!slowa.length || (t => slowa.every(s => t.includes(s)))(bezOgonkow([p.recipe, p.product, p.packaging, p.batch, p.orderNo, p.clientName, waga(p.kgPerUnit), ...p.cartons].join(' ')))))
}

/** Wartości do wyboru w jednym filtrze: tylko takie, które coś pokażą przy pozostałych filtrach (zaznaczone zostają). */
export function opcje(stock: StockPos[], c: Cecha, ktore: Ktore, f: Filtry, szukaj: string): { v: string; szt: number }[] {
  const m = new Map<string, number>((f[c] ?? []).map(v => [v, 0]))
  for (const p of filtrujWyrob(stock, ktore, f, szukaj, c)) m.set(cecha[c](p), (m.get(cecha[c](p)) ?? 0) + p.qty)
  return [...m].map(([v, szt]) => ({ v, szt })).sort((a, b) => a.v === WOLNE ? -1 : b.v === WOLNE ? 1 : a.v.localeCompare(b.v, 'pl', { numeric: true }))
}

export interface WierszWyrobu { klucz: string; p: StockPos; szt: number; kg: number; wolne: number; najstarszy: string; pozycje: StockPos[] }
export interface GrupaWyrobu { klucz: string; szt: number; kg: number; wolne: number; najstarszy: string; wiersze: WierszWyrobu[] }

const grupa = (p: StockPos, g: Grupuj) => g === 'data' ? dzien(p.prodDate) || BEZ_DATY : cecha[g](p)
const suma = (x: { szt: number; kg: number; wolne: number; najstarszy: string }, szt: number, kg: number, wolne: number, d: string) => { x.szt += szt; x.kg += kg; x.wolne += wolne; if (d && (!x.najstarszy || d < x.najstarszy)) x.najstarszy = d }

export function ulozWyrob(stock: StockPos[], g: Grupuj, s: Sortuj): GrupaWyrobu[] {
  const grupy = new Map<string, Map<string, WierszWyrobu>>()
  for (const p of stock) {
    const w = grupy.get(grupa(p, g)) ?? new Map<string, WierszWyrobu>(); grupy.set(grupa(p, g), w)
    const k = [p.product, p.recipe, p.kgPerUnit, p.packaging].join('|')
    const x = w.get(k) ?? { klucz: k, p, szt: 0, kg: 0, wolne: 0, najstarszy: '', pozycje: [] }
    suma(x, p.qty, posKg(p), wolna(p) ? p.qty : 0, dzien(p.prodDate)); x.pozycje.push(p); w.set(k, x)
  }
  const stare = (a: { najstarszy: string }, b: { najstarszy: string }) => (a.najstarszy || '9').localeCompare(b.najstarszy || '9')
  const nazwa = (a: WierszWyrobu, b: WierszWyrobu) => a.p.recipe.localeCompare(b.p.recipe, 'pl') || b.p.kgPerUnit - a.p.kgPerUnit || a.p.product.localeCompare(b.p.product, 'pl') || a.p.packaging.localeCompare(b.p.packaging, 'pl')
  const poWadze = (a: WierszWyrobu, b: WierszWyrobu) => b.p.kgPerUnit - a.p.kgPerUnit || nazwa(a, b)
  const wiersze: Record<Sortuj, (a: WierszWyrobu, b: WierszWyrobu) => number> = { waga: poWadze, kg: (a, b) => b.kg - a.kg || nazwa(a, b), szt: (a, b) => b.szt - a.szt || nazwa(a, b), stare: (a, b) => stare(a, b) || nazwa(a, b) }
  const poNazwie = (a: GrupaWyrobu, b: GrupaWyrobu) => a.klucz === WOLNE ? -1 : b.klucz === WOLNE ? 1 : g === 'waga' ? b.klucz.localeCompare(a.klucz, 'pl', { numeric: true }) : a.klucz.localeCompare(b.klucz, 'pl', { numeric: true })
  const grupyPo: Record<Sortuj, (a: GrupaWyrobu, b: GrupaWyrobu) => number> = { waga: poNazwie, kg: (a, b) => b.kg - a.kg || poNazwie(a, b), szt: (a, b) => b.szt - a.szt || poNazwie(a, b), stare: (a, b) => stare(a, b) || poNazwie(a, b) }
  return [...grupy].map(([klucz, m]) => {
    const x: GrupaWyrobu = { klucz, szt: 0, kg: 0, wolne: 0, najstarszy: '', wiersze: [...m.values()].sort(wiersze[s]) }
    for (const w of x.wiersze) suma(x, w.szt, w.kg, w.wolne, w.najstarszy)
    return x
  }).sort(grupyPo[s])
}
