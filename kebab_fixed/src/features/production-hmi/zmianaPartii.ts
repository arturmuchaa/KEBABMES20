/**
 * Zmiana partii na stanowisku (20.12.2026). Gdy zeskanowany kebab ma inną partię niż
 * poprzedni, ekran mówi „Zmiana partii: 778 → 779” — żeby hala sprzątnęła stół.
 * Tylko informacja: nic nie idzie do serwera, nic nie blokuje, brak śladu w PK.
 * Pamięć w localStorage, żeby odświeżenie ekranu nie dawało fałszywego komunikatu.
 */
export const KLUCZ_PARTII = 'produkcja.ostatniaPartia'

const pamiec = (): Storage | undefined => {
  try { return typeof localStorage !== 'undefined' ? localStorage : undefined } catch { return undefined }
}

export function sprawdzZmianePartii(nowa: string | undefined, magazyn: Storage | undefined = pamiec()): { z: string; na: string } | null {
  const na = (nowa ?? '').trim()
  if (!na || !magazyn) return null
  let z: string | null = null
  try { z = magazyn.getItem(KLUCZ_PARTII) } catch { /* pamięć niedostępna — bez komunikatu */ }
  try { magazyn.setItem(KLUCZ_PARTII, na) } catch { /* jw. */ }
  return z && z !== na ? { z, na } : null
}
