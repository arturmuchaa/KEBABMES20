import { describe, expect, it } from 'vitest'
import { CARTON_QR_SIZE_MM, palletQrPayload } from './cartonQr'
import { CISZA_DM, kodNaEtykiete, rozmiarDataMatrix } from './dataMatrix'
import { czyKompletnyKod, kodKartki } from '@/features/scan/skanKodu'
import { utworzBuforSkanu, type Ramka } from '@/features/scan/buforSkanu'

const ID = '3a314e1a29c64d1ab676'

describe('kod kartki pod stretch — krótki zapis i większe moduły', () => {
  it('DataMatrix 22×22 na 60 mm: kwadracik ≥ 2,3 mm (dawny QR 29×29 + margines 4: 1,6 mm)', () => {
    const code = palletQrPayload(ID, 13)
    expect(code).toBe(`PAL|${ID}|13\r`)
    expect(kodNaEtykiete(code)).toBe(code)
    const modulMm = CARTON_QR_SIZE_MM / (rozmiarDataMatrix(code) + 2 * CISZA_DM)
    expect(modulMm).toBeGreaterThanOrEqual(2.3)
  })

  it.each([1, 13, 125])('nowa i stara kartka P%i są rozpoznawane przez skaner MES', no => {
    for (const code of [palletQrPayload(ID, no), `http://tauri.localhost/m/p/${ID}/${no}`]) {
      expect(czyKompletnyKod(code)).toBe(true)
      expect(kodKartki(code)).toEqual({ rodzaj: 'order', kod: code.trim() })
    }
  })

  it.each(['pole', 'globalny'] as const)('nowe QR kończą się od razu, bez timera i bez sklejenia (%s)', tryb => {
    const b = utworzBuforSkanu({ tryb })
    const numery = [1, 12, 123, 2]
    const out: Ramka[] = []
    let time = 1000
    for (const n of numery) {
      for (const ch of palletQrPayload(ID, n)) out.push(...b.dodaj(ch, time++))
      // Już w chwili Entera, bez wywołania tik ani czekania 800 ms.
      expect(out[out.length - 1]).toEqual({ rodzaj: 'kod', kod: `PAL|${ID}|${n}` })
      expect(b.reszta()).toBe('')
      expect(b.nastepnyTik()).toBeNull()
    }
    expect(out.map(r => r.rodzaj === 'kod' && r.kod)).toEqual(numery.map(n => `PAL|${ID}|${n}`))
  })

  it('karton magazynowy zachowuje swój odrębny format i id', () => {
    expect(kodKartki(`SCARTON|${ID}`)).toEqual({ rodzaj: 'stock', id: ID, kod: `SCARTON|${ID}` })
  })
})
