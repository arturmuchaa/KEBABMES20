import { describe, expect, it } from 'vitest'
import { etykietaDostawy, fmtKg, statusKarty, brakujaceWiersze, sumaRozpisu } from './model'
import type { KartaPk, WierszKarty } from '@/lib/api'

const wiersz = (o: Partial<WierszKarty> = {}): WierszKarty => ({
  itemId: null, kind: 'przyprawa', itemRef: 'pieprz', name: 'Pieprz', unit: 'kg', qty: 3, source: 'receptura',
  bezDostawy: false, rozpis: [{ lotKind: 'ingredient_stock', lotRef: 'st1', dfNo: 'DF/3/11', qty: 3, chosenBy: 'fifo' }],
  tryb: 'fifo', brak: 0, ...o,
})

const karta = (o: Partial<KartaPk> = {}): KartaPk => ({
  cardId: 'c1', cardNo: 'PK/41/11/26', date: '2026-11-27', recipe: { id: 'r1', name: 'KIRMIZI' },
  status: 'szkic', revision: 0, confirmedAt: null, confirmedBy: null, confirmNote: null,
  kgWyrobu: 900, kgMiesa: 709, udzialMiesa: 0.788, wyroby: [], mieso: [],
  skladniki: [wiersz()], opakowania: [], ostrzezenia: [], blokuja: [], zmianyOdZatwierdzenia: false,
  pola: { freezeTempC: null, freezeHours: null, organoleptic: null, organolepticNote: null, lossKg: null, notes: '', doneBy: null },
  ...o,
})

describe('statusKarty', () => {
  it('zatwierdzona', () => expect(statusKarty(karta({ status: 'zatwierdzona' }))).toBe('zatwierdzona'))
  it('nieznany wsad = błąd', () => expect(statusKarty(karta({ ostrzezenia: ['partia 999 nie istnieje w przyjęciach'] }))).toBe('blad'))
  it('wiersz bez rozpisu = brak dostawy', () =>
    expect(statusKarty(karta({ skladniki: [wiersz({ rozpis: [] })] }))).toBe('brak-dostawy'))
  it('woda bez rozpisu nie liczy się jako brak', () =>
    expect(statusKarty(karta({ skladniki: [wiersz({ rozpis: [], bezDostawy: true })] }))).toBe('do-zatwierdzenia'))
  it('komplet = do zatwierdzenia', () => expect(statusKarty(karta())).toBe('do-zatwierdzenia'))
})

describe('brakujaceWiersze i suma', () => {
  it('zwraca wiersze bez numeru dostawy', () => {
    const k = karta({ skladniki: [wiersz(), wiersz({ name: 'Sól', rozpis: [{ lotKind: 'reczna', lotRef: null, dfNo: ' ', qty: 1, chosenBy: 'am' }] })] })
    expect(brakujaceWiersze(k).map(w => w.name)).toEqual(['Sól'])
  })
  it('sumaRozpisu', () => expect(sumaRozpisu(wiersz({ rozpis: [
    { lotKind: 'ingredient_stock', lotRef: 'a', dfNo: 'DF/1/11', qty: 2, chosenBy: 'fifo' },
    { lotKind: 'ingredient_stock', lotRef: 'b', dfNo: 'DF/7/11', qty: 1.2, chosenBy: 'fifo' }] }))).toBe(3.2))
})

describe('etykietaDostawy', () => {
  it('pełna', () => expect(etykietaDostawy({
    lotKind: 'ingredient_stock', lotRef: 'st1', dfNo: 'DF/3/11', supplierName: 'Hurtownia Testowa',
    supplierBatchNo: '4471', expiryDate: '2027-05-31', zostalo: 12.4, receivedDate: '2026-11-01',
  }, 'kg')).toBe('DF/3/11 · Hurtownia Testowa · partia 4471 · ważna do 05.2027 · zostało 12,4 kg'))
  it('bez pustych pól', () => expect(etykietaDostawy({
    lotKind: 'ingredient_stock', lotRef: 'st1', dfNo: 'DF/3/11', supplierName: null,
    supplierBatchNo: null, expiryDate: null, zostalo: 5, receivedDate: null,
  }, 'szt')).toBe('DF/3/11 · zostało 5 szt'))
})

describe('fmtKg', () => {
  it('formatuje po polsku', () => {
    expect(fmtKg(1871)).toBe('1 871,0')
    expect(fmtKg(3.104, 2)).toBe('3,10')
  })
})
