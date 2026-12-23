/**
 * Statystyki rozbioru — czysta logika ekranu (bez Reacta): wybór okresu.
 * Ceny, porównania i bilans liczy serwer, zdania układa historia.ts.
 */
export type RodzajOkresu = 'dzis' | 'wczoraj' | '7dni' | 'miesiac' | 'zakres'
export interface Okres { od: string; do: string }

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const zIso = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const plusDni = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const dniMiedzy = (a: string, b: string) => Math.round((zIso(b).getTime() - zIso(a).getTime()) / 86_400_000)
const krotko = (s: string) => { const [, m, d] = s.split('-'); return `${d}.${m}` }

export const ETYKIETA_OKRESU: Record<RodzajOkresu, string> = {
  dzis: 'Dziś', wczoraj: 'Wczoraj', '7dni': '7 dni', miesiac: 'Miesiąc', zakres: 'Zakres',
}

export function okres(rodzaj: RodzajOkresu, dzis: Date, zakres?: Okres): Okres & { etykieta: string; naZywo: boolean } {
  const d = iso(dzis)
  const r: Okres = rodzaj === 'dzis' ? { od: d, do: d }
    : rodzaj === 'wczoraj' ? { od: iso(plusDni(dzis, -1)), do: iso(plusDni(dzis, -1)) }
    : rodzaj === '7dni' ? { od: iso(plusDni(dzis, -6)), do: d }
    : rodzaj === 'miesiac' ? { od: iso(new Date(dzis.getFullYear(), dzis.getMonth(), 1)), do: d }
    : zakres ?? { od: d, do: d }
  return { ...r, etykieta: opisOkresu(r), naZywo: r.od <= d && d <= r.do }
}

export function opisOkresu(o: Okres): string {
  return o.od === o.do ? krotko(o.od) : `${krotko(o.od)} – ${krotko(o.do)}`
}

/** Przesuwa okres o jego długość; naprzód nigdy poza dziś. */
export function przesun(o: Okres, kierunek: -1 | 1, dzis: Date): Okres {
  const n = dniMiedzy(o.od, o.do) + 1
  const od = iso(plusDni(zIso(o.od), kierunek * n)), doo = iso(plusDni(zIso(o.do), kierunek * n))
  return doo > iso(dzis) ? o : { od, do: doo }
}
