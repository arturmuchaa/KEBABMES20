/**
 * Tuleje dnia — ile przygotować, ile wydano, ile zostało (19.12.2026).
 *
 * Kierownik rano szykuje tuleje na cały plan, więc liczymy je PER RODZAJ
 * (kartoteka tulei pozycji, np. „METAL 65CM”). Jedna sztuka = jedna tuleja.
 * Wydane = `qtyDone` (to, co kierownik rozdał ludziom), zeskanowane = sztuki
 * zafoliowane i oklejone przez foliowczyka. Nadwyżki ponad plan nie liczymy
 * do „zostało” — zostało nie schodzi poniżej zera.
 */
import { scanOf, type ScanMap } from './scanProgress'

export interface LiniaTulei {
  id: string
  qty: number
  qtyDone: number
  kgPerUnit: number
  packagingName?: string
}

export interface RodzajTulei {
  rodzaj: string
  plan: number
  wydane: number
  zostalo: number
  pozycji: number
}

export interface PostepPozycji {
  id: string
  lp: number
  plan: number
  wydane: number
  zeskanowane: number
  /** Wydane, a jeszcze nie zeskanowane — leżą u ludzi. */
  wRobocie: number
  doWydania: number
}

export const BEZ_TULEI = 'bez tulei w planie'

export function tulejeWgRodzaju(lines: readonly LiniaTulei[]): RodzajTulei[] {
  const m = new Map<string, RodzajTulei>()
  for (const l of lines ?? []) {
    const rodzaj = (l.packagingName ?? '').trim() || BEZ_TULEI
    const r = m.get(rodzaj) ?? { rodzaj, plan: 0, wydane: 0, zostalo: 0, pozycji: 0 }
    const plan = Number(l.qty ?? 0)
    const wydane = Number(l.qtyDone ?? 0)
    r.plan += plan
    r.wydane += wydane
    r.zostalo += Math.max(0, plan - wydane)
    r.pozycji += 1
    m.set(rodzaj, r)
  }
  // Najwięcej do przygotowania na górze — to kierownik liczy rano.
  return [...m.values()].sort((a, b) => b.plan - a.plan || a.rodzaj.localeCompare(b.rodzaj, 'pl'))
}

export function postepPozycji(lines: readonly LiniaTulei[], scans?: ScanMap): PostepPozycji[] {
  return (lines ?? []).map((l, i) => {
    const plan = Number(l.qty ?? 0)
    const wydane = Number(l.qtyDone ?? 0)
    const zeskanowane = Math.min(scanOf(scans, l.id).scanned, Math.max(wydane, plan))
    return {
      id: l.id, lp: i + 1, plan, wydane, zeskanowane,
      wRobocie: Math.max(0, wydane - zeskanowane),
      doWydania: Math.max(0, plan - wydane),
    }
  })
}

/** Kilogramy receptury na dziś — do podglądu operatora (19.12.2026). */
export interface RecepturaDnia {
  nazwa: string
  pozycji: number
  planKg: number
  wydaneKg: number
  wyprodukowaneKg: number
  /** Plan − wyprodukowane (zeskanowane), nie mniej niż zero. */
  doWyprodukowaniaKg: number
}

export function recepturyDnia(
  lines: readonly (LiniaTulei & { recipeName?: string })[], scans?: ScanMap,
): RecepturaDnia[] {
  const m = new Map<string, RecepturaDnia>()
  for (const l of lines ?? []) {
    const nazwa = l.recipeName || '—'
    const r = m.get(nazwa) ?? { nazwa, pozycji: 0, planKg: 0, wydaneKg: 0, wyprodukowaneKg: 0, doWyprodukowaniaKg: 0 }
    const kg = Number(l.kgPerUnit ?? 0)
    const plan = Number(l.qty ?? 0)
    const wyprodukowane = Math.min(scanOf(scans, l.id).scanned, Math.max(plan, Number(l.qtyDone ?? 0)))
    r.pozycji += 1
    r.planKg += plan * kg
    r.wydaneKg += Math.min(Number(l.qtyDone ?? 0), plan) * kg
    r.wyprodukowaneKg += wyprodukowane * kg
    r.doWyprodukowaniaKg += Math.max(0, plan - wyprodukowane) * kg
    m.set(nazwa, r)
  }
  return [...m.values()]
}

/** „12 450 kg” — tysiące odstępem, jak na hali. */
export const kgPl = (n: number) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} kg`
