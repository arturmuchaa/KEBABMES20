/** Składanie kompletu dokumentów partii w jeden PDF ze spisem na początku. */
import type { PDFFont } from 'pdf-lib'
import type { DokumentTeczki, TeczkaPartii } from '@/lib/api'

const W = 595.28, H = 841.89, M = 48
const NA_PIERWSZEJ = 26, NA_KOLEJNEJ = 30, WIERSZ = 23
type Czcionki = { reg: ArrayBuffer | Uint8Array; bold: ArrayBuffer | Uint8Array }

async function liberation(): Promise<Czcionki> {
  const [{ default: r }, { default: b }] = await Promise.all([import('@/assets/fonts/LiberationSans-Regular.ttf?url'), import('@/assets/fonts/LiberationSans-Bold.ttf?url')])
  const [reg, bold] = await Promise.all([r, b].map(u => fetch(u).then(x => x.arrayBuffer())))
  return { reg, bold }
}

/** Tekst przycięty do szerokości; pełna nazwa i tak jest na samym dokumencie. */
const zmiesc = (t: string, f: PDFFont, rozmiar: number, szer: number) => {
  if (f.widthOfTextAtSize(t, rozmiar) <= szer) return t
  let s = t
  while (s && f.widthOfTextAtSize(`${s}…`, rozmiar) > szer) s = s.slice(0, -1)
  return `${s.trimEnd()}…`
}

export interface OpcjeZlozenia {
  tytul: string; zaklad: string; data: string
  pobierz: (d: DokumentTeczki) => Promise<Blob>
  /** CMR wchodzi do spisu samym numerem; podpisany egzemplarz jest w biurze. */
  cmr?: TeczkaPartii['cmr']
  onPostep?: (gotowe: number) => void; czcionki?: Czcionki
}

/**
 * Jeden dokument, którego nie da się przygotować, zatrzymuje całość z jego nazwą:
 * komplet dla kontroli nie może po cichu wyjść niepełny.
 */
export async function zlozTeczke(dokumenty: DokumentTeczki[], o: OpcjeZlozenia): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await import('pdf-lib')
  const wczytaj = async (d: DokumentTeczki) => {
    const b = await o.pobierz(d), bajty = await new Response(b).arrayBuffer()
    if (b.type === 'image/jpeg' || b.type === 'image/png') {
      const p = await PDFDocument.create(), img = b.type === 'image/png' ? await p.embedPng(bajty) : await p.embedJpg(bajty)
      const s = Math.min((W - 40) / img.width, (H - 40) / img.height), w = img.width * s, h = img.height * s
      p.addPage([W, H]).drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h })
      return p
    }
    const p = await PDFDocument.load(bajty, { updateMetadata: false })
    // Strona wydruku wpisuje tytuł dopiero, gdy jest kompletna.
    if (d.tytul && p.getTitle() !== d.tytul) throw new Error('dokument przyszedł niekompletny')
    return p
  }
  const zrodla: Awaited<ReturnType<typeof wczytaj>>[] = new Array(dokumenty.length)
  let nastepny = 0, gotowe = 0, stop = false
  const pracuj = async () => {
    while (!stop && nastepny < dokumenty.length) {
      const i = nastepny++, d = dokumenty[i]
      try { zrodla[i] = await wczytaj(d).catch(() => wczytaj(d)) }
      catch (e) { stop = true; throw new Error(`${d.nazwa}: ${e instanceof Error ? e.message : 'błąd'}`) }
      o.onPostep?.(++gotowe)
    }
  }
  await Promise.all([pracuj(), pracuj(), pracuj()])

  const out = await PDFDocument.create()
  out.registerFontkit((await import('@pdf-lib/fontkit')).default)
  const f = o.czcionki ?? await liberation()
  const reg = await out.embedFont(f.reg, { subset: true }), bold = await out.embedFont(f.bold, { subset: true })
  const czarny = rgb(0, 0, 0), szary = rgb(.36, .39, .43), linia = rgb(.83, .85, .87)
  const wiersze = [...dokumenty.map((d, i) => ({ nazwa: d.nazwa, opis: d.opis, stron: zrodla[i].getPageCount() })),
    ...(o.cmr ?? []).map(c => ({ nazwa: `CMR ${c.numer}, podpisany egzemplarz w biurze`, opis: c.opis, stron: 0 }))]
  const stronSpisu = 1 + Math.max(0, Math.ceil((wiersze.length - NA_PIERWSZEJ) / NA_KOLEJNEJ))
  let strona = stronSpisu + 1, kartka = out.addPage([W, H]), y = H - M - 16, na = 0, limit = NA_PIERWSZEJ
  kartka.drawText(zmiesc(o.tytul, bold, 19, W - 2 * M), { x: M, y, size: 19, font: bold, color: czarny })
  kartka.drawText(zmiesc([o.zaklad, `przygotowano ${o.data}`].filter(Boolean).join(', '), reg, 9.5, W - 2 * M), { x: M, y: y - 18, size: 9.5, font: reg, color: szary })
  y -= 52
  const naglowek = () => {
    kartka.drawText('Dokument', { x: M, y, size: 8.5, font: reg, color: szary })
    kartka.drawText('Strona', { x: W - M - reg.widthOfTextAtSize('Strona', 8.5), y, size: 8.5, font: reg, color: szary })
    kartka.drawLine({ start: { x: M, y: y - 6 }, end: { x: W - M, y: y - 6 }, thickness: .8, color: czarny }); y -= 20
  }
  naglowek()
  wiersze.forEach(d => {
    if (na === limit) { kartka = out.addPage([W, H]); y = H - M - 10; na = 0; limit = NA_KOLEJNEJ; naglowek() }
    const nr = d.stron ? String(strona) : ''
    kartka.drawText(zmiesc(d.nazwa, bold, 9.5, 270), { x: M, y, size: 9.5, font: bold, color: czarny })
    kartka.drawText(zmiesc(d.opis, reg, 8.5, 185), { x: M + 280, y, size: 8.5, font: reg, color: szary })
    kartka.drawText(nr, { x: W - M - reg.widthOfTextAtSize(nr, 9.5), y, size: 9.5, font: reg, color: czarny })
    kartka.drawLine({ start: { x: M, y: y - 7 }, end: { x: W - M, y: y - 7 }, thickness: .5, color: linia })
    y -= WIERSZ; na++; strona += d.stron
  })
  for (const z of zrodla) for (const s of await out.copyPages(z, z.getPageIndices())) out.addPage(s)
  out.setTitle(o.tytul)
  return out.save()
}
