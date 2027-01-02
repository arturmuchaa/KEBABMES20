import { describe, expect, it } from 'vitest'
import { dataWysylki } from '../../data/mapuj'
import { porownajDaty } from './sortowanie'
import type { WzDoc } from '@/lib/api'

const d = (x: string) => new Date(`${x}T00:00:00`)
const uloz = (xs: Array<Date | undefined>, dir: 1 | -1) => [...xs].sort((a, b) => porownajDaty(a, b, dir)).map(x => x?.getDate() ?? null)
const wz = (p: Partial<WzDoc>) => ({ id: 'x', number: 'WM/1', source_type: 'order', source_id: 'o1', status: 'wstepny', valued: false, lines: [], total_value: 0, ...p }) as WzDoc

describe('daty na liście zamówień', () => {
  it('bez daty zawsze na końcu, w obie strony', () => {
    const xs = [undefined, d('2026-12-09'), d('2026-12-29'), undefined, d('2026-12-11')]
    expect(uloz(xs, -1)).toEqual([29, 11, 9, null, null])
    expect(uloz(xs, 1)).toEqual([9, 11, 29, null, null])
  })
  it('wysłano = dzień załadunku z dokumentu, bez niego data wydania; anulowane się nie liczą', () => {
    expect(dataWysylki('o1', 'done', [wz({ release_date: '2026-12-08', loaded_at: '2026-12-09T10:55:28+00:00' }), wz({ release_date: '2026-12-10' })])?.getDate()).toBe(9)
    expect(dataWysylki('o1', 'done', [wz({ release_date: '2026-09-16' })])?.getDate()).toBe(16)
    expect(dataWysylki('o1', 'done', [wz({ release_date: '2026-09-16', status: 'anulowany' }), wz({ source_id: 'o2', release_date: '2026-09-17' })])).toBeUndefined()
  })
  it('papiery przed załadunkiem to jeszcze nie wysyłka', () => {
    expect(dataWysylki('o1', 'confirmed', [wz({ release_date: '2027-01-02' })])).toBeUndefined()
    expect(dataWysylki('o1', 'confirmed', [], '2027-01-02T08:00:00+00:00')?.getDate()).toBe(2)
  })
})
