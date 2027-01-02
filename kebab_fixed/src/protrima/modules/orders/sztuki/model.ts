/** Wyjazd sztuk — czysta logika formularza (bez Reacta). */
import type { WyjazdSztuk, WyjazdSztukForm } from '@/lib/api'
import { num } from '@/features/orders/order-entry/model'
import { iloscTowaru, pustyTowar, type Bledy, type WierszTowaru } from '../edytor/model'

export interface WierszSztuk { productTypeId: string; recipeId: string; qty: string; kg: string }
export interface FormSztuk {
  clientId: string; data: string; plate: string; uwagi: string; faktura: 'pozniej' | 'od_razu'; /** Miejsce rozładunku na HDI; puste = z kartoteki firmy. */ rozladunek: string
  linie: WierszSztuk[]; nasze: WierszTowaru[]; klienta: WierszTowaru[]
}
export const nowaLinia = (po?: WierszSztuk): WierszSztuk => ({ productTypeId: po?.productTypeId ?? '', recipeId: po?.recipeId ?? '', qty: '', kg: '' })
export const nowyWyjazd = (data: string): FormSztuk => ({ clientId: '', data, plate: '', uwagi: '', faktura: 'pozniej', rozladunek: '', linie: [nowaLinia()], nasze: [], klienta: [] })
const zLiczby = (n: number) => String(n).replace('.', ',')

export const zWyjazdu = (w: WyjazdSztuk): FormSztuk => ({
  clientId: w.client_id, data: w.data, plate: w.plate, uwagi: w.uwagi, faktura: w.faktura, rozladunek: w.rozladunek ?? '',
  linie: w.pozycje.filter(p => p.qty > 0).map(p => ({ productTypeId: p.product_type_id, recipeId: p.recipe_id, qty: String(p.qty), kg: zLiczby(p.kg_per_unit) })),
  nasze: towary(w, false), klienta: towary(w, true),
})
const towary = (w: WyjazdSztuk, klienta: boolean): WierszTowaru[] => w.towary.filter(t => t.klienta === klienta && t.ilosc > 0)
  .map(t => ({ id: t.id, towarId: t.towar_id, ilosc: zLiczby(t.ilosc), jednostka: t.jednostka, nazwa: t.nazwa }))

const calkowita = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : 0)
export const pustaLinia = (l: WierszSztuk) => !l.qty.trim() && !l.kg.trim()
export const pelnaLinia = (l: WierszSztuk) => !!l.productTypeId && !!l.recipeId && calkowita(l.qty) > 0 && num(l.kg) > 0
export const pozycjeApi = (linie: WierszSztuk[]) => linie.map(l => ({ product_type_id: l.productTypeId, recipe_id: l.recipeId, kg_per_unit: num(l.kg), qty: calkowita(l.qty) }))
export const suma = (f: FormSztuk) => f.linie.filter(pelnaLinia).reduce((a, l) => ({ n: a.n + 1, szt: a.szt + calkowita(l.qty), kg: a.kg + calkowita(l.qty) * num(l.kg) }), { n: 0, szt: 0, kg: 0 })

/** Czego brakuje do zapisu — pierwsze zdanie trafia nad formularz. */
export function braki(f: FormSztuk): string[] {
  const linie = f.linie.filter(l => !pustaLinia(l))
  return [
    !f.clientId && 'wybierz klienta', !f.data && 'podaj dzień wyjazdu', !linie.length && 'dodaj kebab',
    linie.some(l => !pelnaLinia(l)) && 'uzupełnij rodzaj, recepturę, sztuki i wagę w każdej pozycji',
    [...f.nasze, ...f.klienta].some(t => !pustyTowar(t) && !(t.towarId && iloscTowaru(t) > 0)) && 'wybierz towar i wpisz ilość',
  ].filter((x): x is string => !!x)
}
export const bledyTowarow = (t: WierszTowaru[]): Bledy => Object.fromEntries(t.flatMap((x, i) => (pustyTowar(x) ? []
  : [!x.towarId ? [`x${i}`, 'Wybierz towar.'] : null, iloscTowaru(x) > 0 ? null : [`y${i}`, 'Wpisz ilość.']].filter((y): y is string[] => !!y))))

export const doApi = (f: FormSztuk): WyjazdSztukForm => ({
  client_id: f.clientId, data: f.data, plate: f.plate, uwagi: f.uwagi, faktura: f.faktura, rozladunek: f.rozladunek.trim(),
  pozycje: pozycjeApi(f.linie.filter(l => !pustaLinia(l))),
  towary: [...f.nasze, ...f.klienta].filter(t => t.towarId).map(t => ({ towar_id: t.towarId, ilosc: t.ilosc.trim().replace(',', '.') })),
})

export type StanWyjazdu = { opis: string; ton: 'neutral' | 'info' | 'warn' | 'ok' }
export function stanWyjazdu(w: WyjazdSztuk): StanWyjazdu {
  if (w.status === 'szkic') return { opis: 'Szkic', ton: 'neutral' }
  if (w.status === 'wyslany') {
    const gotowe = w.pozycje.reduce((a, p) => a + p.gotowe, 0)
    return { opis: gotowe ? `Przygotowane ${gotowe} z ${w.szt} szt.` : 'Na magazynie', ton: 'info' }
  }
  if (w.czeka_na_partie) return { opis: 'Podaj partię', ton: 'warn' }
  return w.dokumenty ? { opis: 'Wyjechał', ton: 'ok' } : { opis: 'Wystaw dokumenty', ton: 'warn' }
}
