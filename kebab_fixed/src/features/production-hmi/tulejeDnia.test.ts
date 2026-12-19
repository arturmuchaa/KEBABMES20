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

import { kgPl, recepturyDnia } from './tulejeDnia'

describe('recepturyDnia', () => {
  it('liczy kg planu, wydane, wyprodukowane i do wyprodukowania per receptura', () => {
    const r = recepturyDnia([
      { id: 'a', qty: 10, qtyDone: 6, kgPerUnit: 35, recipeName: 'KIRMIZI' },
      { id: 'b', qty: 20, qtyDone: 0, kgPerUnit: 7, recipeName: 'KIRMIZI' },
      { id: 'c', qty: 5, qtyDone: 5, kgPerUnit: 20, recipeName: 'TAVUK' },
    ], { a: { total: 10, scanned: 4 }, c: { total: 5, scanned: 5 } })
    expect(r).toEqual([
      { nazwa: 'KIRMIZI', pozycji: 2, planKg: 490, wydaneKg: 210, wyprodukowaneKg: 140, doWyprodukowaniaKg: 350 },
      { nazwa: 'TAVUK', pozycji: 1, planKg: 100, wydaneKg: 100, wyprodukowaneKg: 100, doWyprodukowaniaKg: 0 },
    ])
  })

  it('kg z odstępem tysięcy', () => {
    expect(kgPl(12450.4)).toBe('12 450 kg')
    expect(kgPl(980)).toBe('980 kg')
  })
})
