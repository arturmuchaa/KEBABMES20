// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

const druk = vi.hoisted(() => ({ drukuj: vi.fn((_o: { rodzaj?: string; tytul?: string }) => Promise.resolve()) }))
vi.mock('@/lib/print', () => druk)
vi.mock('../../zaklad/firma', () => ({ useFirma: () => ({ name: 'Zakład Testowy', vetNumber: '12345678' }) }))
import { RaportWycofania, RaportWycofaniaDialog } from './RaportWycofania'
import { SPRAWA } from './daneTestowe.fixture'

describe('Raport końcowy wycofania', () => {
  afterEach(cleanup)
  it('zawiera numer, przyczynę, chronologię, odbiorców i bilans', () => {
    render(<RaportWycofania s={{ ...SPRAWA, reasonKind: 'biologiczna', reasonText: 'Listeria w próbce', causeAnalysis: 'Zanieczyszczony surowiec' }} />)
    for (const t of ['W/1/26', 'Zagrożenie biologiczne', 'Listeria w próbce', 'Założono sprawę W/1/26', 'Klient Testowy', 'Zanieczyszczony surowiec', 'Weterynaryjny nr identyfikacyjny 12345678', 'oPRP 2.7', 'Zapisy przechowuje się co najmniej 5 lat'])
      expect(screen.getAllByText(new RegExp(t.replace(/\//g, '\\/'))).length).toBeGreaterThan(0)
    expect(screen.getByText(/Nierozliczone/).closest('tr')!.textContent).toMatch(/30/)
  })
  it('test: czas i wynik 4 h', () => {
    render(<RaportWycofania s={{ ...SPRAWA, kind: 'test', number: 'T/1/26', status: 'zakonczona', czasMin: 185, wTerminie: true }} />)
    expect(screen.getByText(/3 h 05 min — w limicie 4 h/)).toBeTruthy()
  })
  it('drukuje jako raport-wycofania', async () => {
    render(<RaportWycofaniaDialog s={SPRAWA} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Drukuj/ }))
    await waitFor(() => expect(druk.drukuj).toHaveBeenCalled())
    expect(druk.drukuj.mock.calls[0][0]).toMatchObject({ rodzaj: 'raport-wycofania' })
  })
})
