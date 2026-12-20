const liczba = (n: number) => String(Math.round(n * 10) / 10).replace('.', ',')

/** „ubytek 12,4 kg (2,1%)” / „nadwyżka 3 kg” / „bez ubytku”. */
export function ubytekTekst(kg: number, proc: number): string {
  if (Math.abs(kg) < 0.05) return 'bez ubytku'
  if (kg < 0) return `nadwyżka ${liczba(-kg)} kg`
  return `ubytek ${liczba(kg)} kg (${liczba(proc)}%)`
}

/** Waga wpisana ręcznie: „12,5” → 12.5, puste → null, błędna lub ujemna → NaN. */
export function parseKg(s: string): number | null {
  const t = s.replace(/[\s\u00a0]/g, '').replace(',', '.')
  if (!t) return null
  if (!/^\d+(\.\d+)?$/.test(t)) return NaN
  return Number(t)
}

export const kgTekst = (n: number) => `${liczba(n)} kg`

export function przesunDzien(iso: string, dni: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dni)
  return d.toISOString().slice(0, 10)
}

export const dataPl = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '')

export const godzina = (iso: string) =>
  new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' })

export const STATUS_MASOWANIA: Record<string, string> = {
  planned: 'zaplanowane', confirmed: 'zatwierdzone', in_progress: 'w trakcie',
}
