import { describe, it, expect } from 'vitest'
import { dostepnyDla, ALL_MODULES, NAV_SECTIONS } from './modules'

describe('moduły tylko dla administratora', () => {
  it('Użytkownicy i uprawnienia — tylko administrator (jak w starym MES: Użytkownicy, Audyt)', () => {
    expect(dostepnyDla('uzytkownicy', 'admin')).toBe(true)
    expect(dostepnyDla('uzytkownicy', 'office')).toBe(false)
    expect(dostepnyDla('uzytkownicy', null)).toBe(false)
  })
  it('pozostałe moduły — każde konto biura', () => {
    for (const m of ALL_MODULES.filter(x => x.key !== 'uzytkownicy')) expect(dostepnyDla(m.key, 'office')).toBe(true)
  })
})

describe('nawigacja boczna', () => {
  it('Rozrachunki w sekcji Sprzedaż, za dokumentami, a za nimi Saldo palet (19.12.2026)', () => {
    const sprzedaz = NAV_SECTIONS.find(s => s.label === 'Sprzedaż')!
    expect(sprzedaz.keys).toEqual(['zamowienia', 'kontrahenci', 'wysylki', 'dokumenty', 'rozrachunki', 'saldo-palet'])
  })
  it('każdy klucz nawigacji to istniejący moduł, bez powtórzeń', () => {
    const klucze = NAV_SECTIONS.flatMap(s => s.keys)
    expect(new Set(klucze).size).toBe(klucze.length)
    for (const k of klucze) expect(ALL_MODULES.some(m => m.key === k)).toBe(true)
  })
})

describe('Kontrahenci (27.11.2026)', () => {
  it('dział jest w PROTRIMA, nie zaślepką', async () => {
    const { W_PROTRIMA, ALL_MODULES: wszystkie } = await import('./modules')
    expect(W_PROTRIMA.has('kontrahenci')).toBe(true)
    expect(wszystkie.find(m => m.key === 'kontrahenci')?.info).toBeUndefined()
  })
})

describe('Karty produkcji HACCP (29.11.2026)', () => {
  it('moduł jest w PROTRIMA, w sekcji Produkcja zaraz po Planie produkcji', async () => {
    const { W_PROTRIMA, ALL_MODULES: wszystkie, NAV_SECTIONS: nav } = await import('./modules')
    expect(W_PROTRIMA.has('karty-pk')).toBe(true)
    expect(wszystkie.find(m => m.key === 'karty-pk')?.label).toBe('Karty produkcji (HACCP)')
    const prod = nav.find(s => s.label === 'Produkcja')!.keys
    expect(prod.indexOf('karty-pk')).toBe(prod.indexOf('plan-produkcji') + 1)
  })
})

describe('Śledzenie partii (29.11.2026)', () => {
  it('moduł jest w PROTRIMA, nie zaślepką', async () => {
    const { W_PROTRIMA, ALL_MODULES: wszystkie } = await import('./modules')
    expect(W_PROTRIMA.has('sledzenie')).toBe(true)
    expect(wszystkie.find(m => m.key === 'sledzenie')?.info).toBeUndefined()
  })
})

describe('Wycofanie z rynku (29.11.2026)', () => {
  it('moduł w sekcji Jakość zaraz po Śledzeniu partii', async () => {
    const { W_PROTRIMA, NAV_SECTIONS: nav } = await import('./modules')
    expect(W_PROTRIMA.has('wycofanie')).toBe(true)
    const j = nav.find(s => s.label === 'Jakość i analiza')!.keys
    expect(j.indexOf('wycofanie')).toBe(j.indexOf('sledzenie') + 1)
  })
})

describe('Inwentaryzacja (20.12.2026)', () => {
  it('moduł jest w PROTRIMA, w sekcji Magazyn na końcu', async () => {
    const { W_PROTRIMA, ALL_MODULES: wszystkie, NAV_SECTIONS: nav } = await import('./modules')
    expect(W_PROTRIMA.has('inwentaryzacja')).toBe(true)
    expect(wszystkie.find(m => m.key === 'inwentaryzacja')?.label).toBe('Inwentaryzacja')
    const mag = nav.find(s => s.label === 'Magazyn')!.keys
    expect(mag[mag.length - 1]).toBe('inwentaryzacja')
  })
})
