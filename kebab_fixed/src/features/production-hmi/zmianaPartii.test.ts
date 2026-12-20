import { describe, it, expect, beforeEach } from 'vitest'
import { sprawdzZmianePartii, KLUCZ_PARTII } from './zmianaPartii'

class Pamiec implements Storage {
  private m = new Map<string, string>()
  get length() { return this.m.size }
  clear() { this.m.clear() }
  getItem(k: string) { return this.m.get(k) ?? null }
  key(i: number) { return [...this.m.keys()][i] ?? null }
  removeItem(k: string) { this.m.delete(k) }
  setItem(k: string, v: string) { this.m.set(k, v) }
}

describe('sprawdzZmianePartii', () => {
  let p: Pamiec
  beforeEach(() => { p = new Pamiec() })

  it('pierwszy skan bez zapamiętanej partii → null, zapisuje partię', () => {
    expect(sprawdzZmianePartii('778', p)).toBeNull()
    expect(p.getItem(KLUCZ_PARTII)).toBe('778')
  })
  it('ta sama partia → null', () => {
    sprawdzZmianePartii('778', p)
    expect(sprawdzZmianePartii('778', p)).toBeNull()
  })
  it('zmiana 778 → 779 zwraca obie, kolejna 779 już nie', () => {
    sprawdzZmianePartii('778', p)
    expect(sprawdzZmianePartii('779', p)).toEqual({ z: '778', na: '779' })
    expect(sprawdzZmianePartii('779', p)).toBeNull()
  })
  it('po odświeżeniu ekranu (ta sama pamięć) bez fałszywego komunikatu', () => {
    sprawdzZmianePartii('779', p)
    const poOdswiezeniu = p
    expect(sprawdzZmianePartii('779', poOdswiezeniu)).toBeNull()
  })
  it('pusta partia → null i bez zapisu', () => {
    sprawdzZmianePartii('778', p)
    expect(sprawdzZmianePartii('', p)).toBeNull()
    expect(sprawdzZmianePartii(undefined, p)).toBeNull()
    expect(p.getItem(KLUCZ_PARTII)).toBe('778')
  })
  it('spacje na brzegach nie są zmianą', () => {
    sprawdzZmianePartii('778', p)
    expect(sprawdzZmianePartii(' 778 ', p)).toBeNull()
  })
})
