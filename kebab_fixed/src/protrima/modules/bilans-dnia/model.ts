/** Bilans dnia — teksty i liczby (spec 2026-12-21-bilans-dnia). */
export { ubytekTekst, przesunDzien, dataPl } from '../zamkniecie-dnia/model'

/** „1 500 kg”, „12,5 kg” — odstęp tysięcy jak na wydrukach. */
export function kgPelne(n: number): string {
  const [c, u] = (Math.round(n * 10) / 10).toFixed(1).split('.')
  const cale = c.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return `${u === '0' ? cale : `${cale},${u}`} kg`
}

export const ETAP_TYTUL = { rozbior: 'Rozbiór', masowanie: 'Masowanie', produkcja: 'Produkcja' } as const
export const ETAP_WEJSCIE = { rozbior: 'ćwiartki', masowanie: 'mięsa', produkcja: 'przyprawionego zużyte' } as const
export const ETAP_WYJSCIE = { rozbior: 'mięso, grzbiety, kości, reszta', masowanie: 'przyprawionego', produkcja: 'kebabów' } as const

export const procTekst = (p: number | null) => (p == null ? '—' : `${String(Math.round(p * 10) / 10).replace('.', ',')}%`)

export const zeZnakiem = (n: number) => (n >= 0 ? `+${kgPelne(n)}` : `−${kgPelne(-n)}`)
