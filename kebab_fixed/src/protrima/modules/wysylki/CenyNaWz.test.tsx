// @vitest-environment jsdom
import React, { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { CenyNaWz } from './CenyNaWz'
import { PUSTA_DECYZJA, bezCenyNaWz, opisCenNaWz, calosc, nazwaPliku, papieryPozycji, pozycjeNaWz, zamowieniaDoWystawienia, wpiszKg, type Decyzja, type Kurs, type PozycjaKursu } from './kurs'

afterEach(cleanup)
const P: PozycjaKursu = { order_id: 'o1', order_no: 'T/1', client_name: 'BAR', wz_status: 'do_wystawienia', kg_zaladowane: 1000, zaladowano: [], wz: [], hdi: [], cmr: [],
  linie: [{ id: 'l1', nazwa: 'UDO BEYAZ', rodzaj: 't1|r1', kg_per_unit: 20, qty: 40, qty_invoice: null }, { id: 'l2', nazwa: 'TAVUK', rodzaj: 't2|r2', kg_per_unit: 10, qty: 20, qty_invoice: null }],
  cennik: { waluta: 'EUR', ceny: { EUR: { 't1|r1': 3.2 }, PLN: {} } } }
const kurs = (p: PozycjaKursu): Kurs => ({ id: 'k', plate: '', finished_at: null, printed_at: null, pozycje: [p] })
const naWz = calosc(P, PUSTA_DECYZJA, 'wz')
const zlecenie = (d: Decyzja, p = P) => { const w = zamowieniaDoWystawienia(kurs(p), { o1: d }); return 'orders' in w ? w.orders[0] : w }
function Okno({ start = naWz }: { start?: Decyzja }) { const [d, setD] = useState(start); return <><CenyNaWz p={P} d={d} zmien={setD} /><output>{JSON.stringify(zlecenie(d))}</output></> }

describe('ceny na WZ przy wystawianiu', () => {
  it('podpowiada zapamiętaną cenę, wpisana idzie z papierami', () => {
    render(<Okno />)
    expect((screen.getByLabelText('Cena na WZ: UDO BEYAZ, BAR') as HTMLInputElement).value).toBe('3,20')
    expect(screen.getByText('brak ceny')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Cena na WZ: TAVUK, BAR'), { target: { value: '3,35' } })
    expect(JSON.parse(document.querySelector('output')!.textContent!)).toMatchObject({ ceny_wz: { waluta: 'EUR', ceny: { 't1|r1': 3.2, 't2|r2': 3.35 } } })
    fireEvent.click(screen.getByRole('button', { name: 'PLN' }))
    expect(JSON.parse(document.querySelector('output')!.textContent!)).toMatchObject({ ceny_wz: { waluta: 'PLN', ceny: {} } })
  })
  it('całość na fakturę: bez pól i bez cen w zleceniu; podział: tylko kilogramy na WZ', () => {
    render(<Okno start={PUSTA_DECYZJA} />)
    expect(screen.queryByText('Ceny na WZ')).toBeNull()
    expect(zlecenie(PUSTA_DECYZJA)).not.toHaveProperty('ceny_wz')
    const d = { ...wpiszKg(P, PUSTA_DECYZJA, 'fv', '900'), szt: { l1: 35, l2: 20 } }
    expect(pozycjeNaWz(P, d)).toEqual([{ rodzaj: 't1|r1', nazwa: 'UDO BEYAZ', kg: 100 }])
  })
  it('brak ceny ostrzega, błędna zatrzymuje, starszy serwer bez cennika nie dostaje cen', () => {
    expect(bezCenyNaWz(P, naWz)).toEqual(['TAVUK'])
    expect(opisCenNaWz(P, naWz)).toBe('UDO BEYAZ 3,20 €/kg')
    expect(zlecenie({ ...naWz, cenyWz: { 't2|r2': '3,355' } })).toMatchObject({ blad: expect.stringMatching(/popraw cenę na WZ: TAVUK/) })
    expect(zlecenie(naWz, { ...P, cennik: undefined })).not.toHaveProperty('ceny_wz')
  })
})
describe('nazwa pliku PDF', () => {
  it('klient, dokument, numer', () => {
    expect(nazwaPliku('BAR', 'WZ', 'WZ/49/12/26')).toBe('BAR WZ 49-12-26.pdf')
    expect(nazwaPliku('A/B "X"', 'FAKTURA', 'FS 79/12/2026')).toBe('A B X FAKTURA FS 79-12-2026.pdf')
    const p = papieryPozycji({ ...P, wz: [{ id: 'w', number: 'WZ/1/12/26', doc_series: 'WZ', valued: false }], hdi: [{ id: 'h', number: '5/12/26', scope: 'fv' }] })
    expect(p.map(x => [x.plik, !!x.bezCen])).toEqual([['BAR WZ 1-12-26.pdf', true], ['BAR HDI do faktury 5-12-26.pdf', false]])
  })
})
