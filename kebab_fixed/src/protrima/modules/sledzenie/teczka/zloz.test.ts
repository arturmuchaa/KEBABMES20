import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import type { DokumentTeczki } from '@/lib/api'
import { zlozTeczke } from './zloz'

const cz = (n: string) => readFileSync(`src/assets/fonts/LiberationSans-${n}.ttf`)
const czcionki = { reg: cz('Regular'), bold: cz('Bold') }
const dok = (i: number, tytul: string | null = null): DokumentTeczki =>
  ({ grupa: 'Wydanie', klucz: `d${i}`, nazwa: `Dokument próbny ${i}`, opis: 'Żółć Testowa', url: `/d${i}`, tytul, domyslnie: true })
const pdf = async (stron: number, tytul?: string) => {
  const p = await PDFDocument.create(); for (let i = 0; i < stron; i++) p.addPage([100 + i, 200]); if (tytul) p.setTitle(tytul)
  return new Blob([(await p.save()).slice().buffer as ArrayBuffer], { type: 'application/pdf' })
}
const o = { tytul: 'Dokumentacja partii 951/26', zaklad: 'Zakład Testowy', data: '25.12.2026', czcionki }

describe('Komplet dokumentów w jednym PDF', () => {
  it('spis na początku, potem dokumenty w kolejności listy', async () => {
    const postep: number[] = []
    const out = await PDFDocument.load(await zlozTeczke([dok(1), dok(2)], { ...o, pobierz: d => pdf(d.klucz === 'd1' ? 2 : 1), onPostep: n => postep.push(n) }))
    expect(out.getPages().map(p => Math.round(p.getWidth()))).toEqual([595, 100, 101, 100])
    expect(out.getTitle()).toBe('Dokumentacja partii 951/26'); expect(postep).toEqual([1, 2])
  })
  it('CMR ma cztery te same kopie: wchodzi jedna', async () => {
    const out = await PDFDocument.load(await zlozTeczke([{ ...dok(1), stron: 1 }, dok(2)], { ...o, pobierz: d => pdf(d.klucz === 'd1' ? 4 : 2) }))
    expect(out.getPageCount()).toBe(4)
  })
  it('długa lista dostaje drugą kartkę spisu', async () => {
    const out = await PDFDocument.load(await zlozTeczke(Array.from({ length: 27 }, (_, i) => dok(i)), { ...o, pobierz: () => pdf(1) }))
    expect(out.getPageCount()).toBe(29)
  })
  it('zdjęcie skanu staje się kartką A4', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const out = await PDFDocument.load(await zlozTeczke([dok(1)], { ...o, pobierz: async () => new Blob([png], { type: 'image/png' }) }))
    expect(out.getPageCount()).toBe(2)
  })
  it('niekompletny dokument: druga próba, potem błąd z jego nazwą zamiast niepełnego kompletu', async () => {
    const pobierz = vi.fn(() => pdf(1, 'localhost'))
    await expect(zlozTeczke([dok(1, 'WZ/1/12/26')], { ...o, pobierz })).rejects.toThrow(/Dokument próbny 1: .*niekompletny/)
    expect(pobierz).toHaveBeenCalledTimes(2)
    await expect(zlozTeczke([dok(1, 'WZ/1/12/26')], { ...o, pobierz: () => pdf(1, 'WZ/1/12/26') })).resolves.toBeTruthy()
  })
})
