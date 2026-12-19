import { describe, expect, it } from 'vitest'
import { BEZ_TULEI, postepPozycji, tulejeWgRodzaju } from './tulejeDnia'

const l = (id: string, qty: number, qtyDone: number, packagingName = 'METAL 65CM') => ({ id, qty, qtyDone, kgPerUnit: 35, packagingName })

describe('tulejeWgRodzaju', () => {
  it('sumuje plan, wydane i zostało per rodzaj tulei, najwięcej na górze', () => {
    const r = tulejeWgRodzaju([l('a', 25, 25), l('b', 90, 30), l('c', 40, 0, 'METAL 60CM')])
    expect(r).toEqual([
      { rodzaj: 'METAL 65CM', plan: 115, wydane: 55, zostalo: 60, pozycji: 2 },
      { rodzaj: 'METAL 60CM', plan: 40, wydane: 0, zostalo: 40, pozycji: 1 },
    ])
  })

  it('nadwyżka ponad plan nie robi ujemnego „zostało”', () => {
    expect(tulejeWgRodzaju([l('a', 20, 23)])[0].zostalo).toBe(0)
  })

  it('pozycja bez tulei w kartotece ma własną grupę', () => {
    expect(tulejeWgRodzaju([l('a', 5, 0, '')])[0].rodzaj).toBe(BEZ_TULEI)
  })
})

describe('postepPozycji', () => {
  it('liczy wydane, zeskanowane, w robocie i do wydania', () => {
    const [p] = postepPozycji([l('a', 25, 15)], { a: { total: 25, scanned: 9 } })
    expect(p).toEqual({ id: 'a', lp: 1, plan: 25, wydane: 15, zeskanowane: 9, wRobocie: 6, doWydania: 10 })
  })

  it('bez etykiet (brak skanów) wszystko wydane leży „w robocie”', () => {
    const [p] = postepPozycji([l('a', 10, 4)])
    expect(p.wRobocie).toBe(4)
    expect(p.zeskanowane).toBe(0)
  })
})
