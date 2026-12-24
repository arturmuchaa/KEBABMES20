import type { DostawcaDf, IngredientReception, OpakowanieStan, PrzyprawaStan, StanOpakowan } from '@/lib/api'
import { shortSupplier } from '@/lib/receptionRegisterRows'

export type Grupa = 'tuleje' | 'opakowania' | 'przyprawy'
export type Pozycja = OpakowanieStan | PrzyprawaStan
export const GRUPY: Array<{ key: Grupa; label: string }> = [
  { key: 'tuleje', label: 'Tuleje' }, { key: 'opakowania', label: 'Kartony i folia' }, { key: 'przyprawy', label: 'Przyprawy i dodatki' }]
export const jestPrzyprawa = (p: Pozycja): p is PrzyprawaStan => 'partie' in p
export const pozycjeGrupy = (s: StanOpakowan, g: Grupa): Pozycja[] => (g === 'przyprawy' ? s.przyprawy : s.opakowania.filter(o => o.grupa === g))

export const dzisIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
export const dataPl = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '')
export const dniDo = (iso: string, od = dzisIso()) => Math.round((Date.parse(iso.slice(0, 10)) - Date.parse(od)) / 86_400_000)
export const ilosc = (n: number, jm: string) => {
  const [c, u] = String(Math.round(Math.abs(n) * 1000) / 1000).split('.')
  return `${n < 0 ? '−' : ''}${c.replace(/\B(?=(\d{3})+$)/g, ' ')}${u ? `,${u}` : ''} ${jm}`
}
/** „1 500,5” → 1500.5; śmieci → null. */
export const liczba = (v: string): number | null => { const s = v.replace(/\s/g, '').replace(',', '.'); if (!s) return null; const n = Number(s); return Number.isFinite(n) ? n : null }
export const nazwaDostawcy = (d: Pick<DostawcaDf, 'nazwa' | 'skrot'>) => d.skrot || shortSupplier(d.nazwa) || d.nazwa
export const dni = (n: number) => (n === 1 ? '1 dzień' : `${n} dni`)

/** Kończą się najpierw, potem alfabetycznie. */
export const kolejnosc = (a: Pozycja, b: Pozycja) => {
  const w = (p: Pozycja) => (p.poziom ? p.naDni ?? 0 : 1e6)
  return w(a) - w(b) || a.nazwa.localeCompare(b.nazwa, 'pl', { numeric: true })
}

/** Czego brakuje na karcie 1.3.1 — widać na liście, dopóki ktoś nie uzupełni. */
export function braki(d: IngredientReception): string[] {
  if (d.cancelledAt) return []
  const b: string[] = []
  if (!d.documentNo.trim() && !d.notes.trim()) b.push('numer dokumentu')
  if (d.decision !== 'N' && d.lines.some(l => l.kind === 'ingredient' && !l.batchNo)) b.push('partia przyprawy')
  const podpisy = [!d.signatures.wykonal && 'wykonał', !d.signatures.sprawdzil && 'sprawdził'].filter(Boolean)
  if (podpisy.length) b.push(`podpis: ${podpisy.join(', ')}`)
  return b
}

// ── Formularz dostawy ─────────────────────────────────────────────────
export interface Linia { key: string; id?: string; kind: 'ingredient' | 'packaging'; pozId: string; nazwa: string; jm: string; qty: string; partia: string; termin: string; bezTerminu: boolean; cena: string }
export interface Dostawa { dostawca: string; data: string; dokument: string; linie: Linia[]; wizualna: '' | 'bz' | 'N'; zgodnosc: '' | 'bz' | 'N'; decyzja: '' | 'K' | 'N'; uwagi: string }
export const pustaDostawa = (): Dostawa => ({ dostawca: '', data: dzisIso(), dokument: '', linie: [], wizualna: '', zgodnosc: '', decyzja: '', uwagi: '' })
export const nowaLinia = (p: Pozycja): Linia => ({
  key: `${p.id}-${Math.random().toString(36).slice(2, 7)}`, kind: jestPrzyprawa(p) ? 'ingredient' : 'packaging', pozId: p.id, nazwa: p.nazwa, jm: p.jednostka,
  qty: '', partia: '', termin: '', bezTerminu: false, cena: p.ostatnia?.cena ? String(p.ostatnia.cena).replace('.', ',') : '' })
/** Obie oceny bez zastrzeżeń = dostawa przyjęta; przy „N” decyzję trzeba kliknąć. */
export const decyzja = (d: Dostawa): '' | 'K' | 'N' => d.decyzja || (d.wizualna === 'bz' && d.zgodnosc === 'bz' ? 'K' : '')

export function zDokumentu(r: IngredientReception): Dostawa {
  return {
    dostawca: r.supplierId, data: r.receivedDate, dokument: r.documentNo, uwagi: r.notes, decyzja: r.decision === 'N' ? 'N' : 'K',
    wizualna: r.visualCheck === 'N' ? 'N' : 'bz', zgodnosc: r.complianceCheck === 'N' ? 'N' : 'bz',
    linie: r.lines.map(l => ({ key: l.id, id: l.id, kind: l.kind, pozId: l.kind === 'ingredient' ? l.ingredientId : l.packagingId, nazwa: l.ingredientName, jm: l.unit,
      qty: String(l.qty).replace('.', ','), partia: l.batchNo, termin: l.expiryDate, bezTerminu: !l.expiryDate, cena: l.pricePerUnit ? String(l.pricePerUnit).replace('.', ',') : '' })),
  }
}

/** Czego brakuje, żeby zapisać (instrukcja 1.3). Poprawka starej dostawy nie wymusza braków sprzed programu. */
export function bledy(d: Dostawa, poprawka = false): string[] {
  const b: string[] = []
  if (!d.dostawca) b.push('Wybierz dostawcę')
  if (!d.data || d.data > dzisIso()) b.push('Popraw datę')
  if (!d.linie.length && !poprawka) b.push('Dodaj, co przyjechało')
  for (const l of d.linie) {
    if (!((liczba(l.qty) ?? 0) > 0)) b.push(`${l.nazwa}: wpisz ilość`)
    if (l.cena.trim() && liczba(l.cena) == null) b.push(`${l.nazwa}: popraw cenę`)
    if (l.kind !== 'ingredient' || poprawka || decyzja(d) === 'N') continue
    if (!l.partia.trim()) b.push(`${l.nazwa}: wpisz partię dostawcy`)
    if (!l.termin && !l.bezTerminu) b.push(`${l.nazwa}: wpisz termin albo „bez terminu”`)
    if (l.termin && l.termin < d.data) b.push(`${l.nazwa}: towar jest po terminie, nie można go przyjąć`)
  }
  if (!poprawka) {
    if (!d.dokument.trim() && !d.uwagi.trim()) b.push('Wpisz numer dokumentu albo w uwagach, dlaczego go nie ma')
    if (!d.wizualna || !d.zgodnosc) b.push('Oceń dostawę')
    else if (!decyzja(d)) b.push('Zdecyduj: przyjmujesz czy odmawiasz')
  }
  if ((d.wizualna === 'N' || d.zgodnosc === 'N' || decyzja(d) === 'N') && !d.uwagi.trim()) b.push('Napisz w uwagach, co było nie tak')
  return b
}

export const doApi = (d: Dostawa) => ({
  haccp: true, receivedDate: d.data, supplierId: d.dostawca, documentNo: d.dokument.trim(), visualCheck: d.wizualna, complianceCheck: d.zgodnosc,
  notes: d.uwagi.trim(), decision: decyzja(d),
  // Pozycje zapisanej odmowy nie są na magazynie, poprawia się tylko nagłówek.
  lines: d.linie.filter(l => !l.id || decyzja(d) !== 'N').map(l => ({ ...(l.id ? { id: l.id } : { kind: l.kind, ingredientId: l.kind === 'ingredient' ? l.pozId : '', packagingId: l.kind === 'packaging' ? l.pozId : '', noExpiry: l.bezTerminu }),
    qty: liczba(l.qty), batchNo: l.partia.trim(), expiryDate: l.bezTerminu ? '' : l.termin, pricePerUnit: liczba(l.cena) ?? 0 })),
})
