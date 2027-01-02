import type { DostawaDoFaktury, FirmaFaktury, PozycjaDostawy, PropozycjaFirmy, WalutaCennika } from '@/lib/api'
import { cenaZPola, doPolaCeny } from '../kontrahenci/Cennik'

/** Ta sama pozycja z kilku dostaw to jeden wiersz podziału. */
export interface WierszPodzialu extends PozycjaDostawy { klucz: string }
/** Wpisane ilości: wiersz → firma → tekst z pola. */
export type Podzial = Record<string, Record<string, string>>
/** Ustalenia jednej faktury; bez wpisu obowiązuje to, co podpowiada serwer. */
export interface Ustalenia { waluta?: WalutaCennika; gotowka?: boolean; dni?: string; ceny?: Record<string, string>; bezCennika?: boolean }

export const klucz = (p: Pick<PozycjaDostawy, 'product_type_id' | 'recipe_id' | 'kg_per_unit'>) => `${p.product_type_id}|${p.recipe_id}|${p.kg_per_unit}`
const zaokr = (n: number) => Math.round(n * 1000) / 1000

export function wiersze(dostawy: DostawaDoFaktury[]): WierszPodzialu[] {
  const m = new Map<string, WierszPodzialu>()
  for (const p of dostawy.flatMap(d => d.pozycje)) {
    const k = klucz(p), w = m.get(k)
    m.set(k, w ? { ...w, wydane: zaokr(w.wydane + p.wydane), zostalo: zaokr(w.zostalo + p.zostalo) } : { ...p, klucz: k })
  }
  return [...m.values()]
}

/** Na start każda dostawa idzie na firmę, na którą wyjechała. */
export function podzialZDostaw(dostawy: DostawaDoFaktury[]): Podzial {
  const suma: Record<string, Record<string, number>> = {}
  for (const d of dostawy) for (const p of d.pozycje) { const w = (suma[klucz(p)] ??= {}); w[d.client_id] = zaokr((w[d.client_id] ?? 0) + p.zostalo) }
  return Object.fromEntries(Object.entries(suma).map(([k, f]) => [k, Object.fromEntries(Object.entries(f).map(([id, n]) => [id, String(n).replace('.', ',')]))]))
}

/** Wszystko na jedną firmę. */
export const calosc = (w: WierszPodzialu[], firma: string): Podzial => Object.fromEntries(w.map(x => [x.klucz, { [firma]: String(x.zostalo).replace('.', ',') }]))

/** Ilość z pola: puste = 0, błędny wpis = null. Kebab tylko w całych sztukach. */
export function ilosc(t: string | undefined, jm: string): number | null {
  const s = (t ?? '').replace(/\s/g, '').replace(',', '.')
  if (!s) return 0
  return (jm ? /^\d+(\.\d{1,3})?$/ : /^\d+$/).test(s) ? Number(s) : null
}
/** Ile zostaje niewyfakturowane; ujemne = wpisano za dużo, null = błędny wpis. */
export function zostaje(w: WierszPodzialu, podzial: Podzial, firmy: string[]): number | null {
  let n = w.zostalo
  for (const f of firmy) { const i = ilosc(podzial[w.klucz]?.[f], w.jm); if (i === null) return null; n -= i }
  return zaokr(n)
}

export const cenaKlucz = (l: { productTypeId: string; recipeId: string }) => `${l.productTypeId}|${l.recipeId}`
export const waluta = (u: Ustalenia | undefined, p: PropozycjaFirmy): WalutaCennika => u?.waluta ?? p.currency
export const poleCeny = (u: Ustalenia | undefined, p: PropozycjaFirmy, i: number) => {
  const l = p.lines[i]
  return u?.ceny?.[cenaKlucz(l)] ?? (waluta(u, p) === p.currency ? doPolaCeny(l.price) : '')
}
export const dniTerminu = (u: Ustalenia | undefined, p: PropozycjaFirmy): number | null => {
  const t = (u?.dni ?? String(p.terminDni)).trim()
  return /^\d{1,3}$/.test(t) && Number(t) <= 365 ? Number(t) : null
}
/** Cena inna niż w cenniku klienta. */
export const inneCeny = (u: Ustalenia | undefined, p: PropozycjaFirmy) =>
  p.lines.some((l, i) => { const c = cenaZPola(poleCeny(u, p, i)); return typeof c === 'number' && (waluta(u, p) !== p.currency || c !== l.price) })

export function ilosciFirmy(w: WierszPodzialu[], podzial: Podzial, firma: string): FirmaFaktury['ilosci'] {
  return w.map(x => ({ product_type_id: x.product_type_id, recipe_id: x.recipe_id, kg_per_unit: x.kg_per_unit, ilosc: ilosc(podzial[x.klucz]?.[firma], x.jm) ?? 0 })).filter(i => i.ilosc > 0)
}
/** Gotowa faktura do wysłania albo null, gdy czegoś brakuje. */
export function doWyslania(firma: string, ilosci: FirmaFaktury['ilosci'], p: PropozycjaFirmy | undefined, u: Ustalenia | undefined): FirmaFaktury | null {
  if (!p || p.blad || !p.lines.length) return null
  const ceny = p.lines.map((_, i) => cenaZPola(poleCeny(u, p, i))), dni = dniTerminu(u, p)
  if (!ceny.every((c): c is number => typeof c === 'number') || (!u?.gotowka && dni === null)) return null
  const zapisz = !u?.bezCennika && inneCeny(u, p)
  return { client_id: firma, currency: waluta(u, p), gotowka: !!u?.gotowka, termin_dni: u?.gotowka ? 0 : dni, ilosci,
    lines: p.lines.map((l, i) => ({ product_type_id: l.productTypeId, recipe_id: l.recipeId, price: ceny[i], zapisz })) }
}
/** Dostawy z więcej niż jednego miesiąca: biuro ma to zauważyć przed wystawieniem. */
export const rozneMiesiace = (dostawy: DostawaDoFaktury[]) => new Set(dostawy.map(d => (d.wm_data ?? d.data).slice(0, 7))).size > 1
