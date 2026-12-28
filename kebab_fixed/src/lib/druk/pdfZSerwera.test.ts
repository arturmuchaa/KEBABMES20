import { beforeEach, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ dostepny: vi.fn(), fetchBlob: vi.fn(), openDocument: vi.fn(), drukuj: vi.fn() }))
vi.mock('@/lib/api', () => ({ fetchBlob: m.fetchBlob, openDocument: m.openDocument }))
vi.mock('@/lib/print', () => ({ drukuj: m.drukuj }))
vi.mock('./natywny', () => ({ natywny: { dostepny: m.dostepny } }))
import { drukujPdfZSerwera } from './pdfZSerwera'

const co = { url: '/x/pdf', nazwa: 'Saldo TEST.pdf', rodzaj: 'rozrachunki' as const }
beforeEach(() => { Object.values(m).forEach(f => f.mockReset()); m.fetchBlob.mockResolvedValue(new Blob(['%PDF'])) })

it('PROTRIMA na Windows: okno druku z PDF, bez otwierania pliku', async () => {
  m.dostepny.mockResolvedValue(true)
  const przed = vi.fn(() => expect(m.drukuj).not.toHaveBeenCalled())
  expect(await drukujPdfZSerwera({ ...co, przedOknem: przed })).toBe('okno')
  expect(przed).toHaveBeenCalledOnce()
  expect(m.drukuj).toHaveBeenCalledWith({ rodzaj: 'rozrachunki', tytul: 'Saldo TEST', pdfBase64: btoa('%PDF') })
  expect(m.openDocument).not.toHaveBeenCalled()
})
it('PDF się nie pobrał: okno wyboru nie znika, błąd idzie dalej', async () => {
  m.dostepny.mockResolvedValue(true); m.fetchBlob.mockRejectedValue(new Error('brak sieci'))
  const przed = vi.fn()
  await expect(drukujPdfZSerwera({ ...co, przedOknem: przed })).rejects.toThrow('brak sieci')
  expect(przed).not.toHaveBeenCalled()
})
it('przeglądarka: plik jak dotąd', async () => {
  m.dostepny.mockResolvedValue(false)
  expect(await drukujPdfZSerwera(co)).toBe('plik')
  expect(m.openDocument).toHaveBeenCalledWith('/x/pdf', 'Saldo TEST.pdf')
  expect(m.drukuj).not.toHaveBeenCalled()
})
