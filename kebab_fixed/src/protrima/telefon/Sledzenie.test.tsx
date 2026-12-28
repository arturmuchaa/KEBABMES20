// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import React from 'react'

const api = vi.hoisted(() => ({ szukaj: vi.fn(), wynik: vi.fn() }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), sledzenieApi: api }))
vi.mock('./PodgladPdf', () => ({ PodgladPdf: ({ tytul, url, plik }: { tytul: string; url: string; plik: string }) => <div role="dialog" aria-label={tytul}>{plik}|{url}</div> }))
import { Sledzenie } from './Sledzenie'

afterEach(cleanup)
it('odbiorca: widać rodzaj dokumentu, a dotknięcie otwiera podgląd', async () => {
  api.szukaj.mockResolvedValue([{ typ: 'wsad', klucz: '951', opis: 'Partia surowca' }])
  api.wynik.mockResolvedValue({ wstecz: { surowiec: [], karty: [] }, doPrzodu: { partie: [], bilans: { wyprodukowanoSzt: 90, wyslanoSzt: 90, wMrozniSzt: 0, wydanoBezHdiSzt: 0 },
    klienci: [{ clientId: 'k', name: 'KLIENT TESTOWY', szt: 90, kg: 2700, phone: null, bezHdi: false, dokumenty: ['12/12/26'],
      papiery: [{ rodzaj: 'hdi', id: 'h1', numer: '12/12/26', data: '2026-12-04' }, { rodzaj: 'wz', id: 'w1', numer: 'WM/9/12/26', data: '2026-12-04' }] }] } })
  render(<Sledzenie />)
  fireEvent.change(screen.getByLabelText('Szukaj partii'), { target: { value: '951' } })
  fireEvent.click(await screen.findByRole('button', { name: /951/ }))
  const r = await screen.findByRole('region', { name: 'Do kogo pojechało' })
  expect(within(r).getByRole('button', { name: 'Otwórz WM/9/12/26' }).textContent).toContain('Wydanie magazynowe')
  fireEvent.click(within(r).getByRole('button', { name: 'Otwórz HDI 12/12/26' }))
  expect(screen.getByRole('dialog', { name: 'HDI 12/12/26' }).textContent).toMatch(/^KLIENT TESTOWY HDI 12-12-26\.pdf\|.*h1/)
})
