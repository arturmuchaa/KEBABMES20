// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import React from 'react'
import { mapClientOrder } from '@/lib/api'
const n = vi.hoisted(() => ({ dostepny: vi.fn(), stronaPdf: vi.fn() }))
vi.mock('@/lib/druk/natywny', () => ({ natywny: n }))
const zapis = vi.hoisted(() => ({ zapiszPdf: vi.fn() }))
vi.mock('@/lib/druk/zapis', () => zapis)
const druk = vi.hoisted(() => ({ drukuj: vi.fn(() => Promise.resolve(true)) }))
vi.mock('@/lib/print', () => druk)
import { DokumentZamowienia, zapiszJakoPdf } from './ZamowienieDruk'

afterEach(cleanup)
const o = mapClientOrder({ id: 'o1', order_no: 'ISSA/Z/3/10/26', client_id: 'c1', client_name: 'ISSA', order_date: '2026-10-26', delivery_date: '2026-11-02', status: 'confirmed', notes: 'Awizacja dzień wcześniej',
  lines: [
    { id: 'a', qty: 100, kg_per_unit: 7, recipe_name: 'BEYAZ HALAL', product_type_name: 'KEBAB UDO 100%', packaging_name: 'KARTON 45CM', notes: 'etykiety FR' },
    { id: 'b', qty: 3, kg_per_unit: 0.1, recipe_name: 'BEYAZ HALAL', product_type_name: 'KEBAB UDO 100%' },
  ] })

describe('zamówienie dla klienta', () => {
  const klient = { id: 'c1', name: 'Sas Issa Distrib', address: '1 RUE X', postalCode: '75001', city: 'PARIS', nip: 'FR123' }
  const tekst = (e: Element | null) => (e?.textContent ?? '').replace(/\u00a0/g, ' ')
  const wiersze = () => [...document.querySelectorAll('.zk-tbl tbody tr')].map(r => [...r.children].map(tekst).filter(Boolean).join('|'))
  const pal = (no: number, ...items: [string, number][]) => ({ id: 'p' + no, palletNo: no, notes: '', items: items.map(([orderLineId, qty]) => ({ orderLineId, qty })) })

  it('numer, daty, odbiorca z kartoteki, uwagi i suma; drugi język wg klienta', () => {
    render(<DokumentZamowienia o={o} firma={{ name: 'FHUP TEST', nip: '1234567890', city: 'Opole' }} klient={klient} wystawil="Anna" uwagiPoz />)
    for (const t of ['ISSA/Z/3/10/26', '26.10.2026', '02.11.2026', 'Sas Issa Distrib', 'etykiety FR', 'Awizacja dzień wcześniej', 'Commande', 'Anna']) expect(screen.getByText(t), t).toBeTruthy()
    expect(tekst(document.querySelector('.zk-razem'))).toContain('103 szt.')
    expect(tekst(document.querySelector('.zk-razem'))).toContain('700,3 kg')
  })
  it('wiersz: ilość × waga, potem tuleja i waga pozycji; bez rozpisu nie ma kolumny palet', () => {
    render(<DokumentZamowienia o={o} firma={{ name: 'F' }} uwagiPoz={false} />)
    expect(wiersze()).toEqual(['BEYAZ HALALKEBAB UDO 100%', '100×7 kg|KARTON 45CM|700 kg', '3×0,1 kg|—|0,3 kg'])
    expect(screen.queryByText('Palety')).toBeNull()
    expect(document.querySelector('[data-drugi-jezyk]')).toBeNull()
  })
  it('palety z rozpisu stoją zaraz po ilości i wadze; wspólna paleta ma gwiazdkę i objaśnienie', () => {
    render(<DokumentZamowienia o={o} firma={{ name: 'F' }} uwagiPoz={false} palety={[pal(1, ['a', 60]), pal(2, ['a', 40], ['b', 3])]} />)
    expect(wiersze().slice(1)).toEqual(['100×7 kg|2*|KARTON 45CM|700 kg', '3×0,1 kg|1*|—|0,3 kg'])
    expect(tekst(document.querySelector('.zk-razem'))).toBe('Razem103 szt.2700,3 kg')
    expect(screen.getByText(/na palecie razem z inną pozycją/)).toBeTruthy()
  })
  it('kilka receptur: suma pod każdą, przy jednym wierszu bez powtarzania', () => {
    const z = mapClientOrder({ id: 'o2', order_no: 'N', client_id: 'c', client_name: 'X', status: 'confirmed', order_date: '2027-01-02', lines: [
      { id: 'a', qty: 2, kg_per_unit: 40, recipe_name: 'BEYAZ' }, { id: 'b', qty: 3, kg_per_unit: 20, recipe_name: 'BEYAZ' }, { id: 'c', qty: 1, kg_per_unit: 20, recipe_name: 'KIRMIZI' }] })
    render(<DokumentZamowienia o={z} firma={{ name: 'F' }} uwagiPoz />)
    expect([...document.querySelectorAll('.zk-suma')].map(tekst)).toEqual(['5 szt.140 kg'])
  })
  it('miejsce na ceny: udo, filet, reszta; przy każdym rodzaju i towarze kratka na cenę i sumę', () => {
    const l = (id: string, pt: string, r: string, qty: number, kg: number) => ({ id, qty, kg_per_unit: kg, recipe_name: r, product_type_name: pt })
    const z = { ...mapClientOrder({ id: 'o3', order_no: 'N', client_id: 'c', client_name: 'X', status: 'confirmed', order_date: '2027-01-02', lines: [
      l('a', 'KEBAB YAPRAK', 'YAPRAK', 23, 15), l('b', 'KEBAB UDO 100%', 'BEYAZ', 30, 30), l('c', 'KEBAB MIX 95/5', 'KIRMIZI', 20, 40), l('d', 'KEBAB UDO 100%', 'KIRMIZI', 30, 30), l('e', 'KEBAB UDO 100%', 'KIRMIZI', 10, 20)] }),
      towary: [{ id: 't', towarId: 'j', nazwa: 'JOGURT', jednostka: 'szt', ilosc: 12 }] } as any
    const { rerender } = render(<DokumentZamowienia o={z} firma={{ name: 'F' }} klient={klient} uwagiPoz ceny />)
    expect([...document.querySelectorAll('.zk-g b')].map(tekst)).toEqual(['KIRMIZI', 'BEYAZ', 'KIRMIZI FILET', 'KEBAB YAPRAK'])
    expect([...document.querySelectorAll('.zk-cena')].map(tekst)).toEqual(['1 100 kg×€=€', '900 kg×€=€', '800 kg×€=€', '345 kg×€=€', '12 szt.×€=€'])
    expect(tekst(document.querySelector('.zk-cena-razem'))).toContain('Suma zamówienia')
    rerender(<DokumentZamowienia o={z} firma={{ name: 'F' }} uwagiPoz ceny />)
    expect(tekst(document.querySelector('.zk-cena'))).toBe('1 100 kg×zł=zł')
    rerender(<DokumentZamowienia o={z} firma={{ name: 'F' }} klient={klient} uwagiPoz />)
    expect(document.querySelector('.zk-cena')).toBeNull()
    expect(tekst(document.querySelector('.zk-g b'))).toBe('KEBAB YAPRAK')
  })
  it('inne miejsce dostawy i towary bez wagi', () => {
    const z = { ...o, deliveryDate: '', towary: [{ id: 't', towarId: 'j', nazwa: 'JOGURT', jednostka: 'szt', ilosc: 12 }] } as any
    render(<DokumentZamowienia o={z} firma={{ name: 'F' }} uwagiPoz klient={{ ...klient, nip: '', destName: 'ISSA LYON', destAddress: '2 RUE Y', destCity: 'LYON' }} />)
    expect(tekst(document.querySelector('.zk-miejsce'))).toContain('ISSA LYON, 2 RUE Y, LYON')
    expect(screen.getByText('do uzgodnienia')).toBeTruthy()
    expect(tekst(document.querySelector('.zk-towary'))).toContain('JOGURT12 szt.')
  })
  it('lista palet tylko na życzenie, liczba palet niezależnie od niej', () => {
    const palety = [pal(1, ['a', 100]), pal(2, ['b', 3])]
    const { rerender } = render(<DokumentZamowienia o={o} firma={{ name: 'F' }} uwagiPoz palety={palety} />)
    expect(screen.queryByRole('region', { name: 'Rozpis palet' })).toBeNull()
    rerender(<DokumentZamowienia o={o} firma={{ name: 'F' }} uwagiPoz palety={palety} listaPalet />)
    expect(screen.getByRole('region', { name: 'Rozpis palet' })).toBeTruthy()
  })
})

describe('Zapisz PDF zamówienia', () => {
  it('aplikacja: PDF strony od razu do Pobranych jako ZAMOWIENIE_<klient>_<nr>.pdf, bez okna druku', async () => {
    n.dostepny.mockResolvedValue(true); n.stronaPdf.mockResolvedValue('JVBERg==')
    zapis.zapiszPdf.mockResolvedValue({ nazwa: 'x', sciezka: 'C:\\Downloads\\ZAMOWIENIE_SAS ISSA_ISSA-Z-3-10-26.pdf' })
    const toast = vi.fn()
    await zapiszJakoPdf(o, 'Sas Issa', { toast })
    expect(zapis.zapiszPdf.mock.calls[0][0]).toBe('ZAMOWIENIE_SAS ISSA_ISSA-Z-3-10-26.pdf')
    expect(Array.from(zapis.zapiszPdf.mock.calls[0][1] as Uint8Array)).toEqual([37, 80, 68, 70])
    expect(druk.drukuj).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ok', title: 'Zapisano PDF zamówienia' }))
  })
  it('przeglądarka: okno druku jak dawniej', async () => {
    n.dostepny.mockResolvedValue(false)
    await zapiszJakoPdf(o, 'X', { toast: vi.fn() })
    expect(druk.drukuj).toHaveBeenCalled()
  })
})
