import { describe, expect, it } from 'vitest'
import type { RuchWyrobu, WyrobRuch } from '@/lib/api'
import { kgT, okresSkrotu, okresStartowy, procent, przesunOkres, uwagi, wiersze, wydano } from './model'

const T = new Date(2027, 1, 10, 9)
const r = (p: Partial<Record<keyof RuchWyrobu, number>>) => Object.fromEntries(['produkcja', 'faktury', 'wz', 'usluga', 'bezPodzialu', 'bezDokumentow'].map(k => [k, { kg: p[k as keyof RuchWyrobu] ?? 0, szt: 1 }])) as unknown as RuchWyrobu
const dane = (x: Partial<WyrobRuch>): WyrobRuch => ({ od: '2027-01-01', do: '2027-02-10', razem: r({}), stan: { kg: 0, szt: 0 }, bezFaktury: { kg: 0, wysylki: 0 }, dni: [], rodzaje: [], ...x })

describe('okresy', () => {
  it('od Nowego Roku otwiera się na „Od 1 stycznia”, w grudniu 2026 na miesiącu', () => {
    expect(okresStartowy(T)).toEqual({ krok: 'rok', od: '2027-01-01', do: '2027-02-10' })
    expect(okresStartowy(new Date(2026, 11, 25))).toEqual({ krok: 'miesiac', od: '2026-12-01', do: '2026-12-25' })
  })
  it('strzałka przechodzi o cały miesiąc i nie wychodzi poza dziś', () => {
    const m = okresSkrotu('miesiac', T), s = przesunOkres(m, -1, T)!
    expect(s).toEqual({ krok: 'miesiac', od: '2027-01-01', do: '2027-01-31' })
    expect(przesunOkres(s, 1, T)).toEqual(m)
    expect(przesunOkres(m, 1, T)).toBeNull()
    expect(przesunOkres(okresSkrotu('dzis', T), 1, T)).toBeNull()
    expect(przesunOkres(okresSkrotu('rok', T), 1, T)).toBeNull()
    expect(przesunOkres(okresSkrotu('dzis', T), -1, T)).toMatchObject({ od: '2027-02-09', do: '2027-02-09' })
  })
})

describe('wiersze', () => {
  const dni = [{ data: '2027-02-02', ...r({ produkcja: 10 }) }, { data: '2027-01-05', ...r({ produkcja: 5, wz: 2 }) }, { data: '2027-01-04', ...r({ produkcja: 7 }) }]
  it('dłuższy okres składa się z miesięcy, a miesiąc prowadzi do siebie', () => {
    const w = wiersze(dane({ do: '2027-03-01', dni }), new Date(2027, 2, 1))
    expect(w.map(x => [x.nazwa, x.r.produkcja.kg, x.r.wz.kg])).toEqual([['Luty 2027', 10, 0], ['Styczeń 2027', 12, 2]])
    expect(w[1].okres).toEqual({ krok: 'miesiac', od: '2027-01-01', do: '2027-01-31' })
  })
  it('do 45 dni po dniach; jeden dzień nie prowadzi już dalej', () => {
    expect(wiersze(dane({ dni }), T)[0].nazwa).toBe('wt 02.02')
    expect(wiersze(dane({ od: '2027-02-02', do: '2027-02-02', dni: dni.slice(0, 1) }), T)[0].okres).toBeNull()
  })
})

describe('liczby i uwagi', () => {
  it('procenty zawsze dają razem 100 i nie liczą usługi', () => {
    const x = r({ faktury: 2, wz: 1, usluga: 50 })
    expect([procent(x, 'faktury'), procent(x, 'wz')]).toEqual(['67%', '33%'])
    expect(procent(r({}), 'wz')).toBe('')
    expect(wydano(x)).toBe(53)
    expect(kgT(1234)).toBe('1\u00a0234\u00a0kg')
  })
  it('pokazuje tylko to, co naprawdę jest', () => {
    expect(uwagi(dane({}))).toEqual([])
    const u = uwagi(dane({ razem: r({ usluga: 30, bezDokumentow: 5 }), bezFaktury: { kg: 100, wysylki: 2 } }))
    expect(u.map(x => [x.k, x.kg, x.pilne])).toEqual([['bezFaktury', 100, true], ['bezDokumentow', 5, true], ['usluga', 30, false]])
    expect(u[0].opis).toContain('2 wysyłki')
  })
})
