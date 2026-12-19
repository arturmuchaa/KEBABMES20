// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

const druk = vi.hoisted(() => ({ drukuj: vi.fn((_o: { rodzaj?: string; tytul?: string }) => Promise.resolve()) }))
vi.mock('@/lib/print', () => druk)
vi.mock('../../zaklad/firma', () => ({ useFirma: () => ({ name: 'Zakład Testowy', vetNumber: '12345678' }) }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object) }))
import { RaportIdentyfikowalnosci, RaportDialog } from './Raport'
import { WYNIK } from './daneTestowe.fixture'

describe('Raport identyfikowalności', () => {
  afterEach(cleanup)
  it('zawiera szukany wpis, przyjęcie, HDI, odbiorców z telefonem, bilans i WNI', () => {
    render(<RaportIdentyfikowalnosci w={WYNIK} />)
    for (const t of ['051126 683', '12/11', 'Hurtownia Testowa', '15/11/26', '+48 600 000 000', 'DF/3/11']) expect(screen.getAllByText(new RegExp(t.replace(/[/+]/g, m => '\\' + m))).length).toBeGreaterThan(0)
    expect(screen.getByText(/Weterynaryjny nr identyfikacyjny 12345678/)).toBeTruthy()
    expect(screen.getByText('Raport identyfikowalności', { selector: '.dn-tytul div' })).toBeTruthy()
    expect(screen.getByText('oPRP 2.6')).toBeTruthy()
    expect(screen.getByText(/147 szt wydano bez HDI/)).toBeTruthy()
    expect(screen.getByText(/Wydruk z systemu PROTRIMA/)).toBeTruthy()
    expect(screen.getByRole('table', { name: 'Odbiorcy' })).toBeTruthy()
    expect(screen.getByText('Sporządził (data, imię i nazwisko)')).toBeTruthy()
  })
  it('drukuje jako raport-sledzenia', async () => {
    render(<RaportDialog w={WYNIK} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Drukuj/ }))
    await waitFor(() => expect(druk.drukuj).toHaveBeenCalled())
    expect(druk.drukuj.mock.calls[0][0]).toMatchObject({ rodzaj: 'raport-sledzenia' })
  })
})
