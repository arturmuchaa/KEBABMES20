import { describe, it, expect } from 'vitest'
import { scalPozycje } from './scalPozycje'

const linie: Record<string, { kg: number; r: string; usluga?: boolean }> = { a: { kg: 10, r: 'KIRMIZI' }, b: { kg: 10, r: 'KIRMIZI', usluga: true }, c: { kg: 20, r: 'KIRMIZI' }, d: { kg: 10, r: 'BEYAZ' } }
const scal = (...p: Array<[string, number]>) => scalPozycje(p.map(([id, qty]) => ({ id, qty })), i => linie[i.id], l => `${l.kg}|${l.r}`).map(x => [x.qty, x.linia?.kg, x.linia?.r])

describe('scalPozycje', () => {
  it('nasze + usługa tego samego wyrobu = jeden wiersz', () => expect(scal(['a', 45], ['b', 45])).toEqual([[90, 10, 'KIRMIZI']]))
  it('inna waga albo receptura zostaje osobno, kolejność z palety', () => expect(scal(['c', 5], ['a', 45], ['d', 3], ['b', 45])).toEqual([[5, 20, 'KIRMIZI'], [90, 10, 'KIRMIZI'], [3, 10, 'BEYAZ']]))
  it('usunięte pozycje nie zlewają się ze sobą', () => expect(scal(['x', 1], ['y', 2])).toEqual([[1, undefined, undefined], [2, undefined, undefined]]))
})
