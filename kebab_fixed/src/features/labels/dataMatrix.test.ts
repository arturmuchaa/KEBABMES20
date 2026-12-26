// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { BinaryBitmap, DataMatrixReader, HybridBinarizer, RGBLuminanceSource } from '@zxing/library'
import { rgb } from 'pdf-lib'
import {
  dataMatrixDataUrl, dataMatrixSvg, dataMatrixZpl, kodNaEtykiete, macierzDataMatrix,
  rozmiarDataMatrix, rysujDataMatrixPdf,
} from './dataMatrix'
import { czyKompletnyKod, czyKompletnyKodSztuki, idKartonu, idPaletyMiesa } from '@/features/scan/skanKodu'

const ID = '6ecfaf91b52e45cb8816'
const ZAM = '00cfd5a4787a4b7b957f'

/** Obraz macierzy (4 px na moduł, cisza 2 moduły) → tekst z dekodera zxing. */
function dekoduj(n: number, pixs: number[]): string {
  const q = 2, s = 4, w = (n + 2 * q) * s
  const lum = new Uint8ClampedArray(w * w).fill(255)
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!pixs[y * n + x]) continue
    for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) lum[((y + q) * s + dy) * w + (x + q) * s + dx] = 0
  }
  const obraz = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum, w, w)))
  return new DataMatrixReader().decode(obraz).getText()
}

describe('treść kodu na etykiecie', () => {
  it('kodNaEtykiete skraca tylko U|, SP|, SCARTON| z 20 hex', () => {
    expect(kodNaEtykiete(`U|${ID}`)).toBe(`U${ID}`)
    expect(kodNaEtykiete(`SP|${ID}`)).toBe(`SP${ID}`)
    expect(kodNaEtykiete(`SCARTON|${ID}`)).toBe(`SCARTON${ID}`)
    expect(kodNaEtykiete(`PAL|${ZAM}|12\r`)).toBe(`PAL|${ZAM}|12\r`)
    expect(kodNaEtykiete('TEST|a1b2c3d4e5f6a7b8c')).toBe('TEST|a1b2c3d4e5f6a7b8c')
    expect(kodNaEtykiete('U|przyklad')).toBe('U|przyklad')
  })

  it('nowa treść jest przyjmowana przez skaner MES (stara też)', () => {
    for (const k of [`U|${ID}`, `U${ID}`]) expect(czyKompletnyKodSztuki(k)).toBe(true)
    for (const k of [`SP|${ID}`, `SP${ID}`]) expect(idPaletyMiesa(k)).toBe(ID)
    for (const k of [`SCARTON|${ID}`, `SCARTON${ID}`]) expect(idKartonu(k)).toBe(ID)
    for (const k of [`U${ID}`, `SP${ID}`, `SCARTON${ID}`]) expect(czyKompletnyKod(k)).toBe(true)
  })
})

describe('symbol DataMatrix', () => {
  it('krótki kod sztuki 12×12 odczytuje niezależny dekoder', () => {
    for (const kod of ['S00000013', 'S00012340', 'S99999992']) {
      const { n, pixs } = macierzDataMatrix(kod)
      expect(n).toBe(12)
      expect(dekoduj(n, pixs)).toBe(kod)
    }
  })

  it('rozmiar: stały dla rodzaju kodu', () => {
    expect(rozmiarDataMatrix(`U${ID}`)).toBe(20)
    expect(rozmiarDataMatrix(`SP${ID}`)).toBe(20)
    expect(rozmiarDataMatrix(`SCARTON${ID}`)).toBe(22)
    expect(rozmiarDataMatrix(`PAL|${ZAM}|12\r`)).toBe(22)
    expect(() => rozmiarDataMatrix('A'.repeat(145))).toThrow()
  })

  it.each([`U${ID}`, `SP${ID}`, `SCARTON${ID}`, `PAL|${ZAM}|12\r`, `PAL|${ZAM}|7`])(
    'macierz %j dekoduje się do tej samej treści', dane => {
      const { n, pixs } = macierzDataMatrix(dane)
      expect(n).toBe(rozmiarDataMatrix(dane))
      expect(pixs).toHaveLength(n * n)
      expect(dekoduj(n, pixs)).toBe(dane)
    })
})

describe('druk', () => {
  it('ZPL: wymuszony rozmiar, wyśrodkowany w polu', () => {
    expect(dataMatrixZpl(100, 200, `U${ID}`, 232)).toBe(`^FO106,206^BXN,11,200,20,20^FDU${ID}^FS`)
    expect(dataMatrixZpl(0, 0, 'U^ab~c\rd', 232)).toBe('^FO2,2^BXN,19,200,12,12^FDUabcd^FS')
    expect(dataMatrixZpl(0, 0, `U${ID}`, 10)).toBe(`^FO0,0^BXN,1,200,20,20^FDU${ID}^FS`)
  })

  it.each([2, 3, 4, 5, 6, 8, 10])('ZPL w śladzie dawnego QR (29 × %i punktów): kwadracik nie mniejszy niż w QR', mag => {
    for (const dane of [`U${ID}`, `SP${ID}`, `SCARTON${ID}`]) {
      const modul = Number(/\^BXN,(\d+),/.exec(dataMatrixZpl(0, 0, dane, 29 * mag))?.[1])
      expect(modul).toBeGreaterThanOrEqual(mag)
    }
  })

  it('SVG: cisza 2 moduły, ostre krawędzie', () => {
    const svg = dataMatrixSvg(`U${ID}`)
    expect(svg).toContain('viewBox="0 0 24 24"')
    expect(svg).toContain('shape-rendering="crispEdges"')
    expect(dataMatrixDataUrl(`U${ID}`).startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
    expect(decodeURIComponent(dataMatrixDataUrl(`U${ID}`).split(',')[1])).toBe(svg)
  })

  it('PDF: białe tło pod kodem i ścieżka od górnej krawędzi', () => {
    const strona = { drawRectangle: vi.fn(), drawSvgPath: vi.fn() }
    rysujDataMatrixPdf(strona as never, `U${ID}`, 10, 130, 60, rgb)
    expect(strona.drawRectangle).toHaveBeenCalledWith(expect.objectContaining({ x: 10, y: 70, width: 60, height: 60 }))
    expect(strona.drawSvgPath).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ x: 10, y: 130, scale: 60 / 24, borderWidth: 0 }))
    const [d] = strona.drawSvgPath.mock.calls[0]
    expect(dataMatrixSvg(`U${ID}`)).toContain(`d="${d}"`)
  })
})
