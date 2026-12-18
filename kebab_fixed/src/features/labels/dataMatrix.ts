/**
 * Kod DataMatrix ECC200 na etykietach i kartkach palet (18.12.2026).
 *
 * Skaner DS2278 źle czytał małe QR (29×29–33×33 modułów, na A4 poziom H).
 * Ta sama treść w DataMatrix to 20×20 albo 22×22 — w tym samym miejscu
 * na wydruku kwadraciki są wyraźnie większe. Dane w kodzie bez `|` tam,
 * gdzie parsery skanów i tak go nie potrzebują (`U`, `SP`, `SCARTON`);
 * `PAL|zam|nr` zostaje, bo parser palety wymaga separatora.
 *
 * Rozmiar symbolu liczymy sami i WYMUSZAMY go wszędzie (bwip-js i Zebra
 * `^BX…,n,n`), więc podgląd ma dokładnie tyle modułów co wydruk. Liczymy
 * po 1 słowie kodowym na bajt (2 dla bajtu > 127) — górna granica dla każdego
 * kodera, więc drukarka zawsze zmieści dane w podanym rozmiarze.
 */
import bwipjs from 'bwip-js/browser'
import { rgb, type PDFPage } from 'pdf-lib'

/** Biała strefa ciszy w obrazach (SVG, PDF) — modułów z każdej strony. */
export const CISZA_DM = 2

/** Kwadratowe symbole ECC200: bok → liczba słów kodowych danych. */
const POJEMNOSC: ReadonlyArray<readonly [number, number]> = [
  [10, 3], [12, 5], [14, 8], [16, 12], [18, 18], [20, 22], [22, 30],
  [24, 36], [26, 44], [32, 62], [36, 86], [40, 114], [44, 144],
]

const SKROCONY = /^(U|SP|SCARTON)\|([0-9a-fA-F]{20})$/

/** Treść kodu na wydruku: `U|<id>` → `U<id>` (też `SP`, `SCARTON`); reszta bez zmian. */
export function kodNaEtykiete(kod: string): string {
  const m = SKROCONY.exec(kod ?? '')
  return m ? `${m[1]}${m[2]}` : (kod ?? '')
}

/** Najmniejszy kwadrat ECC200 mieszczący dane (1 słowo na bajt, 2 dla bajtu > 127). */
export function rozmiarDataMatrix(dane: string): number {
  let slowa = 0
  for (const b of new TextEncoder().encode(dane)) slowa += b > 127 ? 2 : 1
  const hit = POJEMNOSC.find(([, pojemnosc]) => pojemnosc >= slowa)
  if (!hit) throw new Error(`Za dużo danych na kod DataMatrix: ${slowa} słów kodowych`)
  return hit[0]
}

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
  let d = ''
  for (let y = 0; y < n; y++) {
    let x = 0
    while (x < n) {
      if (!pixs[y * n + x]) { x++; continue }
      let k = x
      while (k < n && pixs[y * n + k]) k++
      d += `M${x + CISZA_DM} ${y + CISZA_DM}h${k - x}v1h-${k - x}z`
      x = k
    }
  }
  return { N: n + 2 * CISZA_DM, d }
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
 * Pole `^BX` Zebry: symbol wypełnia kwadrat `poleDots` (całe dots na moduł),
 * wyśrodkowany; rozmiar wymuszony. Dane bez `^`, `~` i znaków sterujących.
 */
export function dataMatrixZpl(xDots: number, yDots: number, dane: string, poleDots: number): string {
  // eslint-disable-next-line no-control-regex
  const czyste = (dane ?? '').replace(/[\^~\u0000-\u001f\u007f]/g, '')
  const n = rozmiarDataMatrix(czyste)
  const m = Math.max(1, Math.floor(poleDots / n))
  const inset = Math.max(0, Math.floor((poleDots - n * m) / 2))
  return `^FO${xDots + inset},${yDots + inset}^BXN,${m},200,${n},${n}^FD${czyste}^FS`
}

/**
 * Kod w PDF (pdf-lib): białe tło i moduły wektorowo. `(x, yGora)` = lewy-górny
 * róg w pt (pdf-lib liczy y od dołu strony), `bok` obejmuje strefę ciszy.
 */
export function rysujDataMatrixPdf(
  strona: Pick<PDFPage, 'drawRectangle' | 'drawSvgPath'>, dane: string, x: number, yGora: number, bok: number,
): void {
  const { N, d } = sciezka(dane)
  strona.drawRectangle({ x, y: yGora - bok, width: bok, height: bok, color: rgb(1, 1, 1) })
  strona.drawSvgPath(d, { x, y: yGora, scale: bok / N, color: rgb(0, 0, 0), borderWidth: 0 })
}
