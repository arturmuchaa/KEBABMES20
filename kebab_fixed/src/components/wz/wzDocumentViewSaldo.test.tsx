// @vitest-environment jsdom
/**
 * Tabelka salda (spec 10.1) drukuje się na WZ wychodzącej do klienta,
 * nigdy na WM (wewnętrzny dokument podziału wysyłki) ani na szkicu.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'

vi.mock('@/features/rozliczenia/OdcinekWz', () => ({
  useSaldoWz: (id: string | null) => (id === 'czeka' ? undefined : id && id !== 'bez' ? { id, klient: { nazwa: 'ODBIORCA', nip: '', adres: '' }, wz: { pozycje: [{ termin: '2026-11-16', ten_dokument: true }] } } : null),
  RamkaTejWz: ({ n, waluta }: { n: number; waluta: string }) => <div data-testid="ramka-tej-wz">{n} {waluta}</div>,
  OdcinekWz: ({ z }: { z: { id: string } }) => <div data-testid="blok-salda-wz">{z.id}</div>,
}))

import { WzDocumentView, WzDocData } from './WzDocumentView'

afterEach(cleanup)

const DOC: WzDocData = {
  id: 'w1', number: 'WZ/1/11/26', issued_date: '2026-11-09', release_date: '2026-11-09',
  buyer_name: 'ODBIORCA', valued: false,
  lines: [{ name: 'Kebab', qty: 1, unit: 'szt', price: null, value: null, total_kg: 10 }],
}

describe('WzDocumentView — tabelka salda', () => {
  it('zwykła WZ dostaje tabelkę dla swojego id', () => {
    render(<WzDocumentView doc={{ ...DOC, doc_series: 'WZ' }} />)
    expect(screen.getByTestId('blok-salda-wz').textContent).toBe('w1')
  })

  it('WZ sprzed serii (bez doc_series) też', () => {
    render(<WzDocumentView doc={DOC} />)
    expect(screen.getByTestId('blok-salda-wz')).toBeTruthy()
  })

  it('termin zapłaty tej WZ stoi w nagłówku', () => {
    render(<WzDocumentView doc={DOC} />)
    expect(screen.getByTestId('druk-dane').textContent).toContain('Termin zapłaty16.11.2026')
  })

  it('wersja dla weterynarii: bez cen, zapłaty i salda', () => {
    const { container } = render(<WzDocumentView bezCen doc={{ ...DOC, valued: true, total_value: 777, lines: [{ ...DOC.lines[0], price: 77.7, value: 777, stock_type: 'fg', batch_no: '031226 951' }] }} />)
    expect(screen.queryByTestId('blok-salda-wz')).toBeNull()
    expect(container.textContent).toContain('Kebab')
    expect(container.textContent).toContain('031226 951')
    expect(container.textContent).not.toMatch(/77|zapłat|gotówk/i)
  })

  it('wersja dla weterynarii: pozycja zbiorcza pokazuje partie wszystkich wag', () => {
    const l = { ...DOC.lines[0], stock_type: 'fg', nazwa_zbiorcza: 'Kebab mrożony kurczak' }
    const { container } = render(<WzDocumentView bezCen doc={{ ...DOC, wydruk: { tryb: 'zbiorczo', nazwy: [] }, lines: [
      { ...l, name: 'KEBAB A 15kg', kg_per_unit: 15, batch_no: '031226 951' }, { ...l, name: 'KEBAB A 30kg', kg_per_unit: 30, batch_no: '041226 952' }] }} />)
    expect(container.textContent).toContain('031226 951')
    expect(container.textContent).toContain('041226 952')
  })

  it('klient bez salda otwarcia: kwota tej WZ i tak w ramce; bez cen, na WM, szkicu i przed odpowiedzią — nie', () => {
    const d = { ...DOC, id: 'bez', valued: true, currency: 'EUR', total_value: 9671.25 }
    render(<WzDocumentView doc={d} />)
    expect(screen.getByTestId('ramka-tej-wz').textContent).toBe('9671.25 EUR'); cleanup()
    render(<><WzDocumentView doc={{ ...d, valued: false }} /><WzDocumentView doc={{ ...d, doc_series: 'WM' }} /><WzDocumentView doc={d} draft /><WzDocumentView doc={d} bezCen /><WzDocumentView doc={{ ...d, id: 'czeka' }} /><WzDocumentView doc={{ ...d, z_wyplaty: true }} /><WzDocumentView doc={{ ...d, id: 'w1' }} /></>)
    expect(screen.queryByTestId('ramka-tej-wz')).toBeNull()
  })

  it('szkic nie dostaje odcinka', () => {
    render(<WzDocumentView doc={DOC} draft />)
    expect(screen.queryByTestId('blok-salda-wz')).toBeNull()
  })

  it('WM nie dostaje tabelki', () => {
    render(<WzDocumentView doc={{ ...DOC, doc_series: 'WM', number: 'WM/1/11/26' }} />)
    expect(screen.queryByTestId('blok-salda-wz')).toBeNull()
  })
})
