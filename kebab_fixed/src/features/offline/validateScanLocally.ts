import { idSztuki } from '@/features/scan/skanKodu'

/** Klucz porównania sztuki: id z kodu (etykieta DataMatrix `U<id>` = `U|<id>`
 *  z bazy, 18.12.2026); inne kody bez zmian. */
const klucz = (kod: string): string => idSztuki(kod) ?? kod
const klucze = (kody: Iterable<string>): Set<string> => new Set(Array.from(kody, klucz))

/**
 * Walidacja skanu sztuki OFFLINE względem pobranej (online) listy uprawnionych
 * sztuk kartonu + lokalnie już zeskanowanych. Pure — testowalna.
 */
export interface LocalScanCheck {
  code: string
  /** Kody QR sztuk uprawnionych do tego kartonu (pobrane gdy była sieć). */
  eligible: Set<string>
  /** Kody już zeskanowane w tej sesji (z kolejki). */
  scanned: Set<string>
}

export function validateScanLocally({ code, eligible, scanned }: LocalScanCheck): { ok: boolean; reason?: string } {
  const k = klucz(code)
  if (klucze(scanned).has(k)) return { ok: false, reason: 'Sztuka już zeskanowana' }
  if (!klucze(eligible).has(k)) return { ok: false, reason: 'Sztuka nie pasuje do kartonu' }
  return { ok: true }
}

/** Pozycja kartonu do walidacji offline: uprawnione kody + wolne miejsce. */
export interface OfflineLine {
  lineId: string
  eligible: Set<string>
  /** Wolne miejsce w pozycji w chwili pobrania (target − packed). */
  remaining: number
}

export interface PerLineScanCheck {
  code: string
  lines: OfflineLine[]
  /** Kody już zakolejkowane w tej sesji (w kolejności). */
  scanned: string[]
}

/**
 * Walidacja skanu OFFLINE względem POZYCJI kartonu mieszanego. Lustro serwerowego
 * `pick_line_for_unit`: przydziela zakolejkowane sztuki zachłannie do pierwszej
 * pasującej pozycji z wolnym miejscem; nową sztukę akceptuje tylko, gdy jest
 * jeszcze miejsce w którejś pasującej pozycji. Pure — testowalna.
 */
export function validateScanPerLine({ code, lines, scanned }: PerLineScanCheck): { ok: boolean; reason?: string } {
  const k = klucz(code)
  const wKolejce = scanned.map(klucz)
  const uprawnione = lines.map(l => klucze(l.eligible))
  if (wKolejce.includes(k)) return { ok: false, reason: 'Sztuka już zeskanowana' }
  if (!uprawnione.some(e => e.has(k))) return { ok: false, reason: 'Sztuka nie pasuje do kartonu' }

  const used = lines.map(() => 0)
  const assign = (c: string): boolean => {
    for (let i = 0; i < lines.length; i++) {
      if (uprawnione[i].has(c) && used[i] < lines[i].remaining) { used[i]++; return true }
    }
    return false
  }
  // Odtwórz zużycie miejsca przez wcześniejsze skany z kolejki (best-effort).
  for (const c of wKolejce) assign(c)
  if (!assign(k)) return { ok: false, reason: 'Pozycja kartonu pełna — brak miejsca dla tej sztuki' }
  return { ok: true }
}
