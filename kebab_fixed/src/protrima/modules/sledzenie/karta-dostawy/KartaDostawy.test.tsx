// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'

const druk = vi.hoisted(() => ({ drukuj: vi.fn((_o: { rodzaj?: string; tytul?: string }) => Promise.resolve()) }))
vi.mock('@/lib/print', () => druk)
vi.mock('../../../zaklad/firma', () => ({ useFirma: () => ({ name: 'FHUP Marek Księżyc', address: 'Dunajewskiego 83', postalCode: '32-064', city: 'Rudawa', vetNumber: 'PL 12060602 WE' }) }))
import { KartaDostawyDokument, KartaDostawyDialog } from './KartaDostawy'
import { KARTA } from './dane.fixture'

describe('Karta identyfikowalności dostawy', () => {
  afterEach(cleanup)

  it('strona 1: tytuł, schemat z podziałem na partie i masowaniem, bilans dostawy', () => {
    render(<KartaDostawyDokument k={KARTA} />)
    const s1 = screen.getByLabelText('Strona 1')
    expect(within(s1).getByText('Karta identyfikowalności dostawy 11/11')).toBeTruthy()
    const schemat = within(s1).getByLabelText('Przebieg dostawy')
    for (const t of ['Dostawa 11/11', 'Partia 801', 'Partia 802', 'MAS/1', 'brak zapisu', 'Klient Testowy · 20 szt · HDI 30/11/26'])
      expect(within(schemat).getAllByText(t).length).toBeGreaterThan(0)
    expect(within(s1).getByText('Razem przyjęto').closest('tr')!.textContent).toMatch(/1\s100,0/)
    expect(within(s1).getByText('P-1')).toBeTruthy()
  })

  it('strona partii z masowaniem: wsad, przyprawy z dostawą DF, palety, bilans M', () => {
    render(<KartaDostawyDokument k={KARTA} />)
    const s = screen.getByLabelText('Partia 801')
    for (const t of ['MAS/1', 'TEST-K', 'DF/3/11', '1 → wsad 801', 'WZ/5/11/26', 'Odbiorca Grzbietów', 'HDI 30/11/26'])
      expect(within(s).getAllByText(new RegExp(t.replace(/\//g, '\\/'))).length).toBeGreaterThan(0)
    expect(within(s).getAllByText(/· odważono/).length).toBeGreaterThan(0)
    expect(within(s).getByText('Nierozliczone').closest('tr')!.textContent).toMatch(/10,6/)
    expect(within(s).getByText(/pozostało 107,0 kg/)).toBeTruthy()
    expect(within(s).getByText('bez HDI').className).toMatch(/kd-cz/)
  })

  it('strona partii bez masowania: brak zapisu, nadwyżka na czerwono, wyrób wspólny', () => {
    render(<KartaDostawyDokument k={KARTA} />)
    const s = screen.getByLabelText('Partia 802')
    expect(within(s).getByText(/Brak zapisu masowania w systemie/)).toBeTruthy()
    expect(within(s).getByText(/Nadwyżka/).className).toMatch(/kd-cz/)
    expect(within(s).getByText(/wspólnie z partią 803/)).toBeTruthy()
    expect(within(s).getByText(/w mroźni 5 szt/)).toBeTruthy()
  })

  it('stopka liczy strony', () => {
    render(<KartaDostawyDokument k={KARTA} />)
    expect(screen.getAllByText(/strona \d z 3/).length).toBe(3)
  })

  it('okno druku drukuje jako karta-dostawy', async () => {
    render(<KartaDostawyDialog karty={[KARTA]} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Drukuj/ }))
    await waitFor(() => expect(druk.drukuj).toHaveBeenCalled())
    expect(druk.drukuj.mock.calls[0][0]).toMatchObject({ rodzaj: 'karta-dostawy' })
  })
})
