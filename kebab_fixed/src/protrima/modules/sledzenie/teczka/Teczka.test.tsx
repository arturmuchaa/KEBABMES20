// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'

const h = vi.hoisted(() => ({ lista: vi.fn(), plik: vi.fn(), zloz: vi.fn(), zapisz: vi.fn() }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), teczkaApi: { lista: h.lista, plik: h.plik } }))
vi.mock('./zloz', () => ({ zlozTeczke: h.zloz }))
vi.mock('@/lib/druk/zapis', () => ({ zapiszPdf: h.zapisz, pokazPlik: vi.fn() }))
vi.mock('../../../zaklad/firma', () => ({ useFirma: () => ({ name: 'Zakład Testowy' }) }))
import { TeczkaDialog } from './Teczka'

const start = { typ: 'wsad' as const, klucz: '951/26', opis: '' }
const d = (grupa: string, klucz: string, nazwa: string, domyslnie = true) => ({ grupa, klucz, nazwa, opis: 'opis', url: `/${klucz}`, tytul: null, domyslnie })
const LISTA = { start, dokumenty: [d('Podsumowanie', 'raport', 'Raport identyfikowalności'), d('Wydanie do klientów', 'h1', 'HDI 1/12/26'), d('Wydanie do klientów', 'h2', 'HDI 1/12/26/1', false)],
  cmr: [{ numer: '5/12/26', opis: 'KLIENT TESTOWY' }],
  braki: [{ nazwa: 'Skan HDI dostawcy, przyjęcie 8/12', opis: 'Dołącz skan.' }] }
const toast = vi.fn()
const mount = () => render(<AppCtx.Provider value={{ toast, setPanel: vi.fn(), panel: 'dol', appRef: { current: null }, scale: 1, openModule: vi.fn() } as unknown as AppApi}>
  <div className="app"><TeczkaDialog start={start} onClose={vi.fn()} /></div></AppCtx.Provider>)

describe('Komplet dla weterynarii — okno', () => {
  afterEach(cleanup)
  beforeEach(() => { Object.values(h).forEach(f => f.mockReset()); toast.mockReset(); h.lista.mockResolvedValue(LISTA); h.zloz.mockResolvedValue(new Uint8Array([1])); h.zapisz.mockResolvedValue({ nazwa: 'x.pdf', sciezka: null }) })

  it('pokazuje braki i zapisuje zaznaczone dokumenty w jednym pliku', async () => {
    mount()
    expect(within(await screen.findByLabelText('Czego brakuje')).getByText('Skan HDI dostawcy, przyjęcie 8/12')).toBeTruthy()
    expect(screen.getByText('Wybrano 2 z 3')).toBeTruthy()
    expect(within(screen.getByLabelText('CMR')).getByText('CMR 5/12/26')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: /^HDI 1\/12\/26\/1/ }))
    fireEvent.click(screen.getByRole('button', { name: /Zapisz jeden PDF/ }))
    await waitFor(() => expect(h.zapisz).toHaveBeenCalledWith('Dokumentacja_partii_951_26.pdf', expect.anything()))
    expect(h.zloz.mock.calls[0][0].map((x: { klucz: string }) => x.klucz)).toEqual(['raport', 'h1', 'h2'])
    expect(h.zloz.mock.calls[0][1].cmr).toEqual(LISTA.cmr)
  })
  it('nieudany dokument: nic nie zapisuje i mówi który', async () => {
    h.zloz.mockRejectedValue(new Error('HDI 1/12/26: błąd serwera'))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: /Zapisz jeden PDF/ }))
    await screen.findByText('Wybrano 2 z 3')
    expect((await screen.findByRole('alert')).textContent).toContain('HDI 1/12/26: błąd serwera')
    expect(h.zapisz).not.toHaveBeenCalled()
  })
})
