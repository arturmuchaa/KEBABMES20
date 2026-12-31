import { describe, it, expect } from 'vitest'
import { dostepnyDla, ALL_MODULES, NAV_DZIALY, dzialModulu } from './modules'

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

describe('nawigacja boczna — działy (24.12.2026)', () => {
  it('najwyżej 11 pozycji pod Pulpitem; nowy moduł wchodzi do działu, a nie na wierzch', () => {
    expect(NAV_DZIALY.map(d => d.label)).toEqual(['Zamówienia', 'Klienci', 'Wysyłka', 'Faktury', 'Planowanie', 'Produkcja', 'Magazyn', 'Receptury i etykiety', 'Jakość', 'Pracownicy', 'Raporty'])
  })
  it('nic nie zniknęło: każdy moduł z dawnego paska jest w dokładnie jednym dziale', () => {
    const dawne = ['zamowienia', 'kontrahenci', 'wysylki', 'dokumenty', 'rozrachunki', 'saldo-palet', 'planowanie', 'zamkniecie-dnia', 'bilans-dnia', 'plan-produkcji', 'karty-pk', 'plan-masowania', 'rozbior', 'masowanie', 'realizacja', 'receptury', 'etykiety', 'przyjecia', 'surowce', 'magazyn-wg', 'palety', 'inwentaryzacja', 'sledzenie', 'wycofanie', 'haccp', 'raporty']
    const klucze = NAV_DZIALY.flatMap(d => d.keys)
    expect([...klucze].sort()).toEqual([...dawne, 'faktury', 'inne-towary', 'opakowania', 'godziny', 'wyplaty', 'pracownicy', 'wyrob-ruch'].sort())
    for (const k of klucze) expect(ALL_MODULES.some(m => m.key === k)).toBe(true)
  })
  it('dzialModulu znajduje dział', () => {
    expect(dzialModulu('magazyn-wg')?.label).toBe('Magazyn')
    expect(dzialModulu('pulpit')).toBeUndefined()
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
  it('moduł jest w PROTRIMA, w dziale Jakość', async () => {
    const { W_PROTRIMA, ALL_MODULES: wszystkie, NAV_DZIALY: nav } = await import('./modules')
    expect(W_PROTRIMA.has('karty-pk')).toBe(true)
    expect(wszystkie.find(m => m.key === 'karty-pk')?.label).toBe('Karty produkcji (HACCP)')
    expect(nav.find(s => s.label === 'Jakość')!.keys).toContain('karty-pk')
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
    const { W_PROTRIMA, NAV_DZIALY: nav } = await import('./modules')
    expect(W_PROTRIMA.has('wycofanie')).toBe(true)
    const j = nav.find(s => s.label === 'Jakość')!.keys
    expect(j.indexOf('wycofanie')).toBe(j.indexOf('sledzenie') + 1)
  })
})

describe('Inwentaryzacja (20.12.2026)', () => {
  it('moduł jest w PROTRIMA, w sekcji Magazyn na końcu', async () => {
    const { W_PROTRIMA, ALL_MODULES: wszystkie, NAV_DZIALY: nav } = await import('./modules')
    expect(W_PROTRIMA.has('inwentaryzacja')).toBe(true)
    expect(wszystkie.find(m => m.key === 'inwentaryzacja')?.label).toBe('Inwentaryzacja')
    const mag = nav.find(s => s.label === 'Magazyn')!.keys
    expect(mag[mag.length - 1]).toBe('inwentaryzacja')
  })
})
