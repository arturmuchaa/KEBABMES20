/**
 * Krótki kod sztuki (26.12.2026): `S` + 7 cyfr numeru + cyfra kontrolna,
 * np. `S00012340`. DataMatrix 12×12 zamiast 20×20 — większe kwadraciki na
 * małej etykiecie, którą skanuje się dwa razy, często pod folią.
 *
 * Numer wynika wprost z id (20 hex: prefiks 12 znaków + 8 cyfr), więc nie ma
 * tabeli zamian i skan bez sieci działa. Kartony i palety bez zmian.
 *
 * Ta sama reguła: `backend/app/utils/kod_krotki.py` (wspólne przykłady w testach).
 */
const PREFIKS = '0000000000a1'

const DAMM = [
  '0317598642', '7092154863', '4206871359', '1750983426', '6123045978',
  '3674209581', '5869720134', '8945362017', '9438617205', '2581436790',
]

function damm(cyfry: string): number {
  let stan = 0
  for (const c of cyfry) stan = Number(DAMM[stan][Number(c)])
  return stan
}

/** Kształt pełnego krótkiego kodu (bez sprawdzania cyfry kontrolnej). */
export const KROTKI_PELNY = /^S[0-9]{8}$/i
/** Krótki kod ucięty w połowie. */
export const KROTKI_CZESC = /^S[0-9]{1,7}$/i

/** Id sztuki z krótkiego kodu; null, gdy to inny kod albo zła cyfra kontrolna. */
export function idZKrotkiego(kod: string): string | null {
  return KROTKI_PELNY.test(kod) && damm(kod.slice(1)) === 0 ? PREFIKS + kod.slice(1) : null
}

/** Krótki kod dla id nadanego z numeru; null dla starego, losowego id. */
export function krotkiZId(id: string): string | null {
  const s = (id ?? '').toLowerCase()
  if (s.length !== 20 || !s.startsWith(PREFIKS)) return null
  const kod = `S${s.slice(12)}`
  return idZKrotkiego(kod) ? kod : null
}
