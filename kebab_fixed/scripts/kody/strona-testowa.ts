/**
 * Strona testowa dla hali: dzisiejszy QR obok DataMatrix (18.12.2026).
 *
 *   npx vite-node scripts/kody/strona-testowa.ts <katalog>
 *
 * Zapisuje `strona-testowa-A4.pdf` (drukarka A4, skala 100 %) i
 * `etykieta-testowa-100x150.zpl` (Zebra GC420t, 203 dpi). Treści kodów są
 * fikcyjne, ale mają dokładnie kształt i długość prawdziwych. Opcje QR są
 * tu przepisane z dawnych `UNIT_QR_OPTIONS` / `CARTON_QR_OPTIONS`, żeby
 * porównanie przetrwało ich usunięcie z programu.
 */
import fs from 'node:fs'
import path from 'node:path'
import QRCode from 'qrcode'
import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, rgb } from 'pdf-lib'
import { dataMatrixZpl, kodNaEtykiete, rysujDataMatrixPdf } from '../../src/features/labels/dataMatrix'
import { mmToDots } from '../../src/features/zebra/composeZpl'

const katalog = process.argv.at(-1) ?? '.'
const SZTUKA = 'U|7f3a9c2e5b1d4f6a8c0e'
const PALETA_MIESA = 'SP|2b8d4f6a0c1e3a5c7e9b'
const KARTON = 'SCARTON|5e7a9c1b3d5f7a9c1e3b'
const KARTKA = 'PAL|3c9e1a7b5d2f4a6c8e0b|12\r'
const QR_SZTUKA = { errorCorrectionLevel: 'H' as const, margin: 4, width: 1000 }
const QR_KARTKA = { errorCorrectionLevel: 'Q' as const, margin: 4, scale: 20 }

const MM = 72 / 25.4
const W = 595.28, H = 841.89

async function a4(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  pdf.registerFontkit(fontkit)
  const font = await pdf.embedFont(fs.readFileSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
  const pogr = await pdf.embedFont(fs.readFileSync('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'))
  const s = pdf.addPage([W, H])
  const tekst = (t: string, xMm: number, yMm: number, size: number, f = font) =>
    s.drawText(t, { x: xMm * MM, y: H - yMm * MM - size, size, font: f, color: rgb(0, 0, 0) })

  const qr = async (id: string, dane: string, opcje: object, xMm: number, yMm: number, bokMm: number, opis: string) => {
    const img = await pdf.embedPng(await QRCode.toBuffer(dane, opcje))
    s.drawImage(img, { x: xMm * MM, y: H - (yMm + bokMm) * MM, width: bokMm * MM, height: bokMm * MM })
    tekst(`${id} · ${opis}`, xMm, yMm + bokMm + 1.5, 8, pogr)
  }
  const dm = (id: string, dane: string, xMm: number, yMm: number, bokMm: number, opis: string) => {
    rysujDataMatrixPdf(s, kodNaEtykiete(dane), xMm * MM, H - yMm * MM, bokMm * MM, rgb)
    tekst(`${id} · ${opis}`, xMm, yMm + bokMm + 1.5, 8, pogr)
  }

  tekst('Strona testowa kodów — QR (dziś) i DataMatrix (nowy)', 15, 12, 15, pogr)
  tekst('Drukuj w skali 100 % (bez „Dopasuj do strony”). Skanuj skanerem DS2278 z różnych odległości', 15, 20, 9)
  tekst('i zapisz, które kody łapie od razu (np. „A1 trzeba celować, A2 od razu z 40 cm”).', 15, 25, 9)

  tekst('A. Etykieta sztuki A4 (treść: U + 20 znaków)', 15, 34, 11, pogr)
  await qr('A1', SZTUKA, QR_SZTUKA, 15, 42, 29, 'QR dziś 29 mm')
  dm('A2', SZTUKA, 55, 42, 29, 'DataMatrix 29 mm')
  dm('A3', SZTUKA, 95, 42, 20, 'DataMatrix 20 mm')
  dm('A4', SZTUKA, 128, 42, 15, 'DataMatrix 15 mm')
  await qr('A5', SZTUKA, QR_SZTUKA, 15, 82, 35, 'QR dziś 35 mm')
  dm('A6', SZTUKA, 60, 82, 35, 'DataMatrix 35 mm')

  tekst('B. Kartka palety (treść: PAL|zamówienie|nr + Enter)', 15, 132, 11, pogr)
  await qr('B1', KARTKA, QR_KARTKA, 15, 140, 60, 'QR dziś 60 mm')
  dm('B2', KARTKA, 82, 140, 60, 'DataMatrix 60 mm')
  dm('B3', KARTKA, 150, 140, 40, 'DataMatrix 40 mm')

  tekst('Kody są fikcyjne: skanuj do Notatnika — widać wtedy dokładnie, co skaner wysłał. MES odpowie „nie znaleziono”.', 15, 212, 8)
  tekst(`A: ${kodNaEtykiete(SZTUKA)} (QR: ${SZTUKA})    B: ${KARTKA.trim()} + Enter`, 15, 217, 8)
  return pdf.save()
}

function zebra(): string {
  const d = (mm: number) => mmToDots(mm, 203)
  const napis = (t: string, xMm: number, yMm: number, hMm: number) => `^FO${d(xMm)},${d(yMm)}^A0N,${d(hMm)},${d(hMm)}^FD${t}^FS`
  const qr = (dane: string, xMm: number, yMm: number, m: number) => `^FO${d(xMm)},${d(yMm)}^BQN,2,${m}^FDQA,${dane}^FS`
  return [
    '^XA', '^CI28', `^PW${d(100)}`, `^LL${d(150)}`, '^LH0,0', '^LT0', '^MNY', '^MTD', '^LS0',
    napis('TEST KODÓW — lewa: QR dziś, prawa: DataMatrix', 4, 3, 3.6),
    napis('1 SZTUKA 100×150 (29 mm)', 4, 9, 3.2),
    qr(SZTUKA, 6, 14, 8),
    dataMatrixZpl(d(55), d(14), kodNaEtykiete(SZTUKA), d(29)),
    napis('2 MASOWNIA (18 mm)', 4, 49, 3.2),
    qr(PALETA_MIESA, 6, 54, 5),
    dataMatrixZpl(d(55), d(54), kodNaEtykiete(PALETA_MIESA), d(18)),
    napis('3 STARY PROJEKT ZEBRY (11 mm)', 4, 78, 3.2),
    qr(SZTUKA, 6, 83, 3),
    dataMatrixZpl(d(55), d(83), kodNaEtykiete(SZTUKA), 29 * 3),
    napis('4 WAGA MROŹNIA (32 mm)', 4, 100, 3.2),
    qr(KARTON, 6, 105, 6),
    dataMatrixZpl(d(57), d(107), kodNaEtykiete(KARTON), d(28)),
    '^XZ',
  ].join('\n')
}

fs.mkdirSync(katalog, { recursive: true })
fs.writeFileSync(path.join(katalog, 'strona-testowa-A4.pdf'), await a4())
fs.writeFileSync(path.join(katalog, 'etykieta-testowa-100x150.zpl'), zebra())
console.log(`zapisano w ${katalog}`)
