// @vitest-environment jsdom
/** Karton z ujętymi sztukami w magazynie (właściciel 22.12.2026). Dane fikcyjne. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { UjecieKartonu } from '@/lib/api'
import { KartaKartonu } from './KartaKartonu'
import { WyborPrzyZaladunku } from './WyborPrzyZaladunku'
import { brakSztuk, oSztuk } from './ujecia'

const U = { id: 'u1', palletId: 'p1', cartonNo: '000931', tryb: 'dorob', qty: 3, kgPerUnit: 25, recipeName: 'HINDI', productTypeName: '', packagingName: 'METAL 80',
  dlaKlienta: 'TESTOWY', dlaZamowienia: 'T/2', kto: 'biuro', kiedy: '2026-12-22T17:05:00', decyzja: '', rozliczyl: '', rozliczone: null, gdzie: '' } as UjecieKartonu
const K = { result: 'OK' as const, status: 'cold_storage' as const, kind: 'order' as const, id: 'p1', code: 'PAL|o1|1', cartonNo: '000931', clientName: 'A', orderNo: 'T/1',
  scannerless: true, netKg: 480, qty: 24, lines: [{ qty: 12, kgPerUnit: 25, recipeName: 'HINDI', productTypeName: '', packagingName: 'METAL 80' }, { qty: 12, kgPerUnit: 15, recipeName: 'KIRMIZI', productTypeName: '', packagingName: 'METAL 60' }], batches: [] }
const N = { ujecia: [U], cartonNo: '000931', clientName: 'A', orderNo: 'T/1', qty: 24, kg: 480 }
afterEach(cleanup)

describe('karton z ujętymi sztukami', () => {
  it('odmiana sztuk', () => { expect([1, 3, 5, 12, 22].map(oSztuk)).toEqual(['1 SZTUKĘ', '3 SZTUKI', '5 SZTUK', '12 SZTUK', '22 SZTUKI']); expect([1, 3].map(brakSztuk)).toEqual(['1 SZTUKI', '3 SZTUK']) })
  it('na karcie kartonu można nie dokładać: drugie dotknięcie potwierdza', () => {
    const zmniejsz = vi.fn()
    render(<KartaKartonu karton={{ ...K, ujecia: [U] }} onZamknij={() => {}} onZwaz={() => {}} onZmniejsz={zmniejsz} />)
    fireEvent.click(screen.getByRole('button', { name: 'Nie dokładamy, zmniejsz karton' })); expect(zmniejsz).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Potwierdź: karton mniejszy o 3 szt/ })); expect(zmniejsz).toHaveBeenCalled()
  })

  it('karta: czego brakuje, dla kogo i ważenie po dołożeniu', () => {
    const zwaz = vi.fn()
    render(<KartaKartonu karton={{ ...K, ujecia: [U] }} onZamknij={() => {}} onZwaz={zwaz} />)
    expect(screen.getByText('BRAKUJE 3 SZTUK')).toBeTruthy()
    expect(screen.getByText(/Zabrane dla: TESTOWY.*, biuro/)).toBeTruthy()
    expect(screen.getByText('21 z 24 szt · 405 kg')).toBeTruthy()
    expect(screen.getByTestId('sklad-kartonu').textContent).toContain('9 z 12 × 25')
    expect(screen.queryByTestId('wazenie-kartonu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dołożone 3 szt., zważ karton' }))
    expect(zwaz).toHaveBeenCalled()
  })
  it('karta zmniejszonego kartonu prosi o nową kartkę i ważenie', () => {
    render(<KartaKartonu karton={{ ...K, qty: 21, netKg: 405, nowaKartka: true, ujecia: [{ ...U, tryb: 'mniejszy' }] }} onZamknij={() => {}} onZwaz={() => {}} />)
    expect(screen.getByText('KARTON ZMNIEJSZONY O 3 SZTUKI')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Zważ karton' })).toBeTruthy()
    expect(screen.getByText('biuro jeszcze jej nie wydrukowało')).toBeTruthy()
  })
  it('załadunek: wybór, a dopiero potem zatwierdzenie', () => {
    const decyzja = vi.fn()
    render(<WyborPrzyZaladunku karton={{ ...N, nieNaStanie: 3 }} zapisuje={false} onDecyzja={decyzja} onZwaz={() => {}} onAnuluj={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: /Nie ma z czego, zmniejsz karton/ }))
    expect(screen.getByText(/Zostaje 21 szt., 405 kg. Biuro wydrukuje nową kartkę/)).toBeTruthy()
    expect(screen.getByText(/Produkcja nie zgłosiła jeszcze 3 szt/)).toBeTruthy()
    expect(decyzja).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Zmniejsz karton o 3 szt.' }))
    expect(decyzja).toHaveBeenCalledWith('zmniejsz')
  })
  it('załadunek: zmniejszony karton wjeżdża dopiero przez wagę', () => {
    const zwaz = vi.fn(), decyzja = vi.fn()
    render(<WyborPrzyZaladunku karton={{ ...N, qty: 21, kg: 405, nowaKartka: true, ujecia: [{ ...U, tryb: 'mniejszy' }] }} zapisuje={false} onDecyzja={decyzja} onZwaz={zwaz} onAnuluj={() => {}} />)
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.getByText('Naklej nową kartkę z biura')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Zważ karton i na auto' }))
    expect(zwaz).toHaveBeenCalled(); expect(decyzja).not.toHaveBeenCalled()
  })
})
