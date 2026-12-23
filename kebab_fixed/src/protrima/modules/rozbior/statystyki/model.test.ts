import { describe, it, expect } from 'vitest'
import { okres, przesun } from './model'

const DZIS = new Date(2026, 10, 28, 10, 0)

describe('okres', () => {
  it('dziś — na żywo', () => {
    expect(okres('dzis', DZIS)).toMatchObject({ od: '2026-11-28', do: '2026-11-28', naZywo: true })
  })
  it('wczoraj', () => expect(okres('wczoraj', DZIS)).toMatchObject({ od: '2026-11-27', do: '2026-11-27', naZywo: false }))
  it('7 dni = dziś−6..dziś', () => expect(okres('7dni', DZIS)).toMatchObject({ od: '2026-11-22', do: '2026-11-28', naZywo: true }))
  it('miesiąc = od 1. dnia', () => expect(okres('miesiac', DZIS)).toMatchObject({ od: '2026-11-01', do: '2026-11-28' }))
  it('zakres', () => expect(okres('zakres', DZIS, { od: '2026-10-01', do: '2026-10-31' })).toMatchObject({ od: '2026-10-01', do: '2026-10-31', naZywo: false }))
})

describe('przesun', () => {
  it('wstecz o długość okresu', () => expect(przesun({ od: '2026-11-22', do: '2026-11-28' }, -1, DZIS)).toEqual({ od: '2026-11-15', do: '2026-11-21' }))
  it('naprzód nie wychodzi poza dziś', () => expect(przesun({ od: '2026-11-22', do: '2026-11-28' }, 1, DZIS)).toEqual({ od: '2026-11-22', do: '2026-11-28' }))
  it('naprzód o dzień', () => expect(przesun({ od: '2026-11-26', do: '2026-11-26' }, 1, DZIS)).toEqual({ od: '2026-11-27', do: '2026-11-27' }))
})
