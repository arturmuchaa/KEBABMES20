// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import type { Zestawienie } from './druk'

const Z: Zestawienie = {
  klient: { nazwa: 'RONDO GRILL', nip: '', adres: '' }, waluta: 'EUR', na_dzien: '2026-11-09', policzono: '2026-11-09T10:00:00',
  wz: { pozycje: [{ numer: 'WZ 02/11', data: '2026-11-03', termin: '2026-11-10', kwota: 5289.5, zaplacono: 0, pozostalo: 5289.5, dni_po_terminie: 0, ten_dokument: true }], razem: 5289.5 },
  fv: { pozycje: [{ numer: 'FS 7/11', data: '2026-10-27', termin: '2026-11-03', kwota: 1000, zaplacono: 400, pozostalo: 600, dni_po_terminie: 6, ten_dokument: false }], razem: 600 },
  razem: 5889.5, po_terminie: 600, nadplata_wz: 0, nadplata_fv: 0,
  konto: { numer: 'PL27114020040000300201355387', bank: 'Bank B', swift: 'BREXPLPW', waluta: 'EUR' },
}
const stan = vi.hoisted(() => ({ padnij: false, wzId: '', z: null as unknown }))
vi.mock('@/lib/api', () => ({ rozliczeniaApi: { naWz: (id: string) => {
  stan.wzId = id
  return stan.padnij ? Promise.reject(Object.assign(new Error('Brak zestawienia'), { status: 404 })) : Promise.resolve(stan.z)
} } }))

import { OdcinekWz, useSaldoWz } from './OdcinekWz'

function Proba({ id }: { id: string | null }) {
  const z = useSaldoWz(id)
  return z ? <OdcinekWz z={z} j="pl" /> : null
}
beforeEach(() => { stan.padnij = false; stan.wzId = ''; stan.z = Z })
afterEach(cleanup)

describe('OdcinekWz', () => {
  it('ta WZ, zaległe WZ i ich suma gotówką; zaległe faktury osobno, poza sumą', async () => {
    const stara = { numer: 'WZ 90/10', data: '2026-10-20', termin: '2026-10-27', kwota: 1200, zaplacono: 200, pozostalo: 1000, dni_po_terminie: 13, ten_dokument: false }
    const przed = { ...Z.fv.pozycje[0], numer: 'FS 9/11', termin: '2026-11-20', dni_po_terminie: 0 }
    stan.z = { ...Z, wz: { pozycje: [stara, ...Z.wz.pozycje], razem: 6289.5 }, fv: { pozycje: [...Z.fv.pozycje, przed], razem: 1200 }, razem: 7489.5 }
    render(<Proba id="w3" />)
    await screen.findByTestId('odcinek-salda')
    expect(stan.wzId).toBe('w3')
    expect(screen.getByTestId('suma-d_ta_wz').textContent).toBe('Bieżąca WZ5 289,50 €')
    expect(screen.getByTestId('suma-d_zalegle_wz').textContent).toBe('Zaległe WZ1 000,00 €')
    expect(screen.getByTestId('suma-razem').textContent).toBe('Razem do zapłaty gotówką6 289,50 €')
    expect(screen.getByTestId('zalegle-wz').textContent).toContain('WZ 90/10')
    expect(screen.getByTestId('zalegle-wz').textContent).not.toContain('WZ 02/11')
    const fv = screen.getByTestId('zalegle-fv').textContent
    expect(fv).toContain('przelewem600,00 €')
    expect(fv).toContain('6 dni po terminie')
    expect(fv).not.toContain('FS 9/11')                              // przed terminem to nie zaległość
    expect(fv).toContain('PL27 1140 2004 0000 3002 0135 5387')
  })

  it('bez zaległości — jedna duża kwota tej WZ, bez rachunku bankowego', () => {
    render(<OdcinekWz z={{ ...Z, fv: { pozycje: [], razem: 0 }, razem: 5289.5, po_terminie: 0 }} j="pl" />)
    expect(screen.getByTestId('panel-sumy').textContent).toBe('Razem do zapłaty gotówką5 289,50 €')
    expect(screen.queryByTestId('zalegle-wz')).toBeNull()
    expect(screen.queryByTestId('zalegle-fv')).toBeNull()
    expect(screen.queryByTestId('konto-do-wplat')).toBeNull()
  })

  it('zostały tylko faktury przed terminem — nic nie drukuje; zaległa faktura drukuje się bez ramki WZ', () => {
    const wz = { pozycje: [], razem: 0 }
    const { container, rerender } = render(<OdcinekWz z={{ ...Z, wz, fv: { pozycje: [{ ...Z.fv.pozycje[0], dni_po_terminie: 0 }], razem: 600 }, razem: 600, po_terminie: 0 }} j="pl" />)
    expect(container.innerHTML).toBe('')
    rerender(<OdcinekWz z={{ ...Z, wz, razem: 600 }} j="pl" />)
    expect(screen.queryByTestId('panel-sumy')).toBeNull()
    expect(screen.getByTestId('zalegle-fv').textContent).toContain('FS 7/11')
  })

  it('wszystko zapłacone — podziękowanie zamiast tabeli', () => {
    const { container } = render(<OdcinekWz z={{ ...Z, wz: { pozycje: [], razem: 0 }, fv: { pozycje: [], razem: 0 }, razem: 0, po_terminie: 0 }} j="pl" />)
    expect(container.textContent).toBe('Brak należności — dziękujemy')
  })

  it('tylko faktury: kwota podpisana jako „za tę WZ”, nie jako suma wszystkiego', () => {
    render(<OdcinekWz z={{ ...Z, zakres: 'fv' }} j="pl" />)
    expect(screen.getByTestId('panel-sumy').textContent).toBe('Do zapłaty gotówką za tę WZ5 289,50 €')
    expect(screen.getByTestId('zalegle-fv').textContent).toContain('FS 7/11')
  })

  it('część salda: nie dziękuje za brak należności, bo druga część może być niezapłacona', () => {
    const puste = { ...Z, wz: { pozycje: [], razem: 0 }, fv: { pozycje: [], razem: 0 }, razem: 0, po_terminie: 0 }
    for (const zakres of ['wz', 'fv'] as const) {
      const { container, unmount } = render(<OdcinekWz z={{ ...puste, zakres }} j="pl" />)
      expect(container.innerHTML).toBe('')
      unmount()
    }
  })

  it('brak zestawienia (404) — nic nie rysuje; bez id nie pyta', async () => {
    stan.padnij = true
    const { container, rerender } = render(<Proba id="wm1" />)
    await waitFor(() => expect(stan.wzId).toBe('wm1'))
    await act(async () => { await Promise.resolve() })
    expect(container.innerHTML).toBe('')
    stan.wzId = ''
    rerender(<Proba id={null} />)
    expect(stan.wzId).toBe('')
  })
})
