import { describe, expect, it } from 'vitest'
import type { OsobaPlacy, WpisGodzin } from '@/lib/api'
import { czytajDzien, domyslny, godzinDnia, ileOsob, koniec, piszDzien, policz, przeszkoda, przesun } from './model'

const g = (t: string) => { const d = czytajDzien(t); return 'blad' in d ? d.blad : d.zmiany.length ? godzinDnia(d) : d.status }
describe('wpis dnia', () => {
  it.each([['6-14', 8], ['6-14,5', 8.5], ['6:00–14:30', 8.5], ['7:30 - 15, 18-20', 9.5], ['7-15 18-20', 10], ['6-14,18-20', 10], ['6-14,5,18-20', 10.5], ['7-15+18-20', 10], ['22-6', 8],
    ['w', 'off'], ['U', 'vacation'], ['ch', 'sick'], ['L4', 'sick'], ['n', 'absent'], ['', '']])('%s', (t, w) => expect(g(t)).toBe(w))
  it('bez końca', () => { expect(czytajDzien('6-')).toEqual({ status: 'work', zmiany: [{ od: '6', do: '' }] }); expect(czytajDzien('6')).toEqual(czytajDzien('6-')) })
  it.each(['25-26', '6-14, 13-15', '6-, 18-20', '6-6', 'abc', '6-14-15', '22-6, 7-8'])('odrzuca: %s', t => expect('blad' in czytajDzien(t)).toBe(true))
  it('dniówka: tylko obecność', () => { expect(czytajDzien('o', true)).toEqual({ status: 'work', zmiany: [] }); expect('blad' in czytajDzien('6-14', true)).toBe(true) })
  it('zapisany dzień wraca do pola w tej samej postaci', () => {
    const w = (seq: number, a: string, b: string) => ({ workerId: 'a', workDate: '2026-12-14', seq, status: 'work', timeFrom: a, timeTo: b, hours: 1, settled: false }) as WpisGodzin
    expect(piszDzien([w(1, '7:30', '15:00'), w(2, '18:00', '20:00')])).toBe('7:30–15, 18–20')
    expect(g(piszDzien([w(1, '7:30', '15:00'), w(2, '18:00', '20:00')]))).toBe(9.5)
    expect(piszDzien([w(1, '6:00', '')])).toBe('6–')
  })
})
const d = (data: string, ile: number, x = {}) => ({ data, ile, status: 'work', zmiany: [], otwarty: false, rozliczony: false, zwazone: null, korekta: null, ...x })
const O: OsobaPlacy = { id: 'a', nazwa: 'JAN', rola: 'WORKER_GENERAL', aktywny: true, miesiecznie: false, podstawa: 'hours', stawka: 30, dodatekSob: 5, dodatekNd: 10,
  dni: [d('2026-12-14', 8.5), d('2026-12-15', 8, { rozliczony: true }), d('2026-12-16', 0, { otwarty: true }), d('2026-12-19', 6), d('2026-12-20', 4)], zalegle: [d('2026-12-02', 10)],
  rozliczenia: [], potracenia: [{ id: 'p', deductionDate: '2026-12-15', description: 'Zaliczka', amount: 100, kind: 'deduction', sourceType: 'manual' }, { id: 'k', deductionDate: '2026-12-15', description: 'Dodatek', amount: 20.5, kind: 'credit', sourceType: 'manual' }],
  zaleglePotracenia: [{ id: 'z', deductionDate: '2026-11-01', description: 'Mięso', amount: 75, kind: 'deduction', sourceType: 'wz' }], innyAkord: { dni: 0, kg: 0 } }
describe('liczenie wypłaty', () => {
  it('domyślnie tylko ten tydzień; otwartych, rozliczonych i zaległych nie bierze', () => {
    const w = policz(O, domyslny(O))
    expect([w.dni.length, w.ile, w.premia, w.brutto, w.netto]).toEqual([3, 18.5, 70, 625, 545.5])
  })
  it('zaległe wchodzą po zaznaczeniu', () => {
    const w = policz(O, { dni: [...domyslny(O).dni, '2026-12-02'], potracenia: ['p', 'k', 'z'] })
    expect([w.brutto, w.netto]).toEqual([925, 770.5])
  })
  it('przeszkody', () => { expect(przeszkoda(O, policz(O, { dni: [], potracenia: [] }))).toBe('nic do zapłaty'); expect(przeszkoda(O, policz({ ...O, stawka: 0, dodatekSob: 0, dodatekNd: 0 }, domyslny(O)))).toMatch(/większe/) })
  it('odmiana', () => expect([1, 3, 5, 12, 13, 22, 25].map(ileOsob)).toEqual(['1 osobę', '3 osoby', '5 osób', '12 osób', '13 osób', '22 osoby', '25 osób']))
})
it('miesiące różnej długości i przełom roku', () => {
  expect(['2026-12-01', '2027-02-01', '2028-02-01', '2026-11-01'].map(d => koniec(d, 'miesiac'))).toEqual(['2026-12-31', '2027-02-28', '2028-02-29', '2026-11-30'])
  expect([przesun('2026-12-01', 'miesiac', 1), przesun('2027-01-01', 'miesiac', -1), przesun('2026-12-28', 'tydzien', 1)]).toEqual(['2027-01-01', '2026-12-01', '2027-01-04'])
})
