import { describe, expect, it } from 'vitest'
import { idZKrotkiego, krotkiZId } from './kodKrotki'
import { czyKompletnyKod, idKartonu, idPaletyMiesa, idSztuki } from './skanKodu'
import { utworzBuforSkanu, CISZA_RAMKI_MS } from './buforSkanu'
import { validateScanLocally } from '@/features/offline/validateScanLocally'
import { dataMatrixZpl, kodNaEtykiete, rozmiarDataMatrix } from '@/features/labels/kodEtykiety'
import { dataMatrixSvg, macierzDataMatrix } from '@/features/labels/dataMatrix'
import { SAMPLE_UNIT_QR } from '@/features/labels/unitQr'

// Wspólne przykłady z backend/tests/test_kod_krotki.py.
const PRZYKLADY = [
  ['S00000013', '0000000000a100000013'],
  ['S00012340', '0000000000a100012340'],
  ['S99999992', '0000000000a199999992'],
] as const
const STARE = '6ecfaf91b52e45cb8816'

/** Skaner: znak co 5 ms. */
function wpisz(b: ReturnType<typeof utworzBuforSkanu>, s: string, od = 0) {
  return [...s].flatMap((c, i) => b.dodaj(c, od + i * 5))
}

describe('krótki kod sztuki', () => {
  it.each(PRZYKLADY)('%s ↔ id', (kod, id) => {
    expect(idZKrotkiego(kod)).toBe(id)
    expect(krotkiZId(id)).toBe(kod)
    expect(idSztuki(kod)).toBe(id)
    expect(idSztuki(kod.toLowerCase())).toBe(id)   // CapsLock
    expect(idSztuki(`]d2${kod}\r`)).toBe(id)       // prefiks AIM i Enter
    expect(idSztuki(`U|${id}`)).toBe(id)
    expect(czyKompletnyKod(kod)).toBe(true)
    expect(idKartonu(kod)).toBeNull()
    expect(idPaletyMiesa(kod)).toBeNull()
  })

  it('każda jedna pomylona cyfra jest odrzucona', () => {
    const kod = 'S00012340'
    for (let i = 1; i < kod.length; i++) for (let c = 0; c < 10; c++) {
      if (String(c) === kod[i]) continue
      expect(idSztuki(kod.slice(0, i) + c + kod.slice(i + 1))).toBeNull()
    }
  })

  it('etykieta: nowa sztuka krótko, stara sztuka, karton i paleta bez zmian', () => {
    expect(kodNaEtykiete('U|0000000000a100012340')).toBe('S00012340')
    expect(kodNaEtykiete(`U|${STARE}`)).toBe(`U${STARE}`)
    expect(kodNaEtykiete('SCARTON|0000000000a100012340')).toBe('SCARTON0000000000a100012340')
    expect(kodNaEtykiete(`PAL|${STARE}|3\r`)).toBe(`PAL|${STARE}|3\r`)
  })

  it('symbol 12×12 — także próbny; cisza 1 moduł', () => {
    expect(rozmiarDataMatrix('S00012340')).toBe(12)
    expect(rozmiarDataMatrix(SAMPLE_UNIT_QR)).toBe(12)
    expect(macierzDataMatrix('S99999992').n).toBe(12)
    expect(dataMatrixSvg('S00012340')).toContain('viewBox="0 0 14 14"')
    expect(dataMatrixZpl(0, 0, 'S00012340', 232)).toBe('^FO2,2^BXN,19,200,12,12^FDS00012340^FS')
    expect(idSztuki(SAMPLE_UNIT_QR)).toBeNull()
  })

  it('offline: skan krótkiego kodu pasuje do kodu z bazy', () => {
    const eligible = new Set(['U|0000000000a100012340'])
    expect(validateScanLocally({ code: 'S00012340', eligible, scanned: new Set() }).ok).toBe(true)
    expect(validateScanLocally({ code: 'S00012340', eligible, scanned: new Set(['U|0000000000a100012340']) }).ok).toBe(false)
  })
})

describe.each(['pole', 'globalny'] as const)('bufor skanu (%s)', tryb => {
  it('wychodzi od razu z ostatnią cyfrą, bez Entera; serie się nie sklejają', () => {
    const b = utworzBuforSkanu({ tryb })
    expect(wpisz(b, `S00012340S00000013U${STARE}`)).toEqual(
      ['S00012340', 'S00000013', `U${STARE}`].map(kod => ({ rodzaj: 'kod', kod })))
  })
  it('zła cyfra kontrolna = błąd, nie kod', () => {
    expect(wpisz(utworzBuforSkanu({ tryb }), 'S00012341')).toMatchObject([{ rodzaj: 'blad', powod: 'niepelny' }])
  })
  it('ucięty kod po ciszy = błąd i nie skleja się z następnym', () => {
    const b = utworzBuforSkanu({ tryb })
    expect(wpisz(b, 'S0001')).toEqual([])
    expect(wpisz(b, 'S00000013', CISZA_RAMKI_MS + 100)).toMatchObject(
      [{ rodzaj: 'blad' }, { rodzaj: 'kod', kod: 'S00000013' }])
  })
  it('po kartce palety', () => {
    expect(wpisz(utworzBuforSkanu({ tryb }), `PAL|${STARE}|12S00012340`)).toEqual(
      [`PAL|${STARE}|12`, 'S00012340'].map(kod => ({ rodzaj: 'kod', kod })))
  })
})
