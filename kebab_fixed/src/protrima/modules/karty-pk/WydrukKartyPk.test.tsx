// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import type { KartaPk } from '@/lib/api'

const druk = vi.hoisted(() => ({ drukuj: vi.fn((_o: { rodzaj?: string; tytul?: string }) => Promise.resolve()) }))
vi.mock('@/lib/print', () => druk)
vi.mock('../../zaklad/firma', () => ({ useFirma: () => ({ name: 'Zakład Testowy', address: 'ul. Próbna 1', postalCode: '00-001', city: 'Testowo', vetNumber: '12345678' }) }))
import { WydrukKartyPk, WydrukKartDialog } from './WydrukKartyPk'

const K: KartaPk = {
  cardId: 'c41', cardNo: 'PK/41/11/26', date: '2026-11-28', recipe: { id: 'r1', name: 'KIRMIZI' },
  status: 'zatwierdzona', revision: 2, confirmedAt: '2026-11-28T15:42:00Z', confirmedBy: 'am', confirmNote: 'worek z nowej dostawy',
  kgWyrobu: 2400, kgMiesa: 1890.5, udzialMiesa: 0.7877,
  wyroby: [{ batchNo: '281126 736', productTypeName: 'KEBAB 15 kg', kgPerUnit: 15, clientName: 'Klient Testowy', szt: 160, kg: 2400, tps: '2027-11-27', wsady: ['736'] }],
  mieso: [{ grupa: '281126 736', wsad: '736', kgGrupy: 1890.5, kg: 1890.5, znaleziona: true, materialName: 'Mięso z/s', receptionNo: '38/11',
    receivedDate: '2026-11-24', supplierName: 'Hurtownia Testowa', documentNo: 'WZ 1', supplierBatches: [{ no: 'P-1', slaughterDate: '2026-11-23', kg: 2000 }] }],
  skladniki: [{ itemId: 'i1', kind: 'przyprawa', itemRef: 'pieprz', name: 'Pieprz', unit: 'kg', qty: 3.1, source: 'receptura', bezDostawy: false,
    rozpis: [{ lotKind: 'ingredient_stock', lotRef: 'st1', dfNo: 'DF/3/11', qty: 3.1, chosenBy: 'fifo' }] }],
  opakowania: [{ itemId: 'i2', kind: 'opakowanie', itemRef: 'm65', name: 'METAL 65CM', unit: 'szt', qty: 160, source: 'sztuki', bezDostawy: false,
    rozpis: [{ lotKind: 'reception_packaging', lotRef: 'irp4', dfNo: 'DF/4/11', qty: 160, chosenBy: 'fifo' }] }],
  ostrzezenia: [], blokuja: [], zmianyOdZatwierdzenia: false,
  pola: { freezeTempC: -19.5, freezeHours: 24, organoleptic: 'zgodna', organolepticNote: null, lossKg: 12.4, notes: '', doneBy: 'am' },
}

describe('Wydruk karty PK', () => {
  afterEach(cleanup)
  it('zawiera numer, formularz, partie przyjęć, dostawy DF, TPS i wyjaśnienie', () => {
    render(<WydrukKartyPk karty={[K]} />)
    for (const t of ['PK/41/11/26', '38/11', 'DF/3/11', 'DF/4/11', '27.11.2027', 'worek z nowej dostawy', 'Zakład Testowy']) expect(screen.getAllByText(new RegExp(t.replace(/\//g, '\\/'))).length).toBeGreaterThan(0)
    expect(screen.getByText('oPRP 2.5.1')).toBeTruthy()
    expect(screen.getByText(/Weterynaryjny nr identyfikacyjny 12345678/)).toBeTruthy()
    expect(screen.queryByText(/SZKIC – niezatwierdzona/)).toBeNull()
  })
  it('kontrola procesu: wymagania z księgi i zgodność zaznaczona z wyniku (wzór 19.12.2026)', () => {
    render(<WydrukKartyPk karty={[K]} />)
    const kp = screen.getByRole('table', { name: 'Kontrola procesu' })
    const wiersz = (t: RegExp) => within(kp).getByText(t).closest('tr')!
    expect(wiersz(/Temperatura na koniec mrożenia/).textContent).toContain('≤ −18 °C')
    expect(wiersz(/Temperatura na koniec mrożenia/).textContent).toContain('−19,5 °C')
    expect(within(wiersz(/Temperatura na koniec mrożenia/)).getByLabelText('zgodność: tak')).toBeTruthy()
    expect(within(wiersz(/Czas trwania zamrażania/)).getByLabelText('zgodność: tak')).toBeTruthy()
    expect(within(wiersz(/Ocena organoleptyczna/)).getByLabelText('zgodność: tak')).toBeTruthy()
    expect(wiersz(/Strata produkcyjna/).textContent).toContain('nie dotyczy')
  })
  it('kontrola procesu: temperatura powyżej −18 °C i za krótkie mrożenie dają „nie”, brak pomiaru zostawia puste kratki', () => {
    render(<WydrukKartyPk karty={[{ ...K, pola: { ...K.pola, freezeTempC: -16, freezeHours: 20, organoleptic: null } }]} />)
    const kp = screen.getByRole('table', { name: 'Kontrola procesu' })
    const wiersz = (t: RegExp) => within(kp).getByText(t).closest('tr')!
    expect(within(wiersz(/Temperatura na koniec mrożenia/)).getByLabelText('zgodność: nie')).toBeTruthy()
    expect(within(wiersz(/Czas trwania zamrażania/)).getByLabelText('zgodność: nie')).toBeTruthy()
    expect(within(wiersz(/Ocena organoleptyczna/)).getByLabelText('zgodność: brak oceny')).toBeTruthy()
  })
  it('składniki mają osobną kolumnę j.m., a pod kartą są pola podpisu', () => {
    render(<WydrukKartyPk karty={[K]} />)
    const t = screen.getByRole('table', { name: 'Składniki i opakowania' })
    const pieprz = within(t).getByText('Pieprz').closest('tr')!
    expect([...pieprz.querySelectorAll('td')].map(td => td.textContent)).toEqual(['Pieprz', 'DF/3/11', '3,10', 'kg', ''])
    expect(screen.getByText('Wykonał (imię i nazwisko)')).toBeTruthy()
    expect(screen.getByText('Zatwierdził (data, imię i nazwisko)')).toBeTruthy()
  })
  it('szkic ma znak wodny', () => {
    render(<WydrukKartyPk karty={[{ ...K, status: 'szkic' }]} />)
    expect(screen.getByText('SZKIC – niezatwierdzona')).toBeTruthy()
  })
  it('okno druku drukuje jako karta-pk', async () => {
    render(<WydrukKartDialog karty={[K]} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Drukuj/ }))
    await waitFor(() => expect(druk.drukuj).toHaveBeenCalled())
    expect(druk.drukuj.mock.calls[0][0]).toMatchObject({ rodzaj: 'karta-pk' })
  })
  it('druk karty z receptury ma dopisek „szacunek z receptury”', () => {
    render(<WydrukKartyPk karty={[{ ...K, zrodlo: 'receptura', czescBezSkanu: true, ubytekProdukcjiKg: 0 }]} />)
    expect(screen.getAllByText(/szacunek z receptury/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/część sztuk bez skanu partii/).length).toBeGreaterThan(0)
  })
})
