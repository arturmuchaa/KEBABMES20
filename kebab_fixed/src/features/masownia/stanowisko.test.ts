// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'

describe('stanowisko', () => {
  beforeEach(() => { localStorage.clear(); vi.resetModules() })
  it('domyślnie oba', async () => {
    const m = await import('./stanowisko')
    expect(m.czytajStanowisko()).toBe('oba')
  })
  it('pamięta wybór', async () => {
    const m = await import('./stanowisko')
    m.ustawStanowisko('wazalnia')
    expect(m.czytajStanowisko()).toBe('wazalnia')
    expect(localStorage.getItem('masowanie_stanowisko')).toBe('wazalnia')
  })
  it('śmieci w pamięci = oba', async () => {
    localStorage.setItem('masowanie_stanowisko', 'xyz')
    const m = await import('./stanowisko')
    expect(m.czytajStanowisko()).toBe('oba')
  })
  it('opisy stanowisk', async () => {
    const m = await import('./stanowisko')
    expect(m.STANOWISKA_OPIS).toEqual({ oba: 'Oba tory (jak dotąd)', wazalnia: 'Ważalnia przypraw', masownia: 'Masownia' })
  })
})
