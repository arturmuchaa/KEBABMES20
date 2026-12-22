// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

/** Połączenie z Subiektem wbudowane w PROTRIMĘ (22.12.2026). */
const fs = vi.hoisted(() => ({ polacz: vi.fn() }))
const tu = vi.hoisted(() => ({ stanTu: vi.fn(), polaczTu: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), fakturySubiektApi: fs }))
vi.mock('./subiektTu', () => tu)
import { StanSubiektaChip } from './FakturaSubiekt'

const STAN = { wlaczone: true, skonfigurowany: true, polaczony: false, podmiot: '', ostatnio: null }
const TU = { tu: false, dziala: false, jest: true, opis: '' }
const mount = (stan = STAN) => { render(<StanSubiektaChip stan={stan} onZmiana={() => Promise.resolve()} />); fireEvent.click(screen.getByRole('button', { name: /Subiekt/ })) }
afterEach(cleanup)
beforeEach(() => { [fs.polacz, tu.stanTu, tu.polaczTu].forEach(f => f.mockReset()); fs.polacz.mockResolvedValue({ token: 'tajny' }); tu.polaczTu.mockResolvedValue(undefined) })

describe('Połączenie z Subiektem', () => {
  it('na komputerze z Subiektem: jeden przycisk, kodu nie widać', async () => {
    tu.stanTu.mockResolvedValueOnce(TU).mockResolvedValue({ ...TU, tu: true, dziala: true }); mount()
    const b = await screen.findByRole('button', { name: 'Połącz ten komputer' })
    fireEvent.click(b); fireEvent.click(b)
    await waitFor(() => expect(tu.polaczTu).toHaveBeenCalledWith('tajny'))
    expect(fs.polacz).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/uruchamia się razem z PROTRIMĄ/)).toBeTruthy()
    expect(screen.queryByText('tajny')).toBeNull()
  })
  it('komputer bez Subiekta nie może odłączyć tego właściwego', async () => {
    tu.stanTu.mockResolvedValue({ ...TU, jest: false }); mount()
    expect(await screen.findByText(/Na tym komputerze nie ma Subiekta/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Połącz ten|kod/ })).toBeNull()
  })
  it('połączony tutaj, ale program nie działa: widać dlaczego', async () => {
    tu.stanTu.mockResolvedValue({ tu: true, dziala: false, jest: true, opis: 'BLAD: brak Sfery' }); mount()
    expect(await screen.findByText(/BLAD: brak Sfery/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Połącz jeszcze raz' })).toBeTruthy()
  })
  it('przeglądarka albo starsza PROTRIMA: zostaje kod', async () => {
    tu.stanTu.mockResolvedValue(null); mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Nowy kod połączenia' }))
    expect(await screen.findByText('tajny')).toBeTruthy()
  })
  it('błąd połączenia widać w oknie', async () => {
    tu.stanTu.mockResolvedValue(TU); tu.polaczTu.mockRejectedValue('Nie zapisano połączenia'); mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Połącz ten komputer' }))
    expect(await screen.findByText('Nie zapisano połączenia')).toBeTruthy()
  })
})
