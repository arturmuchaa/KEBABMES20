import { describe, it, expect } from 'vitest'
import { tolerancjaPrzyprawy } from './machines'
import { spiceVerdict, scaleIngredients, waterOf, kgNaWyjsciu } from './spiceCheck'

describe('tolerancjaPrzyprawy', () => {
  it('1% w granicach 10–50 g przy wadze 1 g', () => {
    expect(tolerancjaPrzyprawy(0.5, 0.001)).toBeCloseTo(0.010)
    expect(tolerancjaPrzyprawy(3, 0.001)).toBeCloseTo(0.030)
    expect(tolerancjaPrzyprawy(9, 0.001)).toBeCloseTo(0.050)
  })
  it('nigdy węższa niż działka wagi', () => {
    expect(tolerancjaPrzyprawy(0.5, 0.1)).toBeCloseTo(0.1)
    expect(tolerancjaPrzyprawy(0.5)).toBeCloseTo(0.010) // działka wagi ważalni 10 g
  })
})

describe('spiceVerdict', () => {
  it('werdykt z tolerancji 1% (10–50 g)', () => {
    expect(spiceVerdict(3, 3.03)).toBe('ok'); expect(spiceVerdict(3, 3.04)).toBe('over')
    expect(spiceVerdict(0.5, 0.49)).toBe('ok'); expect(spiceVerdict(0.5, 0.48)).toBe('low')
  })
  it('duża przyprawa nigdy luźniej niż 50 g', () => {
    expect(spiceVerdict(9, 9.05)).toBe('ok'); expect(spiceVerdict(9, 9.06)).toBe('over')
  })
})

describe('scaleIngredients', () => {
  const receptura = [
    { ingredientName: 'BERG SERHAT', qtyPer100kg: 1.75, unit: 'kg' },
    { ingredientName: 'TRANSGLUTAMINAZA', qtyPer100kg: 0.1, unit: 'kg' },
    { ingredientName: 'Woda', qtyPer100kg: 18, unit: 'L' },
  ]

  it('przelicza recepturę ze 100 kg na wsad', () => {
    const out = scaleIngredients(receptura, 200)
    expect(out.map(i => [i.name, i.qty])).toEqual([['BERG SERHAT', 3.5], ['TRANSGLUTAMINAZA', 0.2]])
  })

  it('woda NIE idzie do pojemnika — dozuje ją dozownik przy maszynie', () => {
    expect(scaleIngredients(receptura, 200).some(i => i.unit === 'L')).toBe(false)
  })

  it('numeruje pozycje od zera, w kolejności receptury', () => {
    expect(scaleIngredients(receptura, 200).map(i => i.seq)).toEqual([0, 1])
  })

  it('zachowuje kolejność z receptury (seq steruje wsypywaniem)', () => {
    const odwrotna = [receptura[1], receptura[0]]
    expect(scaleIngredients(odwrotna, 100).map(i => i.name)).toEqual(['TRANSGLUTAMINAZA', 'BERG SERHAT'])
  })
})

describe('waterOf', () => {
  it('wyciąga litry wody na wskazany wsad', () => {
    const receptura = [
      { ingredientName: 'BERG SERHAT', qtyPer100kg: 1.75, unit: 'kg' },
      { ingredientName: 'Woda', qtyPer100kg: 18, unit: 'L' },
    ]
    expect(waterOf(receptura, 600)).toBe(108)
  })

  it('receptura bez wody daje zero', () => {
    expect(waterOf([{ ingredientName: 'JOGURT NATURALNY', qtyPer100kg: 5, unit: 'kg' }], 600)).toBe(0)
  })
})


/**
 * Ile mięsa wyjdzie z masownicy — operator widzi to PRZED startem, a ta sama
 * liczba czeka na niego przy odbiorze (właściciel 18.09.2026: „chciałbym, aby
 * operator widział, ile wyjdzie mięsa według receptury z mieszania").
 */
describe('kgNaWyjsciu', () => {
  const receptura = [
    { ingredientName: 'Przyprawa', qtyPer100kg: 6, unit: 'kg' },
    { ingredientName: 'Woda', qtyPer100kg: 18, unit: 'L' },
  ]

  it('dolicza przyprawy I wodę — to wszystko wchodzi do masownicy', () => {
    expect(kgNaWyjsciu(600, receptura)).toBe(744)
  })

  it('bez receptury zwraca samo mięso, zamiast zmyślać przyrost', () => {
    expect(kgNaWyjsciu(600, [])).toBe(600)
  })

  it('zaokrągla do dziesiątej części kilograma', () => {
    expect(kgNaWyjsciu(507, receptura)).toBe(628.7)
  })

  it('gramy NIE podbijają wyjścia — backend też ich nie liczy', () => {
    // 200 g dodatku na 100 kg to 0,2 kg, nie 200 kg. Sumowanie wprost dałoby
    // z 600 kg mięsa ponad 1,9 tony „wyjścia".
    const zGramami = [...receptura, { ingredientName: 'Barwnik', qtyPer100kg: 200, unit: 'g' }]
    expect(kgNaWyjsciu(600, zGramami)).toBe(kgNaWyjsciu(600, receptura))
  })

  it('litry liczą się jak kilogramy — woda zostaje we wsadzie', () => {
    expect(kgNaWyjsciu(100, [{ ingredientName: 'Woda', qtyPer100kg: 18, unit: 'L' }])).toBe(118)
  })
})
