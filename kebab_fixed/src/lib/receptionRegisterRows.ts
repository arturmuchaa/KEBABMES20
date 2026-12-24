/**
 * receptionRegisterRows — dane MES → wiersze kart HACCP 1.1.1 i 1.1.1/2.
 *
 * Karta 1.1.1 rejestruje DOSTAWY (jeden wiersz = jeden numer przyjęcia),
 * karta 1.1.1/2 rozbija każdą dostawę na NUMERY PORZĄDKOWE.
 *
 * Skąd biorą się kolumny 1.1.1:
 *   * a-f (numery, dostawca, asortyment, data, dokument) — z dokumentu dostawy;
 *   * f-k (ocena wizualna, temperatury, zgodność kg, uwagi, kwalifikacja) —
 *     z kontroli HACCP dostawy (`reception_checks`), którą biuro uzupełnia
 *     po przyjęciu, a docelowo operator przy rampie;
 *   * l-m (wykonał, sprawdził) — z podpisów elektronicznych, jako obrazek.
 *
 * Do 31.08.2026 f-m zostawały PUSTE i zakład dopisywał je długopisem —
 * system nie miał ich skąd wziąć. Teraz ma, więc karta wychodzi kompletna,
 * a pusta kratka znaczy naprawdę „nie zmierzono", nie „system nie wie".
 *
 * Karta 1.1.1/2 nie ma kolumn pomiarowych i drukuje się kompletna od zawsze:
 * wszystko poza uwagami i podpisem system zna, łącznie z mięsem z rozbioru.
 *
 * Zero importów z React/UI — moduł ma się dać przetestować w vitest.
 */
import type { Reception } from '@/types'

/** Komórka karty: tekst albo obrazek podpisu (kolumny m/n karty 1.1.1).
 *  Typ wprowadzony razem z kolumnami f-k, choć obrazki dochodzą dopiero
 *  z podpisami — inaczej siatkę wydruku trzeba by przepisywać dwa razy. */
export type Cell = string | { png: string; name?: string; when?: string }

/** Data i godzina podpisu do kratki — „02.09.2026 20:19".
 *  Bez sekund: na karcie liczy się CZY i KIEDY, sekundy ma protokół.
 *  Papierowa karta zawsze miała datę przy podpisie i kontrola jej szuka. */
export function chwilaPodpisu(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const dwa = (n: number) => String(n).padStart(2, '0')
  return `${dwa(d.getDate())}.${dwa(d.getMonth() + 1)}.${d.getFullYear()} `
    + `${dwa(d.getHours())}:${dwa(d.getMinutes())}`
}

/** Wpis kontroli HACCP w kształcie, w jakim oddaje go backend. */
export interface RegisterCheck {
  visual?: string | null
  tempChamber?: number | null
  tempMeat?: number | null
  kgMatch?: string | null
  notes?: string | null
  verdict?: string | null
  signatures?: {
    wykonal?: { png: string; signerName?: string; signedAt?: string | null }
    sprawdzil?: { png: string; signerName?: string; signedAt?: string | null }
  }
}

/** 'bz' → „b/z" (tak brzmi legenda karty), 'N' → „N", brak → pusto. */
function ocena(v: string | null | undefined): string {
  if (v === 'bz') return 'b/z'
  return v === 'N' ? 'N' : ''
}

/** Podpis na karcie: obrazek albo PUSTA kratka. Podpis unieważniony
 *  (dane zmieniono po podpisaniu) nie dociera tu wcale — backend oddaje
 *  tylko aktywne. Pusta kratka jest uczciwa; podpis pod zmienioną treścią
 *  nie jest. */
export function podpis(
  sig?: { png: string; signerName?: string; signedAt?: string | null },
): Cell {
  // Pod podpisem staje PEŁNE imię i nazwisko oraz data z godziną. Sam rysunek
  // nie mówi kontroli nic — dowodem jest KTO i KIEDY. Tak też wyglądała karta
  // papierowa: parafka zawsze szła z datą.
  return sig
    ? { png: sig.png, name: sig.signerName, when: chwilaPodpisu(sig.signedAt) }
    : ''
}

/** Temperatura po polsku. Zero jest POMIAREM, nie brakiem — `plNum`
 *  zwraca dla zera pusty napis, więc tutaj nie da się go użyć. */
function temp(v: number | null | undefined): string {
  if (v === null || v === undefined) return ''
  return v.toLocaleString('pl-PL', { maximumFractionDigits: 1 })
}

/** Formy prawne obcinane w kolumnie „skrócona nazwa dostawcy". */
const LEGAL_FORMS = [
  /\s+SP[ÓO]ŁKA\s+Z\s+OGRANICZON[ĄA]\s+ODPOWIEDZIALNO[ŚS]CI[ĄA].*$/i,
  /\s+SP[ÓO]ŁKA\s+(AKCYJNA|JAWNA|KOMANDYTOWA).*$/i,
  /\s+SP\.\s*Z\s*O\.?\s*O\.?.*$/i,
  /\s+S\.?A\.?$/i,
]

/**
 * shortSupplier — kolumna (b) ma 27 mm, a pełna nazwa z KRS ma 45 znaków.
 * Obcinamy formę prawną, nie nazwę: „KOKO SPÓŁKA Z OGRANICZONĄ…" → „KOKO".
 */
export function shortSupplier(name: string): string {
  let out = (name || '').trim().replace(/^["„]|["”]$/g, '')
  for (const re of LEGAL_FORMS) out = out.replace(re, '')
  return out.replace(/["„”]/g, '').trim()
}

/** ISO → dd.mm.rrrr; puste zostaje puste (pusta kratka, nie „Invalid Date"). */
export function plDate(iso: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return ''
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}.${m}.${y}`
}

/** Liczba po polsku, bez zer końcowych: 5235 → „5235", 12.5 → „12,5". */
export function plNum(n: number, decimals = 1): string {
  if (!Number.isFinite(n) || n === 0) return ''
  return n.toLocaleString('pl-PL', { maximumFractionDigits: decimals })
}

/**
 * liveBatches — numery porządkowe, które NAPRAWDĘ przyjechały.
 *
 * Anulowana rejestracja to korekta naszej własnej pomyłki przy wpisywaniu,
 * a nie zdarzenie przy rampie: w bazie ma techniczny numer „ANUL-<id>",
 * którego nie wolno wydrukować na karcie HACCP, i podbijałaby wagę dostawy
 * (7/08/2026 FARMEX: 20 010 kg zamiast 10 005). Dostawa ODRZUCONA przy aucie
 * to co innego — tę rejestruje się normalnie i opisuje w kolumnie oceny.
 */
function liveBatches(r: Reception) {
  return r.batches.filter(b => b.status !== 'cancelled')
}

/**
 * documentLabel — kolumna (f): „HDI lub numer faktury, WZ lub inny dokument
 * przywozowy". HDI dostawcy ma własny numer i osobno wskazuje dokument
 * handlowy („Nr 33656 do dokumentu WZ 388/MDU/08/2026"), więc na karcie
 * podajemy oba — inspektor po każdym z nich trafi do tej samej dostawy.
 */
export function documentLabel(hdiNo: string, documentNo: string): string {
  const hdi = (hdiNo || '').trim()
  const doc = (documentNo || '').trim()
  // Każdy dokument w OSOBNEJ linii. Właściciel (2026-09-09): „jak są dwa
  // dokumenty, jak np. KOKO, to HDI numer i pod spodem WZ numer, nie
  // w jednej linijce". Sklejone ukośnikiem czytało się jak jeden numer.
  return [hdi ? `HDI ${hdi}` : '', doc].filter(Boolean).join('\n')
}

/**
 * assortmentLabel — kolumna (c): rodzaj surowca, a przy blokach także STAN.
 *
 * Stan dopisujemy tylko mrożonemu i tylko dlatego, że inaczej karta sama
 * sobie przeczy: legenda podaje próg +7 °C dla mięsa czerwonego, a obok
 * stoi wpisane ręką −15 °C i wygląda to jak niezgodność. Chłodzony dopisku
 * nie dostaje — to stan domyślny i zaśmiecałby wąską kolumnę.
 *
 * To nie jest wypełnianie kolumny pomiarowej: stan deklaruje biuro przy
 * rejestracji dostawy, tak samo jak rodzaj surowca obok.
 */
export function assortmentLabel(materialName: string, storageState?: string): string {
  const nazwa = (materialName || '').trim()
  if (!nazwa) return ''
  return storageState === 'mrozony' ? `${nazwa} (mrożona)` : nazwa
}

/**
 * externalNo — kolumna (b): „Numer przyjęcia zewnętrzny".
 *
 * Karta rozróżnia TRZY numery i łatwo je pomylić (właściciel, 2026-09-09):
 *   * (a) miesięczny — numer dostawy w miesiącu, „10/09",
 *   * (b) zewnętrzny — numery porządkowe partii tej dostawy, „534, 535",
 *   * (f) dokument przywozowy — HDI i WZ dostawcy.
 *
 * Dostawa bywa rozbita na kilka numerów porządkowych, więc kolumna niesie
 * je wszystkie. Bez powtórzeń: dwa surowce pod jednym numerem to nadal
 * jeden numer.
 */
export function externalNo(reception: Reception): string {
  return [...new Set(liveBatches(reception)
    .map(b => (b.internalBatchNo || '').trim())
    .filter(Boolean))].join(', ')
}

/**
 * mainRows — karta 1.1.1: jeden wiersz na DOSTAWĘ.
 *
 * `checks` to wpisy kontroli HACCP po identyfikatorze dostawy. Brak wpisu
 * zostawia kolumny g-l puste — karta ma wtedy wyglądać jak druk do
 * wypełnienia ręką, a nie kłamać zerami.
 */
export function mainRows(
  receptions: Reception[],
  cols: number,
  checks: Record<string, RegisterCheck> = {},
): Cell[][] {
  return [...receptions]
    .filter(r => liveBatches(r).length > 0)
    .sort((a, b) => a.receivedDate.localeCompare(b.receivedDate) ||
      a.receptionNo.localeCompare(b.receptionNo, 'pl', { numeric: true }))
    .map(r => {
      const assortment = [...new Set(liveBatches(r)
        .map(b => assortmentLabel(b.materialName || '', b.storageState))
        .filter(Boolean))]
      const c = checks[r.id]
      const row: Cell[] = [
        r.receptionNo,           // a — numer przyjęcia MIESIĘCZNY
        externalNo(r),           // b — numer przyjęcia ZEWNĘTRZNY
        shortSupplier(r.supplierName),
        assortment.join(', '),
        plDate(r.receivedDate),
        documentLabel(r.hdiNo, r.documentNo),   // f
        ocena(c?.visual),        // g
        temp(c?.tempChamber),    // h
        temp(c?.tempMeat),       // i
        ocena(c?.kgMatch),       // j
        c?.notes ?? '',          // k
        c?.verdict ?? '',        // l
        podpis(c?.signatures?.wykonal),    // m
        podpis(c?.signatures?.sprawdzil),  // n
      ]
      return [...row, ...Array(Math.max(0, cols - row.length)).fill('')]
    })
}

/**
 * detailRows — karta 1.1.1/2: jeden wiersz na NUMER PORZĄDKOWY.
 *
 * Ta karta NIE ma kolumn pomiarowych (temperatur, oceny wizualnej), więc
 * w odróżnieniu od 1.1.1 drukuje się kompletna na koniec miesiąca.
 * Kolumna „Podpis" niesie podpis „wykonał" z przyjęcia, powtórzony przy
 * KAŻDYM numerze porządkowym tej dostawy — dokładnie jak na papierze.
 * „Mięso [kg]" (g) jest wtedy już znane z rozbioru; partia jeszcze
 * nierozebrana zostaje pusta, zamiast pokazywać zero.
 */
export function detailRows(
  receptions: Reception[],
  cols: number,
  checks: Record<string, RegisterCheck> = {},
): Cell[][] {
  const out: Cell[][] = []
  for (const r of [...receptions].sort((a, b) =>
    a.receivedDate.localeCompare(b.receivedDate) ||
    a.receptionNo.localeCompare(b.receptionNo, 'pl', { numeric: true }))) {
    for (const b of liveBatches(r)) {
      const row: Cell[] = [
        r.receptionNo,
        b.internalBatchNo,
        plNum(Number(b.kgReceived)),
        plDate(b.slaughterDate),
        plDate(b.expiryDate),
        plNum(Number(b.pricePerKg), 2),
        plNum(Number(b.kgMeat ?? 0)),
        '',                                          // h — uwagi, ręcznie
        podpis(checks[r.id]?.signatures?.wykonal),   // i — podpis
      ]
      out.push([...row, ...Array(Math.max(0, cols - row.length)).fill('')])
    }
  }
  return out
}

/**
 * paginate — wiersze na kartki.
 *
 * Zawsze co najmniej jedna strona: miesiąc bez dostaw ma się wydrukować jako
 * pusta karta do ręcznego wypełnienia, a nie zniknąć.
 */
export function paginate<T>(rows: T[], perPage: number): T[][] {
  if (rows.length === 0) return [[]]
  const pages: T[][] = []
  for (let i = 0; i < rows.length; i += perPage) pages.push(rows.slice(i, i + perPage))
  return pages
}
