// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const n = vi.hoisted(() => ({ drukarki: vi.fn(), czytajPlik: vi.fn(), mozliwosci: vi.fn(), ustawOpcje: vi.fn(), drukujPdf: vi.fn() }))
const fetchBlob = vi.hoisted(() => vi.fn())
vi.mock('./natywny', () => ({ natywny: n }))
vi.mock('@/lib/api', () => ({ BASE: 'http://serwer/api', fetchBlob, blobToBase64: async () => 'UERG' }))
import { doZlecenia, drukarkaNaTelefon, drukujZlecenie } from './zdalny'

const PSK = '{http://schemas.microsoft.com/windows/2003/08/printing/printschemakeywords}', KM = '{http://www.konicaminolta.com/x}'
const zasobnik = { id: `${PSK}JobInputBin`, nazwa: 'Zasobnik', wybrana: null, opcje: [{ id: `${KM}Tray1`, nazwa: 'Zasobnik 1' }, { id: `${KM}Tray3`, nazwa: 'Zasobnik 3' }] }
const kolor = { id: `${PSK}PageOutputColor`, nazwa: 'Kolor', wybrana: null, opcje: [{ id: `${PSK}Color`, nazwa: 'Kolor' }, { id: `${PSK}Monochrome`, nazwa: 'Czarno-biały' }] }
const zapis = (dokumenty: object) => n.czytajPlik.mockResolvedValue(JSON.stringify({ dokumenty }))
const zl = (o = {}) => ({ id: 'z1', proba: 1, rodzaj: 'wz' as const, tytul: 'WZ/1/01/27', url: '/wz/w1/pdf', kopie: 2, zlecil: 'Artur', ...o })

beforeEach(() => {
  vi.clearAllMocks()
  n.drukarki.mockResolvedValue([{ nazwa: 'ZEBRA', domyslna: true }, { nazwa: 'KONICA', domyslna: false }])
  n.mozliwosci.mockImplementation(async (_d: string, t: string | null) => ({ funkcje: [{ ...zasobnik, wybrana: t ? `${KM}Tray3` : null }, kolor], ticket: t ?? 'nowy', kopieMax: 99, zasobnikDomyslny: [`${PSK}JobInputBin`, `${KM}Tray1`] }))
  n.ustawOpcje.mockImplementation(async (t: string, f: string, o: string) => `${t}+${o}`)
  n.drukujPdf.mockResolvedValue(1); fetchBlob.mockResolvedValue(new Blob(['x']))
})

describe('druk zlecenia z telefonu', () => {
  it('bierze zapamiętane ustawienia tego rodzaju dokumentu, a kopie z telefonu', async () => {
    zapis({ wz: { drukarka: 'KONICA', ticket: 'moj-wz', kopie: 5 } })
    expect(await drukujZlecenie(zl())).toEqual({ drukarka: 'KONICA', zasobnik: 'Zasobnik 3', stron: 1 })
    expect(fetchBlob).toHaveBeenCalledWith('http://serwer/api/wz/w1/pdf')
    expect(n.drukujPdf).toHaveBeenCalledWith({ drukarka: 'KONICA', pdfBase64: 'UERG', ticket: 'moj-wz', kopie: 2, tytul: 'WZ/1/01/27' })
  })
  it('rodzaj bez ustawień: drukarka innych dokumentów, zasobnik 1, czarno-biało, nigdy domyślna Zebra', async () => {
    zapis({ inne: { drukarka: 'KONICA', ticket: 'x', kopie: 1 }, etykiety: { drukarka: 'ZEBRA', ticket: 'z', kopie: 1 } })
    expect(await drukujZlecenie(zl({ rodzaj: 'hdi' }))).toMatchObject({ drukarka: 'KONICA', zasobnik: 'Zasobnik 1' })
    expect(n.drukujPdf).toHaveBeenCalledWith(expect.objectContaining({ drukarka: 'KONICA', ticket: `nowy+${KM}Tray1+${PSK}Monochrome` }))
  })
  it('komputer, który jeszcze nic nie drukował, mówi co zrobić i nic nie drukuje', async () => {
    zapis({ etykiety: { drukarka: 'ZEBRA', ticket: 'z', kopie: 1 } })
    await expect(drukujZlecenie(zl())).rejects.toThrow('Wydrukuj na tym komputerze jeden dokument z PROTRIMY')
    expect(n.drukujPdf).not.toHaveBeenCalled(); expect(await drukarkaNaTelefon()).toBe('')
  })
  it('odłączona drukarka: powód z nazwą, bez zamiany na inną', async () => {
    zapis({ wz: { drukarka: 'STARA', ticket: 'x', kopie: 1 }, faktura: { drukarka: 'KONICA', ticket: 'y', kopie: 1 } })
    await expect(drukujZlecenie(zl())).rejects.toThrow('Drukarka „STARA” jest niedostępna')
    expect(n.drukujPdf).not.toHaveBeenCalled(); expect(await drukarkaNaTelefon()).toBe('KONICA')
  })
})

it('papier z telefonu → zlecenie: adres bez serwera i rodzaj dla właściwego zasobnika', () => {
  const p = (etykieta: string, numer: string, url: string, kopie?: number) => doZlecenia({ etykieta, numer, url: `http://serwer/api${url}`, kopie })
  expect(p('Faktura', 'FS 1/01/2027', '/faktury-subiekt/f/pdf', 2)).toEqual({ rodzaj: 'faktura', tytul: 'Faktura FS 1/01/2027', url: '/faktury-subiekt/f/pdf', kopie: 2 })
  expect(p('WM (wewnętrzny)', 'WM/1/01/27', '/wz/m/pdf')).toEqual({ rodzaj: 'wm', tytul: 'WM/1/01/27', url: '/wz/m/pdf', kopie: 1 })
  expect(p('WZ', 'WZ/1/01/27', '/wz/w/pdf')).toMatchObject({ rodzaj: 'wz', tytul: 'WZ/1/01/27' })
  expect(p('HDI do faktury', '5/01/27', '/hdi/h/pdf')).toMatchObject({ rodzaj: 'hdi', tytul: 'HDI do faktury 5/01/27' })
  expect(p('CMR na drogę', '3/01/27', '/cmr/c/pdf')).toMatchObject({ rodzaj: 'cmr' })
  expect(p('WZ na palety', 'PAL/1', '/containers/docs/d/pdf')).toMatchObject({ rodzaj: 'wz-pojemniki' })
  expect(p('Saldo', '', '/rozliczenia/klient/k/zestawienie/pdf?na_dzien=2027-01-02')).toMatchObject({ rodzaj: 'rozrachunki', tytul: 'Saldo' })
})
