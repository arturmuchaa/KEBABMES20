import { describe, it, expect } from 'vitest'
import type { RozbiorHistoria, RozbiorWycinek } from '@/lib/api'
import { etykietaOkresu, miesiacSlownie, nazwaWybranego, roznicaCeny, ocena, rozrzut, tonCeny, zdanieCeny, zdanieMiesa } from './historia'

const DZIS = new Date(2026, 11, 22, 14, 0)
const w = (q: number, proc: number, cena: number | null = 4.5, koszt: number | null = 7.8): RozbiorWycinek => {
  const m = q * proc / 100
  return { kgQuarter: q, kgMeat: m, kgBacks: q * .19, kgBones: q * .16, missingKg: q * (1 - proc / 100 - .35), avgYield: proc, backsPct: 19, bonesPct: 16,
    missingPct: Math.round((100 - proc - 35) * 10) / 10, pricePerKg: cena, meatCostPerKg: koszt, kgBezCeny: 0 }
}
const o = (klucz: string, od: string, doo: string, x: RozbiorWycinek) => ({ klucz, od, do: doo, ...x })
const H = (okres: RozbiorWycinek, poprz: RozbiorWycinek, dni: RozbiorHistoria['dni'], od = '2026-12-22', doo = '2026-12-22'): RozbiorHistoria => ({
  od, do: doo, okres: o('wybrany', od, doo, okres),
  okresy: [o('poprzedni', '2026-12-21', '2026-12-21', poprz), o('tydzien', '2026-12-15', '2026-12-21', w(60000, 65.9, 4.63, 7.85)),
    o('miesiac0', '2026-12-01', '2026-12-22', w(190000, 65.7, 4.56, 7.78)), o('miesiac1', '2026-11-01', '2026-11-30', w(260000, 66.3, 4.48, 7.59))],
  dni, partie: [], dostawcy: [], dostawcyOd: '2026-11-23', stanowiska: [], stanowiskaOd: '2026-12-09',
})
const dni = (...p: number[]) => p.map((v, i) => ({ data: `2026-12-${String(22 - p.length + 1 + i).padStart(2, '0')}`, ...w(1000, v) }))

describe('roznicaCeny', () => {
  it('liczy z cen zaokrąglonych do groszy, tak jak je widać', () => {
    expect(roznicaCeny(7.8005, 7.5576)).toBe('24 gr drożej')
    expect(roznicaCeny(7.8, 7.85)).toBe('5 gr taniej')
    expect(roznicaCeny(7.801, 7.799)).toBe('bez zmian')
  })
  it('od złotówki — złotówki', () => expect(roznicaCeny(9, 7.5)).toBe('1,50 zł drożej'))
  it('brak ceny → pusto', () => expect(roznicaCeny(null, 7)).toBe(''))
})

describe('zdanieCeny', () => {
  it('drożej, bo droższa ćwiartka', () => {
    const z = zdanieCeny(H(w(9915, 65.1, 4.5253, 7.8005), w(8595, 65.5, 4.4, 7.5576), []), DZIS)
    expect(z.naglowek).toBe('1 kg mięsa kosztuje dziś 7,80 zł')
    expect(z.opis).toBe('24 gr drożej niż wczoraj, bo ćwiartka była po 4,53 zł zamiast 4,40 zł.')
  })
  it('drożej, bo mniej mięsa z ćwiartki', () => {
    const z = zdanieCeny(H(w(9000, 63, 4.4, 7.9), w(9000, 66, 4.4, 7.55), []), DZIS)
    expect(z.opis).toBe('35 gr drożej niż wczoraj, bo z ćwiartki wyszło 63,0% mięsa zamiast 66,0%.')
  })
  it('bez zmian', () => expect(zdanieCeny(H(w(9000, 66, 4.4, 7.55), w(9000, 66, 4.4, 7.55), []), DZIS).opis).toBe('Tyle samo co wczoraj.'))
  it('po weekendzie nie mówi „wczoraj”', () => {
    const h = H(w(9000, 65, 4.5, 7.8), w(9000, 65, 4.4, 7.6), [])
    h.okresy[0] = { ...h.okresy[0], od: '2026-12-19', do: '2026-12-19' }
    expect(zdanieCeny(h, DZIS).opis).toMatch(/^20 gr drożej niż 19\.12, bo/)
  })
  it('dzień z archiwum i okres', () => {
    const a = H(w(9000, 65, 4.5, 7.8), w(9000, 65, 4.4, 7.6), [], '2026-12-18', '2026-12-18')
    expect(zdanieCeny(a, DZIS).naglowek).toBe('1 kg mięsa kosztował 18.12 7,80 zł')
    const b = H(w(9000, 65, 4.5, 7.8), w(9000, 65, 4.4, 7.6), [], '2026-12-16', '2026-12-22')
    expect(zdanieCeny(b, DZIS)).toEqual({ ton: 'zle', naglowek: '1 kg mięsa kosztował średnio 7,80 zł', opis: '21 gr drożej niż w listopadzie, bo z ćwiartki wyszło 65,0% mięsa zamiast 66,3%.' })
  })
  it('bez ceny w przyjęciu mówi, co zrobić', () => {
    const z = zdanieCeny(H(w(9000, 65, null, null), w(9000, 65), []), DZIS)
    expect(z.naglowek).toBe('Brak ceny ćwiartki')
    expect(z.opis).toBe('Wpisz cenę w Przyjęciach surowca, wtedy policzy się 1 kg mięsa.')
  })
})

describe('zdanieMiesa', () => {
  it('mniej niż zwykle, z kilogramami i miejscem w rankingu', () => {
    const d = dni(66, 66.5, 65.5, 66, 64.5, 65.1)
    const z = zdanieMiesa(H(w(10000, 65.1), w(1000, 64.5), d))
    expect(z.naglowek).toBe('Mięsa trochę mniej niż zwykle: 65,1% zamiast 65,7%')
    expect(z.opis.replace(/\u00a0/g, ' ')).toBe('Z 10 000 kg ćwiartki to 60 kg mięsa mniej. To drugi najsłabszy wynik z 6 dni pracy.')
  })
  it('tyle co zwykle; dużo więcej = najlepszy wynik', () => {
    expect(zdanieMiesa(H(w(1000, 66.1), w(1000, 66), dni(66, 66, 66, 66, 66, 66.1))).naglowek).toBe('Mięsa tyle co zwykle: 66,1%')
    const z = zdanieMiesa(H(w(1000, 68), w(1000, 66), dni(66, 66, 66, 66, 66, 68)))
    expect(z.naglowek).toBe('Mięsa dużo więcej niż zwykle: 68,0% zamiast 66,0%')
    expect(z.opis).toContain('To najlepszy wynik z 6 dni pracy.')
  })
  it('mało historii → bez porównania', () => {
    expect(zdanieMiesa(H(w(1000, 66), w(1000, 66), dni(66)))).toEqual({ naglowek: 'Mięso: 66,0% z ćwiartki', opis: 'Za mało dni w historii, żeby porównać.' })
  })
})

describe('rozrzut', () => {
  it('najniżej, najwyżej i średnia ważona dni PRZED okresem', () => {
    const h = H(w(1000, 70), w(1000, 66), [{ data: '2026-12-20', ...w(1000, 64) }, { data: '2026-12-21', ...w(3000, 68) }, { data: '2026-12-22', ...w(1000, 70) }])
    expect(rozrzut(h, 'kgMeat')).toEqual({ min: 64, max: 68, srednio: 67, dni: 2 })
    expect(rozrzut(h, 'kgQuarter')).toEqual({ min: 1000, max: 3000, srednio: 2000, dni: 2 })
  })
  it('bez historii → null', () => expect(rozrzut(H(w(1, 66), w(1, 66), []), 'kgMeat')).toBeNull())
  it('nadwyżka ma odwrócony znak braku', () => {
    const h = H(w(1000, 66), w(1000, 66), [{ data: '2026-12-21', ...w(1000, 66) }])
    expect(rozrzut(h, 'nadwyzka')!.srednio).toBeCloseTo(1)
  })
})

describe('opisy okresów', () => {
  it('etykiety', () => {
    const h = H(w(1, 66), w(1, 66), [])
    expect(h.okresy.map(x => etykietaOkresu(x, h, DZIS))).toEqual(['Wczoraj, 21.12', 'Ostatni tydzień, 15–21.12', 'Grudzień', 'Listopad'])
    expect(nazwaWybranego(h, DZIS)).toBe('Dziś')
    expect(nazwaWybranego({ ...h, od: '2026-12-16' }, DZIS)).toBe('16–22.12')
    expect(nazwaWybranego({ ...h, od: '2026-11-28' }, DZIS)).toBe('28.11–22.12')
    expect(miesiacSlownie('2026-09-30')).toBe('wrzesień')
  })
})

describe('kolor zawsze coś znaczy', () => {
  it('taniej = dobrze, drożej = źle, ten sam grosz = bez koloru', () => {
    expect(tonCeny(7.44, 7.76)).toBe('dobrze'); expect(tonCeny(7.44, 7.41)).toBe('zle')
    expect(tonCeny(7.441, 7.4399)).toBe('zwykle'); expect(tonCeny(null, 7.4)).toBe('zwykle')
  })
  it('mięso: trochę mniej = uwaga, dużo mniej = źle, więcej = dobrze', () => {
    expect(ocena('kgMeat', 66.2, 66.5)).toEqual({ tekst: 'trochę mniej', ton: 'uwaga' })
    expect(ocena('kgMeat', 64.9, 66.5)).toEqual({ tekst: 'dużo mniej', ton: 'zle' })
    expect(ocena('kgMeat', 67.1, 66.5)).toEqual({ tekst: 'trochę więcej', ton: 'dobrze' })
    expect(ocena('kgMeat', 66.4, 66.5)).toEqual({ tekst: 'jak zwykle', ton: 'zwykle' })
  })
  it('kości, grzbiety, ćwiartka i nadwyżka bez koloru', () => {
    expect(ocena('kgBones', 18.5, 16.3)).toEqual({ tekst: 'dużo więcej', ton: 'zwykle' })
    expect(ocena('kgQuarter', 7900, 8000)?.tekst).toBe('jak zwykle')
    expect(ocena('kgQuarter', 5000, 8000)).toEqual({ tekst: 'dużo mniej', ton: 'zwykle' })
    expect(ocena('nadwyzka', null, 1)).toBeNull()
  })
})
