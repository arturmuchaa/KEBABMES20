// @vitest-environment jsdom
/**
 * WZ wewnętrzny (seria WM, Task 3) jedzie razem z fakturowanym WZ na TĘ SAMĄ
 * przesyłkę — istnieje wyłącznie po to, żeby stan ruszył dokładnie raz
 * (Task 4: ruch księgujemy na WM, nie na WZ). Wygląda identycznie jak zwykły
 * WZ i pokazuje CAŁĄ przesyłkę, łącznie z częścią, która nie jest na
 * fakturze — gdyby trafił do klienta zamiast dokumentu WZ, ujawniłby ilości
 * i ceny spoza faktury. Dopisek ma to uniemożliwić na pierwszy rzut oka,
 * zanim ktoś podepnie kartkę do palety.
 *
 * ZMIANA 22.09.2026: dopisek pokazuje się TYLKO przy wysyłce z podziałem.
 * Właściciel: „WM nie pisz na czerwono, że nie dla klienta — czasem
 * chciałbym dać klientowi papier, bo fakturę wystawiamy dopiero za kilka
 * dni". Gdy CAŁOŚĆ idzie na fakturę, WM nie ukrywa niczego i ostrzeżenie
 * jest hałasem. Warunek (`ukrywa_czesc_poza_faktura`) liczy backend po
 * istnieniu WZ dla klienta — ten powstaje wyłącznie przy podziale.
 * Pierwotna troska zostaje nietknięta tam, gdzie jest realna.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { WzDocumentView, WzDocData } from './WzDocumentView'

afterEach(cleanup)

const DOC: WzDocData = {
  number: 'WZ/1/09/26',
  place: 'Wrocław',
  issued_date: '2026-09-10',
  release_date: '2026-09-10',
  seller: { name: 'FHUP Marek Księżyc', address: 'ul. Przykładowa 1', nip: '1234567890' },
  buyer_name: 'ODBIORCA SP. Z O.O.',
  buyer_address: 'ul. Testowa 2',
  buyer_nip: '9876543210',
  valued: false,
  lines: [
    { name: 'Kebab wołowy', qty: 10, unit: 'szt', price: null, value: null, total_kg: 250 },
  ],
}

describe('WzDocumentView — dopisek dokumentu wewnętrznego (seria WM)', () => {
  it('WM z wysylki Z PODZIALEM: „Wydanie magazynowe”, bez czerwonego paska (właściciel 14.11.2026)', () => {
    // „WM zawiera wszystko, co wyszło z magazynu; WZ to dokument dla klienta do zapłaty”
    // — WM drukuje się jak zwykłe wydanie zewnętrzne, bez dopisku „nie dla klienta”.
    render(<WzDocumentView doc={{ ...DOC, doc_series: 'WM', number: 'WM/1/09/26',
                                  ukrywa_czesc_poza_faktura: true }} />)
    expect(screen.queryByText(/DOKUMENT WEWNĘTRZNY|NIE WYDAWAĆ/i)).toBeNull()
    expect(screen.getByRole('heading', { name: 'Wydanie magazynowe' })).toBeTruthy()
    expect(screen.getByTestId('druk-numer').textContent).toBe('WM/1/09/26')
    // WM nie jest do zapłaty — bez sposobu zapłaty
    expect(document.body.textContent).not.toContain('Gotówka')
    expect(screen.queryByText(/WZ — Wydanie/)).toBeNull()
  })

  it('WM wg wzoru 1: zamówienie, auto, partie pod nazwą i trzy podpisy; WZ bez zmian (właściciel 25.12.2026)', () => {
    const fg = (name: string, w: number, qty: number, batch_no: string) => ({ name, qty, unit: 'szt', price: null, value: null, kg_per_unit: w, total_kg: w * qty, batch_no, stock_type: 'fg' as const })
    const lines = [fg('KEBAB TAVUK BEYAZ', 20, 18, '221226 901'), fg('KEBAB TAVUK BEYAZ', 20, 12, '231226 904'), fg('KEBAB TAVUK BEYAZ', 40, 10, '221226 901')]
    const { unmount } = render(<WzDocumentView doc={{ ...DOC, lines, doc_series: 'WM', number: 'WM/1/09/26', order_no: 'TEST/Z/1/09/26', vehicle_plate: 'TEST 123' }} />)
    expect(screen.getAllByTestId('wm-partia').map(x => x.textContent!.replace(/\u00a0/g, ' ')).sort()).toEqual(['Partia 221226 901', 'Partia 221226 901 (18 szt.), 231226 904 (12 szt.)'])
    expect(screen.getByTestId('druk-dane').textContent).toBe('Data wydania10.09.2026ZamówienieTEST/Z/1/09/26AutoTEST 123')
    expect(['wystawiajacy', 'kierowca', 'odbiorca'].map(x => screen.getByTestId(`pole-podpisu-${x}`).nextSibling!.textContent)).toEqual(['Wydał z magazynu', 'Kierowca', 'Odebrał: data, podpis'])
    unmount(); render(<WzDocumentView doc={{ ...DOC, lines, doc_series: 'WZ' }} />)
    expect(screen.queryByTestId('wm-partia')).toBeNull(); expect(screen.queryByTestId('pole-podpisu-kierowca')).toBeNull()
  })

  it('WM przy CALOSCI na fakture dopisku NIE ma — nie ukrywa niczego', () => {
    // Przypadek FUDI z 22.09: 150 zamowione, 150 na fakture, 0 poza.
    render(<WzDocumentView doc={{ ...DOC, doc_series: 'WM', number: 'WM/9/09/26',
                                  ukrywa_czesc_poza_faktura: false }} />)
    expect(screen.queryByText(/DOKUMENT WEWNĘTRZNY/i)).toBeNull()
  })

  it('brak flagi = brak dopisku — bezpieczny domysl dla starych dokumentow', () => {
    render(<WzDocumentView doc={{ ...DOC, doc_series: 'WM', number: 'WM/1/09/26' }} />)
    expect(screen.queryByText(/DOKUMENT WEWNĘTRZNY/i)).toBeNull()
  })

  it('zwykly WZ dopisku NIE ma', () => {
    render(<WzDocumentView doc={{ ...DOC, doc_series: 'WZ', number: 'WZ/1/09/26' }} />)
    expect(screen.queryByText(/DOKUMENT WEWNĘTRZNY/i)).toBeNull()
  })

  it('dokument bez doc_series (sprzed serii WM) nie ma dopisku', () => {
    render(<WzDocumentView doc={DOC} />)
    expect(screen.queryByText(/DOKUMENT WEWNĘTRZNY/i)).toBeNull()
  })
})

describe('WzDocumentView — logo zakładu', () => {
  it('logo ze wspólnej stałej (inny zakład podmienia jedno miejsce)', async () => {
    const { LOGO_ZAKLADU } = await import('@/components/print/LogoZakladu')
    const { container } = render(<WzDocumentView doc={DOC} />)
    const img = container.querySelector('img')!
    expect(img.getAttribute('src')).toBe(LOGO_ZAKLADU.src)
    expect(img.getAttribute('alt')).toBe(LOGO_ZAKLADU.alt)
  })
})

describe('WzDocumentView — wzór właściciela 24.12.2026', () => {
  it('duże miejsce na pieczątkę i podpis wystawiającego oraz odbiorcy', () => {
    render(<WzDocumentView doc={DOC} />)
    expect(screen.getByText(/^Wydał: pieczątka, podpis/)).toBeTruthy()
    expect(screen.getByText(/^Odebrał: data, pieczątka, podpis/)).toBeTruthy()
    expect(parseInt(screen.getByTestId('pole-podpisu-wystawiajacy').style.height)).toBeGreaterThanOrEqual(90)
  })
  it('odbiorca w ramce, sprzedawca w nagłówku, zapłata gotówką', () => {
    render(<WzDocumentView doc={DOC} />)
    const ramka = screen.getByTestId('druk-nabywca')
    expect(ramka.style.border).toContain('solid')
    expect(ramka.textContent).toBe('OdbiorcaODBIORCA SP. Z O.O.ul. Testowa 2NIP 9876543210')
    expect(screen.getByTestId('druk-firma').textContent).toContain('ul. Przykładowa 1')
    const dane = screen.getByTestId('druk-dane').textContent
    expect(dane).toContain('Sposób zapłatyGotówka')
    expect(dane).toContain('Data wystawieniaWrocław, 10.09.2026')
  })
  it('waga sztuki, ilość i razem kg w osobnych kolumnach; waga nie powtarza się w nazwie', () => {
    render(<WzDocumentView doc={{ ...DOC, lines: [
      { name: 'KEBAB UDO 20kg', qty: 40, unit: 'szt', price: null, value: null, kg_per_unit: 20, total_kg: 800 },
      { name: 'KEBAB UDO 30kg', qty: 100, unit: 'szt', price: null, value: null, kg_per_unit: 30, total_kg: 3000 },
    ] }} />)
    const w = Array.from(screen.getByTestId('wz-pozycje').querySelectorAll('tr')).map(tr => Array.from(tr.children).map(c => c.textContent!.replace(/\s/g, ' ')))
    expect(w).toEqual([
      ['Lp.', 'Towar', 'Waga sztuki', 'Ilość', 'Razem kg'],
      ['1', 'KEBAB UDO', '30 kg', '100 szt.', '3 000 kg'],
      ['2', 'KEBAB UDO', '20 kg', '40 szt.', '800 kg'],
      ['Razem', '', '140 szt.', '3 800 kg'],
    ])
  })
  it('WZ z podziału: kurczak zbiorczo pod nazwą z faktury; inna cena i inne mięso osobno', () => {
    const k = 'Kebab mrożony kurczak / Frozen kebab chicken', y = 'Kebab mrożony yaprak / Frozen kebab yaprak'
    const p = (name: string, invoice_name: string, qty: number, kg: number, price: number) => ({ name, invoice_name, qty, unit: 'szt', total_kg: kg, price, value: kg * price })
    const wiersze = (lines: WzDocData['lines']) => {
      cleanup()
      render(<WzDocumentView doc={{ ...DOC, valued: true, lines }} />)
      return Array.from(screen.getByTestId('wz-pozycje').querySelectorAll('tbody tr')).map(tr => Array.from(tr.children).slice(1, 4).map(c => c.textContent!.replace(/\s/g, ' ')))
    }
    expect(wiersze([p('KEBAB UDO BEYAZ', k, 60, 1455, 10), p('KEBAB UDO KIRMIZI', k, 129, 3155, 10), p('KEBAB YAPRAK', y, 2, 40, 12)])).toEqual([
      ['Kebab mrożony kurczakFrozen kebab chicken', '189 szt.', '4 610 kg'],
      ['Kebab mrożony yaprakFrozen kebab yaprak', '2 szt.', '40 kg'],
    ])
    expect(wiersze([p('KEBAB UDO BEYAZ', k, 60, 1455, 10), p('KEBAB UDO KIRMIZI', k, 129, 3155, 11)])).toHaveLength(2)
    expect(wiersze([p('KEBAB MIX', 'Kebab mrożony kurczak mix udo/filet / Chicken mix', 5, 100, 10)])[0][0]).toBe('Kebab mrożony kurczak mix udo/filetChicken mix')
  })
  it('jogurt przy kebabie: na końcu, cena za sztukę podpisana, sztuki bez wspólnej sumy', () => {
    const { container } = render(<WzDocumentView doc={{ valued: true, lines: [
      { name: 'Jogurt naturalny', qty: 20, unit: 'szt', price: 4.5, value: 90, stock_type: 'reczna' },
      { name: 'ZESTAW 20kg', qty: 10, unit: 'szt', kg_per_unit: 20, total_kg: 200, price: 3, value: 600 }] }} />)
    const w = [...container.querySelectorAll('[data-testid="wz-pozycje"] tbody tr')].map(t => t.textContent)
    expect(w[0]).toContain('ZESTAW'); expect(w[1]).toMatch(/4,50.zł\/szt\./)
    expect(container.querySelector('[data-testid="wz-pozycje"] tfoot')!.textContent).not.toContain('30')
  })
  it('różne jednostki — ilości się nie sumują', () => {
    render(<WzDocumentView doc={{ ...DOC, lines: [...DOC.lines, { name: 'Kości', qty: 50, unit: 'kg', price: null, value: null, total_kg: 50 }] }} />)
    expect(screen.getByTestId('wz-pozycje').querySelector('tfoot')!.textContent!.replace(/\s/g, ' ')).toBe('Razem300 kg')
  })
  it('same kilogramy (kości, grzbiety) — bez drugiej kolumny z tym samym', () => {
    render(<WzDocumentView doc={{ ...DOC, lines: [{ name: 'Kości', qty: 50, unit: 'kg', price: null, value: null, total_kg: 50 }] }} />)
    expect(screen.queryByText('Razem kg')).toBeNull()
  })
  it('klient zagraniczny: drugi język przy polskim, tytuł pod spodem', () => {
    render(<WzDocumentView doc={{ ...DOC, buyer_nip: 'DE000000000' }} />)
    expect(screen.getByRole('heading').textContent).toBe('Wydanie zewnętrzneLieferschein')
    expect(document.body.textContent).toContain('Gotówka / Barzahlung')
  })
})

describe('WzDocumentView — kwoty', () => {
  it('spacja tysięcy także w kwotach 4-cyfrowych', () => {
    render(<WzDocumentView doc={{ ...DOC, valued: true, total_value: 8520, lines: [{ name: 'KEBAB', qty: 20, unit: 'szt', total_kg: 600, price: 14.2, value: 8520, vat_rate: 5 }] }} />)
    expect(screen.getAllByText(/8\s520,00/).length).toBeGreaterThan(0)
  })
  it('z VAT: stawka, kwota podatku i razem brutto', () => {
    render(<WzDocumentView doc={{ ...DOC, valued: true, total_value: 8520, currency: 'EUR', eur_rate: 4.25, lines: [{ name: 'KEBAB', qty: 20, unit: 'szt', total_kg: 600, price: 14.2, value: 8520, vat_rate: 5 }] }} />)
    const t = document.body.textContent!.replace(/\s/g, ' ')
    expect(t).toContain('VAT 5% (Netto 8 520,00 €)426,00 €')
    expect(t).toContain('Razem brutto8 946,00 €')
    expect(t).toContain('1 EUR = 4,2500 PLN')
  })
})
