/**
 * Moduł „Dokumenty” — czyste funkcje: wiersz z API → `Dok`, filtr, sort, dostępność działań.
 * Dokumentów jest kilkaset (prod 14.11.2026: 447 WZ, 188 HDI, 187 CMR), więc wszystko
 * liczymy na kliencie — filtr i sort odpowiadają od razu.
 */
export type Rodzaj = 'wz' | 'cmr' | 'hdi' | 'palety'
/** Zakładki modułu: WM i WZ osobno (właściciel 30.12.2026), choć to jeden rodzaj w API. */
export type Zakladka = Rodzaj | 'wm'
export const zakladkaDok = (d: Pick<Dok, 'rodzaj' | 'seria'>): Zakladka => (d.seria === 'WM' ? 'wm' : d.rodzaj)
type Wiersz = Record<string, unknown>
import type { DrukPalet } from '@/lib/api'

export interface Dok {
  rodzaj: Rodzaj
  id: string
  numer: string
  /** ISO `YYYY-MM-DD` albo '' (stare dokumenty bez daty). */
  data: string
  klient: string
  orderId?: string
  orderNo?: string
  stan: 'aktywny' | 'anulowany'
  etykietaStanu: string
  seria?: 'WZ' | 'WM'
  wartosc?: number | null
  waluta?: string
  rodzajHdi?: string
  przewoznik?: string
  /** WM albo HDI wyjazdu sztuk: po załadunku poprawia się cały wyjazd, nie dokument. */
  sztuki?: boolean
  /** Druk palet: dane do okien „Popraw wydane” / „Wpisz zwrot” i skrót „wydano · saldo”. */
  druk?: DrukPalet
  zrodlo: Wiersz
}

const s = (v: unknown) => (v == null ? '' : String(v))
// CMR i HDI zapisują `issue_date` jako DD.MM.RRRR, WZ — ISO.
const iso = (v: unknown) => {
  const t = s(v).trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10)
  const m = t.match(/^(\d{2})\.(\d{2})\.(\d{4})$/)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
}
const anulowany = (r: Wiersz) => s(r.status).toLowerCase().startsWith('anul')
const RODZAJ: Record<string, string> = { calosc: 'całość', fv: 'do faktury', usluga: 'usługa' }

export function zWz(r: Wiersz): Dok {
  const an = anulowany(r)
  const etykieta = an ? 'anulowany' : r.loading_status === 'rozjazd' ? 'rozjazd' : r.loaded_at ? 'załadowany' : 'wystawiony'
  return {
    rodzaj: 'wz', id: s(r.id), numer: s(r.number), data: iso(r.release_date) || iso(r.issued_date), klient: s(r.buyer_name),
    orderId: r.order_id ? s(r.order_id) : undefined, orderNo: r.order_no ? s(r.order_no) : undefined,
    stan: an ? 'anulowany' : 'aktywny', etykietaStanu: etykieta, seria: s(r.doc_series) === 'WM' ? 'WM' : 'WZ',
    wartosc: r.valued ? Number(r.total_value ?? 0) : null, waluta: s(r.currency) || 'PLN', sztuki: r.order_rodzaj === 'sztuki', zrodlo: r,
  }
}
const STAN_PALET: Record<string, string> = { oczekuje: 'czeka na zwrot', rozliczony: 'rozliczony', anulowany: 'anulowany' }
/** Druk palet z kursu (`/containers/docs?kind=palety_kursu`) → wiersz listy. */
export function zPalety(r: Wiersz): Dok {
  const an = anulowany(r)
  const zam = (Array.isArray(r.orders) ? r.orders : []) as Array<{ id: string; orderNo: string }>
  const linie = (Array.isArray(r.lines) ? r.lines : []) as Array<{ assetType: string; inQty: number; outQty: number }>
  const partner = (r.partner ?? {}) as { name?: string }
  return {
    rodzaj: 'palety', id: s(r.id), numer: s(r.number), data: iso(r.docDate), klient: s(partner.name),
    orderId: zam[0]?.id, orderNo: zam.length ? zam.map(z => z.orderNo).join(', ') : undefined,
    stan: an ? 'anulowany' : 'aktywny', etykietaStanu: STAN_PALET[s(r.status)] ?? s(r.status),
    druk: {
      id: s(r.id), number: s(r.number), date: iso(r.docDate), status: s(r.status), kind: s(r.kind),
      lines: linie.map(l => ({ asset_type: l.assetType, in_qty: Number(l.inQty) || 0, out_qty: Number(l.outQty) || 0 })),
      balance_after: (r.balanceAfter ?? {}) as Record<string, number>,
    },
    zrodlo: r,
  }
}
export function zCmr(r: Wiersz): Dok {
  const an = anulowany(r)
  return {
    rodzaj: 'cmr', id: s(r.id), numer: s(r.number), data: iso(r.issue_date) || iso(r.created_at), klient: s(r.client_name),
    // CMR z wydania z kiosku trzyma w `order_id` id wydania — zamówienie tylko, gdy jest jego numer.
    orderId: r.order_id && r.order_no ? s(r.order_id) : undefined, orderNo: r.order_no ? s(r.order_no) : undefined,
    stan: an ? 'anulowany' : 'aktywny', etykietaStanu: an ? 'anulowany' : 'wystawiony',
    przewoznik: r.carrier_name ? s(r.carrier_name) : undefined, rodzajHdi: r.scope ? RODZAJ[s(r.scope)] ?? s(r.scope) : undefined, zrodlo: r,
  }
}
export function zHdi(r: Wiersz): Dok {
  const an = anulowany(r)
  return {
    rodzaj: 'hdi', id: s(r.id), numer: s(r.number), data: iso(r.issue_date) || iso(r.created_at), klient: s(r.client_name),
    orderId: r.order_id ? s(r.order_id) : undefined, orderNo: r.order_no ? s(r.order_no) : undefined,
    stan: an ? 'anulowany' : 'aktywny', etykietaStanu: an ? 'anulowany' : r.incomplete ? 'niekompletny' : 'wystawiony',
    rodzajHdi: RODZAJ[s(r.scope) || 'calosc'] ?? s(r.scope), sztuki: r.order_rodzaj === 'sztuki', zrodlo: r,
  }
}

export type Okres = 'dzis' | '7dni' | 'miesiac' | 'poprzedni' | 'wszystko' | 'zakres'
export interface Filtr {
  szukaj: string
  okres: Okres
  od?: string
  do?: string
  klient: string
  stan: 'aktywne' | 'anulowane' | 'wszystkie'
}
export const FILTR_DOMYSLNY: Filtr = { szukaj: '', okres: 'miesiac', klient: '', stan: 'aktywne' }

export const normKlient = (k: string) => k.toLowerCase().replace(/\s+/g, ' ').trim()
const dodajDni = (d: string, n: number) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10) }

/** Zakres dat [od, do] dla okresu; null = bez ograniczenia. */
export function zakresOkresu(f: Filtr, dzis: string): [string, string] | null {
  const m = dzis.slice(0, 7)
  switch (f.okres) {
    case 'dzis': return [dzis, dzis]
    case '7dni': return [dodajDni(dzis, -6), dzis]
    case 'miesiac': return [`${m}-01`, `${m}-31`]
    case 'poprzedni': { const p = dodajDni(`${m}-01`, -1).slice(0, 7); return [`${p}-01`, `${p}-31`] }
    case 'zakres': return [f.od || '0000-01-01', f.do || '9999-12-31']
    default: return null
  }
}

export function filtruj(dok: Dok[], f: Filtr, dzis: string): Dok[] {
  const zakres = zakresOkresu(f, dzis)
  const q = f.szukaj.trim().toLowerCase()
  const kl = normKlient(f.klient)
  return dok.filter(d => {
    if (f.stan === 'aktywne' && d.stan !== 'aktywny') return false
    if (f.stan === 'anulowane' && d.stan !== 'anulowany') return false
    if (zakres && (!d.data || d.data < zakres[0] || d.data > zakres[1])) return false
    if (kl && normKlient(d.klient) !== kl) return false
    if (q && !`${d.numer} ${d.klient} ${d.orderNo ?? ''}`.toLowerCase().includes(q)) return false
    return true
  })
}

export type Kolumna = 'numer' | 'data' | 'klient' | 'zamowienie' | 'wartosc' | 'stan'
/** Klucz numeru „WZ/7/11/26” → rok, miesiąc, kolejny; „7/11/26/1” (CMR na drogę) stoi przy swoim „7/11/26”. */
const kluczNumeru = (n: string) => {
  const m = n.match(/(\d+)\/(\d{1,2})\/(\d{2,4})(?:\/1)?\s*$/)
  if (!m) return [0, 0, 0, n] as const
  const rok = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3])
  return [rok, Number(m[2]), Number(m[1]), n] as const
}
export function sortuj(dok: Dok[], kol: Kolumna, kier: 'asc' | 'desc'): Dok[] {
  const z = kier === 'asc' ? 1 : -1
  const cmp = (a: Dok, b: Dok): number => {
    switch (kol) {
      case 'numer': { const x = kluczNumeru(a.numer), y = kluczNumeru(b.numer); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return ((x[i] as number) - (y[i] as number)) * z; return a.numer.localeCompare(b.numer, 'pl') * z }
      case 'data': if (!a.data || !b.data) return a.data ? -1 : b.data ? 1 : 0; return a.data.localeCompare(b.data) * z || cmpNum(a, b) * z
      case 'klient': return a.klient.localeCompare(b.klient, 'pl') * z
      case 'zamowienie': return (a.orderNo ?? '').localeCompare(b.orderNo ?? '', 'pl', { numeric: true }) * z
      case 'wartosc': return ((a.wartosc ?? -1) - (b.wartosc ?? -1)) * z
      case 'stan': return a.etykietaStanu.localeCompare(b.etykietaStanu, 'pl') * z
    }
  }
  const cmpNum = (a: Dok, b: Dok) => { const x = kluczNumeru(a.numer), y = kluczNumeru(b.numer); return (x[0] - y[0]) || (x[1] - y[1]) || (x[2] - y[2]) }
  return [...dok].sort(cmp)
}

export type Dzialanie = 'ceny' | 'dopisz' | 'anuluj' | 'rozjazd' | 'edytujCmr' | 'anulujHdi'
export type Dostepnosc = { ok: boolean; powod?: string }
const nie = (powod: string): Dostepnosc => ({ ok: false, powod })
const tak: Dostepnosc = { ok: true }

/** Co wolno zrobić z dokumentem — te same reguły, których pilnuje serwer, żeby
 *  przycisk był wyłączony z podpowiedzią zamiast kończyć się błędem po kliknięciu. */
export function dzialania(d: Dok, kontekst: { wzZHdi?: Set<string> } = {}): Record<Dzialanie, Dostepnosc> {
  const brak = nie('nie dotyczy tego dokumentu')
  const r = d.zrodlo
  const an = d.stan === 'anulowany'
  const w: Record<Dzialanie, Dostepnosc> = { ceny: brak, dopisz: brak, anuluj: brak, rozjazd: brak, edytujCmr: brak, anulujHdi: brak }
  if (d.rodzaj === 'wz') {
    w.ceny = an ? nie('dokument jest anulowany') : r.split_scope === 'calosc' ? nie('WM ma tylko ilości i zdejmuje stan. Ceny wpisz na WZ dla klienta') : tak
    w.dopisz = an ? nie('dokument jest anulowany') : tak
    w.anuluj = an ? nie('dokument jest już anulowany')
      : kontekst.wzZHdi?.has(d.id) ? nie('do tej WZ jest wystawione HDI — najpierw anuluj HDI (zakładka HDI)')
      : d.sztuki ? nie('to wyjazd sztuk, który już pojechał. Użyj „Popraw wyjazd…”')
      : r.split_scope ? nie('dokument z kompletu — anuluj go w oknie „Wystaw dokumenty przed załadunkiem”')
      : r.source_type === 'order' && (r.loaded_at || r.loading_status) ? nie('po załadunku towar jest na aucie — anulowanie oddałoby na stan coś, czego nie ma')
      : (r.source_type === 'order' || r.source_type === 'manual') ? tak
      : nie('ten rodzaj WZ anuluje się w miejscu, z którego powstał')
    w.rozjazd = r.loading_status === 'rozjazd' && r.source_id ? tak : nie('dokument zgadza się z załadunkiem')
  } else if (d.rodzaj === 'cmr') {
    w.edytujCmr = an ? nie('dokument jest anulowany') : tak
  } else {
    w.anulujHdi = an ? nie('dokument jest już anulowany') : tak
  }
  return w
}
