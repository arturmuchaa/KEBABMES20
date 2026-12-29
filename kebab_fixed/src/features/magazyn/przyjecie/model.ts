/** Przyjęcie dostawy na HMI magazynu — czysta logika formularza (bez Reacta i sieci). */
import { OTHER_CARRIER_KINDS } from '@/lib/containers'
import { progPrzyjecia, type ProgTemperatury } from '@/features/raw-batches/storageState'
import type { DostawaHala } from '@/lib/api'

export type PoleLiczby = 'tempMeat' | 'tempChamber' | 'retE2' | 'retH1'
export interface Szkic {
  /** Liczby żyją jako TEKST pola: „2,” i „-” to poprawne stany wpisywania. */
  pola: Record<PoleLiczby, string>
  visual: 'bz' | 'N' | null
  kgMatch: 'bz' | 'N' | null
  opis: string
}
export const pustySzkic = (): Szkic => ({
  pola: { tempMeat: '', tempChamber: '', retE2: '', retH1: '' },
  visual: null, kgMatch: null, opis: '',
})

export const czyTemperatura = (p: PoleLiczby) => p === 'tempMeat' || p === 'tempChamber'

export function liczba(t: string): number | null {
  const s = t.trim().replace(',', '.')
  if (!s || s === '-') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/** Co wolno wpisać w pole: sztuki to do 4 cyfr, temperatura do 2 cyfr i jednego miejsca po przecinku. */
export const poprawnyWpis = (p: PoleLiczby, t: string) =>
  czyTemperatura(p) ? /^-?\d{0,2}(,\d?)?$/.test(t) : p.endsWith('H1') ? /^\d{0,3}$/.test(t) : /^\d{0,4}$/.test(t)

export const kgPl = (n: number) => n.toLocaleString('pl-PL', { maximumFractionDigits: 1 })
export const dzien = (iso: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '—')
export const godzina = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })

export const nazwaInnych = (kind: string | null) => OTHER_CARRIER_KINDS.find(k => k.value === kind)?.label ?? 'Inne palety'

export const POLA: PoleLiczby[] = ['tempMeat', 'tempChamber', 'retE2', 'retH1']

/** Najostrzejszy próg wśród numerów dostawy — jedno auto, jeden pomiar. */
export function progDostawy(d: DostawaHala): ProgTemperatury {
  return d.batches.map(b => progPrzyjecia(b.category, b.storageState)).sort((a, b) => a.maxC - b.maxC)[0] ?? progPrzyjecia(null, null)
}

export function zaCiepla(d: DostawaHala, s: Szkic): boolean {
  const max = progDostawy(d).maxC
  return [s.pola.tempMeat, s.pola.tempChamber].some(t => { const n = liczba(t); return n !== null && n > max })
}

/** Przyjęcie mimo zastrzeżeń i każda odmowa wymagają opisu — inaczej karta HACCP ma niezgodność bez wyjaśnienia. */
export const wymagaOpisu = (d: DostawaHala, s: Szkic) => s.visual === 'N' || s.kgMatch === 'N' || zaCiepla(d, s)

export function czegoBrakuje(d: DostawaHala, s: Szkic, odmowa: boolean): string | null {
  if (liczba(s.pola.tempMeat) === null) return 'Zmierz temperaturę mięsa'
  if (liczba(s.pola.tempChamber) === null) return 'Zmierz temperaturę komory auta'
  if (!s.visual) return 'Oceń auto i wygląd towaru'
  if (!s.kgMatch) return 'Zaznacz, czy towar zgadza się z dokumentami'
  if ((odmowa || wymagaOpisu(d, s)) && !s.opis.trim()) return 'Opisz, co jest nie tak'
  return null
}

export function doZapisu(d: DostawaHala, s: Szkic, odmowa: boolean) {
  const n = (p: PoleLiczby) => liczba(s.pola[p])
  const zOpisem = odmowa || wymagaOpisu(d, s)
  return {
    retE2: n('retE2') ?? 0, retH1: n('retH1') ?? 0,
    tempMeat: n('tempMeat'), tempChamber: n('tempChamber'), visual: s.visual, kgMatch: s.kgMatch, verdict: odmowa ? 'N' : 'K',
    notes: '', ncDescription: zOpisem ? s.opis.trim() : '', ncAction: zOpisem ? (odmowa ? 'Odmowa przyjęcia' : 'Przyjęto warunkowo') : '',
    ncAt: zOpisem ? new Date().toISOString() : null,
  }
}

export const forma = (n: number, jeden: string, kilka: string, wiele: string) =>
  n === 1 ? jeden : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? kilka : wiele
export function opisNosnikow(d: Pick<DostawaHala, 'containers' | 'palletsH1'>): string {
  const p = `${d.containers} ${forma(d.containers, 'pojemnik', 'pojemniki', 'pojemników')}`
  return d.palletsH1 ? `${p}, ${d.palletsH1} ${forma(d.palletsH1, 'paleta', 'palety', 'palet')}` : p
}
