import { describe, it, expect } from 'vitest'
import type { PozycjaSurowca } from '@/lib/api'
import { csv, dniDo, filtruj, grupy, korektaKg, listaTowarow, najkrotszyTermin, rozchod, terminOpis, zSaldem, type Ruch } from './model'

const p = (o: Partial<PozycjaSurowca>): PozycjaSurowca => ({ id: 'x', ids: ['x'], typ: 'meat', towar: 'Mięso z/s', partia: '1', dostawca: 'DOSTAWCA A', przyjeto: '2026-12-15',
  termin: '2026-12-25', poTerminie: false, mrozone: false, przychodKg: 100, stanKg: 40, zarezerwowanoKg: 0, pojemniki: null, cena: 7.5, cenaZRozbioru: true, ...o })
const LISTA = [
  p({ id: 'a', towar: 'Ćwiartka z kurczaka', partia: '901', typ: 'raw', termin: '2026-12-28', stanKg: 300 }),
  p({ id: 'b', partia: '885', termin: '2026-12-22', stanKg: 3200, przychodKg: 3200 }),
  p({ id: 'c', partia: '886', termin: '2026-12-23', dostawca: 'ŻÓŁTY DWÓR' }),
  p({ id: 'd', partia: '600', termin: '2026-10-01', poTerminie: true, stanKg: 5000 }),
  p({ id: 'e', towar: 'Kości', typ: 'byproduct', partia: '885', termin: null, stanKg: 18.5 }),
]
const D = '2026-12-22'

describe('terminy', () => {
  it('dni i opis; dziś i jutro to wyjątek', () => {
    expect(dniDo('2026-12-28', D)).toBe(6)
    expect(terminOpis('2026-12-22', D)).toEqual({ tekst: 'dziś', uwaga: true })
    expect(terminOpis('2026-12-23', D)).toEqual({ tekst: 'jutro', uwaga: true })
    expect(terminOpis('2026-12-24', D)).toEqual({ tekst: '2 dni', uwaga: false })
    expect(terminOpis('2026-12-20', D)).toEqual({ tekst: '2 dni po', uwaga: true })
    expect(terminOpis('2026-12-21', D)).toEqual({ tekst: '1 dzień po', uwaga: true })
    expect(terminOpis(null, D)).toEqual({ tekst: '', uwaga: false })
  })
})

describe('lista', () => {
  it('na stanie bez przeterminowanych, po terminie osobno', () => {
    expect(filtruj(LISTA, { widok: 'stan', towar: null, szukaj: '' }).map(x => x.id)).toEqual(['a', 'b', 'c', 'e'])
    expect(filtruj(LISTA, { widok: 'po', towar: null, szukaj: '' }).map(x => x.id)).toEqual(['d'])
  })
  it('szuka po partii i dostawcy, bez polskich znaków', () => {
    expect(filtruj(LISTA, { widok: 'stan', towar: null, szukaj: 'zolty' }).map(x => x.id)).toEqual(['c'])
    expect(filtruj(LISTA, { widok: 'stan', towar: null, szukaj: '885' }).map(x => x.id)).toEqual(['b', 'e'])
    expect(filtruj(LISTA, { widok: 'stan', towar: 'Kości', szukaj: '885' }).map(x => x.id)).toEqual(['e'])
  })
  it('towary i grupy w kolejności z serwera, z sumą kg', () => {
    expect(listaTowarow(LISTA.slice(0, 3))).toEqual([{ towar: 'Ćwiartka z kurczaka', kg: 300, partii: 1 }, { towar: 'Mięso z/s', kg: 3240, partii: 2 }])
    expect(grupy(LISTA.slice(0, 3)).map(g => [g.towar, g.kg, g.poz.length])).toEqual([['Ćwiartka z kurczaka', 300, 1], ['Mięso z/s', 3240, 2]])
  })
  it('najkrótszy termin towaru', () => { expect(najkrotszyTermin(LISTA.slice(1, 3))).toBe('2026-12-22'); expect(najkrotszyTermin([LISTA[4]])).toBeNull() })
  it('rozchód = przychód − stan; nieznany przychód albo stan większy od przychodu → pusto', () => {
    expect(rozchod(LISTA[2])).toBe(60)
    expect(rozchod(LISTA[1])).toBeNull()
    expect(rozchod(p({ przychodKg: null }))).toBeNull()
    expect(rozchod(p({ przychodKg: 10, stanKg: 12 }))).toBeNull()
  })
})

const r = (o: Partial<Ruch>): Ruch => ({ id: 'm', date: '2026-12-22T10:00:00', movement_type: 'OUT', qty: 1, source_type: 'x', label: 'Rozbiór', ...o })
describe('ruchy', () => {
  it('saldo cofa się od stanu bieżącego, najnowsze na górze', () => {
    const w = zSaldem([r({ id: '1', movement_type: 'IN', qty: 1000 }), r({ id: '2', qty: 300 }), r({ id: '3', movement_type: 'ADJUST', qty: -50 })], 650)
    expect(w.map(x => [x.id, x.przychod, x.rozchod, x.po])).toEqual([['3', null, 50, 650], ['2', null, 300, 700], ['1', 1000, null, 1000]])
  })
})

describe('korekta', () => {
  it('różnica między policzonym a zapisanym', () => {
    expect(korektaKg('250', 300)).toBe(-50)
    expect(korektaKg('300,5', 300)).toBe(.5)
    expect(korektaKg('', 300)).toBeNull()
    expect(korektaKg('-5', 300)).toBeNull()
    expect(korektaKg('abc', 300)).toBeNull()
  })
})

describe('Excel', () => {
  it('średniki, przecinek dziesiętny, cudzysłowy podwojone, formuły rozbrojone', () => {
    const t = csv([p({ dostawca: '=1+"A"' })], D).split('\r\n')
    expect(t[0]).toBe('"Towar";"Partia";"Dostawca";"Przyjęto";"Termin";"Zostało dni";"Przychód kg";"Rozchód kg";"Stan kg";"Zarezerwowano kg";"Pojemniki";"Cena zł/kg"')
    expect(t[1]).toBe(`"Mięso z/s";"1";"'=1+""A""";"15.12.2026";"25.12.2026";"3";"100";"60";"40";"0";"";"7,5"`)
  })
})
