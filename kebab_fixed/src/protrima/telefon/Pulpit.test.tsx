// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import React from 'react'
import { mapClientOrder } from '@/lib/api'
import { mapujZamowienie } from '../data/mapuj'

const st = vi.hoisted(() => ({ orders: [] as unknown[] }))
vi.mock('../data/store', () => ({ useOrders: () => ({ orders: st.orders, stock: [], loading: false, error: null, stamp: new Date() }) }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => {} }))
const D = (stan: string, x: object = {}) => ({ stan, od: '2026-12-28T06:00:00', ostatnio: '2026-12-28T09:00:00', ...x })
const PART = (id: string, typ: string, termin: string, x: object = {}) => ({ id, ids: [id], typ, towar: 'Mięso', partia: id, dostawca: 'TEST', przyjeto: null, termin, poTerminie: false, mrozone: false, przychodKg: null, stanKg: 100, zarezerwowanoKg: 0, pojemniki: null, cena: null, cenaZRozbioru: false, ...x })
const SUR = { dzis: '2026-12-28', zuzyteDni: 0, pozycje: [PART('1', 'meat', '2026-12-29'), PART('2', 'raw', '2027-01-03'), PART('3', 'meat', '2026-12-27', { poTerminie: true }), PART('4', 'meat', '2026-12-20', { mrozone: true }), PART('5', 'byproduct', '2026-12-28')] }
const ZAP = (id: string, naDni: number | null, poziom: string) => ({ id, kod: id, nazwa: id, jednostka: 'szt', stan: 10, zuzycie28: 100, naDni, poziom, ostatnia: null, grupa: 'tuleje' })
const OPAK = { opakowania: [ZAP('T80', 2, 'malo'), ZAP('T60', 8, 'malo'), ZAP('T65', 9, 'malo'), ZAP('T45', 90, '')], przyprawy: [], dostawcy: [] }
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object),
  biuroApi: { statusyDnia: () => Promise.resolve({ przyjecia: D('koniec', { dostaw: 2 }), rozbior: D('trwa', { cwiartkaKg: 1500, miesoKg: 1000 }), masowanie: D('trwa'), realizacja: D('czeka', { zrodlo: 'sztuki' }), wysylki: D('czeka', { zaladowaneKg: 0, autaDoZaladunku: 1 }) }), zaladunekNaZywo: () => Promise.resolve([]) },
  planowanieApi: { wskazniki: () => Promise.resolve({ dzis: { masowanie: { planKg: 4000, wykonaneKg: 1000, tempo: 'zagrożone' }, produkcja: { planKg: 0, wykonaneKg: 0, tempo: null } }, zagrozenia: [], dni: [] }) },
  deboningApi: { historia: () => Promise.reject(new Error('x')) }, wzApi: { stanSurowca: () => Promise.resolve(SUR) }, opakowaniaApi: { stan: () => Promise.resolve(OPAK) },
  zaladunkiApi: { doWydruku: () => Promise.resolve([]) }, receptionChecksApi: { pending: () => Promise.resolve([{ id: 'r' }]) } }))
import { Dzis } from './Dzis'
import { sprawy } from './sprawy'

const zam = (id: string, dzien: number, status = 'confirmed') => { const d = new Date(); d.setDate(d.getDate() + dzien); const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return mapujZamowienie(mapClientOrder({ id, order_no: `T/${id}`, client_name: `KLIENT ${id}`, status, delivery_date: iso, lines: [{ id: id + 'a', qty: 10, kg_per_unit: 10, recipe_id: 'k', recipe_name: 'KIRMIZI', product_type_name: 'KEBAB', packaging_name: 'KARTON' }] }), { clients: [], pallets: {}, wz: [], planByLine: {} }) }
const tekst = (e: Element) => (e.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ')
afterEach(cleanup)

describe('Pulpit na telefonie', () => {
  it('sprawy: pilne pierwsze, mrożone i uboczne bez alarmu, odległe zamówienia bez alarmu', () => {
    const w = sprawy({ orders: [zam('1', 1), zam('2', 0), zam('3', 6), zam('4', 0, 'draft')] as never, surowiec: SUR as never, opakowania: OPAK as never, haccp: 1 })
    expect(w.map(s => [s.id, s.pilne])).toEqual([['2', true], ['po-terminie', true], ['zapas', true], ['1', false], ['krotki', false], ['haccp', false]])
    expect(w.find(s => s.id === 'zapas')!.opis).toBe('T80 na 2 dni, T60 na 8 dni i jeszcze 1'); expect(tekst({ textContent: w.find(s => s.id === '1')!.opis } as Element)).toBe('wyjazd jutro, brakuje 100 kg')
    expect(w.find(s => s.id === 'krotki')!.opis).toContain('1 partia')
    const z = sprawy({ orders: ['5', '6', '7', '8'].map(i => zam(i, -2)) as never }); expect(z).toHaveLength(1)
    expect(tekst({ textContent: `${z[0].tytul}|${z[0].opis}` } as Element)).toBe('4 zamówienia po terminie, brakuje 400 kg|KLIENT 5, KLIENT 6, KLIENT 7 i jeszcze 1')
  })
  it('zakład teraz: wykonanie planu i ostrzeżenie o tempie; bez rozrachunków', async () => {
    st.orders = [zam('2', 0)]; const { container } = render(<Dzis />)
    await screen.findByText('przy tym tempie plan się nie domknie')
    const z = screen.getByRole('region', { name: 'Zakład teraz' }); expect(tekst(z)).toContain('1 000 kgz 4 000 kg'); expect(within(z).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25')
    expect(within(z).getByRole('link', { name: /Załadunek/ }).getAttribute('href')).toBe('#/wyjazdy')
    expect(tekst(screen.getByRole('region', { name: 'Zamówienia' }))).toContain('Dziś1100 kg100 kg')
    expect(tekst(container)).not.toMatch(/Rozrachunki|po terminie \d.*(zł|€)|winni/)
  })
})
