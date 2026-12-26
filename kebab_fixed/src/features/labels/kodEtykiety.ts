/**
 * Treść i pole ZPL kodu DataMatrix ECC200 — BEZ zależności (18.12.2026).
 *
 * Aplikacje hali (magazyn, masownia) drukują tylko ZPL: Zebra rysuje kod sama,
 * więc nie potrzebują ani bwip-js, ani pdf-lib (przegląd 18.12: ~0,7 MB gz
 * mniej na starcie). Obrazy kodu (SVG, PDF) są w `dataMatrix.ts`.
 *
 * Rozmiar symbolu liczymy sami i WYMUSZAMY go wszędzie (bwip-js i Zebra
 * `^BX…,n,n`), więc podgląd ma dokładnie tyle modułów co wydruk. Liczymy
 * po 1 słowie kodowym na bajt (2 dla bajtu > 127) — tyle zużywa kodowanie
 * ASCII, które zna każdy koder ECC200, więc drukarka zmieści dane w podanym
 * rozmiarze.
 */

import { idZKrotkiego, krotkiZId } from '@/features/scan/kodKrotki'

/** Kwadratowe symbole ECC200: bok → liczba słów kodowych danych. */
const POJEMNOSC: ReadonlyArray<readonly [number, number]> = [
  [10, 3], [12, 5], [14, 8], [16, 12], [18, 18], [20, 22], [22, 30],
  [24, 36], [26, 44], [32, 62], [36, 86], [40, 114], [44, 144],
]

const SKROCONY = /^(U|SP|SCARTON)\|([0-9a-fA-F]{20})$/

/** Treść kodu na wydruku: sztuka → krótki kod (`S00012340`, 26.12.2026),
 *  a starsza `U|<id>` → `U<id>` (też `SP`, `SCARTON`); reszta bez zmian. */
export function kodNaEtykiete(kod: string): string {
  const m = SKROCONY.exec(kod ?? '')
  if (!m) return kod ?? ''
  return (m[1] === 'U' && krotkiZId(m[2])) || `${m[1]}${m[2]}`
}

/** Najmniejszy kwadrat ECC200 mieszczący dane (1 słowo na bajt, 2 dla bajtu > 127). */
export function rozmiarDataMatrix(dane: string): number {
  // Krótki kod: litera + 4 pary cyfr = 5 słów (ASCII pakuje pary cyfr).
  if (idZKrotkiego(dane)) return 12
  let slowa = 0
  for (const b of new TextEncoder().encode(dane)) slowa += b > 127 ? 2 : 1
  const hit = POJEMNOSC.find(([, pojemnosc]) => pojemnosc >= slowa)
  if (!hit) throw new Error(`Za dużo danych na kod DataMatrix: ${slowa} słów kodowych`)
  return hit[0]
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
