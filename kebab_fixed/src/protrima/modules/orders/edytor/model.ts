/**
 * Edytor zamówienia PROTRIMA — czysta logika (bez Reacta).
 *
 * Wysyła DOKŁADNIE ten sam CreateClientOrderDto co edytor starego MES
 * (features/orders/order-entry/OrderEntryPage.tsx): przy edycji przekazuje
 * `id` istniejących pozycji, żeby backend uzgodnił wiersze zamiast tworzyć
 * nowe — paleta wskazuje pozycję po id (02.09.2026: „znikają palety”).
 * Kolejność pozycji — ta sama reguła `sortOrderLines`.
 */
import type { ClientOrder, CreateClientOrderDto } from '@/lib/mockApi'
import { emptyLine, type LineForm } from '@/features/orders/order-form/types'
import { num } from '@/features/orders/order-entry/model'
import { sortOrderLines } from '@/features/orders/orderLineSort'
import { ile } from '../../../data/tekst'

export interface FormZam {
  clientId: string
  orderDate: string
  deliveryDate: string
  notes: string
  lines: LineForm[]
  /** Inne towary (jogurt, tortilla). Brak = biuro ich nie ruszało, serwer zostawia, co ma. */
  towary?: WierszTowaru[]
}
export interface WierszTowaru { id: string; towarId: string; ilosc: string; /** Już pojechał — tylko do odczytu. */ wyjechal?: boolean; nazwa?: string; jednostka?: string }
export const pustyTowar = (t: WierszTowaru) => !t.id && !t.towarId && !t.ilosc.trim()
/** Sztuki i opakowania w całości, kilogramy z przecinkiem. */
export const iloscTowaru = (t: WierszTowaru) => { const s = t.ilosc.trim().replace(',', '.'); return (t.jednostka === 'kg' ? /^\d+(\.\d{1,3})?$/ : /^\d+$/).test(s) ? Number(s) : 0 }
/** `x` = towar, `y` = ilość — tak nazywają się pola na ekranie. */
export type PoleTowaru = 'x' | 'y'
const brakTowaru = (t: WierszTowaru): PoleTowaru | null => (!t.towarId ? 'x' : iloscTowaru(t) > 0 ? null : 'y')
export interface Slowniki {
  productTypes: Array<{ id: string; name: string }>
  recipes: Array<{ id: string; name: string; productTypeId?: string; productTypeName?: string }>
  packaging: Array<{ id: string; name: string }>
}

export const nowyFormularz = (dzis: string): FormZam => ({ clientId: '', orderDate: dzis, deliveryDate: '', notes: '', lines: [emptyLine()] })

/** Istniejące zamówienie → formularz (z id pozycji). */
export function zZamowienia(o: ClientOrder, nazwaTulei?: (id: string) => string | undefined): FormZam {
  return {
    clientId: o.clientId,
    orderDate: (o.orderDate || '').slice(0, 10),
    deliveryDate: (o.deliveryDate || '').slice(0, 10),
    notes: o.notes ?? '',
    lines: sortOrderLines(o.lines.map(l => ({
      id: l.id ?? '', qty: String(l.qty), kgPerUnit: String(l.kgPerUnit),
      productTypeId: l.productTypeId, recipeId: l.recipeId, packagingId: l.packagingId ?? '', notes: l.notes ?? '',
      usluga: !!l.usluga,
    })), nazwaTulei),
    ...(o.towary ? { towary: o.towary.map(t => ({ id: t.id, towarId: t.towarId, ilosc: String(t.ilosc).replace('.', ','), wyjechal: !!t.loadingId, nazwa: t.nazwa, jednostka: t.jednostka })) } : {}),
  }
}

/**
 * Nowy wiersz bez gramatury i ilości nie jest pozycją — rodzaj, recepturę i tuleję
 * dziedziczy po poprzedniej, więc samo to, że ma tożsamość, nic nie znaczy.
 * Wpisana gramatura już jest zamiarem: bez ilości walidacja to pokaże, a nie zgubi.
 * Istniejąca pozycja (z id) bez ilości to błąd.
 */
export const pustyWiersz = (l: LineForm) => !l.id && !l.qty.trim() && !l.kgPerUnit.trim()

/** Pola wiersza, po których skacze kursor: rodzaj, receptura, tuleja, gramatura, ilość. */
export type PoleWiersza = 'p' | 'r' | 't' | 'k' | 'q'

const ilosc = (l: LineForm) => /^\d+$/.test(l.qty.trim()) && Number(l.qty) > 0

/**
 * Pierwsze pole do uzupełnienia (tuleja jest opcjonalna) — albo null, gdy pozycja kompletna.
 * Kolejność jak w tabeli: rodzaj → receptura → SZTUKI → gramatura (właściciel 5.11.2026: „najpierw szt, potem kg”).
 */
export function pierwszyBrak(l: LineForm): Exclude<PoleWiersza, 't'> | null {
  if (!l.productTypeId) return 'p'
  if (!l.recipeId) return 'r'
  if (!ilosc(l)) return 'q'
  if (!(num(l.kgPerUnit) > 0)) return 'k'
  return null
}

export type Bledy = Record<string, string>

export function walidacja(f: FormZam): Bledy {
  const e: Bledy = {}
  if (!f.clientId) e.client = 'Wybierz klienta.'
  if (!f.orderDate) e.orderDate = 'Podaj datę zamówienia.'
  if (f.deliveryDate && f.orderDate && f.deliveryDate < f.orderDate) e.deliveryDate = 'Termin wyjazdu nie może być wcześniejszy niż data zamówienia.'
  const pozycje = f.lines.filter(l => !pustyWiersz(l))
  if (!pozycje.length) e.lines = 'Dodaj przynajmniej jedną pozycję.'
  f.lines.forEach((l, i) => {
    if (pustyWiersz(l)) return
    if (!l.productTypeId) e[`p${i}`] = 'Wybierz rodzaj.'
    else if (!l.recipeId) e[`r${i}`] = 'Wybierz recepturę.'
    if (!ilosc(l)) e[`q${i}`] = 'Ilość: liczba całkowita sztuk większa od zera.'
    if (!(num(l.kgPerUnit) > 0)) e[`k${i}`] = 'Gramatura musi być większa od zera.'
  })
  ;(f.towary ?? []).forEach((t, i) => {
    if (pustyTowar(t)) return
    const p = brakTowaru(t)
    if (p) e[`${p}${i}`] = p === 'x' ? 'Wybierz towar.' : 'Wpisz ilość.'
    else if (f.towary!.some((u, j) => j < i && !u.wyjechal && !t.wyjechal && u.towarId === t.towarId)) e[`x${i}`] = 'Ten towar jest już wyżej — zmień tam ilość.'
  })
  return e
}

/** Miejsce, które blokuje zapis — tam idzie kursor po kliknięciu zablokowanego „Zapisz”. */
export type CelBraku = { pole: 'client' | 'orderDate' | 'deliveryDate' } | { pole: Exclude<PoleWiersza, 't'> | PoleTowaru; i: number }
export interface Brak { cel: CelBraku; opis: string }

const opisPola = (p: Exclude<PoleWiersza, 't'>, l: LineForm) =>
  p === 'p' ? 'wybierz rodzaj'
  : p === 'r' ? 'wybierz recepturę'
  : p === 'k' ? (l.kgPerUnit.trim() ? 'gramatura musi być większa od zera' : 'wpisz gramaturę')
  : !l.qty.trim() ? 'wpisz ilość' : /^\d+$/.test(l.qty.trim()) ? 'ilość musi być większa od zera' : 'ilość w pełnych sztukach'

/**
 * Braki formularza w kolejności z ekranu (klient, daty, pozycje od góry), słowami
 * operatora — tym samym tonem co przyjęcie surowca („wybierz dostawcę”). Numer
 * pozycji jak w kolumnie Lp. Pusta lista ⇔ walidacja() bez błędów.
 */
export function braki(f: FormZam): Brak[] {
  const b: Brak[] = []
  if (!f.clientId) b.push({ cel: { pole: 'client' }, opis: 'wybierz klienta' })
  if (!f.orderDate) b.push({ cel: { pole: 'orderDate' }, opis: 'podaj datę zamówienia' })
  if (f.deliveryDate && f.orderDate && f.deliveryDate < f.orderDate) b.push({ cel: { pole: 'deliveryDate' }, opis: 'popraw termin wyjazdu — jest przed datą zamówienia' })
  if (!f.lines.some(l => !pustyWiersz(l))) b.push({ cel: { pole: (f.lines[0] && pierwszyBrak(f.lines[0])) || 'p', i: 0 }, opis: 'wpisz pierwszą pozycję' })
  let lp = 0
  f.lines.forEach((l, i) => {
    if (pustyWiersz(l)) return
    lp += 1
    const p = pierwszyBrak(l)
    if (p) b.push({ cel: { pole: p, i }, opis: `poz. ${lp} — ${opisPola(p, l)}` })
  })
  const e = walidacja(f)
  ;(f.towary ?? []).forEach((_, i) => {
    for (const p of ['x', 'y'] as const) if (e[`${p}${i}`]) b.push({ cel: { pole: p, i }, opis: `inne towary — ${e[`${p}${i}`].replace(/\.$/, '').replace(/^./, c => c.toLowerCase())}` })
  })
  return b
}

// ─── Termin wyjazdu: szybki wybór i opis słowami ─────────────────────────
const DNI = ['niedziela', 'poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota']
const dd = (n: number) => String(n).padStart(2, '0')
const isoDnia = (d: Date) => `${d.getFullYear()}-${dd(d.getMonth() + 1)}-${dd(d.getDate())}`
const zIso = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1) }
/** Dzisiejsza data (czas lokalny) jako yyyy-mm-dd — tak trzyma ją pole daty. */
export const dzisIso = () => isoDnia(new Date())
/** Data `n` dni po `od` (yyyy-mm-dd, czas lokalny — zmiana czasu nie przesuwa dnia). */
export const poDniach = (od: string, n: number) => { const d = zIso(od); return isoDnia(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)) }
const roznica = (a: string, b: string) => Math.round((zIso(a).getTime() - zIso(b).getTime()) / 86_400_000)

/** Termin słowami pod polem daty — natywne pole nie pokazuje dnia tygodnia. */
export function opisTerminu(termin: string, dzis: string): string {
  if (!termin) return ''
  const n = roznica(termin, dzis)
  const dzien = DNI[zIso(termin).getDay()]
  if (n === 0) return `dziś · ${dzien}`
  if (n === 1) return `jutro · ${dzien}`
  if (n === 2) return `pojutrze · ${dzien}`
  if (n === -1) return `wczoraj · ${dzien}`
  return n > 0 ? `${dzien} · za ${ile(n, 'dzień', 'dni', 'dni')}` : `${dzien} · ${ile(-n, 'dzień', 'dni', 'dni')} temu`
}

/** Najbliższy każdy dzień tygodnia, od jutra — „na wtorek” to jedno kliknięcie. */
export const najblizszeDni = (dzis: string) => Array.from({ length: 7 }, (_, k) => {
  const iso = poDniach(dzis, k + 1)
  return { iso, dzien: DNI[zIso(iso).getDay()], dzienMies: `${iso.slice(8, 10)}.${iso.slice(5, 7)}`, rel: k === 0 ? 'jutro' : k === 1 ? 'pojutrze' : '' }
})

/** Formularz → DTO, nazwy z kartotek (jak w starym edytorze). */
export function doDto(f: FormZam, s: Slowniki): CreateClientOrderDto {
  return {
    clientId: f.clientId,
    orderDate: f.orderDate,
    deliveryDate: f.deliveryDate || undefined,
    notes: f.notes.trim() || undefined,
    lines: f.lines.filter(l => !pustyWiersz(l)).map(l => ({
      id: l.id || undefined,
      qty: num(l.qty),
      kgPerUnit: num(l.kgPerUnit),
      productTypeId: l.productTypeId,
      productTypeName: s.productTypes.find(p => p.id === l.productTypeId)?.name || s.recipes.find(r => r.id === l.recipeId)?.productTypeName || '',
      recipeId: l.recipeId,
      recipeName: s.recipes.find(r => r.id === l.recipeId)?.name || '',
      packagingId: l.packagingId || undefined,
      packagingName: l.packagingId ? (s.packaging.find(p => p.id === l.packagingId)?.name || '') : undefined,
      notes: l.notes.trim() || undefined,
      usluga: !!l.usluga,
    })),
    ...(f.towary ? { towary: f.towary.filter(t => !pustyTowar(t)).map(t => ({ id: t.id || undefined, towarId: t.towarId, ilosc: Number(t.ilosc.replace(',', '.')) })) } : {}),
  }
}

/**
 * Nowa pozycja dziedziczy rodzaj, recepturę, tuleję i znacznik usługi po ostatniej; gramaturę i ilość
 * wpisuje biuro — w serii pozycje różnią się zwykle wagą i liczbą sztuk (jak w starym MES).
 */
export function kolejnaPozycja(last?: LineForm): LineForm {
  const e = emptyLine()
  return last ? { ...e, productTypeId: last.productTypeId, recipeId: last.recipeId, packagingId: last.packagingId, usluga: !!last.usluga } : e
}

/**
 * Wiersz „następna pozycja” pod ostatnią KOMPLETNĄ — gotowy z rodzajem, recepturą
 * i tuleją, czeka na gramaturę i ilość. Nie jest w formularzu, dopóki biuro w nim
 * czegoś nie wpisze; dzięki temu Enter, Tab i mysz prowadzą tak samo.
 */
export function wierszNastepny(lines: LineForm[]): LineForm | null {
  const last = lines[lines.length - 1]
  return last && pierwszyBrak(last) === null ? kolejnaPozycja(last) : null
}

/** Usunięcie pozycji, która ma już coś w magazynie lub na paletach, zrywa ich powiązanie — ostrzegamy. */
export function ostrzezenieUsuniecia(o: ClientOrder | null, lineId?: string): string | null {
  if (!o || !lineId) return null
  const l = o.lines.find(x => x.id === lineId)
  if (!l) return null
  const czesci = [(l.qtyStock ?? 0) > 0 ? `${l.qtyStock} szt. w magazynie` : '', (l.qtyDelivered ?? 0) > 0 ? `${l.qtyDelivered} szt. wydane` : ''].filter(Boolean)
  return czesci.length ? `Ta pozycja ma już ${czesci.join(' i ')}. Zapis z jej usunięciem może zostać odrzucony.` : null
}

export const sumy = (f: FormZam) => f.lines.filter(l => !pustyWiersz(l)).reduce((a, l) => ({ n: a.n + 1, szt: a.szt + num(l.qty), kg: a.kg + num(l.qty) * num(l.kgPerUnit),
  kgUsluga: a.kgUsluga + (l.usluga ? num(l.qty) * num(l.kgPerUnit) : 0) }), { n: 0, szt: 0, kg: 0, kgUsluga: 0 })
