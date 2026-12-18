#!/usr/bin/env node
/**
 * Odczyt kodu DataMatrix z wydruku (PDF lub PNG) — sprawdzenie, że to, co
 * drukujemy, da się zeskanować (18.12.2026).
 *
 *   node scripts/kody/dekoduj.mjs <plik.pdf|plik.png> [x y w h]
 *
 * PDF → pierwsza strona przez `pdftoppm -r 300`. Okno `x y w h` (px przy
 * 300 dpi) przycina obraz do okolic kodu: zxing nie znajduje małego
 * DataMatrix na całej stronie A4. Wypisuje JSON z treścią albo NIE ODCZYTANO.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { BinaryBitmap, DataMatrixReader, DecodeHintType, HybridBinarizer, RGBLuminanceSource } from '@zxing/library'

const [plik, ...okno] = process.argv.slice(2)
if (!plik) { console.error('użycie: dekoduj.mjs <plik.pdf|png> [x y w h]'); process.exit(2) }

let png = plik
if (plik.toLowerCase().endsWith('.pdf')) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dekoduj-'))
  execFileSync('pdftoppm', ['-r', '300', '-png', '-singlefile', '-f', '1', '-l', '1', plik, path.join(tmp, 'strona')])
  png = path.join(tmp, 'strona.png')
}
const obraz = PNG.sync.read(fs.readFileSync(png))
const [x0, y0, w, h] = okno.length === 4 ? okno.map(Number) : [0, 0, obraz.width, obraz.height]
const lum = new Uint8ClampedArray(w * h)
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const i = 4 * ((y0 + y) * obraz.width + (x0 + x))
  lum[y * w + x] = (obraz.data[i] * 299 + obraz.data[i + 1] * 587 + obraz.data[i + 2] * 114) / 1000
}
try {
  const bmp = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum, w, h)))
  console.log(JSON.stringify(new DataMatrixReader().decode(bmp, new Map([[DecodeHintType.TRY_HARDER, true]])).getText()))
} catch {
  console.log('NIE ODCZYTANO')
  process.exit(1)
}
