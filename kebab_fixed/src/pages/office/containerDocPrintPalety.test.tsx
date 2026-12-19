// @vitest-environment jsdom
/**
 * Druk palet z kursu (spec 2026-12-19): „WZ na PALETY”, wydano i saldo łączne
 * od razu na papierze, kolumna zwrotu pusta do wpisania długopisem.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const stan = vi.hoisted(() => ({ doc: null as any }))
vi.mock('@/lib/api', () => ({ containersApi: { doc: () => Promise.resolve(JSON.parse(JSON.stringify(stan.doc))) } }))
vi.mock('@/lib/print', () => ({ drukuj: vi.fn() }))
vi.mock('@/components/print/PrintToolbar', () => ({ PrintToolbar: () => null }))

import { ContainerDocPrintPage } from './ContainerDocPrintPage'

const bal = (euro: number) => ({ e2: 0, net_e1: 0, pallet_h1: 0, pallet_euro: euro, pallet_plastic: 0, pallet_wood: 0, pallet_other: 0 })

beforeEach(() => {
  stan.doc = {
    id: 'd1', number: 'P/1/12/26', status: 'oczekuje', kind: 'palety_kursu',
    partner: { id: 'p', name: 'Testowa GmbH', nip: '', address: '' }, partnerId: 'p',
    linkedSourceType: null, linkedSourceId: null, linkedSources: [],
    seller: { name: 'Firma Testowa', address: '', postal_code: '', city: '', nip: '', phone: '' },
    docDate: '2026-12-19', driver: '', vehicle: 'KR 12345', notes: '',
    balanceAfter: bal(-27),
    lines: [{ assetType: 'pallet_euro', label: 'Europaleta', inQty: 15, outQty: 0, balance: -27 }],
  }
})
afterEach(cleanup)

const pokaz = () => render(
  <MemoryRouter initialEntries={['/office/pojemniki/d1/druk?pdf=1']}>
    <Routes><Route path="/office/pojemniki/:id/druk" element={<ContainerDocPrintPage />} /></Routes>
  </MemoryRouter>)

describe('druk palet z kursu', () => {
  it('tytuł WZ na PALETY, wydano i saldo widoczne mimo oczekującego zwrotu', async () => {
    pokaz()
    expect((await screen.findAllByText('WZ na PALETY NR:', { exact: false })).length).toBe(2)
    expect(screen.queryByText(/WZ na POJEMNIKI/)).toBeNull()
    expect(screen.getAllByText('Wydanie [szt.]').length).toBe(2)
    expect(screen.getAllByText('15').length).toBe(2)
    // Saldo bez minusa, słowem: ile palet jest u odbiorcy, z legendą.
    expect(screen.queryByText('-27')).toBeNull()
    expect(screen.getAllByText('27').length).toBe(2)
    expect(screen.getAllByText('u odbiorcy').length).toBe(2)
    expect(screen.getAllByText(/Saldo łączne = wszystkie palety odbiorcy niezwrócone do dziś/).length).toBe(2)
    expect(screen.getAllByText(/Łącznie u odbiorcy: 27 × europalety/).length).toBe(2)
    // Klient polski (bez prefiksu kraju w NIP) — tylko po polsku.
    expect(document.querySelector('[data-drugi-jezyk]')).toBeNull()
  })

  it('klient z NIP DE: polski + niemiecki, pełna nazwa odbiorcy z kartoteki', async () => {
    stan.doc = { ...stan.doc, partner: { id: 'p', name: 'Testowa Handel GmbH', nip: 'DE999999999', address: 'Teststr. 1, 10115 Berlin', jezyk: '' } }
    pokaz()
    expect((await screen.findAllByText('Testowa Handel GmbH')).length).toBe(2)
    expect(screen.getAllByText(/Lieferschein Paletten/).length).toBe(2)
    expect(screen.getAllByText(/beim Kunden/).length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('Insgesamt beim Kunden: 27 × europaletten').length).toBe(2)
    expect(document.querySelectorAll('[data-drugi-jezyk="de"]').length).toBeGreaterThan(10)
  })

  it('zwykły druk pojemników bez zmian: saldo puste, póki zwrot nie wpisany', async () => {
    stan.doc = { ...stan.doc, kind: '', lines: [{ assetType: 'e2', label: 'Pojemnik E2', inQty: 400, outQty: 0, balance: -400 }], balanceAfter: { ...bal(0), e2: -400 } }
    pokaz()
    expect((await screen.findAllByText('WZ na POJEMNIKI NR:', { exact: false })).length).toBe(2)
    expect(screen.queryByText('-400')).toBeNull()
  })
})
