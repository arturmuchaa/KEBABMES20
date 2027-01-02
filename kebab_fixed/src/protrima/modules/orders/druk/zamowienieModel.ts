import type { OrderPallet } from '@/lib/api'
import type { ClientOrder } from '@/lib/mockApi'

/**
 * Układ zamówienia dla klienta (wybrany przez właściciela 2.01.2027): receptura raz jako nagłówek,
 * pod nią wiersze „ilość × waga, palety, tuleja, waga pozycji”.
 */
export interface WierszZamowienia {
  id: string; qty: number; kgPerUnit: number; kg: number; tuleja: string; uwaga: string
  /** Na ilu paletach leży; null = pozycja nie jest jeszcze w całości rozpisana. */
  palety: number | null
  /** Któraś z tych palet jest dzielona z inną pozycją, więc liczb z wierszy nie wolno dodawać. */
  wspolna: boolean
}
export interface GrupaZamowienia { id: string; nazwa: string; rodzaj: string; wiersze: WierszZamowienia[]; qty: number; kg: number; palety: number | null }
export interface UkladZamowienia { grupy: GrupaZamowienia[]; qty: number; kg: number; palety: number | null; znanePalety: boolean; wspolne: boolean }

const norm = (s?: string) => (s ?? '').trim().replace(/\s+/g, ' ')
const gramy = (szt: number, kg: number) => Math.round(szt * kg * 1000)

export function ukladZamowienia(o: ClientOrder, { palety = [], uwagi = true }: { palety?: OrderPallet[]; uwagi?: boolean } = {}): UkladZamowienia {
  type W = WierszZamowienia & { linie: string[]; g: number; na: Set<number> }
  const grupy = new Map<string, { nazwa: string; rodzaj: string; wiersze: Map<string, W> }>()
  const rozpisane = new Map<string, number>()
  palety.forEach(p => p.items.forEach(i => rozpisane.set(i.orderLineId, (rozpisane.get(i.orderLineId) ?? 0) + i.qty)))

  for (const l of o.lines) {
    const rec = norm(l.recipeName), rodzaj = norm(l.productTypeName)
    // „KEBAB YAPRAK” z recepturą „YAPRAK”: sama nazwa rodzaju wystarczy.
    const powtorka = !rec || ` ${rodzaj} `.includes(` ${rec} `)
    const nazwa = powtorka ? rodzaj || 'Produkt' : rec, kg = `${rodzaj}|${rec}`
    const g = grupy.get(kg) ?? { nazwa, rodzaj: powtorka ? '' : rodzaj, wiersze: new Map<string, W>() }
    grupy.set(kg, g)
    const tuleja = norm(l.packagingName), uwaga = uwagi ? norm(l.notes) : '', kw = `${l.kgPerUnit}|${tuleja}|${uwaga}`
    const w = g.wiersze.get(kw) ?? { id: l.id ?? `${kg}|${kw}`, qty: 0, kgPerUnit: l.kgPerUnit, kg: 0, tuleja, uwaga, palety: null, wspolna: false, linie: [], g: 0, na: new Set<number>() }
    w.qty += l.qty; w.g += gramy(l.qty, l.kgPerUnit); w.linie.push(l.id ?? '')
    g.wiersze.set(kw, w)
  }

  const wszystkie = [...grupy.values()].flatMap(g => [...g.wiersze.values()])
  const naPalecie = palety.map(p => wszystkie.filter(w => p.items.some(i => i.qty > 0 && w.linie.includes(i.orderLineId))))
  naPalecie.forEach((ws, n) => ws.forEach(w => w.na.add(n)))
  for (const w of wszystkie) {
    w.kg = w.g / 1000
    if (w.qty > 0 && w.linie.reduce((s, id) => s + (rozpisane.get(id) ?? 0), 0) >= w.qty) {
      w.palety = w.na.size
      w.wspolna = [...w.na].some(n => naPalecie[n].length > 1)
    }
  }
  const razem = (ws: W[]) => ({
    qty: ws.reduce((s, w) => s + w.qty, 0), kg: ws.reduce((s, w) => s + w.g, 0) / 1000,
    palety: ws.length > 0 && ws.every(w => w.palety != null) ? new Set(ws.flatMap(w => [...w.na])).size : null,
  })
  return {
    grupy: [...grupy.entries()].map(([id, g]) => {
      const ws = [...g.wiersze.values()].sort((a, b) => b.kgPerUnit - a.kgPerUnit)
      return { id, nazwa: g.nazwa, rodzaj: g.rodzaj, ...razem(ws), wiersze: ws.map(({ linie: _l, g: _g, na: _n, ...w }) => w) }
    }),
    ...razem(wszystkie), znanePalety: wszystkie.some(w => w.palety != null), wspolne: wszystkie.some(w => w.wspolna),
  }
}

/** Wersja z miejscem na ceny (właściciel 2.01.2027): udo, potem filet/mix (dopisane FILET), na końcu reszta; w rodzaju od największej wagi. */
export function ukladZCenami(u: UkladZamowienia): UkladZamowienia {
  const rodzaj = (g: GrupaZamowienia) => g.rodzaj || g.nazwa
  const filet = (g: GrupaZamowienia) => /\b(MIX|FILET)\b/i.test(rodzaj(g))
  const miejsce = (g: GrupaZamowienia) => filet(g) ? 1 : /\bUDO\b/i.test(rodzaj(g)) ? 0 : 2
  return {
    ...u,
    grupy: [...u.grupy].sort((a, b) => miejsce(a) - miejsce(b) || b.kg - a.kg)
      .map(g => filet(g) && g.rodzaj && !/FILET/i.test(g.nazwa) ? { ...g, nazwa: `${g.nazwa} FILET` } : g),
  }
}
