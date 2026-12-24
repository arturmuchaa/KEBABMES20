import { describe, it, expect } from 'vitest'
import { pozycjeWydruku } from './pozycjeWydruku'
import type { WzLine } from '@/lib/api'

const KUR = 'Kebab mrożony kurczak / Frozen kebab chicken'
const l = (o: Partial<WzLine>): WzLine => ({ name: 'KEBAB MIX', qty: 50, unit: 'szt', price: 9.99, value: 8991, total_kg: 900, ...o } as WzLine)
const zPodzialu = l({ invoice_name: KUR, szczegoly: [{ name: 'KEBAB MIX 15kg', qty: 20, kg_per_unit: 15, total_kg: 300 }, { name: 'KEBAB MIX 20kg', qty: 30, kg_per_unit: 20, total_kg: 600 }] })
const skrot = (p: ReturnType<typeof pozycjeWydruku>) => p.wiersze.map(w => [w.nazwa, w.kg_per_unit, w.qty, w.total_kg])

describe('pozycje WZ na wydruku', () => {
  it('bez ustawienia: WZ z podziału zbiorczo, reszta jak dotąd', () => {
    expect(skrot(pozycjeWydruku([zPodzialu, l({ name: 'KEBAB UDO', invoice_name: KUR, qty: 10, total_kg: 100 })]))).toEqual([[KUR, undefined, 60, 1000]])
    expect(skrot(pozycjeWydruku([l({ name: 'KEBAB UDO 40kg', qty: 2, kg_per_unit: 40, total_kg: 80, nazwa_zbiorcza: KUR })]))).toEqual([['KEBAB UDO', 40, 2, 80]])
  })
  it('wszystkie pozycje: każda waga osobno, wartość co do grosza', () => {
    const p = pozycjeWydruku([{ ...zPodzialu, value: 8991.01 }], { tryb: 'wszystkie', nazwy: [] })
    expect(skrot(p).sort((a, b) => Number(a[1]) - Number(b[1]))).toEqual([['KEBAB MIX', 15, 20, 300], ['KEBAB MIX', 20, 30, 600]])
    expect(Math.round(p.wiersze.reduce((s, w) => s + Number(w.value), 0) * 100)).toBe(899101)
  })
  it('własna nazwa działa tylko w swojej wersji i obejmuje wszystkie wagi', () => {
    const nazwy = [{ tryb: 'wszystkie' as const, klucz: 'KEBAB MIX', nazwa: 'Kebab domowy' }, { tryb: 'zbiorczo' as const, klucz: KUR, nazwa: 'Döner / Doner' }]
    expect(pozycjeWydruku([zPodzialu], { tryb: 'wszystkie', nazwy }).wiersze.map(w => w.nazwa)).toEqual(['Kebab domowy', 'Kebab domowy'])
    expect(pozycjeWydruku([zPodzialu], { tryb: 'zbiorczo', nazwy }).wiersze.map(w => w.nazwa)).toEqual(['Döner / Doner'])
  })
  it('rozbicie niezgodne z ilością nie idzie na papier; brak rozbicia zgłoszony', () => {
    expect(skrot(pozycjeWydruku([{ ...zPodzialu, qty: 51 }], { tryb: 'wszystkie', nazwy: [] }))).toEqual([['KEBAB MIX', undefined, 51, 900]])
    expect(pozycjeWydruku([l({ invoice_name: KUR })], { tryb: 'wszystkie', nazwy: [] }).brakRozbicia).toBe(true)
  })
  it('WZ ręczna z kebabem: zbiorczo dopiero na życzenie; jogurt zostaje sobą', () => {
    const linie = [l({ name: 'KEBAB UDO 40kg', kg_per_unit: 40, nazwa_zbiorcza: KUR }), l({ name: 'Jogurt naturalny', qty: 20, total_kg: undefined })]
    expect(pozycjeWydruku(linie, { tryb: 'zbiorczo', nazwy: [] }).wiersze.map(w => w.nazwa).sort()).toEqual(['Jogurt naturalny', KUR])
    expect(pozycjeWydruku([linie[1]]).mozeZbiorczo).toBe(false)
  })
})
