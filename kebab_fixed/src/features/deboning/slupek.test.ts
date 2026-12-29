import { describe, expect, it } from 'vitest'
import { bezEtykiety, partiaLaczonego, resztyStarych, stanSlupka, ulozSlupek, zmienKg } from './slupek'

const L = (lotNo: string, kgBezEtykiety?: number, expiryDate = '2026-12-30') => ({ lotNo, kgBezEtykiety, expiryDate })
const R = [{ lotNo: '900', kg: 50 }]
const wolne = [{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 296 }]

describe('bezEtykiety', () => {
  it('najkrótszy termin pierwszy, mięso spoza rozbioru pominięte', () => {
    expect(bezEtykiety([L('901', 296), L('900', 50, '2026-12-28'), L('FILET')])).toEqual(wolne)
  })
  it('resztki do 2 kg to różnica ważeń, nie mięso', () => {
    expect(bezEtykiety([L('900', 2), L('901', 2.1)])).toEqual([{ lotNo: '901', kg: 2.1 }])
  })
})

describe('ulozSlupek', () => {
  it('końcówka poprzedniej partii wchodzi pierwsza, resztę daje partia z ekranu', () => {
    expect(ulozSlupek(200, '901', wolne, R)).toEqual({ lots: [{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 150 }], brakKg: 0, kg: 200 })
  })
  it('trzecia partia też wchodzi do składu', () => {
    expect(ulozSlupek(200, '902', [...wolne.slice(0, 1), { lotNo: '901', kg: 100 }, { lotNo: '902', kg: 90 }], [...R, { lotNo: '901', kg: 100 }])?.lots)
      .toEqual([{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 100 }, { lotNo: '902', kg: 50 }])
  })
  it('nie miesza mięsa ze skórą i bez skóry', () => {
    expect(ulozSlupek(100, '901', [{ lotNo: '900-BS', kg: 50 }, { lotNo: '901', kg: 296 }])?.lots).toEqual([{ lotNo: '901', kg: 100 }])
  })
  it('na wadze więcej, niż zważono na rozbiorze: brak kilogramów zamiast zgadywania', () => {
    expect(ulozSlupek(200, '900', [{ lotNo: '900', kg: 182 }])?.brakKg).toBe(18)
  })
  it('do 2 kg różnicy między ważeniami a słupkiem nie blokuje: słupek dalej ma 200 kg', () => {
    expect(ulozSlupek(200, '901', [{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 148 }], R))
      .toEqual({ lots: [{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 150 }], brakKg: 0, kg: 200 })
    expect(ulozSlupek(200, '901', [{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 147.9 }], R)?.brakKg).toBe(2.1)
  })
  it('bez partii albo wagi nie ma słupka', () => {
    expect(ulozSlupek(0, '901', wolne)).toBeNull()
    expect(ulozSlupek(200, '', wolne)).toBeNull()
  })
})

describe('poprawka składu', () => {
  it('zmiana kilogramów końcówki przelicza partię z ekranu, suma stoi', () => {
    const s = ulozSlupek(200, '901', wolne, R)!
    expect(zmienKg(s, '900', -20, '901', wolne)?.lots).toEqual([{ lotNo: '900', kg: 30 }, { lotNo: '901', kg: 170 }])
  })
  it('nie da się wziąć więcej, niż zostało, ani mniej niż zero', () => {
    const s = ulozSlupek(200, '901', wolne, R)!
    expect(zmienKg(s, '900', 10, '901', wolne)).toBeNull()
    expect(zmienKg(s, '900', -60, '901', wolne)).toBeNull()
  })
})

describe('stanSlupka: twarde 200 kg', () => {
  it('tylko równe 200,0 kg jest pełnym słupkiem', () => {
    expect(stanSlupka(200, '901', wolne)).toBe('rowno')
    expect(stanSlupka(199.9, '901', wolne)).toBe('za-malo')
    expect(stanSlupka(200.1, '901', wolne)).toBe('za-duzo')
  })
  it('mniej niż 200 kg wolno tylko na koniec zmiany i tylko jako całe mięso', () => {
    expect(stanSlupka(86, '901', [{ lotNo: '901', kg: 86 }])).toBe('za-malo')
    expect(stanSlupka(86, '901', [{ lotNo: '900', kg: 36 }, { lotNo: '901', kg: 50 }], true)).toBe('koncowka')
    expect(stanSlupka(84.5, '901', [{ lotNo: '900', kg: 36 }, { lotNo: '901', kg: 50 }], true)).toBe('koncowka')
    expect(stanSlupka(50, '901', [{ lotNo: '900', kg: 36 }, { lotNo: '901', kg: 50 }], true)).toBe('za-malo')
  })
  it('bez partii albo z pustą wagą nie ma stanu', () => {
    expect(stanSlupka(200, '', wolne)).toBe('pusto'); expect(stanSlupka(0, '901', wolne)).toBe('pusto')
  })
})

describe('reszta zakończonej partii musi wejść do następnego słupka', () => {
  it('resztą jest mięso z partii, której nikt już nie rozbiera', () => {
    expect(resztyStarych(wolne, ['901', '902'])).toEqual(R)
    expect(resztyStarych(wolne, ['900', '901'])).toEqual([])
    expect(resztyStarych([{ lotNo: '901-BS', kg: 30 }], ['901'])).toEqual([])
    expect(resztyStarych(wolne, ['901'], ['900'])).toEqual([])
  })
  it('wymusza słupek, gdy z resztą starcza mięsa na 200 kg', () => {
    expect(partiaLaczonego([R[0], { lotNo: '901', kg: 149 }], R)).toBe('')
    expect(partiaLaczonego([R[0], { lotNo: '901', kg: 150 }], R)).toBe('901')
    expect(partiaLaczonego(wolne, [])).toBe('')
    expect(partiaLaczonego([{ lotNo: '900-BS', kg: 50 }, { lotNo: '901', kg: 296 }], [{ lotNo: '900-BS', kg: 50 }])).toBe('')
  })
  it('świeże mięso daje jedna partia: zaznaczona, a gdy z niej nie starcza, ta z największą ilością', () => {
    const w = [R[0], { lotNo: '901', kg: 100 }, { lotNo: '902', kg: 160 }]
    expect(partiaLaczonego(w, R, '901')).toBe('902')
    expect(partiaLaczonego([...w.slice(0, 2), { lotNo: '902', kg: 110 }], R)).toBe('')
    expect(partiaLaczonego([R[0], { lotNo: '901', kg: 155 }, w[2]], R, '901')).toBe('901')
  })
  it('sama reszta na pełny słupek nie czeka na nową partię', () => {
    const r = [{ lotNo: '900', kg: 240 }]
    expect(partiaLaczonego(r, r)).toBe('900')
    expect(ulozSlupek(200, '901', [...r, { lotNo: '901', kg: 50 }], r)?.lots).toEqual([{ lotNo: '900', kg: 200 }])
  })
})

describe('przejście z partii na partię: jeden słupek łączony', () => {
  it('dopóki starą partię jeszcze ktoś rozbiera, słupki są czyste i bez luzu', () => {
    expect(ulozSlupek(200, '901', wolne)?.lots).toEqual([{ lotNo: '901', kg: 200 }])
    expect(ulozSlupek(200, '901', [{ lotNo: '900', kg: 80 }, { lotNo: '901', kg: 120 }])).toEqual({ lots: [{ lotNo: '901', kg: 120 }], brakKg: 80, kg: 200 })
    expect(ulozSlupek(200, '901', [{ lotNo: '900', kg: 86.5 }, { lotNo: '901', kg: 198.5 }])?.brakKg).toBe(1.5)
  })
  it('na koniec zmiany całe mięso może iść razem', () => {
    expect(ulozSlupek(200, '901', [{ lotNo: '900', kg: 80 }, { lotNo: '901', kg: 120 }], [], true)?.lots).toEqual([{ lotNo: '901', kg: 120 }, { lotNo: '900', kg: 80 }])
  })
  it('dzień 28.12.2026 odtworzony: jeden łączony zamiast czterech', () => {
    // [partia, zważone mięso, czy stara partia ma jeszcze ćwiartkę w systemie]
    const wazenia: [string, number, boolean][] = [['900', 86.5, true], ['901', 198.5, true], ['901', 167.5, true],
      ['900', 97, true], ['901', 213.5, true], ['900', 96, false], ['901', 287, false], ['901', 67.5, false]]
    const leży: Record<string, number> = { '900': 0, '901': 0 }, slupki: { lotNo: string; kg: number }[][] = []
    for (const [nr, kg, rozbierana] of wazenia) {
      leży[nr] += kg
      for (;;) {
        const w = Object.entries(leży).filter(([, k]) => k > 2).map(([lotNo, k]) => ({ lotNo, kg: k }))
        const reszty = resztyStarych(w, rozbierana ? ['900', '901'] : ['901'])
        const nr2 = partiaLaczonego(w, reszty) || w.find(l => l.kg >= 200 && !reszty.length)?.lotNo
        const s = nr2 ? ulozSlupek(200, nr2, w, reszty) : null
        if (!s || s.brakKg > 0) break
        s.lots.forEach(l => { leży[l.lotNo] = Math.round((leży[l.lotNo] - l.kg) * 10) / 10 }); slupki.push(s.lots)
      }
    }
    expect(slupki.filter(s => s.length > 1)).toEqual([[{ lotNo: '900', kg: 79.5 }, { lotNo: '901', kg: 120.5 }]])
    expect(leży['900']).toBe(0)
  })
})
