/**
 * Papiery kursu — czysta logika (bez Reacta), te same zasady co stary MES
 * (`ZaladunekDrukPage`): kurs = jedno auto po załadunku; biuro dla każdego
 * odbiorcy decyduje, ile idzie na fakturę, a ile na WZ (całość jednym albo drugim, albo podział), podaje numer
 * faktury tego odbiorcy (pole 5 CMR) i czy drukuje HDI także do faktury.
 * Wystawienie robi serwer jedną operacją (`zaladunkiApi.wystaw`).
 */
import { cmrApi, containersApi, fakturySubiektApi, fetchBlob, hdiApi, openDocumentBlob, rozliczeniaPdf, wzApi, type DrukPalet } from '@/lib/api'
import { drukuj } from '@/lib/print'
import { doBase64 } from '@/lib/druk/base64'
import type { RodzajDruku } from '@/lib/druk/rodzaje'
import { cenaZPola, doPolaCeny } from '../kontrahenci/Cennik'

export interface DokKursu { id: string; number: string; doc_series?: string; split_scope?: string | null; scope?: string | null; date?: string | null; status?: string | null; /** WZ z cenami. */ valued?: boolean; loading_status?: string | null }
/** Tyle wystarczy, żeby złożyć listę papierów: pozycja kursu albo dokumenty zamówienia. */
export type ZrodloPapierow = Pick<PozycjaKursu, 'wz' | 'hdi' | 'cmr' | 'palety' | 'client_id' | 'client_name' | 'rozliczenia_otwarte' | 'saldo_na_wz' | 'saldo_zakres' | 'faktura'> & { faktury?: Array<Pick<DokKursu, 'id' | 'number' | 'date'>> }
export interface LiniaKursu { id: string; nazwa: string; /** rodzaj + receptura */ rodzaj: string; kg_per_unit: number; qty: number; qty_invoice: number | null }
/** `cena` i `zakup` w walucie WZ klienta (`waluta`). */
export interface TowarKursu { id: string; towar_id?: string; nazwa: string; jednostka: string; ilosc: number; strona: 'fv' | 'wz'; cena?: number | null; waluta?: string; zakup?: number | null }
export type WalutaWz = 'PLN' | 'EUR'
export interface PozycjaKursu {
  order_id: string
  order_no: string | null
  client_name: string | null
  /** Kontrahent zamówienia — bez niego nie ma zestawienia należności. */
  client_id?: string | null
  /** Biuro wprowadziło klientowi saldo otwarcia — bez tego zestawienie nie idzie do klienta. */
  rozliczenia_otwarte?: boolean
  /** Ustawienie klienta: tabelka salda pod WZ (domyślnie tak). */
  saldo_na_wz?: boolean
  /** Które saldo pod WZ. */
  saldo_zakres?: 'wszystko' | 'wz' | 'fv' | 'brak'
  /** 'do_wystawienia' — czeka na biuro; 'wystawiony'; 'rozjazd' — dokument ≠ załadunek. */
  wz_status: string | null
  /** Co FAKTYCZNIE wyjechało tym kursem (razem z usługą). */
  kg_zaladowane: number
  /** Z tego towar usługobiorcy (pozycje usługowe): idzie na WM i HDI „usługa”, nigdy na fakturę ani WZ. */
  kg_usluga?: number
  /** Pozycje sprzedaży do podziału na fakturę i WZ; brak = dzielimy tylko kilogramy. */
  linie?: LiniaKursu[]
  /** Waluta WZ i zapamiętane ceny klienta: rodzaj|receptura → cena. */
  cennik?: { waluta: WalutaWz; ceny: Record<WalutaWz, Record<string, number>> } | null
  /** Inne towary tego auta (jogurt, tortilla). */
  towary?: TowarKursu[]
  zaladowano: Array<{ stock_id: string; batch_no: string | null; szt: number }>
  wz: DokKursu[]
  hdi: DokKursu[]
  cmr: DokKursu[]
  /** Zapisany w biurze podział: kg na fakturę (podpowiedź startowa). */
  kg_fv_podzial?: number | null
  /** Numer faktury wpisany w dokumentach wystawionych przed załadunkiem. */
  faktura_nr?: string
  /** Klient z Polski: zapytać, czy wystawić CMR; wartość to podpowiedź. Brak = CMR bez pytania. */
  cmr_pytanie?: 'nie' | 'tak' | null
  /** HDI do faktury ma już numer z dokumentów sprzed załadunku. */
  hdi_fv?: boolean
  /** Druk „WZ na PALETY” — palety zwrotne, które wyjechały tym kursem do klienta. */
  palety?: DrukPalet[]
  /** Kartony z ujętymi sztukami: jeszcze niepełne albo rozstrzygnięte na załadunku. */
  ujecia?: import('@/lib/api').UjecieKartonu[]
  /** Faktura wystawiona w Subiekcie z tego kursu — tylko gdy jest jej PDF. */
  faktura?: { id: string; number: string } | null
  /** Pozostałe faktury tej wysyłki, gdy jest ich kilka. */
  faktury?: Array<{ id: string; number: string }>
}
export interface Kurs {
  id: string; plate: string; finished_at: string | null; printed_at: string | null; pozycje: PozycjaKursu[]
  /** Przewoźnik wpisany w dokumentach wystawionych przed załadunkiem. */
  transport?: { carrier_id: string; plate: string; instructions: string } | null
  /** Tylko przed załadunkiem: dlaczego nie można już tu wystawić i który kurs otworzyć. */
  przeszkoda?: string | null
  kurs_id?: string | null
}
/**
 * „Wystaw dokumenty przed załadunkiem” (22.12.2026) to ten sam ekran co papiery kursu:
 * zamówienie udaje kurs z jednym odbiorcą, a kurs po załadunku przejmuje numery i fakturę.
 */
const PRZED = 'przed:'
export const NAZWA_PRZED = 'Wystaw dokumenty przed załadunkiem'
export const kluczPrzed = (orderId: string) => PRZED + orderId
export const czyPrzed = (kursId: string) => kursId.startsWith(PRZED)
export const zamowieniePrzed = (kursId: string) => kursId.slice(PRZED.length)

/**
 * Decyzja biura dla jednego odbiorcy: dwa POŁĄCZONE pola — kg na fakturę i kg na WZ.
 * Biuro wpisuje dowolne z nich, drugie liczy się z tego, co wyjechało (07.11.2026:
 * „wpiszę w polu WZ 3000 kg, to w FV robi się 6000 kg i odwrotnie”). Puste `kgFv`
 * = jeszcze nic nie wpisano → całość na fakturę.
 */
export interface Decyzja { kgFv: string; kgWz: string; fakturaNr: string; hdiFv: boolean
  /** Pozycje wskazane przez biuro: id → sztuki na fakturę. Reszta dobiera się do kilogramów. */
  stale?: Record<string, number>
  /** Rozkład z serwera dla obecnych kilogramów i wskazań; puste = trzeba policzyć. To one idą na dokumenty. */
  szt?: Record<string, number>
  /** Ceny na WZ zmienione w oknie (tekst z pola); reszta z cennika klienta. */
  cenyWz?: Record<string, string>
  walutaWz?: WalutaWz
  /** Odpowiedź na pytanie o CMR (klienci z Polski); brak = podpowiedź z serwera. */
  cmr?: boolean
  /** Kilka faktur: kilogramy wszystkich oprócz ostatniej (tekst z pól), ostatnia bierze resztę. */
  czesci?: string[] }
/** HDI do faktury domyślnie WYŁĄCZONE (właściciel 30.12.2026; wcześniej biuro drukowało zawsze dwa). */
export const PUSTA_DECYZJA: Decyzja = { kgFv: '', kgWz: '', fakturaNr: '', hdiFv: false }
/** Czy odbiorca dostaje CMR: decyzja biura, a bez niej podpowiedź (polski NIP = bez CMR). */
export const zCmr = (p: Pick<PozycjaKursu, 'cmr_pytanie'>, d: Decyzja) => (p.cmr_pytanie ? d.cmr ?? p.cmr_pytanie !== 'nie' : true)

export interface Transport { carrier_id: string; plate: string; invoice_no: string; instructions: string }

/** Kilogramy kolejnych faktur; null = nie da się tak podzielić. */
export function kiloFaktur(razem: number, czesci: string[]): number[] | null {
  const k = czesci.map(c => (/^\d[\d\s]*([.,]\d{1,3})?$/.test(c.trim()) ? liczba(c) : 0))
  const reszta = Math.round((razem - k.reduce((s, x) => s + x, 0)) * 1000) / 1000
  return k.every(x => x > 0) && reszta > 0 ? [...k, reszta] : null
}
const liczba = (s: string) => { const v = parseFloat(String(s ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(v) ? v : 0 }

/**
 * Kilogramy, które biuro dzieli na fakturę i WZ — to, co wyjechało, BEZ usługi.
 * Towar usługobiorcy (VATAN: kurczak na usługę) fakturuje on sam; u nas dostaje tylko
 * WM i osobne HDI „usługa”.
 */
export const kgSprzedazy = (p: Pick<PozycjaKursu, 'kg_zaladowane' | 'kg_usluga'>) =>
  Math.max(0, Math.round((p.kg_zaladowane - (p.kg_usluga ?? 0)) * 1000) / 1000)
/** Odbiorca, który w tym kursie ma wyłącznie towar usługowy — nie ma czego dzielić. */
export const tylkoUsluga = (p: Pick<PozycjaKursu, 'kg_zaladowane' | 'kg_usluga'>) => (p.kg_usluga ?? 0) > 0 && kgSprzedazy(p) <= 1e-6

export const doWystawienia = (k: Kurs | null) => (k?.pozycje ?? []).filter(p => p.wz_status === 'do_wystawienia')

/** Liczba do pola edycji: przecinek dziesiętny, bez spacji tysięcy, do 3 miejsc. */
export const doPola = (n: number) => String(Math.round(Math.max(0, n) * 1000) / 1000).replace('.', ',')

/** Kilogramy na fakturę z decyzji (nic nie wpisano = całość, czyli to, co wyjechało). */
export const kgWpisane = (p: PozycjaKursu, d: Decyzja) => (d.kgFv.trim() === '' && d.kgWz.trim() === '' ? kgSprzedazy(p) : liczba(d.kgFv))
const kgSztuk = (p: PozycjaKursu, szt: Record<string, number>) => Math.round((p.linie ?? []).reduce((s, l) => s + (szt[l.id] ?? 0) * l.kg_per_unit, 0) * 1000) / 1000
/** Czy odbiorca ma podział pozycji (a nie „całość” w jedną stronę). */
export const dzieliPozycje = (p: PozycjaKursu, d: Decyzja) => {
  const kg = kgWpisane(p, d)
  return !!p.linie?.length && ((kg > 1e-6 && kg < kgSprzedazy(p) - 1e-6) || Object.keys(d.stale ?? {}).length > 0)
}
/** Kilogramy na fakturę: z policzonych sztuk, a dopóki ich nie ma — wpisane. */
export const kgNaFakture = (p: PozycjaKursu, d: Decyzja) => (d.szt && dzieliPozycje(p, d) ? kgSztuk(p, d.szt) : kgWpisane(p, d))

export interface GrupaPozycji { rodzaj: string; nazwa: string; linie: LiniaKursu[] }
export function grupyPozycji(p: PozycjaKursu): GrupaPozycji[] {
  const m = new Map<string, GrupaPozycji>()
  for (const l of p.linie ?? []) { const g = m.get(l.rodzaj); if (g) g.linie.push(l); else m.set(l.rodzaj, { rodzaj: l.rodzaj, nazwa: l.nazwa, linie: [l] }) }
  return [...m.values()]
}
export type Strona = 'fv' | 'wz' | 'dziel'
export const stronaGrupy = (g: GrupaPozycji, d: Decyzja): Strona =>
  g.linie.every(l => d.stale?.[l.id] === l.qty) ? 'fv' : g.linie.every(l => d.stale?.[l.id] === 0) ? 'wz' : 'dziel'
export function wskazGrupe(d: Decyzja, g: GrupaPozycji, s: Strona): Decyzja {
  const stale = { ...d.stale }
  for (const l of g.linie) { if (s === 'dziel') delete stale[l.id]; else stale[l.id] = s === 'fv' ? l.qty : 0 }
  return { ...d, stale, szt: undefined }
}
export const wskazSztuki = (d: Decyzja, l: LiniaKursu, n: number): Decyzja => ({ ...d, stale: { ...d.stale, [l.id]: n }, szt: undefined })
/** Decyzja z gotowych sztuk (zapisany podział, wystawiona faktura): całe rodzaje po jednej stronie zostają wskazane. */
export function zeSztuk(p: PozycjaKursu, d: Decyzja, szt: Record<string, number>): Decyzja {
  const fv = kgSztuk(p, szt), baza = kgSprzedazy(p)
  if (fv <= 1e-6 || fv >= baza - 1e-6) return calosc(p, d, fv <= 1e-6 ? 'wz' : 'fv')
  const stale: Record<string, number> = {}
  for (const g of grupyPozycji(p)) if (g.linie.every(l => szt[l.id] === l.qty) || g.linie.every(l => !szt[l.id])) for (const l of g.linie) stale[l.id] = szt[l.id] ?? 0
  return { ...d, kgFv: doPola(fv), kgWz: doPola(baza - fv), stale, szt }
}
/** Sztuki z wystawionej faktury, przycięte do tego, co wyjechało. */
export const sztukiFaktury = (p: PozycjaKursu, szt?: Record<string, number> | null) =>
  (szt && p.linie?.length ? Object.fromEntries(p.linie.map(l => [l.id, Math.min(l.qty, szt[l.id] ?? 0)])) : null)
export const kgNaWz = (p: PozycjaKursu, d: Decyzja) => Math.max(0, kgSprzedazy(p) - kgNaFakture(p, d))

/** Kebaby, które idą na WZ klienta: rodzaj i kilogramy. Podział bez policzonych sztuk = jeszcze nic. */
export function pozycjeNaWz(p: PozycjaKursu, d: Decyzja): Array<{ rodzaj: string; nazwa: string; kg: number }> {
  const u = uklad(p, d)
  if (u === 'fv' || (u === 'podzial' && !d.szt)) return []
  return grupyPozycji(p).map(g => ({ rodzaj: g.rodzaj, nazwa: g.nazwa, kg: Math.round(g.linie.reduce((s, l) => s + (l.qty - (u === 'wz' ? 0 : d.szt?.[l.id] ?? 0)) * l.kg_per_unit, 0) * 1000) / 1000 })).filter(g => g.kg > 0)
}
export const towaryNaWz = (p: PozycjaKursu, d: Decyzja) => (p.towary ?? []).filter(t => t.strona === 'wz' || uklad(p, d) === 'wz')
export const walutaNaWz = (p: PozycjaKursu, d: Decyzja): WalutaWz => (!towaryNaWz(p, d).length && d.walutaWz) || p.cennik?.waluta || 'PLN'
/** Teksty pól: wpisane teraz albo zapamiętane u klienta w tej walucie. */
export const cenyNaWz = (p: PozycjaKursu, d: Decyzja): Record<string, string> =>
  ({ ...Object.fromEntries(Object.entries(p.cennik?.ceny[walutaNaWz(p, d)] ?? {}).map(([k, c]) => [k, doPolaCeny(c)])), ...d.cenyWz })
/** null = brak ceny, undefined = błędny wpis (WZ ma ceny do dwóch miejsc). */
export function cenaNaWz(p: PozycjaKursu, d: Decyzja, rodzaj: string): number | null | undefined {
  const c = cenaZPola(cenyNaWz(p, d)[rodzaj] ?? '')
  return typeof c === 'number' && Math.abs(c * 100 - Math.round(c * 100)) > 1e-6 ? undefined : c
}
/** Kebaby bez ceny na WZ. Bez nich WZ wyjdzie do klienta bez cen. */
export const bezCenyNaWz = (p: PozycjaKursu, d: Decyzja) => (p.cennik ? pozycjeNaWz(p, d).filter(g => cenaNaWz(p, d, g.rodzaj) == null).map(g => g.nazwa) : [])

/** „UDO BEYAZ 3,20 €” — do okna potwierdzenia, żeby zapamiętana cena nie wyszła niezauważona. */
export const opisCenNaWz = (p: PozycjaKursu, d: Decyzja) => (p.cennik ? pozycjeNaWz(p, d).flatMap(g => { const c = cenaNaWz(p, d, g.rodzaj); return c == null ? [] : [`${g.nazwa} ${doPolaCeny(c)} ${walutaNaWz(p, d) === 'EUR' ? '€' : 'zł'}/kg`] }).join(', ') : '')

/** Wpis w jednym polu przelicza drugie z tego, co wyjechało. */
export function wpiszKg(p: PozycjaKursu, d: Decyzja, pole: 'fv' | 'wz', tekst: string): Decyzja {
  const pusty = tekst.trim() === ''
  const reszta = doPola(kgSprzedazy(p) - liczba(tekst))
  return pole === 'fv'
    ? { ...d, szt: undefined, kgFv: tekst, kgWz: pusty ? '' : reszta }
    : { ...d, szt: undefined, kgWz: tekst, kgFv: pusty ? '' : reszta }
}
/** Szybkie wybory: całość na fakturę / całość na WZ. */
export const calosc = (p: PozycjaKursu, d: Decyzja, na: 'fv' | 'wz'): Decyzja =>
  ({ ...d, stale: undefined, szt: undefined, ...(na === 'fv' ? { kgFv: doPola(kgSprzedazy(p)), kgWz: '0' } : { kgFv: '0', kgWz: doPola(kgSprzedazy(p)) }) })
export type Uklad = 'fv' | 'wz' | 'podzial'
export const uklad = (p: PozycjaKursu, d: Decyzja): Uklad => {
  const fv = kgNaFakture(p, d)
  if (kgSprzedazy(p) <= 1e-6) return 'wz'
  return fv >= kgSprzedazy(p) - 1e-6 ? 'fv' : fv <= 1e-6 ? 'wz' : 'podzial'
}

/**
 * Ciało `zaladunkiApi.wystaw` dla odbiorców czekających na biuro — albo komunikat,
 * dlaczego jeszcze nie można. Na fakturę od 0 (całość na WZ) do tego, co wyjechało.
 */
export function zamowieniaDoWystawienia(k: Kurs | null, decyzje: Record<string, Decyzja>):
  { orders: Array<{ order_id: string; cel_kg: number; invoice_no: string; hdi_fv: boolean; cmr?: false; szt_fv?: Record<string, number> }> } | { blad: string } {
  const czekajace = doWystawienia(k)
  if (!czekajace.length) return { blad: 'W tym kursie nic nie czeka na wystawienie.' }
  const orders = []
  const wiecej = czyPrzed(k?.id ?? '') ? 'jest w zamówieniu' : 'wyjechało'
  for (const p of czekajace) {
    const d = decyzje[p.order_id] ?? PUSTA_DECYZJA
    const kg = kgNaFakture(p, d)
    const kto = p.client_name || p.order_no || 'odbiorca'
    const fvTekst = d.kgFv.trim(), wzTekst = d.kgWz.trim()
    if ((fvTekst || wzTekst) && (!fvTekst || !Number.isFinite(parseFloat(fvTekst.replace(/\s/g, '').replace(',', '.')))))
      return { blad: `${kto}: wpisz kilogramy na fakturę albo na WZ.` }
    if (kg < -1e-6 || liczba(d.kgWz) < -1e-6) return { blad: `${kto}: kilogramy nie mogą być ujemne.` }
    if (kgWpisane(p, d) > kgSprzedazy(p) + 1e-6) return { blad: `${kto}: na fakturę nie może iść więcej niż ${wiecej}${p.kg_usluga ? ' bez usługi' : ''} (${kgSprzedazy(p)} kg).` }
    if (wzTekst && liczba(d.kgWz) > kgSprzedazy(p) + 1e-6) return { blad: `${kto}: na WZ nie może iść więcej niż ${wiecej}${p.kg_usluga ? ' bez usługi' : ''} (${kgSprzedazy(p)} kg).` }
    if (dzieliPozycje(p, d) && !d.szt) return { blad: `${kto}: przeliczam sztuki na fakturę i WZ…` }
    const naWz = p.cennik ? pozycjeNaWz(p, d) : []
    const zla = naWz.find(g => cenaNaWz(p, d, g.rodzaj) === undefined)
    if (zla) return { blad: `${kto}: popraw cenę na WZ: ${zla.nazwa} (najwyżej dwa miejsca po przecinku).` }
    const ceny_wz = naWz.length || (p.cennik && towaryNaWz(p, d).length)
      ? { waluta: walutaNaWz(p, d), ceny: Object.fromEntries(naWz.flatMap(g => { const c = cenaNaWz(p, d, g.rodzaj); return c == null ? [] : [[g.rodzaj, c]] })) } : undefined
    // Całość na WZ: dokumentów do faktury nie ma, więc HDI do faktury też nie.
    const zero = kg <= 1e-6
    orders.push({ order_id: p.order_id, cel_kg: zero ? 0 : Math.round(kg * 1000) / 1000, invoice_no: zero ? '' : d.fakturaNr.trim(), hdi_fv: zero ? false : d.hdiFv, ...(zCmr(p, d) ? {} : { cmr: false as const }), ...(d.szt && dzieliPozycje(p, d) ? { szt_fv: d.szt } : {}), ...(ceny_wz ? { ceny_wz } : {}) })
  }
  return { orders }
}

export interface PapierKursu { key: string; etykieta: string; numer: string; url: string; plik: string; data?: string | null
  /** Ile razy papier wychodzi we wspólnym wydruku (faktura: dla klienta i dla nas). */
  kopie?: number
  /** WZ dla klienta: czy brakuje na nim cen (inne papiery: brak pola). */
  bezCen?: boolean }

/** Po samej nazwie pliku widać, dla kogo jest, co to i jaki ma numer (28.12.2026). Tak samo składa serwer (`doc_pdf.py`). */
export const nazwaPliku = (klient: string | null | undefined, dokument: string, numer: string) =>
  `${`${klient ?? ''} ${dokument} ${(numer.startsWith(`${dokument}/`) ? numer.slice(dokument.length + 1) : numer).replace(/\//g, '-')}`.replace(/[\\/:*?"<>|\s]+/g, ' ').trim()}.pdf`

/**
 * Kolejność druku (właściciel 30.12.2026): faktura, HDI, HDI do faktury, CMR, CMR na drogę,
 * saldo pojemników, a WM na końcu, bo drukuje się rzadko. WZ klienta idzie zaraz po fakturze.
 */
const KOLEJNOSC = ['Faktura', 'WZ', 'HDI', 'HDI usługa', 'HDI do faktury', 'CMR do faktury', 'CMR na drogę', 'WZ na palety', 'Zestawienie należności', 'WM (wewnętrzny)']
const wKolejnosci = <T extends PapierKursu>(l: T[]) => [...l].sort((a, b) => KOLEJNOSC.indexOf(a.etykieta) - KOLEJNOSC.indexOf(b.etykieta))
/** Zestawienie należności wchodzi przed WM. */
export const zSaldem = (l: PapierKursu[], saldo: PapierKursu | null | undefined) => (saldo ? wKolejnosci([...l, saldo]) : l)
/** Dokumenty jednego odbiorcy do pobrania (PDF z serwera, ten sam wzór co stary MES), w kolejności druku. */
export function papieryPozycji(p: ZrodloPapierow): PapierKursu[] {
  const plik = (dokument: string, nr: string) => nazwaPliku(p.client_name, dokument, nr)
  return wKolejnosci<PapierKursu>([
    ...p.wz.map(d => ({ data: d.date, key: `wz-${d.id}`, etykieta: d.doc_series === 'WM' ? 'WM (wewnętrzny)' : 'WZ', numer: d.number, url: wzApi.pdfUrl(d.id), plik: plik(d.doc_series === 'WM' ? 'WM' : 'WZ', d.number), ...(d.doc_series !== 'WM' && d.valued !== undefined && !d.status?.startsWith('anul') ? { bezCen: !d.valued } : {}) })),
    ...p.hdi.map(d => ({ data: d.date, key: `hdi-${d.id}`, etykieta: d.scope === 'fv' ? 'HDI do faktury' : d.scope === 'usluga' ? 'HDI usługa' : 'HDI', numer: d.number, url: hdiApi.pdfUrl(d.id), plik: plik(d.scope === 'fv' ? 'HDI do faktury' : d.scope === 'usluga' ? 'HDI usługa' : 'HDI', d.number) })),
    ...p.cmr.map(d => ({ data: d.date, key: `cmr-${d.id}`, etykieta: d.scope === 'fv' ? 'CMR do faktury' : 'CMR na drogę', numer: d.number, url: cmrApi.pdfUrl(d.id), plik: plik(d.scope === 'fv' ? 'CMR do faktury' : 'CMR', d.number) })),
    ...[...(p.faktura ? [p.faktura] : []), ...(p.faktury ?? [])].map((f: Pick<DokKursu, 'id' | 'number' | 'date'>) => ({ data: f.date ?? null, key: `fv-${f.id}`, etykieta: 'Faktura', numer: f.number, url: fakturySubiektApi.pdfUrl(f.id), plik: plik('FAKTURA', f.number), kopie: 2 })),
    ...(p.palety ?? []).map(d => ({ data: d.date, key: `palety-${d.id}`, etykieta: 'WZ na palety', numer: d.number, url: containersApi.pdfUrl(d.id), plik: plik('PALETY', d.number) })),
  ])
}

/**
 * Papiery całego kursu, każdy raz. Druk palet jest jeden na klienta, a klient może mieć
 * w kursie kilka zamówień — bez tego drukowałby się tyle razy, ile zamówień.
 * 'wszystkie' — do „Zapisz wszystkie PDF” (zestawienie tylko bez WZ klienta);
 * 'zaznaczanie' — lista z ptaszkami (zestawienie zawsze).
 */
export function papieryKursu(kurs: Pick<Kurs, 'pozycje'> | null | undefined, dzis: string, tryb: 'wszystkie' | 'zaznaczanie'): PapierKursu[] {
  const out: PapierKursu[] = []
  const byly = new Set<string>()
  for (const p of kurs?.pozycje ?? []) {
    const saldo = saldoPozycji(p, dzis)
    const dodatek = saldo && (tryb === 'zaznaczanie' || saldo.doWszystkich) ? saldo : null
    for (const papier of zSaldem(papieryPozycji(p), dodatek)) {
      if (byly.has(papier.key)) continue
      byly.add(papier.key)
      out.push(papier)
    }
  }
  return out
}

export interface SaldoKursu extends PapierKursu {
  /** Wchodzi do „Pobierz wszystkie PDF” tylko, gdy odbiorca nie ma WZ klienta (saldo nie jest wtedy na WZ). */
  doWszystkich: boolean
}

/** Wybór salda ma sens tylko przy WZ (nie WM) klienta z otwartymi rozrachunkami. */
export const wyborSalda = (p: ZrodloPapierow): boolean =>
  !!p.client_id && !!p.rozliczenia_otwarte && p.wz.some(d => d.doc_series !== 'WM')

/**
 * Zestawienie należności odbiorcy — papier „na dziś”. Odbiorca bez `client_id` nie ma go wcale,
 * tak samo klient bez wprowadzonego salda otwarcia: wciąż winny z Excela dostałby „Brak należności”.
 * Gdy wysyłka idzie bez WZ do klienta (wszystko na fakturę; WM jest wewnętrzny), saldo nie ma
 * gdzie się pojawić, więc dochodzi do wydruku; przy WZ klienta jest już pod nim.
 */
export function saldoPozycji(p: ZrodloPapierow, dzis: string): SaldoKursu | null {
  if (!p.client_id || !p.rozliczenia_otwarte) return null
  const brakWz = !p.wz.some(d => d.doc_series !== 'WM')
  return { key: `saldo-${p.client_id}`, etykieta: 'Zestawienie należności', numer: '', url: rozliczeniaPdf.zestawienie(p.client_id, dzis), plik: nazwaPliku(p.client_name || p.client_id, 'SALDO', dzis), doWszystkich: brakWz }
}

/**
 * Kilka dokumentów w JEDNYM pliku PDF, w kolejności zaznaczenia na liście —
 * biuro drukuje komplet jednym poleceniem zamiast otwierać każdy papier osobno
 * (właściciel 13.11.2026: „zaznaczyć ptaszkiem i szybko wydrukować zaznaczone").
 * `pobierz` wstrzykiwane w testach; domyślnie PDF z serwera z sesją.
 */
export async function polaczPdfBajty(papiery: PapierKursu[], pobierz: (url: string) => Promise<Pick<Blob, 'arrayBuffer'>> = fetchBlob, onPostep?: (n: number) => void): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib')
  const calosc = await PDFDocument.create()
  // Po trzy naraz (serwer rysuje brakujące PDF-y sam, więcej by go zapchało), strony w kolejności listy.
  const pliki: ArrayBuffer[] = new Array(papiery.length)
  let nastepny = 0, gotowe = 0
  const pobieraj = async () => { while (nastepny < papiery.length) { const i = nastepny++; pliki[i] = await (await pobierz(papiery[i].url)).arrayBuffer(); onPostep?.(++gotowe) } }
  await Promise.all([pobieraj(), pobieraj(), pobieraj()])
  for (const [i, plik] of pliki.entries()) {
    const zrodlo = await PDFDocument.load(plik)
    for (let k = 0; k < (papiery[i].kopie ?? 1); k++) for (const strona of await calosc.copyPages(zrodlo, zrodlo.getPageIndices())) calosc.addPage(strona)
  }
  return calosc.save()
}

export async function polaczPdf(papiery: PapierKursu[], onPostep?: (n: number) => void): Promise<Blob> {
  const bajty = await polaczPdfBajty(papiery, undefined, onPostep)
  return new Blob([bajty.slice().buffer as ArrayBuffer], { type: 'application/pdf' })
}

/** Zaznaczone papiery → jeden PDF otwarty do wydruku. Jeden papier otwiera się wprost. */
/** `onPostep` liczy gotowe PDF-y, a `null` = wydruk przygotowany (dalej jest już okno druku). */
export async function drukujZaznaczone(papiery: PapierKursu[], nazwa: string, onPostep?: (n: number | null) => void): Promise<void> {
  if (!papiery.length) return
  const plik = `${nazwa.replace(/[\\/:*?"<>|\s]+/g, '_')}.pdf`
  // Nowa aplikacja na Windows: okno druku z zasobnikiem (19.11.2026).
  // Przeglądarka i starsza aplikacja: PDF w programie systemowym, jak dotąd.
  const { natywny } = await import('@/lib/druk/natywny')
  if (await natywny.dostepny()) {
    const rodzaje = new Set(papiery.map(p => p.key.split('-')[0]))
    const jeden = rodzaje.size === 1 ? [...rodzaje][0] : ''
    const rodzaj: RodzajDruku = jeden === 'wz' || jeden === 'cmr' || jeden === 'hdi' ? jeden : jeden === 'fv' ? 'faktura' : 'inne'
    const dokumentId = papiery.length === 1 ? papiery[0].key.slice(papiery[0].key.indexOf('-') + 1) : undefined
    const bajty = await polaczPdfBajty(papiery, undefined, onPostep)
    onPostep?.(null)
    await drukuj({ rodzaj, tytul: nazwa, pdfBase64: doBase64(bajty), rejestr: { dokumentId } })
    return
  }
  await openDocumentBlob(await polaczPdf(papiery, onPostep), papiery.length === 1 ? papiery[0].plik : plik)
}

/** Decyzja startowa: zapisany w biurze podział (kg na FV), inaczej całość na fakturę. */
export function startowaDecyzja(p: PozycjaKursu): Decyzja {
  const pusta = { ...PUSTA_DECYZJA, fakturaNr: p.faktura_nr ?? '', hdiFv: !!p.hdi_fv }
  if (p.kg_fv_podzial == null || tylkoUsluga(p)) return pusta
  if (p.linie?.length && p.linie.every(l => l.qty_invoice != null)) return zeSztuk(p, pusta, Object.fromEntries(p.linie.map(l => [l.id, l.qty_invoice!])))
  return wpiszKg(p, pusta, 'fv', doPola(Math.min(p.kg_fv_podzial, kgSprzedazy(p))))
}
