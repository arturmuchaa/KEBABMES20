// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import React from 'react'
import { HISTORIA, HISTORIA_PUSTA, PUSTE, STATS } from '../modules/rozbior/statystyki/fixture'

const api = vi.hoisted(() => ({ stats: vi.fn(), historia: vi.fn() }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), deboningApi: api, biuroApi: { statusyDnia: () => new Promise(() => {}), zaladunekNaZywo: () => Promise.resolve([]) } }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => {} }))
vi.mock('../data/store', () => ({ useOrders: () => ({ orders: [], stock: [], loading: false }) }))
import { Dzis } from './Dzis'
import { okresZAdresu, Rozbior } from './Rozbior'
import { czytajAdres } from './Telefon'

const tekst = (e: Element) => (e.textContent ?? '').replace(/\u00a0/g, ' ')
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 28, 12) }); api.stats.mockReset().mockResolvedValue(STATS); api.historia.mockReset().mockResolvedValue(HISTORIA) })
afterEach(() => { cleanup(); vi.useRealTimers(); location.hash = '' })

describe('Rozbiór na telefonie', () => {
  it('okres z adresu: skrót, dzień, zakres; śmieci otwierają dziś', () => {
    const d = new Date(2026, 10, 28)
    expect(okresZAdresu(undefined, d)).toEqual({ od: '2026-11-28', do: '2026-11-28', skrot: 'dzis' })
    expect(okresZAdresu('7dni', d)).toMatchObject({ od: '2026-11-22', do: '2026-11-28' })
    expect(okresZAdresu('2026-11-05', d)).toEqual({ od: '2026-11-05', do: '2026-11-05' })
    expect(okresZAdresu('2026-11-09_2026-11-05', d)).toEqual({ od: '2026-11-05', do: '2026-11-09' })
    expect(czytajAdres('#/rozbior/cos')).toEqual({ ekran: 'rozbior' }); expect(czytajAdres('#/rozbior/miesiac')).toEqual({ ekran: 'rozbior', id: 'miesiac' })
  })
  it('szczegóły: bilans, cena, pracownik z rozwinięciem, partia i dostawca', async () => {
    render(<Rozbior />)
    const b = tekst(await screen.findByRole('region', { name: 'Ile wyszło z ćwiartki' }))
    expect(b).toContain('Mięso'); expect(b).toContain('63,5%'); expect(b).toContain('4 000 kg')
    expect(api.historia).toHaveBeenCalledWith('2026-11-28', '2026-11-28')
    expect(tekst(screen.getByRole('region', { name: 'Cena 1 kg mięsa' }))).toContain('dziś 45 gr drożej')
    const p = screen.getByRole('region', { name: 'Pracownicy' }); expect(tekst(p)).toContain('+26 kg')
    fireEvent.click(within(p).getByRole('button', { name: /JAN TESTOWY/ })); expect(tekst(p)).toContain('+120 kg'); expect(tekst(p)).toContain('3 ważenia ręczne')
    expect(tekst(screen.getByRole('region', { name: 'Partie' }))).toContain('850'); expect(tekst(screen.getByRole('region', { name: 'Dostawcy od 30.10' }))).toContain('partie od 63,0% do 66,0% mięsa')
  })
  it('strzałka naprzód nie wychodzi poza dziś', async () => { render(<Rozbior />); await screen.findByRole('region', { name: 'Podsumowanie' }); expect((screen.getByRole('button', { name: 'Później' }) as HTMLButtonElement).disabled).toBe(true) })
  it('pusty dzień prowadzi do ostatniego dnia rozbioru', async () => {
    api.stats.mockResolvedValue(PUSTE); api.historia.mockResolvedValue(HISTORIA_PUSTA); render(<Rozbior />)
    expect(await screen.findByRole('button', { name: 'Pokaż ostatni dzień rozbioru, 27.11' })).toBeTruthy()
  })
  it('„Dziś”: gdy nic nie zważono, liczby z ostatniego dnia rozbioru i przejście do niego', async () => {
    api.historia.mockImplementation((od: string) => Promise.resolve(od === '2026-11-28' ? HISTORIA_PUSTA : { ...HISTORIA, od, do: od })); render(<Dzis />)
    const l = await screen.findByRole('link', { name: 'Szczegóły rozbioru' }); await screen.findByText('Rozbiór 27.11')
    expect(l.getAttribute('href')).toBe('#/rozbior/2026-11-27'); expect(tekst(screen.getByRole('region', { name: 'Rozbiór' }))).toContain('dziś nic nie zważono')
  })
})
