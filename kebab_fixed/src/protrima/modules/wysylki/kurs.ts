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

export interface DokKursu { id: string; number: string; doc_series?: string; split_scope?: string | null; scope?: string | null; date?: string | null; status?: string | null; loading_status?: string | null }
/** Tyle wystarczy, żeby złożyć listę papierów: pozycja kursu albo dokumenty zamówienia. */
export type ZrodloPapierow = Pick<PozycjaKursu, 'wz' | 'hdi' | 'cmr' | 'palety' | 'client_id' | 'client_name' | 'rozliczenia_otwarte' | 'saldo_na_wz' | 'faktura'>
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
  /** 'do_wystawienia' — czeka na biuro; 'wystawiony'; 'rozjazd' — dokument ≠ załadunek. */
  wz_status: string | null
  /** Co FAKTYCZNIE wyjechało tym kursem (razem z usługą). */
  kg_zaladowane: number
  /** Z tego towar usługobiorcy (pozycje usługowe): idzie na WM i HDI „usługa”, nigdy na fakturę ani WZ. */
  kg_usluga?: number
  zaladowano: Array<{ stock_id: string; batch_no: string | null; szt: number }>
  wz: DokKursu[]
  hdi: DokKursu[]
  cmr: DokKursu[]
  /** Zapisany w biurze podział: kg na fakturę (podpowiedź startowa). */
  kg_fv_podzial?: number | null
  /** Numer faktury wpisany w dokumentach wystawionych przed załadunkiem. */
  faktura_nr?: string
  /** Druk „WZ na PALETY” — palety zwrotne, które wyjechały tym kursem do klienta. */
  palety?: DrukPalet[]
  /** Faktura wystawiona w Subiekcie z tego kursu — tylko gdy jest jej PDF. */
  faktura?: { id: string; number: string } | null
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
export interface Decyzja { kgFv: string; kgWz: string; fakturaNr: string; hdiFv: boolean }
/** HDI do faktury domyślnie WŁĄCZONE — biuro drukuje zawsze dwa HDI (29.09.2026). */
export const PUSTA_DECYZJA: Decyzja = { kgFv: '', kgWz: '', fakturaNr: '', hdiFv: true }

export interface Transport { carrier_id: string; plate: string; invoice_no: string; instructions: string }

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
export const kgNaFakture = (p: PozycjaKursu, d: Decyzja) => (d.kgFv.trim() === '' && d.kgWz.trim() === '' ? kgSprzedazy(p) : liczba(d.kgFv))
export const kgNaWz = (p: PozycjaKursu, d: Decyzja) => Math.max(0, kgSprzedazy(p) - kgNaFakture(p, d))

/** Wpis w jednym polu przelicza drugie z tego, co wyjechało. */
export function wpiszKg(p: PozycjaKursu, d: Decyzja, pole: 'fv' | 'wz', tekst: string): Decyzja {
  const pusty = tekst.trim() === ''
  const reszta = doPola(kgSprzedazy(p) - liczba(tekst))
  return pole === 'fv'
    ? { ...d, kgFv: tekst, kgWz: pusty ? '' : reszta }
    : { ...d, kgWz: tekst, kgFv: pusty ? '' : reszta }
}
/** Szybkie wybory: całość na fakturę / całość na WZ. */
export const calosc = (p: PozycjaKursu, d: Decyzja, na: 'fv' | 'wz'): Decyzja =>
  na === 'fv' ? { ...d, kgFv: doPola(kgSprzedazy(p)), kgWz: '0' } : { ...d, kgFv: '0', kgWz: doPola(kgSprzedazy(p)) }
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
  { orders: Array<{ order_id: string; cel_kg: number; invoice_no: string; hdi_fv: boolean }> } | { blad: string } {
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
    if (kg > kgSprzedazy(p) + 1e-6) return { blad: `${kto}: na fakturę nie może iść więcej niż ${wiecej}${p.kg_usluga ? ' bez usługi' : ''} (${kgSprzedazy(p)} kg).` }
    if (wzTekst && liczba(d.kgWz) > kgSprzedazy(p) + 1e-6) return { blad: `${kto}: na WZ nie może iść więcej niż ${wiecej}${p.kg_usluga ? ' bez usługi' : ''} (${kgSprzedazy(p)} kg).` }
    // Całość na WZ: dokumentów do faktury nie ma, więc HDI do faktury też nie.
    const zero = kg <= 1e-6
    orders.push({ order_id: p.order_id, cel_kg: zero ? 0 : Math.round(kg * 1000) / 1000, invoice_no: zero ? '' : d.fakturaNr.trim(), hdi_fv: zero ? false : d.hdiFv })
  }
  return { orders }
}

export interface PapierKursu { key: string; etykieta: string; numer: string; url: string; plik: string; data?: string | null
  /** Ile razy papier wychodzi we wspólnym wydruku (faktura: dla klienta i dla nas). */
  kopie?: number }

/** Dokumenty jednego odbiorcy do pobrania (PDF z serwera, ten sam wzór co stary MES). */
export function papieryPozycji(p: ZrodloPapierow): PapierKursu[] {
  const plik = (pre: string, nr: string) => `${pre}-${nr.replace(/[\\/]/g, '-')}.pdf`
  return [
    ...p.wz.map(d => ({ data: d.date, key: `wz-${d.id}`, etykieta: d.doc_series === 'WM' ? 'WM (wewnętrzny)' : 'WZ', numer: d.number, url: wzApi.pdfUrl(d.id), plik: plik(d.doc_series === 'WM' ? 'WM' : 'WZ', d.number) })),
    ...p.hdi.map(d => ({ data: d.date, key: `hdi-${d.id}`, etykieta: d.scope === 'fv' ? 'HDI do faktury' : d.scope === 'usluga' ? 'HDI usługa' : 'HDI', numer: d.number, url: hdiApi.pdfUrl(d.id), plik: plik('HDI', d.number) })),
    ...p.cmr.map(d => ({ data: d.date, key: `cmr-${d.id}`, etykieta: d.scope === 'fv' ? 'CMR do faktury' : 'CMR na drogę', numer: d.number, url: cmrApi.pdfUrl(d.id), plik: plik('CMR', d.number) })),
    ...(p.faktura ? [{ data: null, key: `fv-${p.faktura.id}`, etykieta: 'Faktura', numer: p.faktura.number, url: fakturySubiektApi.pdfUrl(p.faktura.id), plik: plik('FAKTURA', p.faktura.number), kopie: 2 }] : []),
    ...(p.palety ?? []).map(d => ({ data: d.date, key: `palety-${d.id}`, etykieta: 'WZ na palety', numer: d.number, url: containersApi.pdfUrl(d.id), plik: plik('PALETY', d.number) })),
  ]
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
    const dodatki = saldo && (tryb === 'zaznaczanie' || saldo.doWszystkich) ? [saldo] : []
    for (const papier of [...papieryPozycji(p), ...dodatki]) {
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

/** Ptaszek „z saldem” ma sens tylko przy WZ (nie WM) klienta z otwartymi rozrachunkami. */
export const ptaszekSalda = (p: ZrodloPapierow): boolean =>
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
  const klient = (p.client_name || p.client_id).replace(/[\\/:*?"<>|\s]+/g, '_')
  return { key: `saldo-${p.client_id}`, etykieta: 'Zestawienie należności', numer: '', url: rozliczeniaPdf.zestawienie(p.client_id, dzis), plik: `SALDO_${klient}_${dzis}.pdf`, doWszystkich: brakWz }
}

/**
 * Kilka dokumentów w JEDNYM pliku PDF, w kolejności zaznaczenia na liście —
 * biuro drukuje komplet jednym poleceniem zamiast otwierać każdy papier osobno
 * (właściciel 13.11.2026: „zaznaczyć ptaszkiem i szybko wydrukować zaznaczone").
 * `pobierz` wstrzykiwane w testach; domyślnie PDF z serwera z sesją.
 */
export async function polaczPdfBajty(papiery: PapierKursu[], pobierz: (url: string) => Promise<Pick<Blob, 'arrayBuffer'>> = fetchBlob): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib')
  const calosc = await PDFDocument.create()
  // Po trzy naraz (serwer rysuje brakujące PDF-y sam, więcej by go zapchało), strony w kolejności listy.
  const pliki: ArrayBuffer[] = new Array(papiery.length)
  let nastepny = 0
  const pobieraj = async () => { while (nastepny < papiery.length) { const i = nastepny++; pliki[i] = await (await pobierz(papiery[i].url)).arrayBuffer() } }
  await Promise.all([pobieraj(), pobieraj(), pobieraj()])
  for (const [i, plik] of pliki.entries()) {
    const zrodlo = await PDFDocument.load(plik)
    for (let k = 0; k < (papiery[i].kopie ?? 1); k++) for (const strona of await calosc.copyPages(zrodlo, zrodlo.getPageIndices())) calosc.addPage(strona)
  }
  return calosc.save()
}

export async function polaczPdf(papiery: PapierKursu[]): Promise<Blob> {
  const bajty = await polaczPdfBajty(papiery)
  return new Blob([bajty.slice().buffer as ArrayBuffer], { type: 'application/pdf' })
}

/** Zaznaczone papiery → jeden PDF otwarty do wydruku. Jeden papier otwiera się wprost. */
export async function drukujZaznaczone(papiery: PapierKursu[], nazwa: string): Promise<void> {
  if (!papiery.length) return
  const plik = `${nazwa.replace(/[\\/:*?"<>|\s]+/g, '_')}.pdf`
  // Nowa aplikacja na Windows: okno druku z zasobnikiem (19.11.2026).
  // Przeglądarka i starsza aplikacja: PDF w programie systemowym, jak dotąd.
  const { natywny } = await import('@/lib/druk/natywny')
  if (await natywny.dostepny()) {
    const rodzaje = new Set(papiery.map(p => p.key.split('-')[0]))
    const jeden = rodzaje.size === 1 ? [...rodzaje][0] : ''
    const rodzaj: RodzajDruku = jeden === 'wz' || jeden === 'cmr' || jeden === 'hdi' ? jeden : 'inne'
    const dokumentId = papiery.length === 1 ? papiery[0].key.slice(papiery[0].key.indexOf('-') + 1) : undefined
    await drukuj({ rodzaj, tytul: nazwa, pdfBase64: doBase64(await polaczPdfBajty(papiery)), rejestr: { dokumentId } })
    return
  }
  await openDocumentBlob(await polaczPdf(papiery), papiery.length === 1 ? papiery[0].plik : plik)
}

/** Decyzja startowa: zapisany w biurze podział (kg na FV), inaczej całość na fakturę. */
export function startowaDecyzja(p: PozycjaKursu): Decyzja {
  const pusta = { ...PUSTA_DECYZJA, fakturaNr: p.faktura_nr ?? '' }
  if (p.kg_fv_podzial == null || tylkoUsluga(p)) return pusta
  return wpiszKg(p, pusta, 'fv', doPola(Math.min(p.kg_fv_podzial, kgSprzedazy(p))))
}
