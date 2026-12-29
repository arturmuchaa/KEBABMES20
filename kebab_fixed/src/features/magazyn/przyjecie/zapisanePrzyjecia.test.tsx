// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import type { DostawaHala, DostawaZapisana } from '@/lib/api'

const api = vi.hoisted(() => ({ przyjeciaHistoria: vi.fn() }))
vi.mock('@/lib/api', () => ({ magazynApi: api }))
import { EkranPrzyjecia } from './EkranPrzyjecia'

const dostawa = (id: string, nr: string): DostawaHala => ({
  id, no: `${nr}/12/26`, supplier: `DOSTAWCA ${nr}`, hdiNo: 'H1', documentNo: '', notes: '', receivedDate: '2026-12-29', createdAt: '',
  kg: 6000, containers: 400, palletsH1: 10, palletsOther: 0, otherKind: null,
  batches: [{ id: `b${id}`, no: `80${nr}`, material: 'Ćwiartka z kurczaka', category: 'drob', storageState: 'fresh', kg: 6000, containers: 400, palletsH1: 10,
    palletsOther: 0, otherKind: null, expiryDate: '2027-01-03', supplierBatches: [{ no: '112819', kg: 6000, expiryDate: '2027-01-03' }] }],
})
const zapisana: DostawaZapisana = { ...dostawa('z', '5'), hall: { acceptedAt: '2026-12-29T06:10:00+01:00', acceptedBy: 'Jan Testowy', verdict: 'K', retE2: 380, retH1: 9, checked: false },
  check: { tempMeat: 1.5, tempChamber: 2, visual: 'bz', kgMatch: 'N', verdict: 'K', ncDescription: 'Brak 1 palety', ncAction: 'Przyjęto warunkowo' } }
const ekran = (czekaja: DostawaHala[] = [], przyjete: DostawaHala[] = []) => <EkranPrzyjecia czekaja={czekaja} przyjete={przyjete} wczytane blad={false} onZmiana={() => {}} />

afterEach(cleanup)
beforeEach(() => { api.przyjeciaHistoria.mockReset().mockResolvedValue([zapisana]) })

describe('Zapisane przyjęcia', () => {
  it('gdy nic nie czeka, widać zapisane; wejście pokazuje partie, pojemniki i wynik kontroli', async () => {
    render(ekran())
    fireEvent.click(await screen.findByRole('button', { name: /DOSTAWCA 5/ }))
    const t = document.body.textContent ?? ''
    for (const x of ['805', '112819', '400 pojemników', '10 palet H1', '1,5 °C', '2,0 °C', '380', 'Jan Testowy', 'Niezgodny', 'Brak 1 palety', 'Czeka na podpis biura']) expect(t).toContain(x)
    expect(screen.queryByText('Przyjmij i podpisz')).toBeNull()          // tylko podgląd
    fireEvent.click(screen.getByText('Wróć do listy'))
    expect(screen.getByRole('button', { name: /DOSTAWCA 5/ })).toBeTruthy()
  })
  it('czekająca dostawa ma pierwszeństwo, a do zapisanych można przejść i wrócić', async () => {
    render(ekran([dostawa('c', '6')]))
    expect(screen.getByText('Zmierz temperaturę mięsa')).toBeTruthy()
    fireEvent.click(screen.getByText('Zapisane przyjęcia'))
    expect(await screen.findByRole('button', { name: /DOSTAWCA 5/ })).toBeTruthy()
    const doPrzyjecia = screen.getByText('Do przyjęcia: 1')
    expect(doPrzyjecia.className).toContain('hmi-mruga')
    fireEvent.click(doPrzyjecia)
    expect(screen.getByText('Zmierz temperaturę mięsa')).toBeTruthy()
  })
  it('po podpisie lista pobiera się od nowa; błąd sieci można ponowić', async () => {
    api.przyjeciaHistoria.mockRejectedValueOnce(new Error('offline'))
    const r = render(ekran())
    fireEvent.click(await screen.findByText('Spróbuj ponownie'))
    await screen.findByRole('button', { name: /DOSTAWCA 5/ })
    r.rerender(ekran([], [zapisana]))
    expect(api.przyjeciaHistoria).toHaveBeenCalledTimes(3)
  })
})
