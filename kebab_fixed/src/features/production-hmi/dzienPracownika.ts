/** Co osoba zrobiła w planie dnia: pozycje z jej sztukami, w kolejności planu. Czyste funkcje. */
import type { PlanLineView } from './components/PlanList'

export interface PozycjaPracownika { line: PlanLineView; sztuki: number; kg: number; godziny: string[] }

export function dzienPracownika(lines: readonly PlanLineView[], workerId: string): { pozycje: PozycjaPracownika[]; sztuki: number; kg: number } {
  const pozycje: PozycjaPracownika[] = []
  for (const line of lines) {
    const moje = (line.workerEntries ?? []).filter(e => e.workerId === workerId)
    const sztuki = moje.reduce((a, e) => a + (Number(e.pieces) || 0), 0)
    if (sztuki <= 0) continue
    const godziny = [...new Set(moje.filter(e => e.pieces > 0 && e.addedAt).map(e => e.addedAt))].sort()
    pozycje.push({ line, sztuki, kg: sztuki * line.kgPerUnit, godziny })
  }
  return { pozycje, sztuki: pozycje.reduce((a, p) => a + p.sztuki, 0), kg: pozycje.reduce((a, p) => a + p.kg, 0) }
}
