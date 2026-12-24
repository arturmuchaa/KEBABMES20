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
  it('pyta o saldo tej WZ; faktury i WZ w jednej liście, suma, gotówka i przelew osobno', async () => {
    render(<Proba id="w3" />)
    const o = await screen.findByTestId('odcinek-salda')
    expect(stan.wzId).toBe('w3')
    expect(screen.getAllByRole('table')).toHaveLength(1)
    expect(screen.getByText('WZ 02/11').textContent).toContain('ten dokument')
    expect(screen.getByTestId('suma-razem').textContent).toBe('Razem do zapłaty5 889,50 €')
    expect(screen.getByTestId('suma-po-terminie').textContent).toBe('W tym po terminie 600,00 €')
    expect(screen.getByTestId('rozbicie-d_wz_gotowka').textContent).toContain('5 289,50 €')
    expect(screen.getByTestId('rozbicie-d_fv_przelew').textContent).toContain('600,00 €')
    expect(screen.getByTestId('konto-do-wplat').textContent).toContain('PL27 1140 2004 0000 3002 0135 5387')
    expect(o.querySelectorAll('tr[data-po-terminie="1"]')).toHaveLength(1)
    expect(o.textContent).toContain('6 dni po terminie')
  })

  it('do zapłaty tylko WZ — bez rachunku bankowego, bo płaci się gotówką', () => {
    render(<OdcinekWz z={{ ...Z, fv: { pozycje: [], razem: 0 }, razem: 5289.5, po_terminie: 0 }} j="pl" />)
    expect(screen.queryByTestId('konto-do-wplat')).toBeNull()
    expect(screen.queryByTestId('rozbicie-d_fv_przelew')).toBeNull()
  })

  it('wszystko zapłacone — podziękowanie zamiast tabeli', () => {
    const { container } = render(<OdcinekWz z={{ ...Z, wz: { pozycje: [], razem: 0 }, fv: { pozycje: [], razem: 0 }, razem: 0, po_terminie: 0 }} j="pl" />)
    expect(container.textContent).toBe('Brak należności — dziękujemy')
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
