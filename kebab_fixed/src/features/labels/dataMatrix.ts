/**
 * Kod DataMatrix ECC200 na etykietach i kartkach palet (18.12.2026).
 *
 * Skaner DS2278 źle czytał małe QR (29×29–33×33 modułów, na A4 poziom H).
 * Ta sama treść w DataMatrix to 20×20 albo 22×22 — w tym samym miejscu
 * na wydruku kwadraciki są wyraźnie większe. Dane w kodzie bez `|` tam,
 * gdzie parsery skanów i tak go nie potrzebują (`U`, `SP`, `SCARTON`);
 * `PAL|zam|nr` zostaje, bo parser palety wymaga separatora.
 *
 * Obrazy kodu (macierz z bwip-js, SVG, PDF). Treść kodu, rozmiar symbolu
 * i pole ZPL są w `kodEtykiety.ts` (bez zależności) — stąd tylko re-eksport.
 */
import bwipjs from 'bwip-js/browser'
import type { Color, PDFPage } from 'pdf-lib'
import { rozmiarDataMatrix } from './kodEtykiety'

export { dataMatrixZpl, kodNaEtykiete, rozmiarDataMatrix } from './kodEtykiety'

/** Biała strefa ciszy w obrazach (SVG, PDF) — modułów z każdej strony. */
export const CISZA_DM = 2

/** Cisza dla symbolu `n`×`n`: przy 12×12 (krótki kod sztuki, 26.12.2026)
 *  wystarcza wymagany przez ECC200 jeden moduł — i tak jest szerszy (mm) niż
 *  dawne dwa, a kwadraciki rosną o ~70 % zamiast 50 %. */
export const ciszaDm = (n: number): number => (n <= 12 ? 1 : CISZA_DM)

/** Moduły symbolu wiersz po wierszu (`1` = ciemny), w rozmiarze z `rozmiarDataMatrix`. */
export function macierzDataMatrix(dane: string): { n: number; pixs: number[] } {
  const n = rozmiarDataMatrix(dane)
  const [sym] = bwipjs.raw('datamatrix', dane, `columns=${n} rows=${n}`) as Array<{ pixs: number[]; pixx: number }>
  if (!sym || sym.pixx !== n) throw new Error(`DataMatrix: oczekiwano ${n}×${n}`)
  return { n, pixs: Array.from(sym.pixs) }
}

/** Ścieżka SVG w jednostkach modułu, przesunięta o strefę ciszy; `N` = bok z ciszą. */
function sciezka(dane: string): { N: number; d: string } {
  const { n, pixs } = macierzDataMatrix(dane)
  const cisza = ciszaDm(n)
  let d = ''
  for (let y = 0; y < n; y++) {
    let x = 0
    while (x < n) {
      if (!pixs[y * n + x]) { x++; continue }
      let k = x
      while (k < n && pixs[y * n + k]) k++
      d += `M${x + cisza} ${y + cisza}h${k - x}v1h-${k - x}z`
      x = k
    }
  }
  return { N: n + 2 * cisza, d }
}

export function dataMatrixSvg(dane: string): string {
  const { N, d } = sciezka(dane)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${N} ${N}" shape-rendering="crispEdges">`
    + `<rect width="${N}" height="${N}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`
}

export function dataMatrixDataUrl(dane: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(dataMatrixSvg(dane))}`
}

/**
 * Kod w PDF (pdf-lib): białe tło i moduły wektorowo. `(x, yGora)` = lewy-górny
 * róg w pt (pdf-lib liczy y od dołu strony), `bok` obejmuje strefę ciszy.
 * `rgb` podaje wołający z leniwie wczytanego pdf-lib — ten moduł nie może go
 * importować, bo wciągnąłby pdf-lib do paczki startowej (przegląd 18.12).
 */
export function rysujDataMatrixPdf(
  strona: Pick<PDFPage, 'drawRectangle' | 'drawSvgPath'>, dane: string, x: number, yGora: number, bok: number,
  rgb: (r: number, g: number, b: number) => Color,
): void {
  const { N, d } = sciezka(dane)
  strona.drawRectangle({ x, y: yGora - bok, width: bok, height: bok, color: rgb(1, 1, 1) })
  strona.drawSvgPath(d, { x, y: yGora, scale: bok / N, color: rgb(0, 0, 0), borderWidth: 0 })
}
