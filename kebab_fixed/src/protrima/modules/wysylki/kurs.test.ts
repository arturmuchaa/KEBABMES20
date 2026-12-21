import { describe, it, expect } from 'vitest'
import { startowaDecyzja, PUSTA_DECYZJA, type PozycjaKursu } from './kurs'

const poz = (x: Partial<PozycjaKursu>): PozycjaKursu => ({ order_id: 'o1', order_no: 'T/Z/1', client_name: 'TEST', wz_status: 'do_wystawienia',
  kg_zaladowane: 3200, zaladowano: [], wz: [], hdi: [], cmr: [], ...x })

describe('startowaDecyzja — Papiery kursu podpowiadają zapisany podział', () => {
  it('bez zapisanego podziału — pusta decyzja (całość na fakturę)', () => {
    expect(startowaDecyzja(poz({}))).toEqual(PUSTA_DECYZJA)
  })
  it('zapisany podział — kg na FV z podziału, reszta na WZ', () => {
    const d = startowaDecyzja(poz({ kg_fv_podzial: 1600 }))
    expect([d.kgFv, d.kgWz]).toEqual(['1600', '1600'])
  })
  it('podział większy niż wyjechało — całość na fakturę', () => {
    const d = startowaDecyzja(poz({ kg_fv_podzial: 5000 }))
    expect([d.kgFv, d.kgWz]).toEqual(['3200', '0'])
  })
})
