// @vitest-environment jsdom
/** Wspólny karton na liście załadunku (30.12.2026). Dane fikcyjne. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { CzescKartonu, VehicleState, VehicleStatePallet } from '@/lib/api'
import { ListaZaladunku } from './ListaZaladunku'
import { dokadKarton } from '../opisKartonu'

const cz = (palletId: string, clientName: string, qty: number) => ({ palletId, clientName, qty, kg: qty * 40, lines: [] }) as unknown as CzescKartonu
const wspolny = [cz('pa', 'ALFA', 11), cz('pb', 'BETA', 9)]
const pal = (id: string, qty: number) => ({ id, palletNo: 1, cartonNo: '001308', status: 'cold_storage', totalQty: qty, totalKg: qty * 40, items: [], onThisVehicle: false, wspolny,
  weighing: { id: 'w', grossKg: 823, diffKg: 0, ok: true, weighedAt: '' } }) as VehicleStatePallet
const zam = (id: string, clientName: string, p: VehicleStatePallet) => ({ id, orderNo: `${clientName}/1`, clientName, deliveryDate: null, orderStatus: 'confirmed', position: 0, pallets: [p],
  totals: { totalPallets: 1, loadedPallets: 0, coldPallets: 1, createdPallets: 0, shippedPallets: 0, totalKg: p.totalKg, loadedKg: 0 } })
const stan: VehicleState = { vehicle: { id: 'v', name: 'BUS', plate: 'KR 1' }, orders: [zam('a', 'ALFA', pal('pa', 11)), zam('b', 'BETA', pal('pb', 9))],
  totals: { totalPallets: 1, loadedPallets: 0, shippedPallets: 0, totalKg: 800, loadedKg: 0 } }
const nic = () => {}
afterEach(cleanup)

describe('wspólny karton przy załadunku', () => {
  it('jest u obu klientów, ale liczy się i waży raz', () => {
    render(<ListaZaladunku stan={stan} koloroweZamowienia={[]} ladowanie={false} online skanuje={false} czekaNaStan={false} cofana={null} otwarte="a" ostatni={null} dostepne={[]} bladDostepnych={false} ladujeDostepne={false}
      onOtworz={nic} onDodaj={nic} onZdejmij={nic} onCofnij={nic} onZakoncz={nic} />)
    expect(screen.getByTestId('postep-zaladunku').textContent).toContain('Zważone: 1/1')
    expect(screen.getAllByTestId('wspolny-karton').map(e => e.textContent)).toEqual([
      'Wspólny karton z: BETA (9 szt.). Skanujesz raz.', 'Wspólny karton z: ALFA (11 szt.). Skanujesz raz.'])
  })
  it('ekran pakowania mówi, z kim karton jest wspólny', () => {
    expect(dokadKarton({ kind: 'order', orderNo: 'ALFA/1', palletNo: 2, wspolnyZ: 'BETA' } as Parameters<typeof dokadKarton>[0])).toBe('ALFA/1 · P2 · wspólny z BETA')
  })
})
