/**
 * api.ts — Klient HTTP do backendu PostgreSQL
 * Włącz przez zmianę apiClient.ts na: export * from './api'
 * URL: VITE_API_URL w .env.local (np. http://localhost:8000)
 *
 * BUGFIX: mapowanie snake_case (Python backend) → camelCase (TypeScript frontend)
 */
import type { RodzajDruku } from './druk/rodzaje'
import { tokenStore } from '@/features/auth/storage'
import type { TakeSettlement, SettlementMeasurement, SettlementKind } from '@/features/deboning/settlement'
import { formatCartonNo } from '@/lib/unitLocation'
import type { UpdateReceptionDto } from '@/features/raw-batches/receptionEditView'
import type { HistoriaOkresu, Zestawienie } from '@/features/rozliczenia/druk'
import type {
  RawBatch, Supplier, User,
  CreateRawBatchDto, CreateSupplierDto, Paginated,
  MeatStock, DeboningSession,
  Reception, CreateReceptionDto,
} from '@/types'
import type {
  Recipe, CreateRecipeDto, UpdateRecipeDto,
  Ingredient, CreateIngredientDto,
  IngredientReceipt, CreateIngredientReceiptDto,
} from '@/features/ingredients/types'
import type {
  ProductType, CreateProductTypeDto,
} from '@/features/products/types'
import type {
  PurchaseInvoice, CreatePurchaseInvoiceDto,
  MixingOrder, CreateMixingOrderDto,
  SeasonedMeatBatch,
  MachineLock, MachineId,
  Client, CreateClientDto,
  ClientOrder, CreateClientOrderDto, TowarZamowienia,
  PackagingItem, CreatePackagingDto,
  ProductionPlan, CreateProductionPlanDto,
  FinishedGoodsItem,
  InvoiceCategory,
} from './mockApi'

// URL backendu:
//   Przeglądarka (VPS):  VITE_API_URL=""  → fetch('/api') → nginx proxy
//   Tauri (desktop):     VITE_API_URL="http://91.98.105.107:8080" → fetch absolutny do serwera
//
// Tauri nie może używać ścieżek względnych (/api) bo nie ma serwera HTTP lokalnie.
// Wykrywamy środowisko Tauri przez window.__TAURI_INTERNALS__ ustawiane przez runtime.
const _isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** Adres serwera MES — Floating IP w Falkenstein (od 2026-08-15).
 *
 *  Poprzedni serwer stał w Helsinkach; łącze tranzytowe do Finlandii zaczęło
 *  gubić 32% pakietów i MES przestał się wczytywać (paczka 1,18 MB urywała
 *  się w 4 na 7 prób). Do Hetznera w Niemczech to samo łącze ma 0% strat.
 *
 *  To Floating IP, nie adres własny serwera: kolejna przeprowadzka w obrębie
 *  strefy eu-central nie wymusi przebudowy kiosku i aplikacji biurowej. */
// PRÓBA PROTRIMA: build `--mode proba` łączy się z backendem na kopii bazy.
const SERWER_MES = import.meta.env.MODE === 'proba'
  ? 'http://91.98.105.107:8090'
  : 'http://91.98.105.107:8080'

export const BASE = (() => {
  // Aplikacje desktopowe (kiosk hali, MES biura) biorą adres STĄD, a nie
  // z VITE_API_URL. Powód: workflow buildu wstrzykuje tę zmienną z adresem
  // wpisanym w pliku CI, do którego nie zawsze mamy dostęp — i cicho
  // nadpisywał adres z kodu. Zainstalowany kiosk nie ma jak tego naprawić,
  // więc kolejność jest odwrotna niż zwykle: kod wygrywa ze zmienną.
  if (_isTauri) return `${SERWER_MES}/api`
  if (import.meta.env.VITE_API_URL) return `${import.meta.env.VITE_API_URL}/api`
  return '/api'  // przeglądarka — nginx proxy
})()

// Token renderowania PDF: headless Chrome (render_url_to_pdf) otwiera stronę
// druku z ?render_token=... — bez przekazania go do API strona druku dostaje
// 401 i renderer zrzucał do PDF stronę logowania zamiast dokumentu.
const renderToken = () =>
  typeof location !== 'undefined'
    ? new URLSearchParams(location.search).get('render_token') || ''
    : ''

/** Ile czekamy na odpowiedź. Zapis dłużej niż odczyt: serwer i tak zrywa po 60 s,
 *  a przerwany w połowie zapis zostawia pytanie „zapisało się czy nie”. */
const CZEKAJ_ODCZYT_MS = 30_000
const CZEKAJ_ZAPIS_MS = 65_000

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const stop = new AbortController()
  let poCzasie = false
  const zegar = setTimeout(() => { poCzasie = true; stop.abort() }, method === 'GET' ? CZEKAJ_ODCZYT_MS : CZEKAJ_ZAPIS_MS)
  try {
    return await wyslij<T>(method, path, body, stop.signal)
  } catch (e) {
    if (!poCzasie) throw e
    if (method === 'GET') throw new TypeError('Serwer nie odpowiada — brak połączenia')
    throw new Error('Serwer nie odpowiedział na czas. Sprawdź, czy wpis już jest, zanim zapiszesz jeszcze raz.')
  } finally {
    clearTimeout(zegar)
  }
}

async function wyslij<T>(method: string, path: string, body: unknown, signal: AbortSignal): Promise<T> {
  const token = tokenStore.get()
  const rtok = renderToken()
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(rtok ? { 'x-render-token': rtok } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  })
  if (res.status === 401) {
    // Render headless: brak sesji to norma — bez redirectu, sam błąd.
    if (rtok) throw new Error('Nieważny token renderowania')
    tokenStore.clear()
    // Samodzielne kioski (rozbior-v10.html itd.) mają WŁASNY ekran PIN —
    // twardy skok do /login załadowałby index.html, czyli PEŁNY MES na
    // kiosku operatora (prod 2026-07-09 po auto-update). Reload wraca do
    // entry kiosku, a AuthProvider bez tokenu pokaże logowanie PIN.
    // Każde samodzielne wejście kiosku musi tu być wymienione. `produkcja`
    // i `masowanie` wypadły z tej listy przy dodawaniu kolejnych stanowisk
    // i 401 wyrzucał tam operatora do pełnego MES-a — tego samego błędu, który
    // naprawiono dla rozbioru w 2026-07.
    const standaloneKiosk = ['rozbior-v', 'kiosk', 'produkcja', 'masowanie', 'protrima', 'magazyn.html', 'telefon.html']
      .some(entry => location.pathname.includes(entry))
    if (standaloneKiosk) {
      location.reload()
    } else if (!location.pathname.startsWith('/login') && !location.pathname.startsWith('/panel')) {
      location.href = '/login'
    }
    throw new Error('Sesja wygasła')
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }))
    // Backend skanu odpowiada `detail: {code, message}` — operator musi wiedzieć
    // CO się stało (paleta z obcego zamówienia? załadunek już zamknięty?), a front
    // nie może tego zgadywać z treści zdania. Bez tej gałęzi `String(detail)`
    // dawało „[object Object]" na ekranie magazyniera.
    const detail = err.detail
    const strukturalny = detail && typeof detail === 'object' && !Array.isArray(detail)
      ? detail as { code?: string; message?: string }
      : null
    const msg = strukturalny
      ? (strukturalny.message || `HTTP ${res.status}`)
      : (detail || err.message || `HTTP ${res.status}`)
    const e = new Error(Array.isArray(msg) ? msg.map((x: any) => x.msg || x).join(', ') : String(msg))
    if (strukturalny?.code) (e as Error & { code?: string }).code = strukturalny.code
    if (strukturalny) (e as Error & { detail?: unknown }).detail = strukturalny
    // Kod HTTP na błędzie — wołający musi umieć odróżnić konflikt wymagający
    // potwierdzenia (409) od zwykłego błędu walidacji. Message bez zmian.
    ;(e as Error & { status?: number }).status = res.status
    throw e
  }
  return res.json()
}

/** Kod HTTP z błędu rzuconego przez klienta API (0 gdy to nie błąd sieci). */
export const errStatus = (e: unknown): number =>
  (e as { status?: number } | null)?.status ?? 0

/** Kod BIZNESOWY odmowy z backendu (np. 'WRONG_ORDER'), '' gdy go nie ma. */
export const errCode = (e: unknown): string =>
  (e as { code?: string } | null)?.code ?? ''

/** Czy to zerwane połączenie, a nie odpowiedź serwera.
 *  `fetch` odrzuca TypeError-em; wtedy backend NIC nie zapisał i skanu nie
 *  wolno pokazać operatorowi jako zaliczonego. */
export const isOfflineError = (e: unknown): boolean =>
  e instanceof TypeError || /Failed to fetch|NetworkError|Load failed/i.test(
    (e as Error | null)?.message ?? '')

const get   = <T>(p: string)             => req<T>('GET',    p)
const post  = <T>(p: string, b: unknown) => req<T>('POST',   p, b)
const put   = <T>(p: string, b: unknown) => req<T>('PUT',    p, b)
const patch = <T>(p: string, b: unknown) => req<T>('PATCH',  p, b)
const del   = <T>(p: string)             => req<T>('DELETE', p)

const settlementPath = (id: string) => `/deboning/takes/${encodeURIComponent(id)}/settlement`
/** Paleta grzbietów/kości zważona INFORMACYJNIE — stan magazynu bez zmian (hala 2026-11-06). */
export interface ByproductPalletCheckRecord {
  id: string; kind: 'backs' | 'bones'; kgNet: number; kgGross: number | null; tareKg: number | null; tareLabel: string
  e2Count: number | null; tareE2Kg: number | null; weighMode: 'auto' | 'manual'; reason: string
  batches: { rawBatchId: string; rawBatchNo: string; expiryDate: string | null }[]
  workersKg: number; weighedBy: string; weighedAt: string
}
export const byproductPalletChecksApi = {
  create: (dto: { requestId: string; kind: 'backs' | 'bones'; rawBatchIds: string[]; kgNet: number; kgGross?: number; tareKg?: number;
    tareLabel?: string; tareE2Kg?: number; e2Count?: number; weighMode: 'auto' | 'manual'; reason?: string }) =>
    post<ByproductPalletCheckRecord>('/deboning/byproduct-pallet-checks', dto),
  recent: (days = 1) => get<{ checks: ByproductPalletCheckRecord[] }>(`/deboning/byproduct-pallet-checks?days=${days}`).then(r => r?.checks ?? []),
}

export const takeSettlementApi = {
  mode: (batchId: string) => get<{ mode: 'worker' | 'legacy' }>(`/deboning/batches/${encodeURIComponent(batchId)}/settlement-mode`),
  get: (id: string) => get<TakeSettlement>(settlementPath(id)),
  start: (id: string) => post<TakeSettlement>(`${settlementPath(id)}/start`, {}),
  weigh: (id: string, dto: SettlementMeasurement) => post<TakeSettlement>(`${settlementPath(id)}/weigh`, dto),
  advance: (id: string, stage: SettlementKind, overrideYield = false) => post<TakeSettlement>(`${settlementPath(id)}/advance`, { stage, overrideYield }),
  reopen: (id: string, stage: SettlementKind) => post<TakeSettlement>(`${settlementPath(id)}/reopen`, { stage }),
  correct: (id: string, weighingId: string, dto: SettlementMeasurement) => post<TakeSettlement>(`${settlementPath(id)}/weighings/${encodeURIComponent(weighingId)}/correct`, dto),
  /** Outside the tolerance: the manager's code + reason (checked by the server). */
  finish: (id: string, exception?: { code: string; reason: string }) =>
    post<TakeSettlement>(`${settlementPath(id)}/finish`, exception ? { exceptionCode: exception.code, exceptionReason: exception.reason } : {}),
}

/** Pobierz PDF endpointu dokumentów (HDI/WZ/CMR) Z SESJĄ. Zwykły <a href> /
 * window.open idzie bez nagłówka Authorization i dostaje 401 (prod
 * 2026-07-16: przycisk PDF przy CMR). Nazwa pliku z Content-Disposition. */
/**
 * downloadDocPdf — pobranie dokumentu (WZ, HDI, CMR, karty HACCP).
 *
 * Kieruje do `openDocument`, bo pobieranie blobem `<a download>` NIE DZIAŁA
 * w aplikacji desktopowej: okno Tauri to nie przeglądarka, klik w link nic nie
 * robi i biuro zostawało bez pliku (zgłoszenie 28.08.2026 — „na Tauri nie
 * działa generowanie PDF, muszę przez przeglądarkę"). Wszystkie ekrany
 * dokumentów wołały tę funkcję, a wersję świadomą desktopu miał tylko podgląd
 * skanów HDI.
 */
export async function downloadDocPdf(url: string, fallbackName = 'dokument.pdf'): Promise<void> {
  return openDocument(url, fallbackName)
}

/**
 * „Zapisz PDF”: dokument z serwera ZAPISANY na dysk pod nazwą z serwera
 * (WZ_KLIENT_nr.pdf) — w aplikacji do folderu Pobrane bez okna druku
 * (20.11.2026), w przeglądarce zwykłe pobranie. Do otwarcia: `openDocument`.
 */
export async function zapiszDokumentPdf(url: string, fallbackName = 'dokument.pdf'): Promise<import('./druk/zapis').Zapisany> {
  const { blob, name } = await fetchDoc(url, fallbackName)
  const { zapiszPdf } = await import('./druk/zapis')
  return zapiszPdf(name, blob)
}

/** Pobranie dokumentu z sesją — wspólne dla przeglądarki i desktopu. */
async function fetchDoc(url: string, fallbackName: string): Promise<{ blob: Blob; name: string }> {
  const token = tokenStore.get()
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }))
    const msg = err.detail || err.message || `HTTP ${res.status}`
    throw new Error(String(msg))
  }
  const cd = res.headers.get('content-disposition') || ''
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd)
  return { blob: await res.blob(), name: m ? decodeURIComponent(m[1]) : fallbackName }
}

/** Bajty dokumentu pobrane Z SESJĄ — do podglądu wewnątrz okna MES. */
export async function fetchBlob(url: string): Promise<Blob> {
  return (await fetchDoc(url, 'dokument.pdf')).blob
}

function saveBlob(blob: Blob, name: string): void {
  const obj = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = obj
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(obj)
}

/**
 * openDocument — pokazuje dokument NIEZALEŻNIE od tego, gdzie działa MES.
 *
 * W przeglądarce zwykłe pobranie. W aplikacji desktopowej pobieranie plikiem
 * ani blobem NIE DZIAŁA (okno Tauri to nie przeglądarka), więc dokument
 * oddajemy warstwie natywnej: zapisuje go na dysk i otwiera w domyślnym
 * czytniku PDF — tą samą drogą, co `open_last_scan`.
 *
 * Zwykły `<a href>` odpada w OBU miejscach: dokumentów pilnuje RBAC, a link
 * nie niesie nagłówka z sesją i wraca 401 (tak samo było przy CMR, patrz
 * `downloadDocPdf`).
 */
export async function openDocument(url: string, fallbackName = 'dokument.pdf'): Promise<void> {
  const { blob, name } = await fetchDoc(url, fallbackName)
  return openDocumentBlob(blob, name)
}

/** To samo dla dokumentu złożonego już w oknie (np. kilka PDF połączonych w jeden do wydruku). */
export async function openDocumentBlob(blob: Blob, name: string): Promise<void> {
  const { isDesktopApp } = await import('./desktopScanner')
  if (!isDesktopApp()) {
    saveBlob(blob, name)
    return
  }
  const { invoke } = await import('@tauri-apps/api/core')
  try {
    await invoke('open_document', { name, data: await blobToBase64(blob) })
  } catch (e) {
    // Starszy instalator biura może nie znać tej komendy. Zapis blobem i tak
    // zwykle nic nie da, ale lepszy on niż komunikat o błędzie zamiast pliku.
    console.warn('open_document niedostępne, próbuję zapisu blobem', e)
    saveBlob(blob, name)
  }
}

/** Blob → base64 (bez prefiksu `data:`) — tym formatem rozmawiamy z Rustem. */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(new Error('Nie udało się odczytać pobranego dokumentu'))
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.readAsDataURL(blob)
  })
}

// ─── camelCase → snake_case dla wszystkich DTO wysyłanych do backendu ─────────
// Backend Python oczekuje snake_case. Bez konwersji pola są ignorowane → "Field required".
function toSnake(obj: any): any {
  if (obj === null || obj === undefined) return obj
  if (Array.isArray(obj)) return obj.map(toSnake)
  if (typeof obj !== 'object') return obj
  return Object.fromEntries(
    Object.entries(obj).map(([k, v]) => [
      k.replace(/([A-Z])/g, '_$1').toLowerCase(),
      toSnake(v),
    ])
  )
}

// ─── BUGFIX: Mapowanie snake_case → camelCase dla RawBatch ─────────────────
// Backend Python zwraca pola w snake_case (internal_batch_no, kg_received...).
// Frontend TypeScript oczekuje camelCase (internalBatchNo, kgReceived...).
// Bez tego mapowania: b.kgReceived = undefined → undefined.toFixed() → CRASH (NaNd)
/** Eksportowane do testów: to mapowanie po cichu gubiło nośniki zwrotne. */
export function mapRawBatch(raw: any): RawBatch {
  return {
    id:               raw.id,
    internalBatchNo:  raw.internal_batch_no  ?? raw.internalBatchNo  ?? '',
    internalBatchSeq: Number(raw.internal_batch_seq ?? raw.internalBatchSeq ?? 0),
    supplierId:       raw.supplier_id        ?? raw.supplierId        ?? '',
    supplierName:     raw.supplier_name      ?? raw.supplierName,
    supplierDisplayName: raw.supplier_display_name ?? raw.supplierDisplayName ?? '',
    supplierBatchNo:  raw.supplier_batch_no  ?? raw.supplierBatchNo  ?? '',
    supplierBatches:  raw.supplier_batches   ?? raw.supplierBatches,
    slaughterDate:    raw.slaughter_date     ?? raw.slaughterDate     ?? '',
    receivedDate:     raw.received_date      ?? raw.receivedDate      ?? '',
    expiryDate:       raw.expiry_date        ?? raw.expiryDate        ?? '',
    kgReceived:       Number(raw.kg_received  ?? raw.kgReceived  ?? 0),
    // kgAvailable — liczymy jako kg_received - kg_used gdy backend nie zwraca osobno
    kgAvailable:      Number(
      raw.kg_available ?? raw.kgAvailable
      ?? Math.max(0, (raw.kg_received ?? raw.kgReceived ?? 0) - (raw.kg_used ?? raw.kgUsed ?? 0))
    ),
    kgUsed:           Number(raw.kg_used     ?? raw.kgUsed     ?? 0),
    utilizationPct:   Number(raw.utilization_pct ?? raw.utilizationPct ?? 0),
    pricePerKg:       Number(raw.price_per_kg ?? raw.pricePerKg ?? 0),
    invoiceNo:        raw.invoice_no         ?? raw.invoiceNo,
    materialTypeId:   raw.material_type_id   ?? raw.materialTypeId ?? '',
    // Stan surowca: dostawa sprzed 30.08.2026 nie ma go wcale i czyta się
    // jak chłodzona — jedyny stan, w jakim zakład dotąd cokolwiek przyjmował.
    storageState:     raw.storage_state      ?? raw.storageState ?? 'chlodzony',
    // Nośniki zwrotne: kaliber pojemnika, ręcznie policzona liczba i palety.
    // Brak kalibru to NULL („niekalibrowany"), a nie zero kilogramów — zero
    // znaczyłoby pojemnik bez wagi i psuło wyliczenie liczby pojemników.
    containerKg:      raw.container_kg      ?? raw.containerKg      ?? null,
    containersCount:  raw.containers_count  ?? raw.containersCount  ?? null,
    palletsH1:        Number(raw.pallets_h1    ?? raw.palletsH1    ?? 0),
    palletsOther:     Number(raw.pallets_other ?? raw.palletsOther ?? 0),
    palletsOtherKind: raw.pallets_other_kind ?? raw.palletsOtherKind ?? '',
    materialName:     raw.material_name      ?? raw.materialName   ?? '',
    // Dokument dostawy, który spina kilka numerów porządkowych w jedno przyjęcie.
    receptionId:      raw.reception_id       ?? raw.receptionId,
    receptionNo:      raw.reception_no       ?? raw.receptionNo,
    receptionHasScan: !!(raw.reception_has_scan ?? raw.receptionHasScan),
    status:           raw.status,
    isInUse:          raw.is_in_use          ?? raw.isInUse,
    editReason:       raw.edit_reason        ?? raw.editReason,
    editedAt:         raw.edited_at          ?? raw.editedAt,
    editedBy:         raw.edited_by          ?? raw.editedBy,
    createdAt:        raw.created_at         ?? raw.createdAt ?? '',
    updatedAt:        raw.updated_at         ?? raw.updatedAt,
  }
}

function mapRawBatchPage(raw: any): Paginated<RawBatch> {
  // Backend może zwrócić: { data: [...], total: null }  lub tablicę []
  if (Array.isArray(raw)) {
    const mapped = raw.map(mapRawBatch)
    return { data: mapped, total: mapped.length, page: 1, limit: 25 }
  }
  const items = Array.isArray(raw.data) ? raw.data : []
  return {
    data:  items.map(mapRawBatch),
    total: raw.total  ?? items.length,
    page:  raw.page   ?? 1,
    limit: raw.limit  ?? 25,
  }
}

// ─── Partie ćwiartek ──────────────────────────────────────────
export const rawBatchesApi = {
  // Backend czyta alias `activeOnly` (samo `active_only` było ignorowane —
  // bug do 2026-07-10); wysyłamy oba dla kompatybilności.
  list: (opts?: { limit?: number; active_only?: boolean }) =>
    get<any>(`/raw-batches?limit=${opts?.limit ?? 25}&active_only=${opts?.active_only ?? true}&activeOnly=${opts?.active_only ?? true}`)
      .then(mapRawBatchPage),

  all: () =>
    get<any>('/raw-batches/all').then(mapRawBatchPage),

  byId: (id: string) =>
    get<any>(`/raw-batches/${id}`).then(mapRawBatch),

  /** `date` = dzień dostawy: od 2027 numery partii liczą się od 1 w każdym roku. */
  nextNumber: (isService = false, date = '') =>
    get<any>(`/raw-batches/next-number?isService=${isService ? 'true' : 'false'}&date=${date}`).then((raw: any) => ({
      nextNo:           raw.nextNo           ?? raw.next_no           ?? '',
      seq:              raw.seq              ?? 0,
      suggestedBatchNo: raw.suggestedBatchNo ?? raw.suggested_batch_no ?? raw.nextNo ?? raw.next_no ?? '',
      suggestedSeq:     raw.suggestedSeq     ?? raw.suggested_seq     ?? raw.seq ?? 0,
      note:             raw.note             ?? 'Numer zostanie nadany przez system',
    })),

  checkDuplicate: (_supplierId: string, _supplierBatchNo: string, _slaughterDate: string) =>
    Promise.resolve(false),

  create: (dto: CreateRawBatchDto) =>
    post<any>('/raw-batches', toSnake(dto)).then(mapRawBatch),

  // Słownik rodzajów surowca (ćwiartka/filet/indyk; kategorie drob/czerwone)
  materialTypes: () =>
    get<any[]>('/raw-batches/material-types').then(rows =>
      (Array.isArray(rows) ? rows : []).map((r: any) => ({
        id: r.id,
        name: r.name,
        requiresDeboning: !!(r.requires_deboning ?? r.requiresDeboning),
        // receivable=true → przyjmowalny surowiec (w tym mięso z/s z dostaw zewnętrznych).
        // Domyślnie true gdy backend nie zwrócił pola (stare API).
        receivable: r.receivable === undefined ? true : !!r.receivable,
        category: r.category ?? 'drob',
      }))
    ),

  edit: (id: string, dto: Partial<CreateRawBatchDto>) =>
    put<any>(`/raw-batches/${id}`, toSnake(dto)).then(mapRawBatch),

  cancel: (id: string) =>
    patch<any>(`/raw-batches/${id}/cancel`, {}).then(mapRawBatch),

  // Korekta stanu po przeliczeniu fizycznym. Osobna od `edit`, bo edycja
  // przyjęcia jest blokowana (409), gdy partia poszła już do rozbioru —
  // a przeliczenie stosu wychodzi właśnie wtedy. Rusza tylko stan dostępny.
  adjustStock: (id: string, dto: { containers?: number; kg?: number; reason: string }) =>
    post<any>(`/raw-batches/${id}/adjust`, dto),
}

// ─── Przyjęcia (dokument całej dostawy) ───────────────────────
// Jedna dostawa = jeden numer „12/08" i kilka numerów porządkowych.
// `toSnake` nie tknie zagnieżdżonych grup poprawnie (backend czyta aliasy
// camelCase), więc DTO idzie tak, jak je zbudował formularz.
export const receptionsApi = {
  nextNumber: (date?: string, isService = false) =>
    get<any>(`/receptions/next-number?date=${date ?? ''}${isService ? '&service=1' : ''}`).then((raw: any) => ({
      nextNo: raw.nextNo ?? raw.next_no ?? '',
      seq:    Number(raw.seq ?? 0),
      note:   raw.note ?? '',
    })),

  create: (dto: CreateReceptionDto) =>
    post<any>('/receptions', dto).then((raw: any) => ({
      reception: raw.reception,
      batches:   (raw.batches ?? []).map(mapRawBatch),
      warnings:  (raw.warnings ?? []) as string[],
    })),

  list: (opts?: { from?: string; to?: string; limit?: number }) =>
    get<any[]>(`/receptions?from=${opts?.from ?? ''}&to=${opts?.to ?? ''}&limit=${opts?.limit ?? 200}`)
      .then(rows => (Array.isArray(rows) ? rows : []).map(mapReception)),

  byId: (id: string) => get<any>(`/receptions/${encodeURIComponent(id)}`).then(mapReception),

  /** Zapis CAŁEGO dokumentu po edycji — backend sam wylicza, co zmienić,
   *  co dołożyć i który numer zdjąć. Pozycje już ruszone odrzuca (409). */
  update: (id: string, dto: UpdateReceptionDto) =>
    put<any>(`/receptions/${encodeURIComponent(id)}`, dto).then(mapReception),

  /** Anuluje CAŁY dokument dostawy (wszystkie numery porządkowe naraz).
   *  Wszystko albo nic — ruszony choćby jeden numer daje 409 i nic się nie
   *  dzieje. Pojedynczy numer: rawBatchesApi.cancel. */
  cancel: (id: string) =>
    patch<{ cancelled: number }>(`/receptions/${encodeURIComponent(id)}/cancel`, {}),

  /** Adres skanu HDI przypiętego do przyjęcia (dokument do kontroli). */
  hdiScanUrl: (receptionId: string) =>
    `${BASE}/receptions/${encodeURIComponent(receptionId)}/hdi-skan`,

  /** Skan HDI przypięty do przyjęcia — bajty do podglądu w MES. */
  hdiScanBlob: (receptionId: string) => fetchBlob(receptionsApi.hdiScanUrl(receptionId)),

  /** Dopina skan do dostawy JUŻ ZAPISANEJ (także sprzed archiwum skanów). */
  attachHdiScan: async (receptionId: string, file: File): Promise<void> => {
    const body = new FormData()
    body.append('file', file)
    const token = tokenStore.get()
    // Bez `Content-Type` — patrz `scanHdi`: ręczny nagłówek gubi boundary.
    const res = await fetch(receptionsApi.hdiScanUrl(receptionId), {
      method: 'POST', body,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: res.statusText }))
      throw new Error(String(err.detail || `HTTP ${res.status}`))
    }
  },

  /** Skan HDI → pozycje do formularza. Nic nie zapisuje w bazie. */
  scanHdi: async (file: File): Promise<HdiScan> => {
    const body = new FormData()
    body.append('file', file)
    const token = tokenStore.get()
    // Bez `Content-Type`: przeglądarka musi sama dopisać boundary multipart,
    // a ręcznie ustawiony nagłówek go gubi i backend dostaje pusty plik.
    const res = await fetch(`${BASE}/receptions/hdi-scan`, {
      method: 'POST', body,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: res.statusText }))
      throw new Error(String(err.detail || `HTTP ${res.status}`))
    }
    const raw = await res.json()
    return {
      hdiNo:       raw.hdi_no ?? '',
      documentNo:  raw.document_no ?? '',
      shippedDate: raw.shipped_date ?? '',
      totalKg:     raw.total_kg ?? null,
      containers:  raw.containers ?? null,
      pallets:     raw.pallets ?? null,
      sumOk:       raw.sum_ok ?? null,
      scanId:      raw.scan_id ?? '',
      supplier:    raw.supplier
        ? { id: raw.supplier.id, name: raw.supplier.name ?? '',
            matchedBy: raw.supplier.matched_by ?? '' }
        : null,
      lines: (raw.lines ?? []).map((l: any) => ({
        supplierBatchNo: String(l.supplier_batch_no ?? ''),
        kgReceived:      Number(l.kg ?? 0),
        slaughterDate:   String(l.slaughter_date ?? ''),
        expiryDate:      String(l.expiry_date ?? ''),
      })),
    }
  },
}

/** Kontrola HACCP dostawy — kolumny f-k karty 1.1.1.
 *  Osobny klient, bo to osobny byt: wpis powstaje PO zapisaniu dostawy. */
export const receptionChecksApi = {
  get: (receptionId: string) =>
    get<any>(`/receptions/${encodeURIComponent(receptionId)}/check`),

  save: (receptionId: string, dto: Record<string, unknown>) =>
    put<any>(`/receptions/${encodeURIComponent(receptionId)}/check`, dto),

  /** Dostawy bez kompletu HACCP — okno dni, nie cała historia. */
  pending: (days = 14) => get<any[]>(`/receptions/haccp-pending?days=${days}`),

  /** Wpisy + podpisy dla zakresu — źródło kolumn f-m karty 1.1.1. */
  forRange: (from: string, to: string) =>
    get<any[]>(`/receptions/haccp-checks?from=${from}&to=${to}`),
}

/** Podpisy elektroniczne. Wzór rysuje się na HMI rozbioru (menu serwisowe
 *  pod kodem 0099 — jedyny dotykowy ekran w zakładzie), a sam dokument
 *  podpisuje biuro PIN-em podpisującego. Patrz auth/permissions.py. */
export const signaturesApi = {
  sample: (workerId: string) =>
    get<{ png: string }>(`/signature-samples/${encodeURIComponent(workerId)}`),

  saveSample: (workerId: string, png: string, pin: string) =>
    put<any>(`/signature-samples/${encodeURIComponent(workerId)}`, { png, pin }),

  eligible: (role: 'wykonal' | 'sprawdzil') =>
    get<any[]>(`/signatures/eligible?role=${role}`),

  sign: (dto: { docType: string; docId: string; role: string; workerId: string; pin: string }) =>
    post<any>('/signatures', dto),

  forDoc: (docType: string, docId: string) =>
    get<any[]>(`/signatures/doc?docType=${encodeURIComponent(docType)}&docId=${encodeURIComponent(docId)}`),

  /** Komplet dowodowy dokumentu — pod kontrolę weterynaryjną. */
  weryfikacja: (docType: string, docId: string) =>
    get<Weryfikacja>(`/signatures/weryfikacja?docType=${encodeURIComponent(docType)}&docId=${encodeURIComponent(docId)}`),
}

export interface WeryfikacjaPodpis {
  role: string
  signerName: string
  workerId: string
  signedAt: string | null
  contentHash: string
  /** Czy podpis dotyczy treści AKTUALNEJ. */
  zgodny: boolean
  active: boolean
  supersededAt: string | null
}

export interface Weryfikacja {
  docType: string
  docId: string
  receptionNo: string | null
  supplierName: string | null
  receivedDate: string | null
  /** Dokładny tekst, z którego liczony jest SHA-256. */
  tresc: string
  currentHash: string
  algorytm: string
  signatures: WeryfikacjaPodpis[]
}

/** Wynik odczytu skanu HDI. `sumOk === null` = nie odczytano stopki. */
export interface HdiScan {
  hdiNo:       string
  documentNo:  string
  shippedDate: string
  totalKg:     number | null
  containers:  number | null
  pallets:     number | null
  sumOk:       boolean | null
  /** Identyfikator wczytanego skanu — przy zapisie staje się załącznikiem. */
  scanId:      string
  /** Rozpoznany dostawca i po czym — null, gdy nie dało się ustalić pewnie. */
  supplier:    { id: string; name: string; matchedBy: string } | null
  lines:       { supplierBatchNo: string; kgReceived: number
                 slaughterDate: string; expiryDate: string }[]
}

function mapReception(raw: any): Reception {
  return {
    id:            raw.id,
    receptionNo:   raw.reception_no   ?? raw.receptionNo   ?? '',
    receivedDate:  String(raw.received_date ?? raw.receivedDate ?? '').slice(0, 10),
    supplierId:    raw.supplier_id    ?? raw.supplierId    ?? '',
    supplierName:  raw.supplier_name  ?? raw.supplierName  ?? '',
    documentNo:    raw.document_no    ?? raw.documentNo    ?? '',
    hdiNo:         raw.hdi_no         ?? raw.hdiNo         ?? '',
    hdiScan:       raw.hdi_scan       ?? raw.hdiScan       ?? '',
    notes:         raw.notes ?? '',
    kgTotal:       Number(raw.kg_total ?? raw.kgTotal ?? 0),
    batches: (raw.batches ?? []).map((b: any) => ({
      ...mapRawBatch(b),
      kgMeat: Number(b.kg_meat ?? b.kgMeat ?? 0),
      // Powód, dla którego pozycji nie wolno już ruszyć (pusty = wolna).
      // Liczy go backend tym samym warunkiem, którym blokuje zapis.
      frozenReason: String(b.frozen_reason ?? b.frozenReason ?? ''),
      supplierBatches: (b.supplier_batches ?? b.supplierBatches ?? []).map((s: any) => ({
        supplierBatchNo: s.supplier_batch_no ?? s.supplierBatchNo ?? '',
        // kg = null dla partii odtworzonych migracją: numery były sklejone
        // w jednym polu, kilogramów per partia dostawcy nikt nie zapisywał.
        kgReceived:      s.kg === null || s.kg === undefined ? 0 : Number(s.kg),
        slaughterDate:   String(s.slaughter_date ?? s.slaughterDate ?? '').slice(0, 10),
        expiryDate:      String(s.expiry_date ?? s.expiryDate ?? '').slice(0, 10),
      })),
    })),
  }
}

// ─── Dostawcy ─────────────────────────────────────────────────
export function mapSupplier(raw: any): Supplier {
  return {
    id:          raw.id,
    code:        raw.code           ?? '',
    name:        raw.name           ?? '',
    displayName: raw.display_name   ?? raw.displayName ?? '',
    nip:         raw.nip,
    regon:       raw.regon,
    vetNumber:   raw.vet_number     ?? raw.vetNumber,
    address:     raw.address,
    postalCode:  raw.postal_code    ?? raw.postalCode ?? '',
    city:        raw.city,
    contactName: raw.contact_name   ?? raw.contactName,
    phone:       raw.phone,
    email:       raw.email,
    supplyScope: raw.supply_scope   ?? raw.supplyScope ?? '',
    country:     raw.country ?? '',
    active:      raw.active ?? true,
    // null = dostawca bez własnego układu palety; zero znaczyłoby paletę,
    // na którą nic nie wchodzi, i zapętliłoby liczenie zawieszek.
    containersPerPallet: raw.containers_per_pallet ?? raw.containersPerPallet ?? null,
  }
}

export const auditApi = {
  list: (limit = 200) => get<any[]>(`/audit-log?limit=${limit}`),
}

export const analyticsApi = {
  mixingYield: (from: string, to: string, g: string) =>
    get<any[]>(`/analytics/mixing-yield?from=${from}&to=${to}&granularity=${g}`),
  volume: (from: string, to: string, g: string) =>
    get<any[]>(`/analytics/volume?from=${from}&to=${to}&granularity=${g}`),
  costTrend: (from: string, to: string, g: string) =>
    get<any[]>(`/analytics/cost-trend?from=${from}&to=${to}&granularity=${g}`),
  /** Trend miesięczny do raportu zarządczego: miesiące zamknięte czytane
   *  z migawek (zamrożone — korekty nie zmieniają historii), bieżący na żywo. */
  kpiMonths: (limit = 12) =>
    get<{ data: KpiMonth[] }>(`/analytics/kpi-months?limit=${limit}`).then(r => r.data ?? []),
  /** Kurs średni EUR (NBP tab. A) na dany dzień; null gdy NBP nie odpowiada —
   *  raport drukuje wtedy same złotówki zamiast zmyślonego kursu. */
  eurRate: (on: string) =>
    get<EurRate | Record<string, never>>(`/analytics/eur-rate?on=${on}`)
      .then(r => ('rate' in r && r.rate ? (r as EurRate) : null)),
}

export interface EurRate { rate: number; date: string; table: string }

/** Migawka KPI miesiąca. `delta*` = None gdy brak SĄSIEDNIEGO poprzednika —
 *  raport ma wtedy napisać „brak danych porównawczych", a nie zmyślić zmianę. */
export interface KpiMonth {
  yearMonth: string
  closed: boolean
  closedAt: string | null
  kgQuarter: number; kgMeat: number; kgBacks: number; kgBones: number; missingKg: number
  avgYield: number | null; kgPerHour: number | null
  quarterCost: number | null; laborCost: number | null; byproductRevenue: number | null
  meatCostPerKg: number | null
  /** Ile złotych warte jest 0,1 p.p. uzysku w tym miesiącu. */
  yieldPointValuePln: number | null
  entries: number; batches: number; workers: number; prodDays: number
  suppliers: { name: string; batches: number; kgQuarter: number; kgMeat: number
    avgYield: number; deltaPp: number; deltaPln: number | null }[]
  deltaYieldPp: number | null
  deltaMeatCostPerKg: number | null
  deltaKgPerHour: number | null
}

export const suppliersApi = {
  list:     () => get<any[]>('/suppliers').then(r => (Array.isArray(r) ? r : []).map(mapSupplier)),
  nextCode: async () => '',
  create:   (dto: CreateSupplierDto) => post<any>('/suppliers', toSnake(dto)).then(mapSupplier),
  update:   (id: string, dto: Partial<CreateSupplierDto>) => put<any>(`/suppliers/${id}`, toSnake(dto)).then(mapSupplier),
  delete:   (id: string) => del<{ ok: boolean; id: string }>(`/suppliers/${id}`),

  /** Zapamiętuje układ palety dostawcy (null = wyczyść).
   *  Osobno od `update`, który wymaga całej kartoteki. */
  setPalletLayout: (id: string, containersPerPallet: number | null) =>
    patch<any>(`/suppliers/${id}/uklad-palety`, { containersPerPallet }).then(mapSupplier),
}

// ─── Sesje produkcyjne — PRAWDZIWY backend ────────────────────
// Poprzednio: zaślepka zwracająca Promise.resolve([]) → przycisk "Rozpocznij dzień" nic nie robił
export const productionSessionsApi = {
  list:  (processType?: string) =>
    get<any[]>(`/production-sessions${processType ? `?processType=${processType}` : ''}`),
  active: (processType = 'deboning') =>
    get<any>(`/production-sessions/active?processType=${processType}`),
  pending: () =>
    get<any[]>('/production-sessions/pending'),
  byId:  (id: string) =>
    get<any>(`/production-sessions/${id}`),
  start: (dto: any) =>
    post<any>('/production-sessions', toSnake(dto)),
  close: (id: string, dto: any = {}) =>
    patch<any>(`/production-sessions/${id}/close`, toSnake(dto)),
  approve: (id: string, dto: any = {}) =>
    patch<any>(`/production-sessions/${id}/approve`, toSnake(dto)),
}

// ─── Rozbiór — wpisy i sesje ──────────────────────────────────
/** Ominięcie pasma wydajności kodem serwisowym — jeden wiersz raportu odchyleń. */
export interface YieldOverride {
  entryId:     string
  atLocal:     string   // naive local (Europe/Warsaw) datetime z backendu
  dayLocal:    string   // 'YYYY-MM-DD' lokalnie
  bySubject:   string | null
  yieldPct:    number | null
  kgQuarter:   number | null
  kgMeat:      number | null
  meatType:    'zs' | 'bs'
  batchNo:     string | null
  workerName:  string | null
  entryStatus: string | null
}

export const deboningApi = {
  list:   () => get<{ data: DeboningSession[] }>('/deboning'),
  byId:   (id: string) => get<DeboningSession>(`/deboning/${id}`),
  create: (dto: any) => post<DeboningSession>('/deboning', toSnake(dto)),
  update: (id: string, dto: any) => patch<DeboningSession>(`/deboning/${id}`, toSnake(dto)),
  // Agregaty biura (monitoring rozbioru) — zakres dat po created_at.
  stats: (from: string, to: string, extended = false) =>
    get<DeboningStats>(`/deboning/stats?date_from=${from}&date_to=${to}${extended ? '&extended=true' : ''}`),
  partie: () => get<PartiaSurowca[]>('/deboning/partie'),
  /** Cena 1 kg mięsa i wydajność na tle poprzednich dni, tygodnia i miesięcy. */
  historia: (from: string, to: string) =>
    get<RozbiorHistoria>(`/deboning/historia?date_from=${from}&date_to=${to}`),
  // Dziennik ważeń mięsa — porcje pobrań z pełnym audytem wagi (brutto/tary/netto)
  weighings: (from: string, to: string) =>
    get<{ data: any[] }>(`/deboning/weighings?date_from=${from}&date_to=${to}`),
  /** Wpisy zapisane mimo przekroczenia pasma wydajności (kod serwisowy 0099).
   *  Siatka bezpieczeństwa nad twardym progiem — biuro widzi każde obejście. */
  yieldOverrides: (from: string, to: string) =>
    get<{ data: YieldOverride[] }>(`/deboning/yield-overrides?date_from=${from}&date_to=${to}`),
  /** Kartoteka pracownika — pobrania z porcjami ważeń; bez dat = całość. */
  workerEntries: (workerId: string, from?: string, to?: string) =>
    get<{ data: WorkerEntry[]; summary: WorkerEntriesSummary }>(
      `/deboning/worker-entries?worker_id=${encodeURIComponent(workerId)}`
      + (from && to ? `&date_from=${from}&date_to=${to}` : '')),
}

export interface DeboningStatsWorker {
  workerId: string; workerName: string; quarters: number
  kgQuarter: number; kgMeat: number; avgYield: number; kgPerHour: number
  /** Ile osób pracuje na tym stanowisku (2 = para na jedno nazwisko).
   *  Normalizuje kg/h — nie dotyka kilogramów ani uzysku. */
  crewSize: number
  /** Dni z pobraniem. System nie zna grafiku — NIE odróżnia urlopu od nieobecności. */
  days: number
  attendancePct: number
  /** Uzysk względem średniej WŁASNYCH partii, ważony kg — zdejmuje wpływ
   *  jakości surowca, żeby ranking nie karał za partię, której nikt nie wybierał. */
  yieldVsBatchPp: number | null
  /** Najsłabszy i najlepszy DZIEŃ pracownika — powtarzalność po ludzku,
   *  do sprawdzenia palcem w dzienniku ważeń. Rozstęp null przy 1 dniu. */
  yieldMinDay: number | null
  yieldMaxDay: number | null
  yieldRangePp: number | null
}
/** Jedna porcja ważenia pobrania (pobranie ważone na raty ma ich kilka). */
export interface WorkerEntryWeighing {
  kgMeat: number; kgGross: number | null
  tareCartKg: number | null; tareE2Kg: number | null; e2Count: number | null
  weighMode: string | null; weighedAtLocal: string
}
/** Pobranie w kartotece pracownika. */
export interface WorkerEntry {
  id: string; rawBatchNo: string
  kgQuarter: number; kgMeat: number; yieldPct: number | null
  status: string; corrected: boolean; portions: number
  /** 'bs' = mięso bez skóry (uzysk ~50–55%, inna norma niż z/s). */
  meatType: 'zs' | 'bs'
  takenAtLocal: string; dayLocal: string; completedAtLocal: string | null
  weighings: WorkerEntryWeighing[]
}
export interface WorkerEntriesSummary {
  entries: number; days: number
  kgQuarter: number; kgMeat: number; avgYield: number; portions: number
}
export interface DeboningWeighingFraction {
  auto: { n: number; kg: number }; manual: { n: number; kg: number }; unknown: { n: number; kg: number }; office: { kg: number }
}
/** Rozliczenie wycinka rozbioru: dzień, okres, partia albo dostawca. */
export interface RozbiorWycinek {
  kgQuarter: number; kgMeat: number; kgBacks: number; kgBones: number
  /** Dodatnie = brakuje na wadze, ujemne = nadwyżka nad wagę z dokumentu dostawcy. */
  missingKg: number
  avgYield: number | null; backsPct: number | null; bonesPct: number | null; missingPct: number | null
  /** Średnia cena ćwiartki (ważona kg) i cena 1 kg mięsa: ćwiartka + robocizna, bez przychodu z ubocznych. */
  pricePerKg: number | null; meatCostPerKg: number | null
  /** Kilogramy ćwiartki z partii bez ceny — nie wchodzą do cen. */
  kgBezCeny: number
}
export type RozbiorOkres = RozbiorWycinek & { klucz: string; od: string; do: string }
export interface RozbiorHistoria {
  od: string; do: string
  okres: RozbiorOkres
  /** poprzedni (dzień pracy), tydzien, miesiac0 (bieżący) … miesiac3. */
  okresy: RozbiorOkres[]
  /** Do 25 dni pracy przed okresem + dni okresu, rosnąco. */
  dni: (RozbiorWycinek & { data: string })[]
  partie: (RozbiorWycinek & { partia: string; dostawca: string })[]
  dostawcy: (RozbiorWycinek & { dostawca: string; partieMin: number | null; partieMax: number | null })[]
  dostawcyOd: string
  /** Kg mięsa więcej/mniej, niż dałaby średnia tych samych partii. */
  stanowiska: { workerId: string; okresKg: number; dwaTygodnieKg: number }[]
  stanowiskaOd: string
}
/** Partia surowca z listy „Partie” w Rozbiorze; pola rozbioru są null, gdy towar poszedł wprost na magazyn. */
export interface PartiaSurowca {
  id: string; partia: string; przyjecieId: string; przyjecie: string; data: string | null; dostawca: string; surowiec: string; usluga: boolean
  doRozbioru: boolean; wTrakcie: boolean; przyszloKg: number; rozebranoKg: number | null
  miesoKg: number | null; grzbietyKg: number | null; kosciKg: number | null
  miesoPct: number | null; grzbietyPct: number | null; kosciPct: number | null
  zostaloDoRozbioruKg: number | null; magazynKg: number
}
export interface PozycjaSurowca {
  id: string; ids: string[]; typ: 'raw' | 'meat' | 'seasoned' | 'byproduct'
  towar: string; partia: string; dostawca: string
  przyjeto: string | null; termin: string | null; poTerminie: boolean; mrozone: boolean
  przychodKg: number | null; stanKg: number; zarezerwowanoKg: number; pojemniki: number | null
  cena: number | null; cenaZRozbioru: boolean
}
export interface StanSurowca { dzis: string; zuzyteDni: number; pozycje: PozycjaSurowca[] }
export interface DeboningStats {
  summary: {
    quarters: number; kgQuarter: number; kgMeat: number; kgBacks: number
    kgBones: number; avgYield: number; workers: number; kgPerHour: number
    backsPct: number; bonesPct: number
    /** Bilans masy: ćwiartka − (mięso+kości+grzbiety) — duży = coś niezważone. */
    missingKg: number; missingPct: number
    /** Dni, w których cokolwiek rozbierano — mianownik obecności pracownika. */
    prodDays: number
    /** Liczba RĄK (para liczy się podwójnie) — mianownik tempa zakładu. */
    headcount: number
    /** Rachunek rozbioru (partie ze znaną ceną zakupu); koszt mięsa Z robocizną. */
    quarterCost: number | null; byproductRevenue: number | null
    laborCost: number | null; meatCostPerKg: number | null
    /** extended: z/s i b/s osobno (b/s ~50–55% nie zaniża z/s). */
    meatByType?: Record<'zs' | 'bs', { kgQuarter: number; kgMeat: number; yieldPct: number | null }>
  }
  workers: (DeboningStatsWorker & { weighings?: number; manualWeighings?: number; manualKg?: number })[]
  /** extended: skąd kilogramy (waga / ręcznie / nieznane / korekta biura) per frakcja. */
  weighing?: Record<'meat' | 'backs' | 'bones', DeboningWeighingFraction> & { autoPct: number | null; manualCount: number }
  manualList?: { at: string | null; workerName: string | null; batchNo: string; fraction: 'meat' | 'backs' | 'bones'; kg: number; reason: string }[]
  previous?: { dateFrom: string; dateTo: string; untilTime: string | null; kgQuarter: number; kgMeat: number; yieldZs: number | null
    backsPct: number; bonesPct: number; missingPct: number; kgPerHour: number | null; autoPct: number | null }
  live?: { openTakes: { entryId: string; workerName: string; batchNo: string; kgQuarter: number; since: string }[]
    lastWeighByWorker: Record<string, string>; peopleLastHour: number } | null
  overrides?: { total: number; byWorker: Record<string, number> }
  corrections?: { edits: number; deleted: number }
  byHour: { hour: string; quarters: number; kgMeat: number }[]
  byDay: { date: string; quarters: number; kgMeat: number; avgYield: number }[]
  /** Uzysk per partia surowca — najważniejsza tabela raportu (jakość partii/dostawcy). */
  byBatch: {
    batchNo: string; supplierName: string; kgQuarter: number; kgMeat: number
    yieldPct: number | null; kgBacks: number; kgBones: number
    backsPct: number | null; bonesPct: number | null
    missingKg: number | null; missingPct: number | null
    pricePerKg: number | null; quarterCost: number | null
    byproductRevenue: number | null; laborCost: number | null; meatCostPerKg: number | null
  }[]
  recent: { id: string; workerName: string; rawBatchNo: string; kgQuarter: number; kgMeat: number; yield: number; at: string }[]
  workerDaily: Record<string, { date: string; quarters: number; kgQuarter: number; kgMeat: number; avgYield: number }[]>
}

/** Wiersz Panelu rozbioru: partia z aktywnością rozbioru + agregaty. */
export interface DeboningPanelBatch {
  rawBatchId: string
  batchNo: string
  supplierName: string
  materialName: string
  status: string
  kgReceived: number
  kgAvailable: number
  entriesCount: number
  pendingCount: number
  kgQuarter: number
  kgMeat: number
  backsKg: number
  bonesKg: number
  balancePct: number | null
  firstAt: string | null
  lastAt: string | null
}

/** Wpis historii korekt z biura: co na co i dlaczego (audyt zmiany akordu). */
export interface EntryCorrection {
  id: string
  at: string | null
  bySubject: string
  reason: string
  changes: Record<string, { from: unknown; to: unknown }>
}

export const deboningEntriesApi = {
  // list — filtrowanie po session_id gdy podane; withOpenTakes dołącza
  // otwarte pobrania (status=pending) także z INNYCH sesji — HMI musi je
  // widzieć następnego dnia (kafelek „⏳ czeka"), inaczej znikają na zawsze
  list: (sessionId?: string, opts?: { withOpenTakes?: boolean }) => {
    const qs = [
      sessionId ? `session_id=${sessionId}` : '',
      opts?.withOpenTakes ? 'with_open_takes=true' : '',
    ].filter(Boolean).join('&')
    return get<any[]>(`/deboning/entries${qs ? `?${qs}` : ''}`)
      .then(r => Array.isArray(r) ? r : (r as any).data ?? [])
  },
  // create — wysyła oba formaty (camelCase + snake_case) dla kompatybilności z backend
  create: (dto: any) => post<any>('/deboning/entries', {
    ...toSnake(dto),
    rawBatchId: dto.rawBatchId,
    sessionId:  dto.sessionId,
    workerId:   dto.workerId,
    kgTaken:    dto.kgTaken,
    kgMeat:     dto.kgMeat,
  }),
  // createTake — pobranie ćwiartki (mięso później); wysyła oba formaty
  createTake: (dto: any) => post<any>('/deboning/takes', {
    ...toSnake(dto),
    rawBatchId: dto.rawBatchId,
    sessionId:  dto.sessionId,
    workerId:   dto.workerId,
    kgTaken:    dto.kgTaken,
  }),
  // updateTake — edycja otwartego pobrania (kg ćwiartki); backend koryguje stan partii
  updateTake: (id: string, dto: any) => patch<any>(`/deboning/takes/${id}`, {
    ...toSnake(dto),
    kgTaken: dto.kgTaken,
    ...(dto.serviceCode ? { serviceCode: dto.serviceCode } : {}),
  }),
  // completeTake — domknięcie pobrania mięsem
  completeTake: (id: string, dto: any) => post<any>(`/deboning/takes/${id}/complete`, {
    ...toSnake(dto),
    kgMeat: dto.kgMeat,
  }),
  // weighPart — częściowe ważenie mięsa: porcja na magazyn, pobranie zostaje otwarte
  weighPart: (id: string, dto: any) => post<any>(`/deboning/takes/${id}/weigh-part`, {
    ...toSnake(dto),
    kgMeat: dto.kgMeat,
  }),
  // update — obsługuje kgBacks i kgBones
  update: (id: string, dto: any) => patch<any>(`/deboning/entries/${id}`, {
    ...toSnake(dto),
    kgBacks: dto.kgBacks,
    kgBones: dto.kgBones,
  }),
  // remove — storno wpisu (przycisk „Cofnij" na HMI); backend odwraca stany
  remove: (id: string) => del<{ ok: boolean; id: string }>(`/deboning/entries/${id}`),
  // changeBatch — korekta z biura: przenieś wpis na inną partię surowca
  // (operator wybrał złą). Backend przenosi surowiec/mięso/ABP/ruchy atomowo.
  changeBatch: (id: string, rawBatchId: string) =>
    post<any>(`/deboning/entries/${id}/change-batch`, { rawBatchId }),
  // correct — korekta z biura: pracownik i/lub kg. Osobny endpoint od PATCH
  // (tego używa HMI), bo ŚWIADOMIE działa też na ZATWIERDZONEJ zmianie —
  // wpisy starsze niż dziś są zawsze w sesji 'approved'. Powód wymagany:
  // korekta zmienia wstecz akord i statystyki.
  // overrideWeighings: biuro potwierdziło w oknie, że świadomie nadpisuje
  // pomiar z wagi (bez tego backend odbija 409 — incydent 2026-07-21).
  correct: (id: string, body: { workerId?: string; kgQuarter?: number; kgMeat?: number; reason: string; overrideWeighings?: boolean }) =>
    post<any>(`/deboning/entries/${id}/correct`, body),
  // officeDelete — usunięcie wpisu z BIURA. Zwykły `remove` (HMI) ma okno
  // 15 minut; ta ścieżka je omija, bo komunikat blokady od zawsze odsyłał
  // „cofnij przez biuro". Powód wymagany — usunięcie rusza wstecz akord.
  // Blokady fizyczne zostają: zużyte mięso i rozliczone uboczne.
  officeDelete: (id: string, reason: string) =>
    post<{ ok: boolean; id: string }>(`/deboning/entries/${id}/office-delete`, { reason }),
  // hallDelete — usunięcie z rozpiski pracownika na HMI. Omija okno 15 minut,
  // ale nie zmianę zamkniętą/zatwierdzoną ani blokad fizycznych. Powodu nie
  // wymaga (ekran dotykowy), operator idzie do śladu jako `by_subject`.
  // serviceCode: pobranie z rozliczeniem pracownika usuwa się z hali tylko kodem serwisowym.
  hallDelete: (id: string, operator: string, serviceCode?: string) =>
    post<{ ok: boolean; id: string }>(`/deboning/entries/${id}/hall-delete`, serviceCode ? { operator, serviceCode } : { operator }),
  corrections: (id: string) =>
    get<{ corrections: EntryCorrection[] }>(`/deboning/entries/${id}/corrections`)
      .then(r => r?.corrections ?? []),
  // Panel rozbioru (biuro): partie z aktywnością rozbioru + agregaty —
  // myśli partiami, nie dniami (partia wielodniowa = jeden wiersz).
  panel: (limit = 60) =>
    get<{ batches: DeboningPanelBatch[] }>(`/deboning/panel?limit=${limit}`)
      .then(r => r?.batches ?? []),
  // Wszystkie wpisy JEDNEJ partii niezależnie od dnia/sesji (rozwinięcie w panelu).
  listByBatch: (rawBatchId: string) =>
    get<any[]>(`/deboning/entries?raw_batch_id=${encodeURIComponent(rawBatchId)}`)
      .then(r => r ?? []),
  traceability: (batchId: string) => get<any>(`/deboning/entries/trace/${batchId}`),
  // Usunięte wpisy z kompletem wag (ślad usunięcia) — biuro widzi, co zniknęło, kto i dlaczego.
  deleted: (days = 14) =>
    get<{ data: DeletedDeboningEntry[] }>(`/deboning/deleted-entries?days=${days}`)
      .then(r => r?.data ?? []),
  // Przywrócenie usuniętego wpisu (także na innego pracownika) — ta sama droga co hala.
  restore: (entryId: string, body: { workerId: string; reason: string }) =>
    post<any>(`/deboning/deleted-entries/${encodeURIComponent(entryId)}/restore`, body),
}

/** Usunięty wpis rozbioru — ślad usunięcia z wagami (GET /deboning/deleted-entries). */
export interface DeletedDeboningEntry {
  id: string; entryId: string; deletedAt: string; bySubject: string; reason: string
  workerName: string; rawBatchNo: string; sessionNo: string
  kgQuarter: number; kgMeat: number; kgBacks: number; kgBones: number
  settlement: boolean; workDate: string
  restoredEntryId: string | null; restoredWorkerName: string | null; restorable: boolean
}

// Ważenie zbiorcze produktów ubocznych (grzbiety + kości) — po zakończeniu
// partii ALBO w trakcie rozbioru (przytrzymanie kafelka partii na HMI).
export interface ByproductPallet {
  tareLabel: string; tareKg: number; containers: number; gross: number; net: number
  /** Czas ważenia TEJ palety — stempluje backend przy zapisie. Kreator odsyła
   *  paletę razem ze stemplem, dzięki czemu partia ważona przez kilka dni
   *  rozlicza każdą paletę w JEJ dniu (raport per dzień). */
  weighedAt?: string
}
/** Jedno dzisiejsze ważenie frakcji (paleta z kreatora) — modal dolnego paska HMI. */
export interface ByproductTodayWeighing {
  kind: 'backs' | 'bones'; rawBatchNo: string; weighedAt: string
  tareLabel: string; containers: number; netKg: number
}
/** Jedno ważenie frakcji w dzienniku biura (zakładki Grzbiety/Kości) — paleta
 *  z pełnym audytem wagi. Dzień = dzień ważenia TEJ palety, nie zakończenia partii. */
export interface ByproductWeighing {
  id: string; kind: 'backs' | 'bones'
  rawBatchId: string; rawBatchNo: string
  /** Surowy stempel ISO — TOŻSAMOŚĆ palety przy korekcie (indeks się przesuwa). */
  weighedAt: string
  weighedAtLocal: string   // naive local (Europe/Warsaw)
  dayLocal: string         // 'YYYY-MM-DD' lokalnie
  tareLabel: string; tareKg: number; containers: number
  kgGross: number; netKg: number
}
export interface BatchByproducts {
  rawBatchId: string; rawBatchNo: string; quarterKg: number
  backsKg: number | null; bonesKg: number | null
  backsPct: number | null; bonesPct: number | null
  backsDone: boolean; bonesDone: boolean; finishedAt: string | null
  backsAt?: string | null; bonesAt?: string | null
  /** Ile kg ubocznych brakuje do bilansu masy partii (kafel pending). */
  missingKg?: number
  /** Bilans domknięty — kafel tylko „do przywrócenia/poprawy" (dzisiejsza partia). */
balanced?: boolean
  /** 'worker' = grzbiety/kości ważone przy pobraniach — kafel tylko „rozebrana ✓”, bez ważenia zbiorczego. */
  mode?: 'worker' | 'legacy'
  /** Palety poprzednich ważeń — kreator doładowuje do sumy (ważenie w trakcie). */
  backsPallets?: ByproductPallet[]; bonesPallets?: ByproductPallet[]
  /** Ważenie zamknięte ręcznie z biura — kafel zdjęty mimo otwartego bilansu. */
  closedAt?: string | null; closedBy?: string | null; closedReason?: string | null
  /** Bilans masy partii: (mięso + grzbiety + kości) ÷ ćwiartka × 100.
   *  null, gdy partia nie ma jeszcze bazy ćwiartki. */
  massBalancePct?: number | null
  /** Próg ostrzeżenia bilansu z backendu — żeby hala i biuro liczyły od tej
   *  samej liczby (kiosk bywa starszej wersji niż API). */
  balanceWarnPct?: number
}
export const byproductsApi = {
  // Wszystkie rekordy zbiorczego ważenia — magazyn surowca (Grzbiety/Kości).
  list: () => get<{ records: BatchByproducts[] }>('/deboning/byproducts').then(r => r?.records ?? []),
  pending: () => get<{ pending: BatchByproducts[] }>('/deboning/byproducts/pending').then(r => r?.pending ?? []),
  today: () => get<{ backsKg: number; bonesKg: number; weighings: ByproductTodayWeighing[] }>('/deboning/byproducts/today'),
  // Dziennik ważeń grzbietów/kości w zakresie dat (biuro) — paleta po palecie.
  /** Popraw albo usuń pojedyncze ważenie ubocznych (jedną paletę).
   *  Paletę wskazujemy CZASEM ważenia — indeksy przesuwają się po usunięciu. */
  correctWeighing: (dto: {
    rawBatchId: string; kind: 'backs' | 'bones'; weighedAt: string
    reason: string; delete?: boolean
    netKg?: number; grossKg?: number; containers?: number
  }) => post<any>('/deboning/byproducts/weighings/correct', dto),

  /** Przenieś ważenie (całą paletę) na INNĄ partię — przy równoległych
   *  partiach paleta zważona po ostatnim wpisie ląduje na partii kończonej,
   *  choć materiał jest już z następnej. Godzina ważenia zostaje. */
  moveWeighing: (dto: {
    rawBatchId: string; kind: 'backs' | 'bones'; weighedAt: string
    targetRawBatchId: string; reason: string
  }) => post<any>('/deboning/byproducts/weighings/move', dto),

  weighings: (from: string, to: string) =>
    get<{ data: ByproductWeighing[] }>(`/deboning/byproducts/weighings?date_from=${from}&date_to=${to}`),
  get: (batchId: string) => get<BatchByproducts>(`/deboning/byproducts/${batchId}`),
  // Ważenie w trakcie rozbioru — rekord BEZ oznaczania partii jako zakończonej.
  ensure: (batchId: string, operator?: string) =>
    post<BatchByproducts>(`/deboning/byproducts/${batchId}/ensure`, { operator: operator ?? '' }),
  finish: (batchId: string, operator?: string) =>
    post<BatchByproducts>(`/deboning/byproducts/${batchId}/finish`, { operator: operator ?? '' }),
  weigh: (batchId: string, kind: 'backs' | 'bones', kg: number, pallets: any[]) =>
    post<BatchByproducts>(`/deboning/byproducts/${batchId}/weigh`, { kind, kg, pallets }),
  // Zamknięcie ważenia z biura — zdejmuje kafel z HMI, nie rusza kilogramów.
  close: (batchId: string, reason: string, by?: string) =>
    post<BatchByproducts>(`/deboning/byproducts/${batchId}/close`, { reason, by: by ?? 'biuro' }),
  reopen: (batchId: string) =>
    post<BatchByproducts>(`/deboning/byproducts/${batchId}/reopen`, {}),
}

// ─── Magazyn surowca ──────────────────────────────────────────
// BUGFIX #2: Backend zwraca snake_case (kg_available, lot_no itp.)
// ale MeatStock typ oczekuje camelCase → mapujemy pola
function mapMeatStock(raw: any): MeatStock {
  return {
    id:                 raw.id,
    lotNo:              raw.lot_no              ?? raw.lotNo              ?? '',
    deboningSessionId:  raw.deboning_session_id ?? raw.deboningSessionId ?? '',
    sessionNo:          raw.session_no          ?? raw.sessionNo,
    rawBatchId:         raw.raw_batch_id        ?? raw.rawBatchId        ?? '',
    rawBatchNo:         raw.raw_batch_no        ?? raw.rawBatchNo,
    kgInitial:          Number(raw.kg_initial   ?? raw.kgInitial         ?? 0),
    kgAvailable:        Number(raw.kg_free      ?? raw.kg_available ?? raw.kgAvailable ?? 0),
    kgReserved:         Number(raw.kg_reserved  ?? raw.kgReserved        ?? 0),
    kgInProcess:        Number(raw.kg_in_process ?? raw.kgInProcess      ?? 0),
    kgUsed:             Number(raw.kg_used      ?? raw.kgUsed            ?? 0),
    // Limit ważenia zbiorczego. Backend liczy go tylko na liście magazynu;
    // gdzie go nie ma, zostaje undefined i ekran nie udaje, że zna limit.
    kgBezEtykiety:      raw.kg_bez_etykiety != null ? Number(raw.kg_bez_etykiety) : undefined,
    kgBulkFree:         raw.kg_bulk_free != null || raw.kgBulkFree != null
                          ? Number(raw.kg_bulk_free ?? raw.kgBulkFree)
                          : undefined,
    productionDate:     raw.production_date     ?? raw.productionDate    ?? '',
    expiryDate:         raw.expiry_date         ?? raw.expiryDate        ?? '',
    // Daty ĆWIARTKI źródłowej — na etykietę palety ważenia zbiorczego.
    // Backend podaje je tylko na liście magazynu; gdzie ich nie ma, zostaje
    // pusty string i etykieta po prostu nie drukuje tego wiersza.
    slaughterDate:      raw.batch_slaughter_date ?? raw.slaughterDate    ?? '',
    receivedDate:       raw.batch_received_date  ?? raw.receivedDate     ?? '',
    expiryStatus:       raw.expiry_status       ?? raw.expiryStatus      ?? 'OK',
    status:             raw.status              ?? 'AVAILABLE',
    materialTypeId:     raw.material_type_id    ?? raw.materialTypeId    ?? '',
    materialName:       raw.material_name       ?? raw.materialName      ?? '',
    // Dostawca partii źródłowej — krótka nazwa (display_name) ma pierwszeństwo
    supplierName:       raw.supplier_display_name || raw.supplier_name || '',
    createdAt:          raw.created_at          ?? raw.createdAt         ?? '',
  } as MeatStock
}

export const meatStockApi = {
  // includeReserved: planer dnia masowania potrzebuje też partii w całości
  // zarezerwowanych (kg_free=0) — edycja planu oddaje własne rezerwacje do puli
  list: (includeReserved = false) =>
    get<any>(`/meat-stock${includeReserved ? '?include_reserved=1' : ''}`).then(r => {
      const items = Array.isArray(r) ? r : (Array.isArray(r?.data) ? r.data : [])
      return { data: items.map(mapMeatStock) } as { data: MeatStock[] }
    }),
  byId: (id: string) => get<any>(`/meat-stock/${id}`).then(mapMeatStock),
  /** Korekta stanu po przeliczeniu: `kg` to RÓŻNICA (ujemna = ubyło). */
  adjust: (id: string, dto: { kg: number; reason: string }) => post<any>(`/meat-stock/${id}/adjust`, dto),
}

// ─── Palety mięsa z ważenia zbiorczego ────────────────────────
// OPIS ułożenia, nie stan: mięso jest na stanie od rozbioru, a paleta mówi
// tylko, ile go leży i z jakich partii — dla operatora masowania.
export interface MeatPalletLot { lotNo: string; kg: number }
export interface MeatPallet {
  id: string
  palletNo: string
  targetKg: number
  stackKg: number | null
  kgNet: number
  containers: number
  carrierLabel: string
  operator: string
  productionDate: string
  expiryDate: string
  lots: MeatPalletLot[]
}
export interface MeatPalletCreateDto {
  targetKg: number
  stackKg: number | null
  kgNet: number
  containers: number
  carrierLabel: string
  carrierKg: number
  operator: string
  productionDate: string
  expiryDate: string
  lots: MeatPalletLot[]
}

function mapMeatPallet(raw: any): MeatPallet {
  return {
    id:             raw.id,
    palletNo:       raw.pallet_no       ?? raw.palletNo       ?? '',
    targetKg:       Number(raw.target_kg ?? raw.targetKg      ?? 0),
    stackKg:        raw.stack_kg == null && raw.stackKg == null
                      ? null : Number(raw.stack_kg ?? raw.stackKg),
    kgNet:          Number(raw.kg_net    ?? raw.kgNet         ?? 0),
    containers:     Number(raw.containers ?? 0),
    carrierLabel:   raw.carrier_label   ?? raw.carrierLabel   ?? '',
    operator:       raw.operator ?? '',
    productionDate: String(raw.production_date ?? raw.productionDate ?? '').slice(0, 10),
    expiryDate:     String(raw.expiry_date ?? raw.expiryDate ?? '').slice(0, 10),
    lots: (raw.lots ?? []).map((l: any) => ({
      lotNo: l.lot_no ?? l.lotNo ?? '',
      kg:    Number(l.kg ?? 0),
    })),
  }
}

export const meatPalletsApi = {
  create: (dto: MeatPalletCreateDto) =>
    post<any>('/meat-pallets', dto).then(mapMeatPallet),
  // Numer palety zawiera ukośniki — musi wejść zakodowany, inaczej rozjedzie
  // się na segmenty ścieżki.
  byNo: (palletNo: string) =>
    get<any>(`/meat-pallets/${encodeURIComponent(palletNo)}`).then(mapMeatPallet),
  list: (day = '') =>
    get<any>(`/meat-pallets${day ? `?day=${day}` : ''}`)
      .then(r => ((r?.data ?? []) as any[]).map(mapMeatPallet)),
  /** Korekta z biura: waga netto, pojemniki i skład partii. Powód OBOWIĄZKOWY —
   *  bez niego korekta na dokumencie identyfikowalności jest nieodróżnialna
   *  od zmyślenia. */
  correct: (palletNo: string, dto: {
    kgNet: number; containers: number; reason: string
    lots: { lotNo: string; kg: number }[]
  }) =>
    patch<any>(`/meat-pallets/${encodeURIComponent(palletNo)}`, dto).then(mapMeatPallet),
  /** Reszty starej partii nie ma na hali — wyjątek z kodem serwisowym. */
  brakReszty: (serviceCode: string, lotNos: string[]) =>
    post<{ ok: boolean }>('/meat-pallets/brak-reszty', { serviceCode, lotNos }),
  /** Zdejmij paletę zapisaną przez pomyłkę. MIĘKKO — ślad zostaje w bazie.
   *  Powód OBOWIĄZKOWY: paleta znika masowni z oczu. */
  usun: (palletNo: string, reason: string) =>
    del<{ palletNo: string; deleted: boolean }>(
      `/meat-pallets/${encodeURIComponent(palletNo)}?reason=${encodeURIComponent(reason)}`),
}

// ─── Panel masowania (kiosk masowni) ──────────────────────────
// Mięso pod kafelki: palety z ważenia zbiorczego i partie bez palet (filet
// z mostka, indyk, mięso kupione z zewnątrz — tego hala nie waży zbiorczo).
export interface MasowniaMeat {
  pallets: MasowniaTilePallet[]
  lots: MasowniaTileLot[]
  /** Ile kg zdjęły z palety wsady już załadowane: palletId → kg. */
  taken: Record<string, number>
}
export interface MasowniaTilePallet {
  id: string
  palletNo: string
  kgNet: number
  expiryDate: string
  lots: { lotNo: string; kg: number }[]
}
export interface MasowniaTileLot {
  meatStockId: string
  lotNo: string
  materialName: string
  materialTypeId: string
  /** Ile kg tej partii trzyma które zlecenie — panel oddaje własną rezerwację. */
  reservedByOrder: Record<string, number>
  kgFree: number
  /** Ile partii leży na magazynie, razem z rezerwacjami zleceń. */
  kgStock: number
  expiryDate: string
}

export function mapMasowniaMeat(raw: any): MasowniaMeat {
  return {
    pallets: (raw?.pallets ?? []).map((p: any) => ({
      id: p.id,
      palletNo: p.pallet_no ?? p.palletNo ?? '',
      kgNet: Number(p.kg_net ?? p.kgNet ?? 0),
      expiryDate: String(p.expiry_date ?? p.expiryDate ?? '').slice(0, 10),
      lots: (p.lots ?? []).map((l: any) => ({
        lotNo: l.lot_no ?? l.lotNo ?? '',
        kg:    Number(l.kg ?? 0),
      })),
    })),
    lots: (raw?.lots ?? []).map((l: any) => ({
      meatStockId:  l.meat_stock_id ?? l.meatStockId ?? '',
      lotNo:        l.lot_no        ?? l.lotNo       ?? '',
      materialName: l.material_name ?? l.materialName ?? '',
      materialTypeId: l.material_type_id ?? l.materialTypeId ?? '',
      kgFree:       Number(l.kg_free ?? l.kgFree ?? 0),
      kgStock:      Number(l.kg_stock ?? l.kgStock ?? l.kg_free ?? l.kgFree ?? 0),
      reservedByOrder: Object.fromEntries(
        Object.entries(l.reserved_by_order ?? l.reservedByOrder ?? {}).map(([k, v]) => [k, Number(v)]),
      ),
      expiryDate:   String(l.expiry_date ?? l.expiryDate ?? '').slice(0, 10),
    })),
    taken: Object.fromEntries(
      Object.entries(raw?.taken ?? {}).map(([k, v]) => [k, Number(v)]),
    ),
  }
}

export const masowniaApi = {
  meat: () => get<any>('/masownia/mieso').then(mapMasowniaMeat),

  /** Podgląd kolejnego numeru partii łączonej — pokazywany PRZED startem.
   *  Numer obowiązujący nadaje backend przy załadunku i wraca z `load`. */
  nextPp: () => get<{ batchNo?: string }>('/masownia/nastepny-pp').then(r => String(r?.batchNo ?? '')),

  carts: () => get<any>('/masownia/pojemniki').then(r => (r?.data ?? []) as any[]),
  createCart: (dto: {
    /** Numer paczki nadaje backend (licznik ciągły od 1) — panel go nie podaje. */
    orderId: string; kgTarget: number; bags: number
    /** Komplet odważonych składników — panel zakłada pojemnik DOPIERO po
     *  zatwierdzeniu całego ważenia. */
    ingredients?: {
      seq: number; name: string; unit: string; qty: number; weighed: number; manual: boolean
      /** Ważalnia (19.12.2026): składnik magazynu i dostawy, z których go wzięto. */
      ingredientId?: string; lots?: { lotId: string; kg: number }[]
      suggestedLotId?: string; overrideReason?: string
    }[]
    /** Operator ważalni — ślad przy zmianie dostawy. */
    weighedBy?: string
  }) => post<any>('/masownia/pojemniki', dto),
  /** Dostawy przypraw do wyboru w ważalni, od najstarszej (pierwsza = podpowiedź). */
  dostawyPrzypraw: (ingredientIds: string[]) =>
    get<any>(`/masownia/dostawy-przypraw?ingredientIds=${encodeURIComponent(ingredientIds.join(','))}`)
      .then(r => (r?.data ?? {}) as Record<string, {
        lotId: string; dfNo: string | null; receivedDate: string | null; expiryDate: string | null
        qtyAvailable: number; supplierBatchNo: string | null; podpowiedz: boolean
      }[]>),
  weighIngredient: (cartId: string, dto: {
    seq: number; name: string; unit: string; qty: number; weighed: number; manual: boolean
  }) => patch<any>(`/masownia/pojemniki/${cartId}`, dto),
  cancelCart: (cartId: string) => del<any>(`/masownia/pojemniki/${cartId}`),

  charges: () => get<any>('/masownia/wsady').then(r => (r?.data ?? []) as any[]),
  load: (dto: {
    orderId: string; machineId: number; cartId?: string | null; waterL: number
    meat: { palletId: string | null; lotNo: string; meatStockId: string; kg: number }[]
    /** Przyprawy odważone przy maszynie, gdy nie było gotowego pojemnika. */
    spices?: { seq: number; name: string; unit: string; qty: number; weighed: number; manual: boolean }[]
  }) => post<any>('/masownia/wsady', dto),
  /** Wsady odebrane DZIŚ — historia zmiany i źródło dodruku etykiet. */
  chargesToday: () => get<any>('/masownia/wsady/dzis').then(r => (r?.data ?? []) as any[]),
  /** Puść tę masownicę — cykl liczy się DOPIERO od startu, nie od załadunku. */
  start: (chargeId: string) => patch<any>(`/masownia/wsady/${chargeId}/start`, {}),
  /** Puść wszystkie załadowane masownice naraz, jednym stemplem czasu. */
  startAll: () => post<{ started: number; machines: number[] }>('/masownia/wsady/start-wszystkie', {}),

  finish: (chargeId: string, kgOutput: number) =>
    patch<any>(`/masownia/wsady/${chargeId}/odbior`, { kgOutput }),
  /** Cofnij załadunek — pomyłka maszyny albo zlecenia. */
  cancelCharge: (chargeId: string, reason: string) =>
    patch<any>(`/masownia/wsady/${chargeId}/anuluj?reason=${encodeURIComponent(reason)}`, {}),
}

// ─── Kontrahenci ──────────────────────────────────────────────
// Backend zwraca snake_case (display_name, contact_name) — mapujemy do camelCase
function mapClient(raw: any): Client {
  return {
    id:          raw.id,
    code:        raw.code        ?? '',
    name:        raw.name        ?? '',
    displayName: raw.display_name ?? raw.displayName ?? '',
    nip:         raw.nip,
    regon:       raw.regon,
    address:     raw.address,
    postalCode:  raw.postal_code ?? raw.postalCode ?? '',
    city:        raw.city,
    contactName: raw.contact_name ?? raw.contactName,
    phone:       raw.phone,
    email:       raw.email,
    language:    raw.language ?? '',
    destName:    raw.dest_name ?? raw.destName ?? '',
    destAddress: raw.dest_address ?? raw.destAddress ?? '',
    destCity:    raw.dest_city ?? raw.destCity ?? '',
    destForHdi:  !!(raw.dest_for_hdi ?? raw.destForHdi ?? true),
    destForCmr:  !!(raw.dest_for_cmr ?? raw.destForCmr ?? true),
    halalSupervision: !!(raw.halal_supervision ?? raw.halalSupervision ?? false),
    // Klient usługowy — edytor jego zamówień pokazuje kolumnę „Usługa”.
    uslugi: !!(raw.uslugi ?? false),
    // Nazwa pozycji HDI: co odbiorca chce widzieć na papierze (POLAT vs TRUVA).
    hdiNameMode: (raw.hdi_name_mode ?? raw.hdiNameMode ?? 'type_recipe'),
    // Czy nazewnictwo z kartoteki schodzi także na WZ. Brak pola = tak:
    // starsze karty (sprzed 12.09.2026) mają być zgodne, nie ogólne.
    wzUsesHdiNames: !!(raw.wz_uses_hdi_names ?? raw.wzUsesHdiNames ?? true),
    hdiRecipeNames: (Array.isArray(raw.hdi_recipe_names ?? raw.hdiRecipeNames)
      ? (raw.hdi_recipe_names ?? raw.hdiRecipeNames)
      : []).map((n: any) => ({
        recipeId: n.recipe_id ?? n.recipeId ?? '',
        name:     n.name ?? '',
      })),
    // Własne nazwy całych wyrobów (rodzaj + receptura), wpisywane w cenniku klienta.
    productNames: (Array.isArray(raw.product_names) ? raw.product_names : []).map((n: any) => ({ productTypeId: n.product_type_id ?? '', recipeId: n.recipe_id ?? '', name: n.name ?? '' })),
    active:      raw.active ?? true,
    createdAt:   raw.created_at ?? raw.createdAt ?? '',
    country:     raw.country ?? '',
    groupId:     raw.group_id ?? raw.groupId ?? null,
    vatUeStatus: (raw.vat_ue_status ?? raw.vatUeStatus ?? '') as VatUeStatus,
    vatUeCheckedAt: raw.vat_ue_checked_at ?? raw.vatUeCheckedAt ?? null,
    vatUeRequestId: raw.vat_ue_request_id ?? raw.vatUeRequestId ?? '',
  }
}

export const clientsApi = {
  list:       () => get<any[]>('/clients').then(r => (Array.isArray(r) ? r : []).map(mapClient)),
  create:     (dto: CreateClientDto) => post<any>('/clients', toSnake(dto)).then(mapClient),
  update:     (id: string, dto: Partial<CreateClientDto>) => put<any>(`/clients/${id}`, toSnake(dto)).then(mapClient),
  deactivate: (id: string) => patch<void>(`/clients/${id}/deactivate`, {}),
  delete:     (id: string) => del<{ ok: boolean }>(`/clients/${id}`),
  /** Rozrachunki: włącznik i waluta rozliczeniowa. Przy niezerowym saldzie
   *  backend odmawia zmiany waluty — kwot nie przelicza. */
  ustawRozliczenie: (id: string, enabled: boolean, currency: string, basis?: string) =>
    put<{ clientId: string; enabled: boolean; currency: string }>(
      // `basis` pomijane, gdy niepodane — trasa go wtedy NIE RUSZA.
      // Wysyłanie domyślnego 'both' kasowało ustawienie zrobione świadomie
      // dla konkretnego kontrahenta (recenzja 24.09.2026).
      `/clients/${id}/rozliczenie`,
      basis ? { enabled, currency, basis } : { enabled, currency }),
}

/** Grupy odbiorców — kilka spółek jednego kontrahenta ze WSPÓLNĄ pulą wyrobu.
 *  Dokumenty (WZ/HDI/CMR) zostają przy konkretnej spółce. */
export interface ClientGroup {
  id: string
  name: string
  members: { id: string; name: string; display_name?: string; nip?: string }[]
}
// ─── Kontrahenci: poprawa adresów w kartotece (27.11.2026) ─────
export interface AdresKartoteki { address: string; postal_code: string; city: string; country: string }
export interface PropozycjaAdresu { rodzaj: 'odbiorca' | 'dostawca'; id: string; nazwa: string; pelna: string; obecne: AdresKartoteki; proponowane: AdresKartoteki }
export type ZmianaAdresu = AdresKartoteki & { rodzaj: 'odbiorca' | 'dostawca'; id: string }
export const kontrahenciApi = {
  propozycjeAdresow: () => get<PropozycjaAdresu[]>('/kontrahenci/propozycje-adresow'),
  zastosujAdresy: (zmiany: ZmianaAdresu[]) => post<{ zmieniono: number }>('/kontrahenci/zastosuj-adresy', { zmiany }),
}

export const clientGroupsApi = {
  list:       () => get<ClientGroup[]>('/client-groups'),
  create:     (name: string) => post<ClientGroup>('/client-groups', { name }),
  rename:     (id: string, name: string) => patch<ClientGroup>(`/client-groups/${id}`, { name }),
  setMembers: (id: string, clientIds: string[]) =>
    put<ClientGroup>(`/client-groups/${id}/members`, { client_ids: clientIds }),
  remove:     (id: string) => del<{ ok: boolean }>(`/client-groups/${id}`),
}

// ─── Pracownicy ───────────────────────────────────────────────
export const usersApi = {
  /** Bez `includeInactive` zwraca tylko aktywnych — tak korzystają z tego
   *  panele hali i kioski rozbioru. Biuro (Pracownicy, Rozliczenia) prosi
   *  jawnie o archiwum. */
  list:   (includeInactive = false) =>
    get<User[]>(`/workers${includeInactive ? '?includeInactive=1' : ''}`),
  create: (dto: { name: string; fullName?: string; role: string; pin?: string; departments?: string[]; ratePerKg?: number; ratePerHour?: number; sundayBonusEnabled?: boolean; sundayBonusPerHour?: number; saturdayBonusEnabled?: boolean; saturdayBonusPerHour?: number; payMode?: string; ratePerDay?: number; contractType?: string; employerCostAmount?: number; crewSize?: number; isWrapper?: boolean; wrappingRatePerKg?: number; canSignPerformed?: boolean; canSignChecked?: boolean }) =>
    post<User>('/workers', toSnake(dto)),
  update: (id: string, dto: { name?: string; fullName?: string; role?: string; pin?: string; departments?: string[]; ratePerKg?: number; ratePerHour?: number; sundayBonusEnabled?: boolean; sundayBonusPerHour?: number; saturdayBonusEnabled?: boolean; saturdayBonusPerHour?: number; payMode?: string; ratePerDay?: number; contractType?: string; employerCostAmount?: number; active?: boolean; crewSize?: number; isWrapper?: boolean; wrappingRatePerKg?: number; canSignPerformed?: boolean; canSignChecked?: boolean }) =>
    put<User>(`/workers/${id}`, toSnake(dto)),
  setActive: (id: string, active: boolean) =>
    put<User>(`/workers/${id}`, { active }),
}

// ─── Płace ────────────────────────────────────────────────────
// Backend używa Query(alias='workerId'/'dateFrom'/'dateTo') — wymagany camelCase w query stringu.
export const payrollApi = {
  getWorkerDays: (workerId: string, dateFrom: string, dateTo: string) =>
    get<any[]>(`/payroll/worker-days?workerId=${encodeURIComponent(workerId)}&dateFrom=${encodeURIComponent(dateFrom)}&dateTo=${encodeURIComponent(dateTo)}`),
  createSettlement: (dto: {
    workerId: string; dateFrom: string; dateTo: string;
    workDates: string[]; kgPerDate?: Record<string, number>;
    hoursPerDate?: Record<string, number>;
    ratePerKg: number; ratePerHour?: number;
    deductions: { description: string; amount: number }[];
    deductionIds?: string[];
    notes?: string;
  }) => post<any>('/payroll/settlements', toSnake(dto)),
  listSettlements: (workerId?: string) =>
    get<any[]>(`/payroll/settlements${workerId ? `?workerId=${encodeURIComponent(workerId)}` : ''}`),
  getSettlement: (id: string) => get<any>(`/payroll/settlements/${id}`),
  /** Cofa rozliczenie: dni wracają do rozliczenia, potrącenia do kolejki. */
  bulkSettle: (dto: { role: string; dateFrom: string; dateTo: string; dryRun: boolean; skipWorkerIds?: string[] }) =>
    post<{
      workers: { workerId: string; workerName: string; days: number; units: number;
                 unit: string; gross: number; deductions: number; net: number }[]
      totalNet: number; settled: number; failed: { workerName: string; error: string }[]
    }>('/payroll/settlements/bulk', toSnake(dto)),
  undoSettlement: (id: string) =>
    del<{ ok: boolean; workerName: string; unlockedDays: number; restoredDeductions: number }>(
      `/payroll/settlements/${id}`),
  createKgAdjustment: (dto: {
    workerId: string; workDate: string; kgDelta: number; reason: string;
  }) => post<any>('/payroll/kg-adjustments', toSnake(dto)),
  listDeductions: (workerId: string, status = 'pending') =>
    get<any[]>(`/payroll/deductions?workerId=${encodeURIComponent(workerId)}&status=${encodeURIComponent(status)}`),
  createDeduction: (dto: {
    workerId: string; deductionDate: string; description: string; amount: number;
    /** 'deduction' zabiera z wypłaty, 'credit' dokłada. */
    kind?: 'deduction' | 'credit';
  }) => post<any>('/payroll/deductions', toSnake(dto)),
  cancelDeduction: (id: string) => del<{ ok: boolean }>(`/payroll/deductions/${id}`),
  matchWorker: (name: string, nip: string) =>
    get<{ workerId: string; name: string; role: string } | null>(
      `/payroll/match-worker?name=${encodeURIComponent(name)}&nip=${encodeURIComponent(nip)}`),
  pendingKgDays: (workerId: string, dateFrom: string, dateTo: string) =>
    get<{ days: number; kg: number }>(
      `/payroll/pending-kg-days?workerId=${encodeURIComponent(workerId)}&dateFrom=${encodeURIComponent(dateFrom)}&dateTo=${encodeURIComponent(dateTo)}`),
}

// ─── Godziny pracowników ogólnych ─────────────────────────────
export const workHoursApi = {
  list: (dateFrom: string, dateTo: string) =>
    get<any[]>(`/payroll/hours?dateFrom=${encodeURIComponent(dateFrom)}&dateTo=${encodeURIComponent(dateTo)}`),
  save: (dto: {
    workerId: string; workDate: string; status: string; seq?: number;
    timeFrom?: string | null; timeTo?: string | null; note?: string;
  }) => put<any>('/payroll/hours', toSnake(dto)),
  /** seq pominięty = cały dzień; podany = jedna zmiana. */
  clear: (workerId: string, workDate: string, seq?: number) =>
    del<{ ok: boolean }>(`/payroll/hours?workerId=${encodeURIComponent(workerId)}&workDate=${encodeURIComponent(workDate)}${seq ? `&seq=${seq}` : ''}`),
}

// ─── Pracownicy, godziny i wypłaty w PROTRIMA (24.12.2026) ────
export type PodstawaPlacy = 'kg' | 'hours' | 'daily'
export type GrupaPracy = 'WORKER_DEBONING' | 'WORKER_PRODUCTION' | 'WORKER_GENERAL'
export interface DzienPlacy { data: string; ile: number; status: string; zmiany: string[]; otwarty: boolean; rozliczony: boolean; zwazone: number | null; korekta: number | null }
export interface PotraceniePlacy { id: string; deductionDate: string; description: string; amount: number; kind: 'deduction' | 'credit'; sourceType: string }
export interface RozliczeniePlacy { id: string; od: string; do: string; podstawa: PodstawaPlacy; ile: number; brutto: number; potracenia: number; netto: number; kiedy: string | null; dni: number }
export interface OsobaPlacy {
  id: string; nazwa: string; rola: GrupaPracy; aktywny: boolean; miesiecznie: boolean; podstawa: PodstawaPlacy; stawka: number; dodatekSob: number; dodatekNd: number
  dni: DzienPlacy[]; zalegle: DzienPlacy[]; rozliczenia: RozliczeniePlacy[]; potracenia: PotraceniePlacy[]; zaleglePotracenia: PotraceniePlacy[]
  innyAkord: { dni: number; kg: number }
}
export interface WpisGodzin { workerId: string; workDate: string; seq: number; status: string; timeFrom: string; timeTo: string; hours: number | null; settled: boolean }
export interface DzienDoZapisu { workerId: string; workDate: string; status: string; zmiany: Array<{ od: string; do: string }> }
export interface Pracownik {
  id: string; name: string; fullName: string; role: GrupaPracy; active: boolean; departments: string[]
  payMode: 'hourly' | 'daily'; payPeriod: 'weekly' | 'monthly'; ratePerKg: number; ratePerHour: number; ratePerDay: number
  saturdayBonusEnabled: boolean; saturdayBonusPerHour: number; sundayBonusEnabled: boolean; sundayBonusPerHour: number
  contractType: string; employerCostAmount: number; crewSize: number; isWrapper: boolean; canSignPerformed: boolean; canSignChecked: boolean
}
const mapPracownik = (r: any): Pracownik => ({
  id: r.id, name: r.name ?? '', fullName: r.full_name ?? '', role: r.role, active: r.active !== false, departments: Array.isArray(r.departments) ? r.departments : [],
  payMode: r.pay_mode === 'daily' ? 'daily' : 'hourly', payPeriod: r.pay_period === 'monthly' ? 'monthly' : 'weekly', ratePerKg: Number(r.rate_per_kg ?? 0), ratePerHour: Number(r.rate_per_hour ?? 0), ratePerDay: Number(r.rate_per_day ?? 0),
  saturdayBonusEnabled: !!r.saturday_bonus_enabled, saturdayBonusPerHour: Number(r.saturday_bonus_per_hour ?? 0),
  sundayBonusEnabled: !!r.sunday_bonus_enabled, sundayBonusPerHour: Number(r.sunday_bonus_per_hour ?? 0),
  contractType: r.contract_type ?? 'zlecenie', employerCostAmount: Number(r.employer_cost_amount ?? 0), crewSize: Number(r.crew_size ?? 1),
  isWrapper: !!r.is_wrapper, canSignPerformed: !!r.can_sign_performed, canSignChecked: !!r.can_sign_checked,
})
export const zalogaApi = {
  pracownicy: async (): Promise<Pracownik[]> => (await get<any[]>('/workers?includeInactive=1')).filter(w => String(w.role ?? '').startsWith('WORKER')).map(mapPracownik),
  zapiszPracownika: async (dane: Partial<Omit<Pracownik, 'id'>> & { pin?: string }, id?: string): Promise<Pracownik> =>
    mapPracownik(id ? await put<any>(`/workers/${encodeURIComponent(id)}`, toSnake(dane)) : await post<any>('/workers', toSnake(dane))),
  tydzien: (od: string, do_: string) => get<{ od: string; do: string; osoby: OsobaPlacy[] }>(`/payroll/tydzien?od=${od}&do=${do_}`),
  rozlicz: (od: string, do_: string, osoby: Array<{ workerId: string; dni: string[]; potracenia: string[]; netto: number }>) =>
    post<{ rozliczone: Array<{ id: string; workerId: string; nazwa: string; netto: number }>; bledy: Array<{ workerId: string; blad: string }>; razem: number }>('/payroll/rozlicz', toSnake({ od, do: do_, osoby })),
  cofnij: (id: string) => del<{ ok: boolean }>(`/payroll/settlements/${encodeURIComponent(id)}`),
  historia: (workerId: string) => get<RozliczeniePlacy[]>(`/payroll/historia/${encodeURIComponent(workerId)}`),
  dodajPotracenie: (d: { workerId: string; deductionDate: string; description: string; amount: number; kind: 'deduction' | 'credit' }) => post<unknown>('/payroll/deductions', toSnake(d)),
  usunPotracenie: (id: string) => del<{ ok: boolean }>(`/payroll/deductions/${encodeURIComponent(id)}`),
  korektaKg: (d: { workerId: string; workDate: string; kgDelta: number; reason: string }) => post<unknown>('/payroll/kg-adjustments', toSnake(d)),
  paskiPdfUrl: (ids: string[]) => `${BASE}/payroll/paski/pdf?ids=${ids.map(encodeURIComponent).join(',')}`,
  paski: (ids: string[]) => get<any[]>(`/payroll/paski?ids=${ids.map(encodeURIComponent).join(',')}`),
  godziny: (od: string, do_: string) => get<WpisGodzin[]>(`/payroll/hours?dateFrom=${od}&dateTo=${do_}`),
  zapiszDni: (dni: DzienDoZapisu[]) => put<{ ok: boolean; zapisane: number }>('/payroll/hours/dni', { dni: dni.map(d => toSnake(d)) }),
  bezKonca: (przed: string) => get<Array<{ workerId: string; nazwa: string; data: string; od: string }>>(`/payroll/hours/bez-konca?przed=${przed}`),
}

// ─── Składniki ────────────────────────────────────────────────
// BUGFIX: Backend zwraca snake_case, frontend oczekuje camelCase
function mapIngredient(raw: any): Ingredient {
  return {
    id:          raw.id,
    code:        raw.code         ?? '',
    name:        raw.name         ?? '',
    category:    raw.category     ?? 'other',
    unit:        raw.unit         ?? 'kg',
    isUnlimited: raw.is_unlimited ?? raw.isUnlimited ?? false,
    supplierId:  raw.supplier_id  ?? raw.supplierId,
    active:      raw.active       ?? true,
    createdAt:   raw.created_at   ?? raw.createdAt   ?? '',
  } as Ingredient
}

function mapIngredientStock(raw: any) {
  return {
    ingredientId:   raw.ingredient_id   ?? raw.ingredientId   ?? raw.id ?? '',
    ingredientName: raw.ingredient_name ?? raw.ingredientName ?? raw.name ?? '',
    unit:           raw.unit            ?? 'kg',
    isUnlimited:    raw.is_unlimited    ?? raw.isUnlimited    ?? false,
    qtyAvailable:   Number(raw.qty_available_total ?? raw.qty_available ?? raw.qtyAvailable ?? 0),
    qtyReserved:    Number(raw.qty_reserved ?? raw.qtyReserved ?? 0),
    lastReceiptAt:  raw.last_receipt_at ?? raw.lastReceiptAt,
  }
}

function mapIngredientReceipt(raw: any): IngredientReceipt {
  const legacyExpiry = typeof raw.notes === 'string'
    ? raw.notes.match(/Ważność:\s*(\d{4}-\d{2}-\d{2})/)?.[1]
    : undefined

  return {
    id:           raw.id,
    ingredientId: raw.ingredient_id  ?? raw.ingredientId  ?? '',
    qty:          Number(raw.qty_initial ?? raw.qty_available ?? raw.qty ?? 0),
    unit:         raw.unit           ?? 'kg',
    pricePerUnit: Number(raw.price_per_unit ?? raw.pricePerUnit ?? 0),
    invoiceNo:    raw.invoice_no     ?? raw.invoiceNo,
    receivedDate: raw.received_date  ?? raw.receivedDate ?? raw.created_at ?? raw.createdAt ?? '',
    expiryDate:   raw.expiry_date    ?? raw.expiryDate ?? legacyExpiry,
    batchNo:      raw.batch_no       ?? raw.batchNo,
    supplierId:   raw.supplier_id    ?? raw.supplierId,
    notes:        raw.notes,
    createdAt:    raw.created_at     ?? raw.createdAt      ?? '',
  } as IngredientReceipt
}

export const ingredientsApi = {
  list:       () => get<any[]>('/ingredients').then(r => (Array.isArray(r) ? r : []).map(mapIngredient)),
  byId:       (id: string) => get<any>(`/ingredients/${id}`).then(mapIngredient),
  stock:      () => get<any[]>('/ingredients/stock').then(r => (Array.isArray(r) ? r : []).map(mapIngredientStock)),
  create:     (dto: CreateIngredientDto) => post<any>('/ingredients', toSnake(dto)).then(mapIngredient),
  deactivate: (id: string) => patch<void>(`/ingredients/${id}/deactivate`, {}),
}

export const ingredientReceiptsApi = {
  list:   () => get<any[]>('/ingredient-receipts').then(r => (Array.isArray(r) ? r : []).map(mapIngredientReceipt)),
  create: (dto: CreateIngredientReceiptDto) => post<any>('/ingredient-receipts', toSnake(dto)).then(mapIngredientReceipt),
}

// ─── Przyjęcie DDFiP (przyprawy, dodatki, opakowania) — instrukcja 1.3 oPRP ──

/** Pozycja dostawy = lot magazynu przypraw pod dokumentem. */
export interface IngredientReceptionLine {
  id:             string
  /** 'ingredient' — magazyn przypraw; 'packaging' — magazyn tulei i opakowań. */
  kind:           'ingredient' | 'packaging'
  ingredientId:   string
  packagingId:    string
  ingredientName: string
  unit:           string
  qty:            number
  batchNo:        string
  expiryDate:     string
  pricePerUnit:   number
}

/** Dokument dostawy — jeden wiersz karty 1.3.1 (kolumny a-k). */
export interface IngredientReception {
  id:              string
  receptionNo:     string      // a — „DF/1/08"
  supplierId:      string
  supplierName:    string      // b
  assortment:      string      // c — składany z pozycji przy zapisie
  receivedDate:    string      // d
  documentNo:      string      // e — faktura / atest
  visualCheck:     string      // f — 'bz' | 'N'
  complianceCheck: string      // g — 'bz' | 'N'
  notes:           string      // h — uwagi
  decision:        string      // i — 'K' | 'N'
  doneBy:          string      // j
  checkedBy:       string      // k
  lines:           IngredientReceptionLine[]
  /** Ważne podpisy elektroniczne (PIN) — mają pierwszeństwo przed wpisanym nazwiskiem. */
  signatures:      Partial<Record<'wykonal' | 'sprawdzil', { signerName: string; png: string; signedAt: string | null }>>
  cancelledAt:     string | null
  cancelReason:    string
}

function mapIngredientReceptionLine(raw: any): IngredientReceptionLine {
  return {
    id:             raw.id ?? '',
    kind:           raw.kind === 'packaging' ? 'packaging' : 'ingredient',
    ingredientId:   raw.ingredient_id   ?? raw.ingredientId   ?? '',
    packagingId:    raw.packaging_id    ?? raw.packagingId    ?? '',
    ingredientName: raw.ingredient_name ?? raw.ingredientName ?? '',
    unit:           raw.unit ?? 'kg',
    qty:            Number(raw.qty ?? 0),
    batchNo:        raw.batch_no    ?? raw.batchNo    ?? '',
    expiryDate:     String(raw.expiry_date ?? raw.expiryDate ?? '').slice(0, 10),
    pricePerUnit:   Number(raw.price_per_unit ?? raw.pricePerUnit ?? 0),
  }
}

export function mapIngredientReception(raw: any): IngredientReception {
  return {
    id:              raw.id ?? '',
    receptionNo:     raw.reception_no  ?? raw.receptionNo  ?? '',
    supplierId:      raw.supplier_id   ?? raw.supplierId   ?? '',
    supplierName:    raw.supplier_name ?? raw.supplierName ?? '',
    assortment:      raw.assortment ?? '',
    receivedDate:    String(raw.received_date ?? raw.receivedDate ?? '').slice(0, 10),
    documentNo:      raw.document_no ?? raw.documentNo ?? '',
    visualCheck:     raw.visual_check     ?? raw.visualCheck     ?? 'bz',
    complianceCheck: raw.compliance_check ?? raw.complianceCheck ?? 'bz',
    notes:           raw.notes ?? '',
    // Brak oceny czytamy jako K: dokument bez litery to dostawa przyjęta,
    // odmowa zawsze jest wpisana świadomie.
    decision:        raw.decision ?? 'K',
    doneBy:          raw.done_by    ?? raw.doneBy    ?? '',
    checkedBy:       raw.checked_by ?? raw.checkedBy ?? '',
    lines:           (raw.lines ?? []).map(mapIngredientReceptionLine),
    signatures:      raw.signatures ?? {},
    cancelledAt:     raw.cancelled_at ?? raw.cancelledAt ?? null,
    cancelReason:    raw.cancel_reason ?? raw.cancelReason ?? '',
  }
}

export const ingredientReceptionsApi = {
  /** `cofniete`: także dostawy cofnięte (karta 1.3.1 musi wyjaśnić lukę w numeracji). */
  list: (range?: { from?: string; to?: string; cofniete?: boolean }) => {
    const q = new URLSearchParams()
    if (range?.from) q.set('from', range.from)
    if (range?.to)   q.set('to', range.to)
    if (range?.cofniete) q.set('cofniete', 'true')
    const suffix = q.toString() ? `?${q}` : ''
    return get<any[]>(`/ingredient-receptions${suffix}`)
      .then(r => (Array.isArray(r) ? r : []).map(mapIngredientReception))
  },
  byId: (id: string) =>
    get<any>(`/ingredient-receptions/${id}`).then(mapIngredientReception),
  nextNumber: (date: string) =>
    get<{ nextNo: string }>(`/ingredient-receptions/next-number?date=${date}`),
  // Odpowiedź to { reception, lines } — mapujemy sam dokument, bo tylko on
  // jest potrzebny do podsumowania i druku etykiet.
  create: (dto: unknown) =>
    post<any>('/ingredient-receptions', dto).then(r => mapIngredientReception(
      { ...(r?.reception ?? r), lines: r?.lines ?? [] })),
  popraw: (id: string, dto: unknown) => patch<any>(`/ingredient-receptions/${id}`, dto).then(mapIngredientReception),
  cofnij: (id: string, powod: string) => post<{ ok: boolean; receptionNo: string }>(`/ingredient-receptions/${id}/cofnij`, { powod }),
}

// ─── Opakowania i przyprawy: stan z tempem zużycia (PROTRIMA) ───
export interface OstatniaDostawa { data: string | null; ilosc: number; cena: number | null; dostawca: string; numer: string }
interface PozycjaZapasu {
  id: string; kod: string; nazwa: string; jednostka: string; stan: number; zuzycie28: number
  /** Na ile dni starczy przy tempie z ostatnich 4 tygodni; null = nie zużywana. */
  naDni: number | null; poziom: '' | 'malo' | 'brak'; ostatnia: OstatniaDostawa | null
}
export interface OpakowanieStan extends PozycjaZapasu { grupa: 'tuleje' | 'opakowania' }
export interface PartiaPrzyprawy { id: string; partia: string; termin: string | null; ilosc: number; data: string | null; numer: string }
export interface PrzyprawaStan extends PozycjaZapasu { kategoria: string; aktywna: boolean; termin: string | null; partie: PartiaPrzyprawy[] }
export interface DostawcaDf { id: string; nazwa: string; skrot: string; zakres: string; dostaw: number; pozycje: string[] }
export interface StanOpakowan { opakowania: OpakowanieStan[]; przyprawy: PrzyprawaStan[]; dostawcy: DostawcaDf[] }
export type RodzajPozycjiDf = 'tuleja' | 'opakowanie' | 'przyprawa' | 'dodatek'
export const opakowaniaApi = {
  stan: () => get<StanOpakowan>('/opakowania-przyprawy'),
  dodaj: (dto: { rodzaj: RodzajPozycjiDf; nazwa: string; jednostka: string }) =>
    post<{ id: string; nazwa: string; jednostka: string }>('/opakowania-przyprawy/pozycje', dto),
}

// ─── Receptury ────────────────────────────────────────────────
// BUGFIX #3: Backend zwraca snake_case w składnikach receptury
function mapRecipeIngredient(raw: any) {
  return {
    id:             raw.id,
    ingredientId:   raw.ingredient_id   ?? raw.ingredientId   ?? '',
    ingredientName: raw.ingredient_name ?? raw.ingredientName ?? '',
    unit:           raw.unit            ?? 'kg',
    qtyPer100kg:    Number(raw.qty_per_100kg ?? raw.qtyPer100kg ?? 0),
    isUnlimited:    raw.is_unlimited    ?? raw.isUnlimited    ?? false,
  }
}

function mapRecipe(raw: any): Recipe {
  // Skład produkcyjny (kebab komponentowy, np. 70/30) — jsonb z backendu
  let comps: any = raw.components ?? []
  if (typeof comps === 'string') { try { comps = JSON.parse(comps) } catch { comps = [] } }
  return {
    id:                   raw.id,
    name:                 raw.name                  ?? '',
    code:                 raw.code || undefined,
    productTypeId:        raw.product_type_id       ?? raw.productTypeId,
    productTypeName:      raw.product_type_name     ?? raw.productTypeName,
    totalOutputPer100kg:  Number(raw.total_output_per_100kg ?? raw.totalOutputPer100kg ?? 100),
    shelfLifeDays:        Number(raw.shelf_life_days ?? raw.shelfLifeDays ?? 5),
    // null = receptura nie ma własnego czasu → masownia liczy standardowe 50 min
    mixingMinutes:        raw.mixing_minutes ?? raw.mixingMinutes ?? null,
    notes:                raw.notes,
    active:               raw.active               ?? true,
    createdAt:            raw.created_at            ?? raw.createdAt ?? '',
    updatedAt:            raw.updated_at            ?? raw.updatedAt,
    ingredients: (raw.ingredients ?? []).map(mapRecipeIngredient),
    components: (Array.isArray(comps) ? comps : []).map((c: any) => ({
      materialTypeId: c.materialTypeId ?? c.material_type_id ?? '',
      materialName:   c.materialName   ?? c.material_name   ?? '',
      pct:            Number(c.pct) || 0,
    })),
  } as Recipe
}

// BUGFIX: toSnake('qtyPer100kg') → 'qty_per100kg' (missing _ before kg).
// Backend expects 'qty_per_100kg'. Serialize ingredients manually.
function toSnakeRecipeDto(dto: CreateRecipeDto | UpdateRecipeDto) {
  return {
    ...toSnake(dto),
    shelf_life_days: dto.shelfLifeDays ?? 5,
    mixing_minutes:  dto.mixingMinutes ?? null,
    ingredients: (dto.ingredients ?? []).map((ri: any) => ({
      ingredient_id:  ri.ingredientId  ?? ri.ingredient_id  ?? '',
      qty_per_100kg:  ri.qtyPer100kg   ?? ri.qty_per_100kg  ?? 0,
    })),
    // Skład produkcyjny (komponenty 70/30) — aliasy camelCase akceptowane
    components: ((dto as any).components ?? []).map((c: any) => ({
      materialTypeId: c.materialTypeId ?? '',
      materialName:   c.materialName   ?? '',
      pct:            Number(c.pct) || 0,
    })),
  }
}

export const recipesApi = {
  list:       () => get<any[]>('/recipes').then(r => (Array.isArray(r) ? r : []).map(mapRecipe)),
  byId:       (id: string) => get<any>(`/recipes/${id}`).then(mapRecipe),
  create:     (dto: CreateRecipeDto) => post<any>('/recipes', toSnakeRecipeDto(dto)).then(mapRecipe),
  update:     (id: string, dto: UpdateRecipeDto) => put<any>(`/recipes/${id}`, toSnakeRecipeDto(dto)).then(mapRecipe),
  duplicate:  (id: string) => post<any>(`/recipes/${id}/duplicate`, {}).then(mapRecipe),
  deactivate: (id: string) => patch<void>(`/recipes/${id}/deactivate`, {}),
  calculate:  (id: string, kg: number) => get<any>(`/recipes/${id}/calculate?kg=${kg}`),
  /** Wycofane receptury (PROTRIMA: widok „Wycofane” z przywracaniem). */
  archived:   () => get<any[]>('/recipes?archived=true').then(r => (Array.isArray(r) ? r : []).map(mapRecipe)),
  activate:   (id: string) => patch<any>(`/recipes/${id}/activate`, {}).then(mapRecipe),
  /** Gdzie receptury są w użyciu — jeden przebieg dla całej listy. */
  usage:      () => get<RecipeUsage[]>('/recipes/usage'),
  usageOf:    (id: string) => get<RecipeUsageDetail>(`/recipes/${id}/usage`),
}

export interface RecipeUsage {
  recipeId: string
  openOrders: number
  openOrdersKg: number
  plannedMixing: number
  seasonedKg: number
  finishedKg: number
  catalogItems: number
  lastMixedAt: string | null
}
export interface RecipeUsageDetail {
  recipeId: string
  orders: Array<{ id: string; orderNo: string; clientName: string; deliveryDate: string | null; status: string; qty: number; kg: number }>
  mixing: Array<{ id: string; orderNo: string; meatKg: number; outputKg: number; status: string; createdAt: string | null; planDate?: string | null }>
  seasoned: Array<{ id: string; batchNo: string; kgAvailable: number; expiryDate: string | null; createdAt: string | null }>
  catalog: Array<{ id: string; code: string; productTypeName: string; packagingName: string; kgPerUnit: number }>
  /** Powody, dla których serwer odmówi wycofania (pusta = wolno). */
  blockers: string[]
}

// ─── Kalkulacja kosztu wyrobu ─────────────────────────────────
export type CostWindow = 'all' | 'today' | '7d' | '30d'
export interface CostParams { backsPrice: number; bonesPrice: number; plantPerKg: number }
export interface RecipePriceSummary {
  recipeId: string
  recipeName: string
  productTypeName?: string
  totalOutputPer100kg: number
  prices: Record<'today' | '7d' | '30d', { costPerKg: number; hasMissingPrice: boolean }>
}
export const costApi = {
  params:         () => get<CostParams>('/cost/params'),
  saveParams:     (p: CostParams) => put<CostParams>('/cost/params', p),
  averages:       (window?: CostWindow) => get<Record<string, number>>(`/cost/averages${window ? `?window=${window}` : ''}`),
  recipesSummary: () => get<RecipePriceSummary[]>('/cost/recipes-summary'),
  recipeCost: (recipeId: string, q: Record<string, unknown> = {}) => {
    const qs = Object.entries(q)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}=${encodeURIComponent(Array.isArray(v) ? v.join(',') : String(v))}`)
      .join('&')
    return get<any>(`/cost/recipe/${recipeId}${qs ? '?' + qs : ''}`)
  },
}

// ─── Rodzaje produktów ────────────────────────────────────────
// BUGFIX: Backend zwraca snake_case, frontend oczekuje camelCase + zawsze tablicę components
function mapProductType(raw: any): ProductType {
  const comps = Array.isArray(raw.components) ? raw.components : []
  return {
    id:          raw.id,
    name:        raw.name        ?? '',
    description: raw.description ?? '',
    documentName: raw.documentName ?? raw.document_name ?? '',
    components:  comps.map((c: any) => ({
      id:         c.id         ?? '',
      name:       c.name       ?? '',
      pct:        Number(c.pct ?? 0),
      sourceType: c.sourceType ?? c.source_type ?? 'meat_stock',
      // materialTypeId MUSI przejść: formularz edycji odsyła składniki tak, jak
      // je dostał, więc bez tego pierwsza edycja rodzaju kasowała powiązanie
      // z katalogiem surowca i produkcja przestawała dopasowywać partie.
      materialTypeId: c.materialTypeId ?? c.material_type_id ?? '',
    })),
    active:    raw.active    ?? true,
    createdAt: raw.createdAt ?? raw.created_at ?? '',
  } as ProductType
}

export const productTypesApi = {
  list:       () => get<any[]>('/product-types').then(r => (Array.isArray(r) ? r : []).map(mapProductType)),
  byId:       (id: string) => get<any>(`/product-types/${id}`).then(mapProductType),
  create:     (dto: CreateProductTypeDto) => post<any>('/product-types', toSnake(dto)).then(mapProductType),
  update:     (id: string, dto: Partial<CreateProductTypeDto>) => put<any>(`/product-types/${id}`, toSnake(dto)).then(mapProductType),
  deactivate: (id: string) => patch<void>(`/product-types/${id}/deactivate`, {}),
}

// ─── Faktury ──────────────────────────────────────────────────
// BUGFIX #1: Backend zwraca snake_case, frontend oczekuje camelCase
function mapInvoice(raw: any): PurchaseInvoice {
  return {
    id:            raw.id,
    invoiceNo:     raw.invoice_no     ?? raw.invoiceNo     ?? '',
    supplierId:    raw.supplier_id    ?? raw.supplierId    ?? '',
    supplierName:  raw.supplier_name  ?? raw.supplierName  ?? '',
    category:      raw.category       ?? 'INNE',
    invoiceDate:   raw.invoice_date   ?? raw.invoiceDate   ?? '',
    dueDate:       raw.due_date       ?? raw.dueDate,
    qty:           Number(raw.qty     ?? 0),
    unitPrice:     Number(raw.unit_price ?? raw.unitPrice ?? 0),
    vatRate:       Number(raw.vat_rate   ?? raw.vatRate   ?? 0.05),
    netTotal:      Number(raw.total_net  ?? raw.netTotal  ?? 0),
    vatTotal:      Number(raw.total_vat  ?? raw.vatTotal  ?? 0),
    grossTotal:    Number(raw.total_gross ?? raw.grossTotal ?? 0),
    // alias dla kompatybilności ze stroną (używa inv.totalGross)
    totalGross:    Number(raw.total_gross ?? raw.grossTotal ?? raw.totalGross ?? 0),
    rawBatchId:    raw.raw_batch_id  ?? raw.rawBatchId,
    rawBatchNo:    raw.raw_batch_no  ?? raw.rawBatchNo,
    notes:         raw.notes,
    lines:         raw.lines ?? [],
    createdAt:     raw.created_at    ?? raw.createdAt ?? '',
    currency:      raw.currency      ?? 'PLN',
    exchangeRate:  raw.exchange_rate ? Number(raw.exchange_rate) : null,
    amountEur:     raw.amount_eur    ? Number(raw.amount_eur)    : null,
  } as PurchaseInvoice
}

export const invoicesApi = {
  list:   (cat?: InvoiceCategory) =>
    get<any[]>(`/invoices${cat ? `?category=${cat}` : ''}`).then(r => (Array.isArray(r) ? r : []).map(mapInvoice)),
  byId:   (id: string) => get<any>(`/invoices/${id}`).then(mapInvoice),
  create: (dto: CreatePurchaseInvoiceDto) => post<any>('/invoices', toSnake(dto)).then(mapInvoice),
  update: (id: string, dto: Partial<CreatePurchaseInvoiceDto>) => patch<any>(`/invoices/${id}`, toSnake(dto)).then(mapInvoice),
  delete: (id: string) => del<void>(`/invoices/${id}`),
}

// ─── Opakowania / Tuleje ──────────────────────────────────────
function mapPackaging(raw: any): PackagingItem {
  return {
    id:           raw.id          ?? '',
    code:         raw.code        ?? '',
    name:         raw.name        ?? '',
    type:         raw.type        ?? 'opakowanie',
    unit:         raw.unit        ?? 'szt',
    kgInitial:    Number(raw.kg_initial   ?? raw.kgInitial   ?? 0),
    kgAvailable:  Number(raw.kg_available ?? raw.kgAvailable ?? 0),
    kgUsed:       Number(raw.kg_used      ?? raw.kgUsed      ?? 0),
    supplierId:   raw.supplier_id  ?? raw.supplierId,
    supplierName: raw.supplier_name ?? raw.supplierName,
    expiryDate:   raw.expiry_date  ?? raw.expiryDate,
    notes:        raw.notes,
    createdAt:    raw.created_at   ?? raw.createdAt ?? '',
  }
}
/** Pozycja katalogu wyrobów — rodzaj × receptura × tuleja × gramatura. */
export interface ProductCatalogEntry {
  id:              string
  code:            string
  productTypeId:   string
  productTypeName: string
  recipeId:        string
  recipeName:      string
  packagingId:     string
  packagingName:   string
  kgPerUnit:       number
  active:          boolean
}

function mapCatalogEntry(raw: any): ProductCatalogEntry {
  return {
    id:              raw.id ?? '',
    code:            raw.code ?? '',
    productTypeId:   raw.product_type_id   ?? raw.productTypeId   ?? '',
    productTypeName: raw.product_type_name ?? raw.productTypeName ?? '',
    recipeId:        raw.recipe_id         ?? raw.recipeId        ?? '',
    recipeName:      raw.recipe_name       ?? raw.recipeName      ?? '',
    packagingId:     raw.packaging_id      ?? raw.packagingId     ?? '',
    packagingName:   raw.packaging_name    ?? raw.packagingName   ?? '',
    kgPerUnit:       Number(raw.kg_per_unit ?? raw.kgPerUnit ?? 0),
    active:          raw.active ?? true,
  }
}

export const productCatalogApi = {
  list:    () => get<any[]>('/product-catalog')
    .then(r => (Array.isArray(r) ? r : []).map(mapCatalogEntry)),
  refresh: () => post<{ added: number }>('/product-catalog/refresh', {}),
  update:  (id: string, body: { code?: string; active?: boolean }) =>
    patch<any>(`/product-catalog/${id}`, body).then(mapCatalogEntry),
}

export const packagingApi = {
  list:    () => get<any[]>('/packaging').then(r => (Array.isArray(r) ? r : []).map(mapPackaging)),
  all:     () => get<any[]>('/packaging/all').then(r => (Array.isArray(r) ? r : []).map(mapPackaging)),
  receive: (dto: CreatePackagingDto) => post<any>('/packaging', toSnake(dto)).then(mapPackaging),
  use:     (id: string, qty: number) => patch<void>(`/packaging/${id}/use`, { qty }),
}

// ─── Zamówienia klientów ──────────────────────────────────────
export function mapOrderFulfillment(raw: any) {
  if (!raw) return null
  const keys = ['orderedKg', 'stockKg', 'deliveredKg', 'coveredKg', 'remainingKg'] as const
  const out = {} as Record<typeof keys[number], number>
  for (const key of keys) {
    const snake = key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)
    const value = raw[snake] ?? raw[key]
    if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0) return null
    out[key] = Number(value)
  }
  return out
}

function mapOrderLine(raw: any) {
  return {
    id:              raw.id              ?? '',
    qty:             Number(raw.qty      ?? 0),
    kgPerUnit:       Number(raw.kg_per_unit   ?? raw.kgPerUnit   ?? 0),
    totalKg:         Number(raw.total_kg      ?? raw.totalKg     ?? 0),
    productTypeId:   raw.product_type_id  ?? raw.productTypeId  ?? '',
    productTypeName: raw.product_type_name ?? raw.productTypeName ?? '',
    recipeId:        raw.recipe_id        ?? raw.recipeId        ?? '',
    recipeName:      raw.recipe_name      ?? raw.recipeName      ?? '',
    packagingId:     raw.packaging_id     ?? raw.packagingId,
    packagingName:   raw.packaging_name   ?? raw.packagingName,
    qtyDone:         Number(raw.qty_done  ?? raw.qtyDone  ?? 0),
    // Magazyn wyrobu gotowego to świętość: qtyStock = ile LEŻY, qtyDelivered
    // = ile pojechało do tego klienta. qtyDone to ich suma.
    qtyStock:        Number(raw.qty_stock     ?? raw.qtyStock     ?? 0),
    qtyDelivered:    Number(raw.qty_delivered ?? raw.qtyDelivered ?? 0),
    fulfillment:     mapOrderFulfillment(raw.fulfillment),
    production:      mapOrderProduction(raw.production),
    mixing:          mapOrderMixing(raw.mixing),
    notes:           raw.notes,
    usluga:          Boolean(raw.usluga),
  }
}

const planningNumber = (raw: any, key: string): number | null => {
  const value = raw?.[key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)] ?? raw?.[key]
  return (typeof value === 'number' || typeof value === 'string') && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
}

export function mapOrderProduction(raw: any) {
  if (!raw) return null
  const values = Object.fromEntries(['reportedQty', 'reportedKg', 'remainingQty', 'remainingKg', 'unpostedQty'].map(k => [k, planningNumber(raw, k)]))
  if (Object.values(values).some(v => v === null)) return null
  return { ...values, source: raw.source ?? '' } as import('./mockApi').OrderProduction
}

export function mapOrderMixing(raw: any): import('./mockApi').OrderMixing | null {
  if (!raw) return null
  return {
    remainingQty: planningNumber(raw, 'remainingQty'), remainingKg: planningNumber(raw, 'remainingKg'),
    meatKg: planningNumber(raw, 'meatKg'), additivesKg: planningNumber(raw, 'additivesKg'),
    outputPer100kg: planningNumber(raw, 'outputPer100kg'), growthPct: planningNumber(raw, 'growthPct'),
    reason: raw.reason ?? null, basis: raw.basis ?? '', source: raw.source ?? '',
  }
}

export const mapTowarZamowienia = (t: any): TowarZamowienia => ({ id: t.id, towarId: t.towar_id, nazwa: t.nazwa ?? '', jednostka: t.jednostka ?? 'szt',
  ilosc: Number(t.ilosc ?? 0), strona: t.strona ?? 'auto', loadingId: t.loading_id ?? null })
export function mapClientOrder(raw: any): ClientOrder {
  return {
    id:           raw.id           ?? '',
    orderNo:      raw.order_no     ?? raw.orderNo     ?? '',
    clientId:     raw.client_id    ?? raw.clientId    ?? '',
    clientName:   raw.client_name  ?? raw.clientName  ?? '',
    orderDate:    raw.order_date   ?? raw.orderDate   ?? '',
    deliveryDate: raw.delivery_date ?? raw.deliveryDate,
    lines:        (raw.lines ?? []).map(mapOrderLine),
    towary:       Array.isArray(raw.towary) ? raw.towary.map(mapTowarZamowienia) : undefined,
    totalKg:      Number(raw.total_kg    ?? raw.totalKg    ?? 0),
    totalUnits:   Number(raw.total_units ?? raw.totalUnits ?? 0),
    status:       raw.status       ?? 'draft',
    notes:        raw.notes,
    createdAt:    raw.created_at   ?? raw.createdAt   ?? '',
    fulfillment:  mapOrderFulfillment(raw.fulfillment),
    coverageBasis: raw.coverage_basis ?? raw.coverageBasis,
    priorytet:    Number(raw.priorytet ?? 0),
    doPrzodu:     Boolean(raw.do_przodu ?? raw.doPrzodu),
    sztuki:       raw.rodzaj === 'sztuki' || undefined,
    linkedCartons: Array.isArray(raw.linkedCartons) ? raw.linkedCartons : undefined,
  } as ClientOrder
}

// camelCase → snake_case dla backendu Python
export function toSnakeOrderDto(dto: CreateClientOrderDto) {
  return {
    client_id:     dto.clientId,
    order_date:    dto.orderDate,
    delivery_date: dto.deliveryDate,
    notes:         dto.notes,
    lines: dto.lines.map(l => ({
      id:                l.id || undefined,
      qty:               l.qty,
      kg_per_unit:       l.kgPerUnit,
      product_type_id:   l.productTypeId,
      product_type_name: (l as any).productTypeName || '',
      recipe_id:         l.recipeId,
      recipe_name:       (l as any).recipeName      || '',
      packaging_id:      l.packagingId,
      packaging_name:    (l as any).packagingName   || '',
      notes:             l.notes,
      // Wysyłane tylko gdy formularz je zna — inaczej backend zachowuje flagę.
      ...(l.usluga === undefined ? {} : { usluga: l.usluga }),
    })),
    ...(dto.towary === undefined ? {} : { towary: dto.towary.map(t => ({ id: t.id || '', towar_id: t.towarId, ilosc: t.ilosc })) }),
  }
}

export interface OrderProductionProgressLine {
  lineId: string
  qtyTotal: number
  qtyDone: number
  qtyPending: number
  qtyReported: number   // wpisane na tablecie (bez planów anulowanych) — tyle wejdzie na WZ/HDI
  qtyRemaining: number
}
export interface OrderProductionProgress {
  orderId: string
  orderNo: string
  lines: OrderProductionProgressLine[]
}

/** Dokument zamówienia na liście „wszystkie dokumenty” (ten sam kształt co w papierach kursu). */
export interface OrderDocumentRow { id: string; number: string; doc_series?: string; split_scope?: string | null; scope?: string | null; status?: string | null; loading_status?: string | null; date?: string | null }
/** Druk „WZ na PALETY” z kursu (saldo palet zwrotnych): wydano = in_qty, zwrot = out_qty. */
export interface DrukPalet {
  id: string; number: string; date: string; status: string; kind: string
  lines: Array<{ asset_type: string; in_qty: number; out_qty: number }>
  balance_after: Record<string, number>
}
export interface OrderDocuments {
  order_id: string; order_no: string | null; client_id: string | null; client_name: string | null; rozliczenia_otwarte: boolean
  /** Ustawienie klienta: tabelka salda pod WZ (domyślnie tak). */
  saldo_na_wz?: boolean
  /** Które saldo pod WZ. */
  saldo_zakres?: 'wszystko' | 'wz' | 'fv' | 'brak'
  wz: OrderDocumentRow[]; hdi: OrderDocumentRow[]; cmr: OrderDocumentRow[]
  palety?: DrukPalet[]
  /** Ostatni kurs zamówienia, także zdjęty z pulpitu. */
  kurs?: { id: string; plate: string | null } | null
  /** Faktury z Subiekta, których PDF jest w PROTRIMIE. */
  faktury?: OrderDocumentRow[]
}

export interface BrakiZamowienia {
  orderId: string; orderNo: string; klient: string; wyjazd: string
  /** Dlaczego zamówienia nie wolno teraz zmienić (np. wystawione dokumenty). */
  blokada: string | null
  najwczesniej: string | null
  linie: Array<{ lineId: string; nazwa: string; kgPerUnit: number; zamowiono: number; brak: number; wPlanie: number }>
}

export const clientOrdersApi = {
  braki:        (id: string) => get<BrakiZamowienia>(`/client-orders/${encodeURIComponent(id)}/braki`),
  zmniejszOBraki: (id: string, linie: Record<string, number>) =>
    post<{ ok: boolean; kartony: Array<{ kartonNo: number; zabrano: number; zostalo: number }> }>(`/client-orders/${encodeURIComponent(id)}/zmniejsz-o-braki`, { linie }),
  przelozWyjazd: (id: string, data: string) => patch<{ ok: boolean; wyjazd: string }>(`/client-orders/${encodeURIComponent(id)}/wyjazd`, { data }),
  /** Wszystkie nieanulowane dokumenty zamówienia: WM/WZ, HDI, CMR. */
  documents:    (id: string) => get<OrderDocuments>(`/client-orders/${encodeURIComponent(id)}/documents`),
  list:         (status?: string, planning = false) => {
    const query = [status ? `status=${encodeURIComponent(status)}` : '', planning ? 'planning=true' : ''].filter(Boolean).join('&')
    return get<any[]>(`/client-orders${query ? `?${query}` : ''}`).then(r => r.map(mapClientOrder))
  },
  byId:         (id: string) => get<any>(`/client-orders/${id}`).then(mapClientOrder),
  create:       (dto: CreateClientOrderDto) => post<any>('/client-orders', toSnakeOrderDto(dto)).then(mapClientOrder),
  productionProgress: (orderId: string) => get<any>(`/client-orders/${orderId}/production-progress`).then((raw: any): OrderProductionProgress => ({
    orderId: raw.order_id ?? raw.orderId ?? '',
    orderNo: raw.order_no ?? raw.orderNo ?? '',
    lines:   (raw.lines ?? []).map((l: any): OrderProductionProgressLine => ({
      lineId:       l.line_id      ?? l.lineId      ?? '',
      qtyTotal:     Number(l.qty_total      ?? l.qtyTotal      ?? 0),
      qtyDone:      Number(l.qty_done       ?? l.qtyDone       ?? 0),
      qtyPending:   Number(l.qty_pending    ?? l.qtyPending    ?? 0),
      qtyReported:  Number(l.qty_reported   ?? l.qtyReported   ?? 0),
      qtyRemaining: Number(l.qty_remaining  ?? l.qtyRemaining  ?? 0),
    })),
  })),
  update:       (id: string, dto: CreateClientOrderDto) => put<any>(`/client-orders/${id}`, toSnakeOrderDto(dto)).then(mapClientOrder),
  updateStatus: (id: string, status: string) => patch<any>(`/client-orders/${id}/status`, { status }).then(mapClientOrder),
  /** Priorytet dla planowania: 0 Normalny, 1 Wysoki, 2 Najwyższy. */
  ustawPriorytet: (id: string, priorytet: number) => patch<{ ok: boolean; priorytet: number }>(`/client-orders/${id}/priorytet`, { priorytet }),
  /** Zrealizowane → potwierdzone. Serwer odmawia, gdy trzyma je aktywny WZ/WM,
   *  i podaje numery tych dokumentów. */
  cofnijRealizacje: (id: string) => post<any>(`/client-orders/${id}/cofnij-realizacje`, {}),
  delete:       (id: string) => del<void>(`/client-orders/${id}`),
  // Kartony magazynowe „z ręki" pasujące do zamówienia + przypisanie
  stockCartonSuggestions: (orderId: string) =>
    get<any[]>(`/client-orders/${orderId}/stock-carton-suggestions`)
      .then(rows => (rows ?? []).map(mapStockCartonSuggestion)),
  /** Przegląd: kartony dostępne, już przypisane i niedostępne (z powodem). */
  stockCartonOptions: (orderId: string) =>
    get<any>(`/client-orders/${orderId}/stock-carton-options`).then(mapStockCartonOptions),
  assignStockCarton: (orderId: string, cartonId: string) =>
    post<any>(`/client-orders/${orderId}/assign-stock-carton`, { carton_id: cartonId }),
  /** Odłączenie omyłkowo przypisanego kartonu (przed autem/wydaniem/dokumentem). */
  detachStockCarton: (orderId: string, cartonId: string) =>
    post<any>(`/client-orders/${orderId}/detach-stock-carton`, { carton_id: cartonId }),
}

// ─── Podział wysyłki na fakturę i WZ (Task 7 backend, ekran w Tasku 8) ────
// Kształt 1:1 z `order_split_service` — CELOWO bez mapowania na camelCase.
// SplitDialog nic nie liczy sam, tylko pyta backend i pokazuje, co przyszło —
// mapowanie pól tylko rozjeżdżałoby nazwy między kontraktem a ekranem.
export interface SplitLine {
  id: string
  position?: number
  recipe_name: string
  product_type_name?: string
  kg_per_unit: number
  qty: number
  /** `null` WYŁĄCZNIE w odpowiedzi „zapisany podział" i tylko dla pozycji,
   *  której podział jeszcze nie obejmuje (dopisanej po zapisie). Podgląd i
   *  zapis zawsze dają liczbę. Nie udajemy tu zera, którego nikt nie zapisał. */
  qty_invoice: number | null
  qty_wz: number | null
  /** Pozycja usługowa — nie bierze udziału w podziale (zawsze 0 na fakturę i WZ). */
  usluga?: boolean
}

export interface SplitPreview {
  order_id?: string
  cel_kg?: number | null
  lines: SplitLine[]
  kg_fv: number
  kg_wz: number
  kg_calosc: number
  trafiono?: boolean | null
  /** `null` przy niepełnym zapisanym podziale — nie ma czego porównać z celem. */
  odchylka: number | null
}

/** Podział ZAPISANY na zamówieniu (GET) — nie propozycja algorytmu.
 *  `istnieje` = którakolwiek pozycja ma zapisane sztuki na fakturę;
 *  `kompletny` = mają je wszystkie, czyli komplet dokumentów da się wystawić. */
export interface SplitSaved extends SplitPreview {
  istnieje: boolean
  kompletny: boolean
}

export interface SplitDocRef { id: string; number: string }

/** Różnica między zamówieniem a potwierdzonym wydaniem.
 * Dokumenty są na wydaną ilość; brak nie jest doliczany do faktury/WZ. */
export interface SplitCoverage {
  pelne: boolean
  /** kg objęte WZ wewnętrznym (WM) — tyle faktycznie zeszło ze stanu. */
  kg_wydane: number
  kg_zamowienia: number
  /** Niewysłane kilogramy zamówienia. */
  kg_braku: number
}

export interface SplitDocuments {
  order_id?: string
  /** Papiery przed załadunkiem (bez skanu): bez WM, stan zejdzie po skanie, numery przejmie kurs. */
  przedZaladunkiem?: boolean
  wm?: SplitDocRef | null
  wz?: SplitDocRef
  cmr?: SplitDocRef[]
  hdi_calosc?: SplitDocRef
  hdi_fv?: SplitDocRef | null
  pokrycie?: SplitCoverage
  invoice_data?: ShipmentInvoiceData | null
}

export interface ShipmentInvoiceData {
  source: 'confirmed_loading'
  loading_id: string | null
  invoice_kg: number
  wz_kg: number
  lines: Array<{ order_line_id: string; name: string; kg_per_unit: number; shipped_qty: number; invoice_qty: number; invoice_kg: number; wz_qty: number; wz_kg: number }>
}

export interface SplitCancelResult {
  order_id?: string
  documents?: Array<{ id: string; number: string; scope?: string }>
  returned_qty?: number
}

/** „Wystaw dokumenty przed załadunkiem”: odpowiedź ma kształt kursu z jednym odbiorcą. */
export const przedZaladunkiemApi = {
  get: (orderId: string) => get<any>(`/client-orders/${encodeURIComponent(orderId)}/przed-zaladunkiem`),
  /** Podgląd podziału: `stale` to pozycje wskazane przez biuro (sztuki na fakturę), resztę dobiera serwer. */
  rozklad: (kursId: string, orderId: string, celKg: number, stale: Record<string, number>) =>
    post<{ szt: Record<string, number>; kg_fv: number; kg_wz: number; trafiono: boolean }>(`/client-orders/${encodeURIComponent(orderId)}/rozklad`, { loading_id: kursId, cel_kg: celKg, stale }),
  wystaw: (orderId: string, { cmr: zCmr, ...d }: { cel_kg: number; invoice_no: string; hdi_fv: boolean; cmr?: false; szt_fv?: Record<string, number>; ceny_wz?: { waluta: string; ceny: Record<string, number> } }, cmr: Record<string, unknown>) =>
    post<any>(`/client-orders/${encodeURIComponent(orderId)}/przed-zaladunkiem`, { ...d, cmr, ...(zCmr === false ? { z_cmr: false } : {}) }),
}
export const orderSplitApi = {
  // Czytane przy otwarciu okna podziału: dokumenty powstają z tego, co leży
  // w bazie, więc ekran musi to znać, zanim biuro cokolwiek wpisze.
  saved: (orderId: string) =>
    get<SplitSaved>(`/client-orders/${orderId}/split`),
  preview: (orderId: string, celKg: number) =>
    post<SplitPreview>(`/client-orders/${orderId}/split/preview`, { cel_kg: celKg }),
  // `per_line` idzie TYLKO gdy biuro coś ręcznie poprawiło — puste pole
  // znaczy „zostaw wyliczenie backendu" (patrz `ZapisPodzialu` w routach).
  save: (orderId: string, celKg: number, perLine?: Record<string, number>) =>
    put<SplitPreview>(`/client-orders/${orderId}/split`, {
      cel_kg: celKg,
      ...(perLine && Object.keys(perLine).length ? { per_line: perLine } : {}),
    }),
  /** `cmr` — dane transportu na OBA listy przewozowe. Bez nich komplet
   *  wychodził bez przewoźnika, auta i numeru faktury: backend przyjmował te
   *  pola od początku (`CmrForm`), tylko nie miał ich kto podać
   *  (biuro, 19.09.2026). */
  documents: (orderId: string, hdiFv: boolean, cmr?: Record<string, unknown>) =>
    post<SplitDocuments>(`/client-orders/${orderId}/split/documents`,
      cmr ? { hdi_fv: hdiFv, cmr } : { hdi_fv: hdiFv }),
  // Wyjście ze ślepego zaułka: zwraca towar na stan i zwalnia podział do
  // ponownej edycji (patrz komentarz w `split_documents_service.anuluj_dokumenty_podzialu`).
  cancelDocuments: (orderId: string) =>
    del<SplitCancelResult>(`/client-orders/${orderId}/split/documents`),
}

export interface StockCartonSuggestionLine {
  recipeName: string
  productTypeName: string
  packagingName: string
  kgPerUnit: number
  packedQty: number
}

export interface StockCartonSuggestion {
  cartonId: string
  cartonNo: number | null
  orderLineId: string
  qty: number
  /** Skład kartonu (pozycje). Karton jednorodny = jedna pozycja. */
  lines: StockCartonSuggestionLine[]
}

function mapStockCartonSuggestion(r: any): StockCartonSuggestion {
  return {
    cartonId: r.cartonId ?? r.carton_id ?? '',
    cartonNo: r.cartonNo ?? r.carton_no ?? null,
    orderLineId: r.orderLineId ?? r.order_line_id ?? '',
    qty: Number(r.qty ?? 0),
    lines: (r.lines ?? []).map((l: any): StockCartonSuggestionLine => ({
      recipeName: l.recipe_name ?? l.recipeName ?? '',
      productTypeName: l.product_type_name ?? l.productTypeName ?? '',
      packagingName: l.packaging_name ?? l.packagingName ?? '',
      kgPerUnit: Number(l.kg_per_unit ?? l.kgPerUnit ?? 0),
      packedQty: Number(l.packed_qty ?? l.packedQty ?? 0),
    })),
  }
}

export interface StockCartonOptionLine extends StockCartonSuggestionLine {
  targetQty: number
}

/** Karton w przeglądzie zamówienia (dostępny / przypisany / niedostępny). */
export interface StockCartonOption {
  cartonId: string
  cartonNo: number | null
  clientName: string
  /** Karton niczyj — „na magazyn", bez odbiorcy. */
  generic: boolean
  status: string
  inColdStorage: boolean
  loaded: boolean
  shipped: boolean
  packedQty: number
  targetQty: number
  /** Liczba sztuk w kartonie (bez skanera: zadeklarowana ilość). */
  units: number
  /** Tryb bez skanera (tymczasowy): karton bez zeskanowanych sztuk, spakowany
   *  na podstawie wyprodukowanego towaru na stanie. */
  scannerless: boolean
  batches: string[]
  lines: StockCartonOptionLine[]
  /** Tylko niedostępne: dlaczego nie można przypisać. */
  reason: string | null
  /** Tylko przypisane: czy wolno odłączyć i dlaczego nie. */
  canDetach: boolean
  detachBlockedReason: string | null
}

export interface StockCartonOptions {
  orderId: string
  orderNo: string
  orderStatus: string
  /** Powód blokady NOWYCH przypisań (zamknięte zamówienie, wystawiony WZ/WM). */
  assignBlockedReason: string | null
  available: StockCartonOption[]
  assigned: StockCartonOption[]
  unavailable: StockCartonOption[]
  assignedTotals: { cartons: number; units: number }
}

export function mapStockCartonOption(r: any): StockCartonOption {
  return {
    cartonId: r.cartonId ?? r.carton_id ?? '',
    cartonNo: r.cartonNo ?? r.carton_no ?? null,
    clientName: r.clientName ?? r.client_name ?? '',
    generic: Boolean(r.generic),
    status: r.status ?? '',
    inColdStorage: Boolean(r.inColdStorage ?? r.in_cold_storage),
    loaded: Boolean(r.loaded),
    shipped: Boolean(r.shipped),
    packedQty: Number(r.packedQty ?? r.packed_qty ?? 0),
    targetQty: Number(r.targetQty ?? r.target_qty ?? 0),
    units: Number(r.units ?? 0),
    scannerless: Boolean(r.scannerless),
    batches: Array.isArray(r.batches) ? r.batches.map(String) : [],
    lines: (r.lines ?? []).map((l: any): StockCartonOptionLine => ({
      recipeName: l.recipeName ?? l.recipe_name ?? '',
      productTypeName: l.productTypeName ?? l.product_type_name ?? '',
      packagingName: l.packagingName ?? l.packaging_name ?? '',
      kgPerUnit: Number(l.kgPerUnit ?? l.kg_per_unit ?? 0),
      packedQty: Number(l.packedQty ?? l.packed_qty ?? 0),
      targetQty: Number(l.targetQty ?? l.target_qty ?? 0),
    })),
    reason: r.reason ?? null,
    canDetach: Boolean(r.canDetach ?? r.can_detach),
    detachBlockedReason: r.detachBlockedReason ?? r.detach_blocked_reason ?? null,
  }
}

export function mapStockCartonOptions(r: any): StockCartonOptions {
  const totals = r?.assignedTotals ?? r?.assigned_totals ?? {}
  return {
    orderId: r?.orderId ?? r?.order_id ?? '',
    orderNo: r?.orderNo ?? r?.order_no ?? '',
    orderStatus: r?.orderStatus ?? r?.order_status ?? '',
    assignBlockedReason: r?.assignBlockedReason ?? r?.assign_blocked_reason ?? null,
    available: (r?.available ?? []).map(mapStockCartonOption),
    assigned: (r?.assigned ?? []).map(mapStockCartonOption),
    unavailable: (r?.unavailable ?? []).map(mapStockCartonOption),
    assignedTotals: { cartons: Number(totals.cartons ?? 0), units: Number(totals.units ?? 0) },
  }
}

export interface StockCartonLineDto {
  recipeId: string
  recipeName: string
  productTypeId: string
  productTypeName: string
  packagingId: string
  packagingName: string
  kgPerUnit: number
  qty: number
}

export interface StockCartonCreateDto {
  /** Pusty = karton „na magazyn — bez klienta" (backend zapisuje NULL). */
  clientId: string
  clientName: string
  lines: StockCartonLineDto[]
}

// ─── Palety wydania ─────────────────────────────────────────────
export interface OrderPalletItem {
  id?:           string
  orderLineId:   string
  qty:           number
  // wzbogacone z linii zamówienia (do wyświetlania)
  kgPerUnit?:    number
  productTypeName?: string
  recipeName?:   string
  packagingName?: string
}

export interface OrderPallet {
  id?:        string
  palletNo:   number
  /** Globalny numer kartonu (= paleta), np. "000042". */
  cartonNo?:  string
  notes:      string
  items:      OrderPalletItem[]
  status?:        'created' | 'packing' | 'packed' | 'cold_storage' | 'loaded'
  coldStorageAt?: string | null
  loadedAt?:      string | null
  totalQty?:      number
  totalKg?:       number
  /** Rejestr wydruków: ostatni wydruk kartki tej palety (ISO), kto, ile razy. */
  lastPrintAt?:   string | null
  lastPrintBy?:   string | null
  printCount?:    number
  /** Ostatnie ważne ważenie z hali (null — nie ważono albo unieważnione). */
  weighing?:      PalletWeighing | null
  ujecia?:        UjecieKartonu[]
  /** Karton zmniejszony po ostatnim wydruku kartki. */
  nowaKartka?:    boolean
  /** Wspólny karton: części wszystkich klientów (z tą paletą), najstarsza pierwsza. Zwykły karton — []. */
  wspolny?:       CzescKartonu[]
}

/** Część jednego klienta we wspólnym kartonie (30.12.2026): jedno pudło i kartka, zamówienia osobne. */
export interface CzescKartonu {
  palletId: string; orderId: string; orderNo: string; clientId: string; clientName: string
  palletNo: number; cartonNo: string; status: string; vehicleId: string | null; qty: number; kg: number
  lines: Array<{ qty: number; kgPerUnit: number; recipeId: string; recipeName: string; productTypeId: string; productTypeName: string; packagingName: string }>
}

export interface PalletWeighing { grossKg: number; netKg: number; diffKg: number | null; ok: boolean; palletType: string; operator: string; at: string | null }

function mapWeighing(w: any): PalletWeighing | null {
  if (!w) return null
  return { grossKg: Number(w.gross_kg ?? 0), netKg: Number(w.net_kg ?? 0), diffKg: w.diff_kg == null ? null : Number(w.diff_kg), ok: !!w.ok,
    palletType: w.pallet_type_name ?? '', operator: w.operator ?? '', at: w.weighed_at ?? null }
}

function mapPalletItem(raw: any): OrderPalletItem {
  return {
    id:              raw.id,
    orderLineId:     raw.order_line_id   ?? raw.orderLineId   ?? '',
    qty:             Number(raw.qty      ?? 0),
    kgPerUnit:       Number(raw.kg_per_unit ?? raw.kgPerUnit ?? 0),
    productTypeName: raw.product_type_name ?? raw.productTypeName ?? '',
    recipeName:      raw.recipe_name     ?? raw.recipeName     ?? '',
    packagingName:   raw.packaging_name  ?? raw.packagingName  ?? '',
  }
}

export type PalletStatus = 'created' | 'packing' | 'packed' | 'cold_storage' | 'loaded'

function mapPallet(raw: any): OrderPallet {
  return {
    id:              raw.id,
    palletNo:        Number(raw.pallet_no ?? raw.palletNo ?? 0),
    cartonNo:        formatCartonNo(raw.carton_no ?? raw.cartonNo),
    notes:           raw.notes ?? '',
    items:           (raw.items ?? []).map(mapPalletItem),
    status:          (raw.status ?? 'created') as PalletStatus,
    coldStorageAt:   raw.cold_storage_at ?? raw.coldStorageAt ?? null,
    loadedAt:        raw.loaded_at       ?? raw.loadedAt       ?? null,
    totalQty:        raw.total_qty != null ? Number(raw.total_qty) : undefined,
    totalKg:         raw.total_kg  != null ? Number(raw.total_kg)  : undefined,
    lastPrintAt:     raw.ostatni_wydruk_at ?? raw.lastPrintAt ?? null,
    lastPrintBy:     raw.ostatni_wydruk_kto ?? raw.lastPrintBy ?? null,
    printCount:      Number(raw.liczba_wydrukow ?? raw.printCount ?? 0),
    weighing:        raw.wazenie !== undefined ? mapWeighing(raw.wazenie) : (raw.weighing ?? null),
    ujecia:          raw.ujecia ?? [],
    nowaKartka:      !!(raw.nowa_kartka ?? raw.nowaKartka),
    wspolny:         raw.wspolny ?? [],
  }
}

export const orderPalletsApi = {
  list: (orderId: string) =>
    get<any[]>(`/client-orders/${orderId}/pallets`)
      .then(r => (Array.isArray(r) ? r : []).map(mapPallet)),
  save: (orderId: string, pallets: OrderPallet[]) =>
    put<any[]>(`/client-orders/${orderId}/pallets`, {
      pallets: pallets.map(p => ({
        id:        p.id ?? '',
        pallet_no: p.palletNo,
        notes:     p.notes,
        items:     p.items.map(it => ({ order_line_id: it.orderLineId, qty: it.qty })),
      })),
    }).then(r => (Array.isArray(r) ? r : []).map(mapPallet)),
  reset: (orderId: string, palletNo: number) =>
    post<any>(`/client-orders/${orderId}/pallets/${palletNo}/reset`, {}).then(mapPallet),
}

// ─── Pakowanie sztuk do palety ──────────────────────────────────
export interface PalletPackResult {
  ok:           boolean
  reason:       string
  packedQty:    number
  targetQty:    number
  palletStatus: string
}

export interface PalletBatchRow { batchNo: string; qty: number; weightKg: number }

export interface PalletToPack {
  id: string; orderId: string; palletNo: number; cartonNo: string; status: string
  orderNo: string; clientName: string; packedQty: number; targetQty: number
}

/** Paleta z usuniętego/anulowanego/zmienionego zamówienia w poczekalni. */
export interface OrphanPallet {
  id: string
  sourceOrderNo: string
  clientName: string
  palletNo: number
  cartonNo: number | null
  status: string
  reason: string
  /** Pole rzutu mroźni (np. „F2”); null = bez miejsca na rzucie. */
  slot: string | null
  detachedAt: string | null
  items: { recipeName: string; productTypeName: string; packagingName: string; kgPerUnit: number; qty: number }[]
}

export function mapOrphanPallet(r: any): OrphanPallet {
  return {
    id: r?.id ?? '',
    sourceOrderNo: r?.sourceOrderNo ?? r?.source_order_no ?? '',
    clientName: r?.clientName ?? r?.client_name ?? '',
    palletNo: Number(r?.palletNo ?? r?.pallet_no ?? 0),
    cartonNo: r?.cartonNo ?? r?.carton_no ?? null,
    status: r?.status ?? '',
    reason: r?.reason ?? '',
    slot: r?.slot ?? null,
    detachedAt: r?.detachedAt ?? r?.detached_at ?? null,
    items: (r?.items ?? []).map((it: any) => ({
      recipeName: it?.recipeName ?? it?.recipe_name ?? '',
      productTypeName: it?.productTypeName ?? it?.product_type_name ?? '',
      packagingName: it?.packagingName ?? it?.packaging_name ?? '',
      kgPerUnit: Number(it?.kgPerUnit ?? it?.kg_per_unit ?? 0),
      qty: Number(it?.qty ?? 0),
    })),
  }
}

export const palletsApi = {
  /** Palety czekające na zgodne zamówienie odbiorcy (przypinają się same). */
  orphans: () => get<any[]>('/pallets/orphans').then(rows => (rows ?? []).map(mapOrphanPallet)),
  toPack: () =>
    get<any[]>('/pallets/to-pack').then(rows => (rows ?? []).map((r: any): PalletToPack => ({
      id: r.id, orderId: r.order_id, palletNo: Number(r.pallet_no ?? 0),
      cartonNo: formatCartonNo(r.carton_no ?? r.cartonNo),
      status: r.status ?? 'created', orderNo: r.order_no ?? '',
      clientName: r.client_name ?? '', packedQty: Number(r.packed_qty ?? 0),
      targetQty: Number(r.target_qty ?? 0),
    }))),
  detail: (palletId: string) => get<any>(`/pallets/by-id/${palletId}`),
  lookup: (code: string) => get<any>(`/pallets/lookup?code=${encodeURIComponent(code)}`),
  packUnit: (palletId: string, code: string) =>
    post<PalletPackResult>(`/pallets/${palletId}/pack`, { code }),
  batchBreakdown: (palletId: string) =>
    get<PalletBatchRow[]>(`/pallets/${palletId}/batch-breakdown`),
}

// ─── Wydania luzem (dispatches) ─────────────────────────────────
export interface DispatchBatchRow { batchNo: string; qty: number; weightKg: number }

export interface DispatchScanResult {
  ok: boolean
  reason: string
  qty: number
  batchBreakdown: DispatchBatchRow[]
}

export interface DispatchOpen {
  id: string; clientName: string; vehicleId: string | null
  cmrRequested: boolean; qty: number; createdAt: string
}

export const dispatchesApi = {
  create: (dto: { clientId?: string; clientName: string; vehicleId?: string; cmrRequested?: boolean }) =>
    post<{ id: string; status: string }>('/dispatches', {
      client_id: dto.clientId ?? null,
      client_name: dto.clientName,
      vehicle_id: dto.vehicleId ?? null,
      cmr_requested: !!dto.cmrRequested,
    }),
  listOpen: () =>
    get<any[]>('/dispatches/open').then(rows => (rows ?? []).map((r: any): DispatchOpen => ({
      id: r.id, clientName: r.client_name ?? '', vehicleId: r.vehicle_id ?? null,
      cmrRequested: !!r.cmr_requested, qty: Number(r.qty ?? 0), createdAt: r.created_at ?? '',
    }))),
  detail: (id: string) => get<any>(`/dispatches/${id}`),
  scan: (id: string, code: string) => post<DispatchScanResult>(`/dispatches/${id}/scan`, { code }),
  // Skan całego kartonu magazynowego (SCARTON|id) na wyjazd — wszystkie sztuki kartonu.
  scanCarton: (id: string, code: string) =>
    post<{ ok: boolean; cartonNo: string; added: number; qty: number; batchBreakdown: DispatchBatchRow[] }>(
      `/dispatches/${id}/scan-carton`, { code }),
  remove: (id: string, code: string) => post<DispatchScanResult>(`/dispatches/${id}/remove`, { code }),
  close: (id: string) => post<{ id: string; status: string; units: number }>(`/dispatches/${id}/close`, {}),
  batchBreakdown: (id: string) => get<DispatchBatchRow[]>(`/dispatches/${id}/batch-breakdown`),
}

// ─── Skanowanie palet (QR) ──────────────────────────────────────
export interface PalletScanResult {
  id:           string
  palletNo:     number
  status:       PalletStatus
  coldStorageAt:string | null
  loadedAt:     string | null
  notes:        string
  items:        OrderPalletItem[]
  totalQty:     number
  totalKg:      number
  order: {
    id:           string
    orderNo:      string
    clientName:   string
    deliveryDate: string | null
    status:       string
  }
}

function mapScanResult(raw: any): PalletScanResult {
  return {
    id:            raw.id,
    palletNo:      Number(raw.pallet_no ?? 0),
    status:        (raw.status ?? 'created') as PalletStatus,
    coldStorageAt: raw.cold_storage_at ?? null,
    loadedAt:      raw.loaded_at ?? null,
    notes:         raw.notes ?? '',
    items:         (raw.items ?? []).map(mapPalletItem),
    totalQty:      Number(raw.total_qty ?? 0),
    totalKg:       Number(raw.total_kg ?? 0),
    order: {
      id:           raw.order?.id ?? '',
      orderNo:      raw.order?.order_no ?? '',
      clientName:   raw.order?.client_name ?? '',
      deliveryDate: raw.order?.delivery_date ?? null,
      status:       raw.order?.status ?? '',
    },
  }
}

/** Skan poza ustawioną kolejnością załadunku — OSTRZEŻENIE, nie odmowa.
 *  Paleta jest już na aucie; ekran hali mówi tylko, że kolejka mówiła co
 *  innego (biuro/hala, 21.09.2026: „POLAT → POTRM → NAZAR"). */
export interface PozaKolejnoscia {
  /** Miejsce zeskanowanego zamówienia w kolejce, liczone od 1. */
  pozycja: number
  /** Pierwsze zamówienie przed nim, które nie ma jeszcze kompletu palet. */
  czeka: { orderNo: string; clientName: string; pozycja: number; loaded: number; total: number }
}

function mapPozaKolejnoscia(raw: any): PozaKolejnoscia | null {
  if (!raw?.czeka) return null
  return {
    pozycja: Number(raw.pozycja ?? 0),
    czeka: {
      orderNo:    raw.czeka.order_no ?? '',
      clientName: raw.czeka.client_name ?? '',
      pozycja:    Number(raw.czeka.pozycja ?? 0),
      loaded:     Number(raw.czeka.loaded ?? 0),
      total:      Number(raw.czeka.total ?? 0),
    },
  }
}

export interface LoadingStatusTotals {
  totalPallets:   number
  loadedPallets:  number
  coldPallets:    number
  createdPallets: number
  totalKg:        number
  loadedKg:       number
}

export interface LoadingStatus {
  order: {
    id: string; orderNo: string; clientName: string; deliveryDate: string | null; status: string
  }
  pallets: OrderPallet[]
  totals:  LoadingStatusTotals
}

function mapLoadingStatus(raw: any): LoadingStatus {
  return {
    order: {
      id:           raw.order?.id ?? '',
      orderNo:      raw.order?.order_no ?? '',
      clientName:   raw.order?.client_name ?? '',
      deliveryDate: raw.order?.delivery_date ?? null,
      status:       raw.order?.status ?? '',
    },
    pallets: (raw.pallets ?? []).map(mapPallet),
    totals: {
      totalPallets:   Number(raw.totals?.total_pallets   ?? 0),
      loadedPallets:  Number(raw.totals?.loaded_pallets  ?? 0),
      coldPallets:    Number(raw.totals?.cold_pallets    ?? 0),
      createdPallets: Number(raw.totals?.created_pallets ?? 0),
      totalKg:        Number(raw.totals?.total_kg        ?? 0),
      loadedKg:       Number(raw.totals?.loaded_kg       ?? 0),
    },
  }
}

export interface ShipmentCoverage {
  complete: boolean
  extra_qty: number
  missing: Array<{ order_line_id: string; name: string; kg_per_unit: number; ordered_qty: number; missing_qty: number; missing_kg: number }>
}

export interface PartialLoadingConfirmation {
  code: 'PARTIAL_LOADING_CONFIRMATION_REQUIRED'
  confirmation_token: string
  orders: Array<{ order_id: string; order_no: string; client_name: string; coverage: ShipmentCoverage }>
}

export interface ActiveLoadingOrder {
  id: string
  orderNo: string
  clientName: string
  deliveryDate: string | null
  orderStatus: string
  totalPallets: number
  loadedPallets: number
  coldPallets: number
  createdPallets: number
}

export interface ColdStoragePart {
  qty:        number
  kgPerUnit:  number
}

export interface ColdStoragePallet {
  cartonNo?: string
  orderId:       string
  orderNo:       string
  clientName:    string
  deliveryDate:  string | null
  palletId:      string
  palletNo:      number
  coldStorageAt: string | null
  notes:         string
  totalKg:       number
  totalQty:      number
  /** Sztuki zeskanowane na paletę; pełna = scannedQty ≥ totalQty. */
  scannedQty:    number
  parts:         ColdStoragePart[]
}

function mapColdStoragePallet(r: any): ColdStoragePallet {
  const parts = Array.isArray(r.parts)
    ? r.parts.map((p: any) => ({
        qty:       Number(p.qty ?? 0),
        kgPerUnit: Number(p.kg_per_unit ?? p.kgPerUnit ?? 0),
      })).filter((p: ColdStoragePart) => p.qty > 0)
    : []
  return {
    cartonNo: r.carton_no ? String(r.carton_no).padStart(6, '0') : '',
    orderId:       r.order_id ?? '',
    orderNo:       r.order_no ?? '',
    clientName:    r.client_name ?? '',
    deliveryDate:  r.delivery_date ?? null,
    palletId:      r.pallet_id ?? '',
    palletNo:      Number(r.pallet_no ?? 0),
    coldStorageAt: r.cold_storage_at ?? null,
    notes:         r.notes ?? '',
    totalKg:       Number(r.total_kg ?? 0),
    totalQty:      Number(r.total_qty ?? 0),
    scannedQty:    Number(r.scanned_qty ?? 0),
    parts,
  }
}

/** Kursy zakończone przez magazyniera — biuro dostaje powiadomienie
 *  i drukuje papiery (magazynier nie ma drukarki ani uprawnień). */
export interface ZaladunekDoWydruku {
  id: string
  plate: string
  finishedAt: string
  klienci: string[]
  dokumentow: number
  rozjazd: boolean
  /** Kurs czeka na BIURO — skan papieru nie wystawia. */
  doWystawienia: boolean
}
export const zaladunkiApi = {
  doWydruku: () =>
    get<any[]>('/pallets/zaladunki/do-wydruku').then((arr): ZaladunekDoWydruku[] =>
      (Array.isArray(arr) ? arr : []).map(r => ({
        id: r.id,
        plate: r.plate ?? '',
        finishedAt: r.finished_at ?? '',
        klienci: Array.isArray(r.klienci) ? r.klienci.filter(Boolean) : [],
        dokumentow: Number(r.dokumentow ?? 0),
        rozjazd: !!r.rozjazd,
        doWystawienia: !!r.do_wystawienia,
      }))),
  get: (id: string) => get<any>(`/pallets/zaladunki/${encodeURIComponent(id)}`),
  /** Biuro wystawia komplet dla kursu. `celKg` to kilogramy NA FAKTURĘ;
   *  „całość na fakturę" to `celKg` równe całemu zamówieniu.
   *  `invoice_no` przy zamówieniu to numer faktury TEGO odbiorcy — nadpisuje
   *  `cmr.invoice_no`, bo faktura jest per klient, a auto per kurs. */
  wystaw: (id: string,
           orders: Array<{ order_id: string; cel_kg: number; invoice_no?: string; hdi_fv?: boolean; cmr?: false; szt_fv?: Record<string, number>; ceny_wz?: { waluta: string; ceny: Record<string, number> } }>,
           cmr: Record<string, unknown>, hdiFv = false) =>
    post<any>(`/pallets/zaladunki/${encodeURIComponent(id)}/wystaw`,
      { orders, cmr, hdi_fv: hdiFv }),
  /** Numer auta wpisany po wystawieniu: kurs, HDI, WZ/WM i CMR z przewoźnikiem. */
  numerAuta: (id: string, plate: string) =>
    post<{ ok: boolean; plate: string }>(`/pallets/zaladunki/${encodeURIComponent(id)}/numer-auta`, { plate }),
  wydrukowano: (id: string, operator = '') =>
    post<{ ok: boolean }>(`/pallets/zaladunki/${encodeURIComponent(id)}/wydrukowano`,
      { operator }),
}

/** Jednoznaczny wynik skanu. Backend zwraca go zamiast kazać frontowi
 *  domyślać się z treści komunikatu. */
export type ScanResultCode =
  | 'SUCCESS' | 'ALREADY_SCANNED' | 'INVALID'
  | 'WRONG_ORDER' | 'ON_OTHER_VEHICLE' | 'ALREADY_COMPLETED' | 'ERROR'
  /** Paleta z usuniętego/zmienionego zamówienia czeka na zgodne zamówienie odbiorcy. */
  | 'WAITING_FOR_ORDER'

/** Sztuki ujęte ze spakowanego kartonu dla innego zamówienia (22.12.2026).
 *  `dorob` — w kartonie brakuje; `mniejszy` — rozpis już zmniejszony, czeka na nową kartkę. */
export interface UjecieKartonu {
  id: string; palletId: string; cartonNo: string; tryb: 'dorob' | 'mniejszy'; qty: number; kgPerUnit: number
  recipeName: string; productTypeName: string; packagingName: string; dlaKlienta: string; dlaZamowienia: string
  kto: string; kiedy: string; decyzja: '' | 'dolozone' | 'zmniejszony' | 'zwazony'; rozliczyl: string; rozliczone: string | null; gdzie: string
}
export type DecyzjaUjecia = 'dolozone' | 'zmniejsz'
/** Odmowa skanu na auto: karton czeka na decyzję magazynu. `qty`/`kg` = rozpis kartonu. */
export interface NiepelnyKarton { ujecia: UjecieKartonu[]; cartonNo: string; clientName: string; orderNo: string; qty: number; kg: number
  /** Tylu dołożonych sztuk produkcja jeszcze nie zgłosiła — bez nich załadunek się nie zakończy. */
  nieNaStanie?: number
  /** Karton był też zmniejszony — musi przejść przez wagę. */
  doWagi?: boolean
  /** Na naklejonej kartce jest stara ilość, biuro nie wydrukowało jeszcze nowej. */
  nowaKartka?: boolean }

export interface VehiclePalletWeighing {
  id: string
  grossKg: number
  diffKg: number | null
  ok: boolean
  weighedAt: string
}

export interface VehicleStatePallet {
  location?: MiejsceMrozni | null
  cartonNo?: string
  scanCode?: string
  id: string
  palletNo: number
  status: string
  totalQty: number
  totalKg: number
  items: Array<{ qty: number; kgPerUnit: number; recipeName?: string; productTypeName?: string; packagingName?: string }>
  /** Załadowana NA TO auto (paleta na innym samochodzie nie jest postępem). */
  onThisVehicle: boolean
  wspolny?: CzescKartonu[]
  /** undefined = stary serwer bez danych; null = brak aktualnego ważenia. */
  weighing?: VehiclePalletWeighing | null
}

export interface VehicleStateOrder {
  id: string
  /** Stable within this vehicle's load, independent of position. */
  colorIndex?: number
  orderNo: string
  clientName: string
  /** Short trade name from the client catalogue; '' when none (show clientName). */
  clientShortName?: string
  deliveryDate: string | null
  orderStatus: string
  position: number
  pallets: VehicleStatePallet[]
  totals: {
    totalPallets: number; loadedPallets: number; coldPallets: number
    createdPallets: number; shippedPallets: number
    totalKg: number; loadedKg: number
  }
}

export interface VehicleState {
  vehicle: { id: string; name: string; plate: string | null; kind?: string | null }
  orders: VehicleStateOrder[]
  totals: {
    totalPallets: number; loadedPallets: number; shippedPallets: number
    totalKg: number; loadedKg: number
  }
}

export function mapVehicleState(raw: any): VehicleState {
  return {
    vehicle: {
      id:    raw?.vehicle?.id ?? '',
      name:  raw?.vehicle?.name ?? '',
      plate: raw?.vehicle?.plate ?? null,
      kind:  raw?.vehicle?.kind ?? null,
    },
    orders: (raw?.orders ?? []).map((o: any): VehicleStateOrder => ({
      id:           o.id ?? '',
      orderNo:      o.order_no ?? '',
      clientName:   o.client_name ?? '',
      clientShortName: o.client_short_name ?? '',
      deliveryDate: o.delivery_date ?? null,
      orderStatus:  o.order_status ?? '',
      position:     Number(o.position ?? 0),
      colorIndex:   o.color_index == null ? undefined : Number(o.color_index),
      pallets: (o.pallets ?? []).map((p: any): VehicleStatePallet => ({
        cartonNo: p.carton_no ? String(p.carton_no).padStart(6, '0') : '',
        scanCode: p.scan_code || `PAL|${o.id}|${p.pallet_no}`,
        id:        p.id ?? '',
        palletNo:  Number(p.pallet_no ?? 0),
        status:    p.status ?? 'created',
        totalQty:  Number(p.total_qty ?? 0),
        totalKg:   Number(p.total_kg ?? 0),
        items: (p.items ?? []).map((it: any) => ({
          qty: Number(it.qty ?? 0), kgPerUnit: Number(it.kg_per_unit ?? 0),
          recipeName: it.recipe_name ?? '', productTypeName: it.product_type_name ?? '',
          packagingName: it.packaging_name ?? '',
        })),
        onThisVehicle: Boolean(p.on_this_vehicle),
        wspolny: p.wspolny ?? [],
        location: p.location,
        weighing: p.weighing === undefined ? undefined : p.weighing === null ? null : {
          id: p.weighing.id,
          grossKg: Number(p.weighing.gross_kg),
          diffKg: p.weighing.diff_kg == null ? null : Number(p.weighing.diff_kg),
          ok: p.weighing.ok === true,
          weighedAt: p.weighing.weighed_at ?? '',
        },
      })),
      totals: {
        totalPallets:   Number(o.totals?.total_pallets   ?? 0),
        loadedPallets:  Number(o.totals?.loaded_pallets  ?? 0),
        coldPallets:    Number(o.totals?.cold_pallets    ?? 0),
        createdPallets: Number(o.totals?.created_pallets ?? 0),
        shippedPallets: Number(o.totals?.shipped_pallets ?? 0),
        totalKg:        Number(o.totals?.total_kg        ?? 0),
        loadedKg:       Number(o.totals?.loaded_kg       ?? 0),
      },
    })),
    totals: {
      totalPallets:   Number(raw?.totals?.total_pallets   ?? 0),
      loadedPallets:  Number(raw?.totals?.loaded_pallets  ?? 0),
      shippedPallets: Number(raw?.totals?.shipped_pallets ?? 0),
      totalKg:        Number(raw?.totals?.total_kg        ?? 0),
      loadedKg:       Number(raw?.totals?.loaded_kg       ?? 0),
    },
  }
}

/** Wspólny stan auta — JEDYNE źródło prawdy ekranu załadunku.
 *
 *  Każda z tych operacji oddaje ŚWIEŻĄ migawkę po zmianie, więc urządzenie
 *  nigdy nie dopisuje sobie wyniku lokalnie i nie może rozjechać się
 *  z serwerem („front: 10/10, backend: 8/10").
 */
export const vehicleLoadingApi = {
  state: (vehicleId: string) =>
    get<any>(`/pallets/vehicle-state/${encodeURIComponent(vehicleId)}`).then(mapVehicleState),
  addOrder: (vehicleId: string, orderId: string) =>
    post<any>(`/pallets/vehicle-state/${encodeURIComponent(vehicleId)}/orders`,
      { order_id: orderId }).then(mapVehicleState),
  removeOrder: (vehicleId: string, orderId: string) =>
    del<any>(`/pallets/vehicle-state/${encodeURIComponent(vehicleId)}/orders/${encodeURIComponent(orderId)}`)
      .then(mapVehicleState),
  reorder: (vehicleId: string, orderIds: string[]) =>
    post<any>(`/pallets/vehicle-state/${encodeURIComponent(vehicleId)}/reorder`,
      { order_ids: orderIds }).then(mapVehicleState),
  clear: (vehicleId: string) =>
    post<any>(`/pallets/vehicle-state/${encodeURIComponent(vehicleId)}/clear`, {})
      .then(mapVehicleState),
}

export const palletScanApi = {
  scan: (
    code: string,
    action: 'cold_storage' | 'loaded' | 'undo',
    operator = '',
    vehicleId = '',
    includeVehicleState = false,
    ujecie?: 'dolozone',
  ) =>
    post<any>('/pallets/scan', { code, action, operator, vehicle_id: vehicleId,
      ...(includeVehicleState ? { include_vehicle_state: true } : {}),
      ...(ujecie ? { ujecie } : {}),
    })
      .then(raw => ({
        ...mapScanResult(raw),
        result: (raw?.result ?? 'SUCCESS') as ScanResultCode,
        pozaKolejnoscia: mapPozaKolejnoscia(raw?.out_of_sequence),
        vehicleState: raw?.vehicle_state ? mapVehicleState(raw.vehicle_state) : null,
      })),
  /** Zamówienia, których palety STOJĄ na tym aucie — wspólna prawda dla
   *  wszystkich skanerów (do 12.09.2026 lista żyła w localStorage telefonu). */
  ordersOnVehicle: (vehicleId: string) =>
    get<any[]>(`/pallets/on-vehicle/${encodeURIComponent(vehicleId)}`)
      .then(arr => (Array.isArray(arr) ? arr : []).map(r => String(r.id ?? ''))
        .filter(Boolean)),
  /** Etapy skanowania palet zamówienia — „czy gdzieś sztuka nie zginęła".
   *  `pallet_scans` zbiera je od zawsze; do 22.09.2026 nikt ich nie czytał. */
  slad: (orderId: string) =>
    get<any[]>(`/pallets/slad/${encodeURIComponent(orderId)}`)
      .then(r => (Array.isArray(r) ? r : [])),
  inColdStorage: () =>
    get<any[]>('/pallets/in-cold-storage')
      .then(arr => (Array.isArray(arr) ? arr : []).map(mapColdStoragePallet)),
  lookup: (code: string) =>
    get<any>(`/pallets/lookup?code=${encodeURIComponent(code)}`).then(mapScanResult),
  loadingStatus: (orderId: string) =>
    get<any>(`/client-orders/${orderId}/loading-status`).then(mapLoadingStatus),
  activeLoading: (includeDone = false) =>
    get<any[]>(`/pallets/active-loading${includeDone ? '?include_done=true' : ''}`).then((arr): ActiveLoadingOrder[] =>
      (Array.isArray(arr) ? arr : []).map(r => ({
        id:             r.id,
        orderNo:        r.order_no ?? '',
        clientName:     r.client_name ?? '',
        deliveryDate:   r.delivery_date ?? null,
        orderStatus:    r.order_status ?? '',
        totalPallets:   Number(r.total_pallets ?? 0),
        loadedPallets:  Number(r.loaded_pallets ?? 0),
        coldPallets:    Number(r.cold_pallets ?? 0),
        createdPallets: Number(r.created_pallets ?? 0),
      })),
    ),
  finalizeLoading: (vehicleId: string, orderIds: string[], plate?: string, requestId?: string, expectedIds?: string[], partialConfirmation?: string) =>
    post<{
      ok: boolean; vehicle_id: string; plate?: string
      loading_id?: string | null
      orders: Array<{
        order_id: string; order_no: string; client_name: string; pallets: number
        units?: number; skipped?: string
        wz_id?: string; wz_number?: string
        wz_status?: 'potwierdzony' | 'rozjazd' | 'do_wystawienia'
        diff?: WzLoadingDiff[]
        coverage?: ShipmentCoverage
        hdi_number?: string | null; hdi_error?: string | null
        /** Część D: reszta niepełnego kursu jako szkic następnej dostawy. */
        reszta?: { orderId: string; orderNo: string } | null
        resztaPominieta?: string | null
      }>
    }>(
      '/pallets/finalize-loading',
      { vehicle_id: vehicleId, order_ids: orderIds, plate: plate || '', request_id: requestId, expected_ids: expectedIds, partial_confirmation: partialConfirmation },
    ),
  loadingDocument: (vehicleId: string, orderIds: string[]) =>
    post<any>('/pallets/loading-document', { vehicle_id: vehicleId, order_ids: orderIds }),
}

// ─── QR per sztuka — finished units ────────────────────────────
export interface FinishedUnitCard {
  id: string
  qrCode: string
  status: string
  clientName: string
  productTypeId: string
  productTypeName?: string
  recipeId: string
  recipeName?: string
  tuleja: string
  weightKg: number
  batchNo: string
  trolleyId: string | null
  cartonId: string | null
  /** Globalny numer kartonu (= paleta), np. "000042"; pusty gdy niespakowana. */
  cartonNo: string
  producedAt: string
  producedDate?: string
}

export interface LocationSummary {
  planned: number
  produced: number
  packed: number
  shipped: number
  cartons: string[]
}

export interface ScanProducedResult {
  ok: boolean
  unitId: string
  status: string
  clientName: string
  batchNo: string
  weightKg: number
  done: number
  total: number
  /** Sztuka weszła na magazyn wyrobu gotowego już przy tym skanie. */
  onStock?: boolean
  goodsId?: string | null
  /** Pozycja planu, na której wylądował skan. */
  planLineId?: string
  /** Plan pozycji — z serwera, nie z ekranu (od 03.10.2026). */
  planId?: string
  recipeName?: string
  productTypeName?: string
}

export const finishedUnitsApi = {
  /** `reprint` — sztuki, którym po zmianie planu zmieniła się partia, a miały
   *  wydruk (etykieta do wyrzucenia); `added`/`removed` — dopasowanie do ilości. */
  generateFromPlanLine: (planLineId: string) =>
    post<{ planLineId: string; created: number; existing: number; resynced?: number;
           reprint?: string[]; added?: number; removed?: number }>(
      '/finished-units/from-plan-line', { plan_line_id: planLineId }),
  /** Sztuki planu do druku etykiet, w kolejności pozycji i palet. */
  forPlan: (planId: string) =>
    get<UnitForLabel[]>(`/finished-units/for-plan?plan_id=${encodeURIComponent(planId)}`),
  /** Oznacz wydruk etykiet (tylko sztuki jeszcze niewyprodukowane). */
  markLabelsPrinted: (ids: string[]) =>
    post<{ marked: number }>('/finished-units/label-printed', { ids }),
  /** `planLineId` — pozycja wybrana na HMI produkcji. Sztuka z innej pozycji
   *  odbija się z 409 i nazwą tej właściwej. Skanowanie mobilne pozycji nie
   *  zna i zostawia pole puste (zachowanie jak dotąd).
   *
   *  `opts.expectedPlanId` — skan z głównego ekranu HMI bez wyboru pozycji:
   *  plan widoczny w chwili odczytu. Serwer odrzuca sztukę z innego planu,
   *  zdjętej pozycji albo z planu zamkniętego / wysłanego do biura — bez
   *  żadnego zapisu. Bez `opts` ciało żądania jest takie jak dotąd. */
  scanProduced: (code: string, trolleyId?: string, planLineId?: string,
                 opts?: { expectedPlanId?: string }) =>
    post<ScanProducedResult>('/finished-units/scan-produced', {
      code, trolley_id: trolleyId ?? null, plan_line_id: planLineId ?? null,
      ...(opts?.expectedPlanId ? { expected_plan_id: opts.expectedPlanId } : {}),
    }),
  /** Postęp skanowania per pozycja planu — źródło stanu POTWIERDZONE na HMI. */
  planScanProgress: (planId: string) =>
    get<{ planLineId: string; total: number; scanned: number }[]>(
      `/finished-units/plan-progress?plan_id=${encodeURIComponent(planId)}`),
  lookup: (code: string) =>
    get<FinishedUnitCard>(`/finished-units/lookup?code=${encodeURIComponent(code)}`),
  listByPlanLine: (planLineId: string) =>
    get<FinishedUnitCard[]>(`/finished-units?plan_line_id=${encodeURIComponent(planLineId)}`),
  locationSummary: (batchNo: string) =>
    get<LocationSummary>(`/finished-units/location-summary?batch_no=${encodeURIComponent(batchNo)}`),
}

// ─── Szablony etykiet ─────────────────────────────────────────
export interface LabelFieldPos { x: number; y: number; size: number; fontFamily?: string; bold?: boolean }
export interface LabelSlotOffset { dx: number; dy: number }
/** Kalibracja druku: kompensacja ucinanego paska — przesunięcie X/Y w mm + skala (%).
 *  fit = dopasuj/przytnij tło do treści A4; fitStretch = rozciągnij treść na CAŁĄ wysokość
 *  (usuwa biały pasek u dołu, dopuszcza lekkie pionowe rozciągnięcie). */
export interface LabelPrintCalib { dxMm?: number; dyMm?: number; scale?: number; fit?: boolean; fitStretch?: boolean }
export interface LabelTemplate {
  id: string; clientId: string; recipeId: string; kind: string
  backgroundData: string; backgroundPdf?: string; fieldPositions: Record<string, LabelFieldPos>
  pageSize: string; labelsPerSheet: number; zpl: string
  slotOffsets?: LabelSlotOffset[]
  printCalib?: LabelPrintCalib
  /** Ręczne pozycje pól per slot (etykieta 2+): { "1": { qr: {x,y,size}, batch_no: {...} } }.
   *  Pole z nadpisaniem ignoruje globalny slotOffset — pozycja jest bezwzględna na arkuszu. */
  slotFieldPositions?: Record<string, Record<string, LabelFieldPos>>
}
export interface LabelRasterImport {
  schemaVersion: 1
  language: 'epl' | 'zpl'
  dpi: number
  widthMm: number; heightMm: number
  widthDots: number; heightDots: number; gapDots: number
  sourceSha256: string
  backgroundData: string; backgroundZpl: string
  warnings: string[]
}

export const labelTemplatesApi = {
  importRaster: async (file: File, dpi: number): Promise<LabelRasterImport> => {
    if (!file.size || file.size > 4 * 1024 * 1024) throw new Error('Plik jest pusty lub przekracza 4 MiB')
    const body = new FormData()
    body.append('file', file)
    const token = tokenStore.get()
    const res = await fetch(`${BASE}/label-templates/import-raster?dpi=${dpi}`, {
      method: 'POST', body, headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    if (!res.ok) {
      const error = await res.json().catch(() => ({ detail: res.statusText }))
      throw new Error(typeof error.detail === 'string' ? error.detail : `Błąd importu (HTTP ${res.status})`)
    }
    return res.json()
  },
  get: (clientId: string, recipeId: string) =>
    get<{ exists: boolean; template: LabelTemplate | null }>(
      `/label-templates?client_id=${encodeURIComponent(clientId)}&recipe_id=${encodeURIComponent(recipeId)}`),
  exists: (clientId: string, recipeId: string) =>
    get<{ exists: boolean }>(`/label-templates/exists?client_id=${encodeURIComponent(clientId)}&recipe_id=${encodeURIComponent(recipeId)}`),
  resolve: (clientId: string, recipeId: string) =>
    get<{ kind: 'zebra' | 'pdf' | 'none' }>(`/label-templates/resolve?client_id=${encodeURIComponent(clientId)}&recipe_id=${encodeURIComponent(recipeId)}`),
  save: (tpl: { clientId?: string; recipeId?: string; kind?: string; backgroundData?: string; backgroundPdf?: string; fieldPositions?: Record<string, LabelFieldPos>; pageSize?: string; labelsPerSheet?: number; zpl?: string; slotOffsets?: LabelSlotOffset[]; printCalib?: LabelPrintCalib; slotFieldPositions?: Record<string, Record<string, LabelFieldPos>> }) =>
    put<LabelTemplate>('/label-templates', {
      client_id: tpl.clientId ?? '', recipe_id: tpl.recipeId ?? '', kind: tpl.kind ?? 'overlay',
      background_data: tpl.backgroundData ?? '', background_pdf: tpl.backgroundPdf ?? '',
      field_positions: tpl.fieldPositions ?? {},
      page_size: tpl.pageSize ?? 'a4', labels_per_sheet: tpl.labelsPerSheet ?? 2, zpl: tpl.zpl ?? '',
      slot_offsets: tpl.slotOffsets ?? [],
      print_calib: tpl.printCalib ?? {},
      slot_field_positions: tpl.slotFieldPositions ?? {},
    }),
  list: () =>
    get<Array<{ id: string; clientId: string; recipeId: string; kind: string; pageSize: string; labelsPerSheet: number; hasBackground: boolean; updatedAt: string }>>('/label-templates/all'),
  remove: (id: string) => del<{ deleted: boolean }>(`/label-templates/${encodeURIComponent(id)}`),
}

// ─── Etykiety Zebra (ZPL) ───────────────────────────────────────
export interface ZebraRenderResult {
  ok: boolean
  reason?: string
  zpl?: string
  count?: number
}

export type LabelJobState = 'prepared' | 'submitting' | 'submitted' | 'exported' | 'dialog_opened' | 'uncertain' | 'cancelled'
export interface LabelJobHistory {
  id: string; state: LabelJobState; printerName: string; transport: 'browserprint' | 'file' | 'browser'
  language: 'zpl' | 'a4'
  createdAt: string; createdBy: string; revisionId: number; sourceJobId: string | null
}
export interface LabelPrintJob extends LabelJobHistory {
  ok: true; language: 'zpl'; printerUid: string; unitIds: string[]; count: number; zpl: string
  events: Array<{ state: LabelJobState; actor: string; createdAt: string }>
}
export interface A4Placement { sheet: number; slot: number }
export type LabelRenderUnit = Pick<FinishedUnitCard, 'id' | 'qrCode' | 'batchNo' | 'weightKg'> &
  Partial<Pick<FinishedUnitCard, 'producedAt' | 'producedDate'>>
export interface A4PrintJob extends LabelJobHistory {
  ok: true; language: 'a4'; printerUid: string; unitIds: string[]; count: number
  events: LabelPrintJob['events']
  a4: {
    rendererVersion: 'legacy-a4-v1'; template: LabelTemplate; units: Array<LabelRenderUnit & { producedDate: string }>
    placements: A4Placement[]; shelfLifeDays: number; orgCode: string; halal: boolean; labelsPerSheet: number
  }
}
export interface PrepareLabelJob {
  idempotency_key: string; printer_name: string; printer_uid: string; transport: 'browserprint' | 'file' | 'browser'
  language?: 'zpl' | 'a4'; org_code?: string
  plan_line_id?: string; client_id?: string; recipe_id?: string; unit_ids?: string[]
  source_job_id?: string; acknowledge_uncertain?: boolean
}
export interface LabelJobActionResult { id: string; state: LabelJobState; attemptToken?: string }

export const labelPrintJobsApi = {
  prepare: (dto: PrepareLabelJob) => post<LabelPrintJob>('/labels/zebra/jobs', dto),
  get: async (id: string, unitIds?: string[]) => {
    const job = await get<LabelPrintJob>(`/labels/zebra/jobs/${encodeURIComponent(id)}` +
      (unitIds !== undefined ? `?unit_ids=${encodeURIComponent(unitIds.join(','))}` : ''))
    if (job.language !== 'zpl') throw new Error('To zadanie A4 — otwórz je z historii na ekranie druku A4.')
    return job
  },
  findByKey: async (key: string) => {
    const job = await get<LabelPrintJob | null>(`/labels/zebra/job-by-key?key=${encodeURIComponent(key)}`)
    if (job && job.language !== 'zpl') throw new Error('Nieprawidłowy rodzaj zadania — wymagany ZPL.')
    return job
  },
  history: (unitId: string) => get<LabelJobHistory[]>(`/labels/zebra/unit-history/${encodeURIComponent(unitId)}`),
  action: (id: string, dto: {
    action: 'begin' | 'cancel' | 'submitted' | 'exported' | 'dialog_opened' | 'uncertain' | 'recover'
    attempt_token?: string; printer_uid?: string; acknowledge_uncertain?: boolean
  }) => post<LabelJobActionResult>(`/labels/zebra/jobs/${encodeURIComponent(id)}/actions`, dto),
}

function requireA4(job: A4PrintJob): A4PrintJob {
  if (job.language !== 'a4' || job.a4?.rendererVersion !== 'legacy-a4-v1') throw new Error('Nieobsługiwany rodzaj lub wersja zadania A4')
  return job
}
export const labelA4JobsApi = {
  prepare: async (dto: PrepareLabelJob) => requireA4(await post<A4PrintJob>('/label-print-jobs', { ...dto, language: 'a4' })),
  get: async (id: string, ids?: string[]) => requireA4(await get<A4PrintJob>(`/label-print-jobs/${encodeURIComponent(id)}` +
    (ids !== undefined ? `?unit_ids=${encodeURIComponent(ids.join(','))}` : ''))),
  findByKey: async (key: string) => {
    const job = await get<A4PrintJob | null>(`/label-print-jobs/by-key?key=${encodeURIComponent(key)}`)
    return job ? requireA4(job) : null
  },
  action: (id: string, dto: Parameters<typeof labelPrintJobsApi.action>[1]) =>
    post<LabelJobActionResult>(`/label-print-jobs/${encodeURIComponent(id)}/actions`, dto),
}

export const labelsZebraApi = {
  render: (planLineId: string, clientId: string, recipeId: string, unitIds?: string) =>
    get<ZebraRenderResult>(
      `/labels/zebra/render?plan_line_id=${encodeURIComponent(planLineId)}` +
      `&client_id=${encodeURIComponent(clientId)}&recipe_id=${encodeURIComponent(recipeId)}` +
      (unitIds !== undefined ? `&unit_ids=${encodeURIComponent(unitIds)}` : '')),
}

// ─── Wizualny projektant etykiet Zebra (Z-Design-1) ──────────────
export interface ZebraElement {
  id: string
  type: 'text' | 'qr' | 'box' | 'image'
  x: number; y: number
  w?: number; h?: number
  fontMm?: number; align?: 'L' | 'C' | 'R'
  mag?: number; thickMm?: number
  value?: string
  // Tekst-grafika / obraz: render do ^GFA (Arial + polskie znaki, logo HALAL/WE).
  graphic?: boolean          // tekst renderowany jako grafika (font systemowy)
  font?: string              // np. 'Arial' (gdy graphic=true)
  bold?: boolean
  src?: string               // dataURL podglądu obrazu (type='image')
  gf?: string                // gotowa komenda ^GFA (liczona przy zapisie/wgraniu)
}

export interface ZebraDesign {
  clientId: string; recipeId: string; sizeKey: string
  widthMm: number; heightMm: number; dpi: number
  /** Tło ZPL wklejone z Zebra Designer (statyka 1:1); pola dynamiczne nakładane na wierzch. */
  backgroundZpl?: string
  elements: ZebraElement[]
}

export const zebraDesignsApi = {
  get: (clientId: string, recipeId: string) =>
    get<{ exists: boolean; design: ZebraDesign | null }>(
      `/zebra-designs?client_id=${encodeURIComponent(clientId)}&recipe_id=${encodeURIComponent(recipeId)}`),
  save: (d: ZebraDesign) =>
    put<{ ok: boolean }>('/zebra-designs', {
      client_id: d.clientId, recipe_id: d.recipeId, size_key: d.sizeKey,
      width_mm: d.widthMm, height_mm: d.heightMm, dpi: d.dpi,
      background_zpl: d.backgroundZpl ?? '', elements: d.elements,
    }),
  render: (clientId: string, recipeId: string, planLineId: string, unitIds?: string) =>
    get<{ ok: boolean; reason?: string; zpl?: string; count?: number }>(
      `/zebra-designs/render?client_id=${encodeURIComponent(clientId)}&recipe_id=${encodeURIComponent(recipeId)}&plan_line_id=${encodeURIComponent(planLineId)}` +
      (unitIds !== undefined ? `&unit_ids=${encodeURIComponent(unitIds)}` : '')),
  renderSample: (d: ZebraDesign) =>
    post<{ ok: boolean; zpl?: string; count?: number }>('/zebra-designs/render-sample', {
      width_mm: d.widthMm, height_mm: d.heightMm, dpi: d.dpi,
      background_zpl: d.backgroundZpl ?? '', elements: d.elements,
    }),
}

/** Rodzaj etykiety dla pary klient+receptura: 'zebra' (drukarka etykiet) / 'pdf' / 'none'. */
export type LabelKind = 'zebra' | 'pdf' | 'none'

// ─── Wyszukiwanie firmy po NIP/VAT (przez autoryzowany wrapper — z tokenem!) ──
// WAŻNE: te wywołania MUSZĄ iść przez req() (Bearer token), bo /api/gus i /api/vies
// są chronione RBAC. Surowy fetch bez tokenu = 401 „Brak dostępu" (był stały bug).
export interface NipCompany {
  nip: string; regon?: string; nazwa: string
  /** Ulica Z NUMEREM (i lokalem) — od 27.11.2026 rozbita i sformatowana na serwerze. */
  ulica?: string; numer_budynku?: string | null; numer_lokalu?: string | null
  kod_pocztowy?: string; miasto?: string; kraj?: string
  /** Surowy adres ze źródła — do pokazania obok rozbitego. */
  adres?: string
  zrodlo?: 'GUS' | 'MF' | 'dataport'
}
export interface ViesCompany {
  vatNumber: string; countryCode: string; traderName: string; traderAddress: string; valid: boolean
  ulica?: string; kodPocztowy?: string; miasto?: string; kraj?: string
  /** Numer potwierdzenia VIES (gdy zapytanie poszło z naszym NIP-em). */
  requestIdentifier?: string; requestDate?: string; userError?: string
}

// ─── Kontrola VAT UE odbiorców (VIES, 27.11.2026) ───────────────
export type VatUeStatus = 'aktywny' | 'nieaktywny' | 'blad' | 'nie_dotyczy' | ''
export interface VatUeWynik {
  clientId: string; vatNumber: string; kraj: string; status: VatUeStatus
  requestId: string; checkedAt: string; komunikat: string
  ostatniPewny: { status: VatUeStatus; checkedAt: string; requestId: string } | null
}
export interface VatUeHistoria {
  id: string; vatNumber: string; status: VatUeStatus; requestId: string; error: string
  context: string; loadingId: string | null; orderId: string | null; wzId: string | null
  operator: string; checkedAt: string; orderNo: string | null; wzNumber: string | null; plate: string | null
  /** Nazwa i adres odbiorcy zwrócone przez VIES (do potwierdzenia). */
  viesName?: string; viesAddress?: string
}
const mapVatUe = (r: any): VatUeWynik => ({
  clientId: r.client_id ?? '', vatNumber: r.vat_number ?? '', kraj: r.kraj ?? '',
  status: (r.status ?? '') as VatUeStatus, requestId: r.request_id ?? '', checkedAt: r.checked_at ?? '',
  komunikat: r.komunikat ?? '',
  ostatniPewny: r.ostatni_pewny ? { status: r.ostatni_pewny.status ?? '', checkedAt: r.ostatni_pewny.checked_at ?? '', requestId: r.ostatni_pewny.request_id ?? '' } : null,
})
export const vatUeApi = {
  sprawdzKlienta: (clientId: string, opts: { orderId?: string; wzId?: string; context?: string } = {}) =>
    post<any>(`/vat-ue/sprawdz-klienta/${encodeURIComponent(clientId)}`,
      { order_id: opts.orderId ?? null, wz_id: opts.wzId ?? null, context: opts.context ?? 'reczne' }).then(mapVatUe),
  sprawdzKurs: (loadingId: string) =>
    post<any[]>(`/vat-ue/sprawdz-kurs/${encodeURIComponent(loadingId)}`, {}).then(r => (Array.isArray(r) ? r : []).map(mapVatUe)),
  historia: (clientId: string) =>
    get<any[]>(`/vat-ue/historia/${encodeURIComponent(clientId)}`).then(r => (Array.isArray(r) ? r : []).map((h): VatUeHistoria => ({
      id: h.id, vatNumber: h.vat_number ?? '', status: h.status ?? '', requestId: h.request_id ?? '', error: h.error ?? '',
      context: h.context ?? '', loadingId: h.loading_id ?? null, orderId: h.order_id ?? null, wzId: h.wz_id ?? null,
      operator: h.operator ?? '', checkedAt: h.checked_at ?? '', orderNo: h.order_no ?? null, wzNumber: h.wz_number ?? null, plate: h.plate ?? null,
      viesName: h.vies_name ?? '', viesAddress: h.vies_address ?? '',
    }))),
}
/** Cennik klienta: netto za kg na rodzaj + recepturę, osobno w PLN i EUR. */
export type WalutaCennika = 'PLN' | 'EUR'
export interface CennikPozycja { productTypeId: string; recipeId: string; productTypeName: string; recipeName: string; name: string; ownName?: string; lastOrderedAt: string | null; price: number | null; updatedAt: string | null; updatedBy: string }
export interface Cennik { clientId: string; currency: WalutaCennika; items: CennikPozycja[] }
export interface CennikZmiana { currency: string; oldPrice: number | null; newPrice: number | null; changedBy: string; changedAt: string; productTypeName: string; recipeName: string }
const mapCennik = (r: any): Cennik => ({ clientId: r.client_id, currency: r.currency, items: (r.items ?? []).map((i: any): CennikPozycja => ({
  productTypeId: i.product_type_id, recipeId: i.recipe_id, productTypeName: i.product_type_name ?? '', recipeName: i.recipe_name ?? '', name: i.name ?? '', ownName: i.own_name ?? '',
  lastOrderedAt: i.last_ordered_at ?? null, price: i.price ?? null, updatedAt: i.updated_at ?? null, updatedBy: i.updated_by ?? '' })) })
export const cennikApi = {
  get: (clientId: string) => get<any>(`/cennik/${encodeURIComponent(clientId)}`).then(mapCennik),
  zapisz: (clientId: string, currency: WalutaCennika, items: Array<Pick<CennikPozycja, 'productTypeId' | 'recipeId' | 'price'> & { name?: string }>) =>
    put<any>(`/cennik/${encodeURIComponent(clientId)}`, { currency, items: items.map(i => ({ product_type_id: i.productTypeId, recipe_id: i.recipeId, price: i.price, ...(i.name === undefined ? {} : { name: i.name }) })) }).then(mapCennik),
  historia: (clientId: string) => get<any[]>(`/cennik/${encodeURIComponent(clientId)}/historia`).then(r => (Array.isArray(r) ? r : []).map((h): CennikZmiana => ({
    currency: h.currency, oldPrice: h.old_price ?? null, newPrice: h.new_price ?? null, changedBy: h.changed_by ?? '', changedAt: h.changed_at,
    productTypeName: h.product_type_name ?? '', recipeName: h.recipe_name ?? '' }))),
}
/** Kartoteka towarów: jak rodzaj kebabu nazywa się na fakturze i WZ oraz pod jakim symbolem jest w Subiekcie. */
export interface NazwaReceptury { id: string; nazwa: string; nazwa_faktury: string; symbol: string; /** Wpisana przez biuro; bez niej receptura ma nazwę rodzaju, a rodzaj nazwę według mięsa. */ wlasna: boolean; /** Inne kebaby z tym samym symbolem. */ razem_z: string[] }
export interface NazwaKebabu extends NazwaReceptury { sklad: Array<{ nazwa: string; pct: number }>; receptury: NazwaReceptury[] }
export const nazwyFakturyApi = {
  lista: () => get<NazwaKebabu[]>('/nazwy-faktury'),
  /** `receptura` puste = cały rodzaj. */
  zapisz: (id: string, nazwa: string, symbol: string, receptura = '') => put<NazwaKebabu[]>(`/nazwy-faktury/${encodeURIComponent(id)}`, { nazwa_faktury: nazwa, symbol, recipe_id: receptura }),
}
/** Faktury wystawiane w Subiekcie GT z papierów kursu. Do KSeF wysyła je biuro samo. */
export type StatusFaktury = 'czeka' | 'w_toku' | 'wystawiona' | 'blad' | 'do_sprawdzenia' | 'anulowana' | 'korygowana'
export interface FakturaSubiekt { id: string; orderId: string; clientName: string; currency: WalutaCennika; wdt: boolean; celKg: number; kg: number; /** Sztuki na fakturze per pozycja zamówienia. */ szt?: Record<string, number> | null; netValue: number; status: StatusFaktury; invoiceNo: string; gross: number | null; hasPdf: boolean; /** Subiekt robi PDF jeszcze raz. */ pdfCzeka?: boolean; error: string; /** Symbole innych towarów, których Subiekt nie zna. */ brakTowarow: string[]
  /** Jedna wysyłka na kilku fakturach: każda z nich. Pola wyżej są wtedy razem, a `id` i `status` dotyczą tej, przy której jest coś do zrobienia. */ czesci?: CzescFaktury[] }
export interface CzescFaktury { id: string; kg: number; status: StatusFaktury; invoiceNo: string; hasPdf: boolean; pdfCzeka: boolean }
export interface PozycjaFaktury { productTypeId: string; recipeId: string; name: string; invoiceName: string; kg: number; price: number | null; /** Inny towar: ilość w jednostce `jm` zamiast kilogramów. */ ilosc?: number; jm?: string; /** Cena zakupu innego towaru w obu walutach. */ zakup?: Partial<Record<WalutaCennika, number | null>> }
export interface PropozycjaFaktury { clientName: string; currency: WalutaCennika; wdt: boolean; powod: string; terminDni: number; kg: number; lines: PozycjaFaktury[]
  /** Kilka faktur na jedną wysyłkę; `numer` = ta jest już wystawiona. */ faktury?: Array<{ kg: number; numer: string; lines: PozycjaFaktury[] }> }
export interface PlatnoscFaktury { gotowka: boolean; terminDni: number }
export interface StanSubiekta { wlaczone: boolean; skonfigurowany: boolean; polaczony: boolean; podmiot: string; ostatnio: string | null }
const mapFakturaSubiekt = (r: any): FakturaSubiekt => ({ id: r.id, orderId: r.order_id, clientName: r.client_name ?? '', currency: r.currency, wdt: !!r.wdt,
  celKg: Number(r.cel_kg ?? 0), kg: Number(r.kg ?? 0), szt: r.szt ?? null, netValue: Number(r.net_value ?? 0), status: r.status, invoiceNo: r.invoice_no ?? '',
  gross: r.invoice_gross == null ? null : Number(r.invoice_gross), hasPdf: !!r.has_pdf, pdfCzeka: !!r.pdf_czeka, error: r.error ?? '', brakTowarow: Array.isArray(r.brak_towarow) ? r.brak_towarow : [],
  ...(r.czesci?.length ? { czesci: r.czesci.map((c: any): CzescFaktury => ({ id: c.id, kg: Number(c.kg), status: c.status, invoiceNo: c.invoice_no ?? '', hasPdf: !!c.has_pdf, pdfCzeka: !!c.pdf_czeka })) } : {}) })
export interface PozycjaDostawy { product_type_id: string; recipe_id: string; kg_per_unit: number; nazwa: string; /** Inny towar: jego jednostka; kebab: ''. */ jm: string; wydane: number; zostalo: number }
export interface DostawaDoFaktury { wyjazd_id: string; order_id: string | null; loading_id: string | null; data: string; plate: string; wm: string | null; wm_data: string | null; client_id: string; klient: string; od_razu: boolean; /** Czego brakuje, żeby ją wyfakturować; '' = gotowa. */ blokada: string; pozycje: PozycjaDostawy[] }
export interface KlientDoFaktury { id: string; nazwa: string; firmy: Array<{ id: string; nazwa: string; nip: string }>; dostawy: DostawaDoFaktury[] }
export interface FirmaFaktury { client_id: string; currency: WalutaCennika; gotowka: boolean; termin_dni: number | null
  ilosci: Array<{ product_type_id: string; recipe_id: string; kg_per_unit: number; ilosc: number }>; lines: Array<{ product_type_id: string; recipe_id: string; price: number; zapisz: boolean }> }
export interface PropozycjaFirmy extends PropozycjaFaktury { clientId: string; blad: string; /** Z których WM są sztuki tej faktury. */ wm: string[]; /** Data zakończenia dostawy: ostatnia WM. */ dataDostawy: string | null }
/** `reczna` = numer wpisany w Rozrachunkach, bez zlecenia do Subiekta. */
export interface WystawionaFaktura extends FakturaSubiekt { data: string; wm: string[]; zrodlo: 'zbiorcza' | 'kurs' | 'reczna'; termin: string | null }
const mapPozycjeFaktury = (linie: any[]) => (linie ?? []).map((l: any): PozycjaFaktury => ({ productTypeId: l.product_type_id, recipeId: l.recipe_id, name: l.name ?? '', invoiceName: l.invoice_name ?? '', kg: Number(l.kg), price: l.price ?? null, ...(l.jm ? { ilosc: Number(l.ilosc), jm: l.jm, zakup: l.zakup } : {}) }))
const mapPropozycja = (r: any): PropozycjaFaktury => ({
  clientName: r.client_name ?? '', currency: r.currency ?? 'PLN', wdt: !!r.wdt, powod: r.powod ?? '', terminDni: r.termin_dni ?? 7, kg: Number(r.kg ?? 0),
  lines: mapPozycjeFaktury(r.lines), ...(r.faktury?.length ? { faktury: r.faktury.map((f: any) => ({ kg: Number(f.kg), numer: f.numer ?? '', lines: mapPozycjeFaktury(f.lines) })) } : {}) })
export const fakturySubiektApi = {
  stan: () => get<any>('/faktury-subiekt/stan').then((r): StanSubiekta => ({ wlaczone: !!r.wlaczone, skonfigurowany: !!r.skonfigurowany, polaczony: !!r.polaczony, podmiot: r.podmiot ?? '', ostatnio: r.ostatnio ?? null })),
  polacz: () => post<{ token: string }>('/faktury-subiekt/polacz', {}),
  /** Kwoty faktur wystawionych w Subiekcie ręcznie: ile czeka i czy program przy Subiekcie działa. */
  pobierzKwoty: () => post<any>('/faktury-subiekt/kwoty', {}).then(r => ({ ile: Number(r?.ile ?? 0), polaczony: !!r?.polaczony })),
  propozycja: (loadingId: string, orderId: string, celKg: number, szt?: Record<string, number>, czesci?: number[]) =>
    post<any>('/faktury-subiekt/propozycja', { loading_id: loadingId, order_id: orderId, cel_kg: celKg, szt_fv: szt, czesci }).then(mapPropozycja),
  zlec: (loadingId: string, orderId: string, celKg: number, currency: WalutaCennika, lines: Array<{ productTypeId: string; recipeId: string; price: number; zapisz: boolean }>, platnosc: PlatnoscFaktury, szt?: Record<string, number>, czesci?: number[]) =>
    post<any>('/faktury-subiekt', { loading_id: loadingId, order_id: orderId, cel_kg: celKg, szt_fv: szt, czesci, currency, gotowka: platnosc.gotowka, termin_dni: platnosc.terminDni,
      lines: lines.map(l => ({ product_type_id: l.productTypeId, recipe_id: l.recipeId, price: l.price, zapisz: l.zapisz })) }).then(mapFakturaSubiekt),
  kurs: (loadingId: string) => get<any[]>(`/faktury-subiekt/kurs/${encodeURIComponent(loadingId)}`).then(r => (Array.isArray(r) ? r : []).map(mapFakturaSubiekt)),
  anuluj: (id: string) => post<any>(`/faktury-subiekt/${encodeURIComponent(id)}/anuluj`, {}).then(mapFakturaSubiekt),
  /** Ten sam wydruk jeszcze raz z Subiekta; faktura zostaje bez zmian. */
  pdfPonownie: (id: string) => post<any>(`/faktury-subiekt/${encodeURIComponent(id)}/pdf-ponownie`, {}).then(mapFakturaSubiekt),
  /** Biuro zgodziło się założyć brakujące towary; faktura idzie z tymi samymi cenami. */
  zalozTowary: (id: string, celKg: number, towary: Array<{ id: string; nazwa: string; vat: number }>, szt?: Record<string, number>) =>
    post<any>(`/faktury-subiekt/${encodeURIComponent(id)}/zaloz-towary`, { cel_kg: celKg, szt_fv: szt, towary }).then(mapFakturaSubiekt),
  /** Biuro usunęło w Subiekcie fakturę wystawioną przed załadunkiem. */
  odlacz: (id: string) => post<any>(`/faktury-subiekt/${encodeURIComponent(id)}/odlacz`, {}).then(mapFakturaSubiekt),
  rozstrzygnij: (id: string, numer: string | null, brutto: number | null) =>
    post<any>(`/faktury-subiekt/${encodeURIComponent(id)}/rozstrzygnij`, { numer, brutto }).then(mapFakturaSubiekt),
  pdfUrl: (id: string) => `${BASE}/faktury-subiekt/${encodeURIComponent(id)}/pdf`,
  /** Dział Faktury: dostawy sztuk czekające na fakturę i faktura z kilku dostaw. */
  dostawy: () => get<KlientDoFaktury[]>('/faktury-subiekt/dostawy'),
  dostawyPropozycja: (dostawy: string[], faktury: FirmaFaktury[]) => post<any[]>('/faktury-subiekt/dostawy/propozycja', { dostawy, faktury }).then(r => r.map((x): PropozycjaFirmy => ({ ...mapPropozycja(x), clientId: x.client_id, blad: x.blad ?? '', wm: x.wm ?? [], dataDostawy: x.data_dostawy ?? null }))),
  zlecDostawy: (dostawy: string[], faktury: FirmaFaktury[]) => post<any[]>('/faktury-subiekt/dostawy', { dostawy, faktury }).then(r => r.map(mapFakturaSubiekt)),
  wystawione: () => get<any[]>('/faktury-subiekt/wystawione').then(r => (Array.isArray(r) ? r : []).map((x): WystawionaFaktura => ({ ...mapFakturaSubiekt(x), data: x.data, wm: x.wm ?? [], zrodlo: x.zrodlo, termin: x.due_date ?? null }))),
  ponow: (id: string) => post<any>(`/faktury-subiekt/${encodeURIComponent(id)}/ponow`, {}).then(mapFakturaSubiekt),
}
/** Zmiana podziału na fakturę i WZ po wystawieniu papierów: te same numery, nowa treść. */
export interface LiniaPodzialu { id: string; nazwa: string; rodzaj: string; kg_per_unit: number; qty: number; qty_invoice: number | null }
export interface StanPodzialu { linie: LiniaPodzialu[]; kg: number; kg_fv: number; faktura: string; przeszkoda: string | null
  cennik: { waluta: WalutaCennika; ceny: Record<WalutaCennika, Record<string, number>> }
  wz: { number: string; valued: boolean; currency: WalutaCennika; total_value: number | string } | null }
/** `stare` = faktury do korekty do zera; `czeka` = nowa faktura nie ma jeszcze numeru. */
export interface PoZmianie { stare: string[]; szt: Record<string, number>; kg: number; czeka: boolean }
const sciezkaPodzialu = (...id: string[]) => ['/faktury-subiekt/podzial', ...id.map(encodeURIComponent)].join('/')
export const podzialApi = {
  kurs: (loadingId: string) => get<Record<string, PoZmianie>>(sciezkaPodzialu(loadingId)),
  stan: (loadingId: string, orderId: string) => get<StanPodzialu>(sciezkaPodzialu(loadingId, orderId)),
  zmien: (loadingId: string, d: { order_id: string; cel_kg: number; szt_fv?: Record<string, number>; ceny_wz?: { waluta: string; ceny: Record<string, number> } }, korekta: boolean) =>
    post<{ kg_fv: number; do_korekty: string | null; wz: { number: string } | null }>(sciezkaPodzialu(), { loading_id: loadingId, order_id: d.order_id, cel_kg: d.cel_kg, szt_fv: d.szt_fv, ceny_wz: d.ceny_wz, korekta }),
  numer: (loadingId: string, orderId: string, numer: string) => post<{ invoice_no: string }>(`${sciezkaPodzialu(loadingId, orderId)}/numer`, { numer }),
}
/** Inne towary (jogurt, tortilla): kartoteka i prosty magazyn poza HACCP. */
export interface Towar { id: string; nazwa: string; jednostka: string; kgSzt: number | null; cenaPln: number | null; cenaEur: number | null; symbol: string; nazwaFaktury: string; aktywny: boolean; /** zł netto za jednostkę */ cenaZakupu: number | null; vat: number | null
  stan: number; /** Było przyjęcie albo spis — bez tego stan nic nie mówi. */ liczony: boolean; /** W zamówieniach, które jeszcze nie wyjechały. */ zamowione: number
  /** Klient albo grupa, której towar przechowujemy; '' = nasz. */ wlasciciel?: string; wlascicielNazwa?: string }
export interface RuchTowaru { id: string; rodzaj: 'przyjecie' | 'wydanie' | 'korekta'; ilosc: number; data: string; dostawca: string; dokument: string; uwagi: string; kto: string; orderNo: string; clientName: string; cenaZakupu: number | null }
export type TowarForm = { nazwa: string; jednostka: string; kgSzt: string; cenaPln: string; cenaEur: string; symbol: string; nazwaFaktury: string; aktywny: boolean; cenaZakupu: string; vat: number | null; /** Klient (właściciel) albo '' = nasz. */ wlasciciel?: string }
const mapTowar = (t: any): Towar => ({ id: t.id, nazwa: t.nazwa, jednostka: t.jednostka, kgSzt: t.kg_szt ?? null, cenaPln: t.cena_pln ?? null, cenaEur: t.cena_eur ?? null, symbol: t.symbol ?? '',
  nazwaFaktury: t.nazwa_faktury ?? '', aktywny: t.aktywny !== false, cenaZakupu: t.cena_zakupu ?? null, vat: t.vat ?? null, stan: Number(t.stan ?? 0), liczony: !!t.liczony, zamowione: Number(t.zamowione ?? 0), wlasciciel: t.wlasciciel ?? '', wlascicielNazwa: t.wlasciciel_nazwa ?? '' })
const towarDoApi = (f: TowarForm) => ({ nazwa: f.nazwa, jednostka: f.jednostka, kg_szt: f.kgSzt || null, cena_pln: f.cenaPln || null, cena_eur: f.cenaEur || null, symbol: f.symbol, nazwa_faktury: f.nazwaFaktury, aktywny: f.aktywny, cena_zakupu: f.cenaZakupu || null, vat: f.vat, ...(f.wlasciciel === undefined ? {} : { wlasciciel: f.wlasciciel }) })
export const towaryApi = {
  list: () => get<any[]>('/towary').then(r => (Array.isArray(r) ? r : []).map(mapTowar)),
  zapisz: (f: TowarForm, id?: string) => (id ? put<any>(`/towary/${encodeURIComponent(id)}`, towarDoApi(f)) : post<any>('/towary', towarDoApi(f))).then(mapTowar),
  przyjecie: (id: string, { cenaZakupu, ...d }: { ilosc: string; data: string; dostawca: string; dokument: string; cenaZakupu: string }) => post<any>(`/towary/${encodeURIComponent(id)}/przyjecie`, { ...d, cena_zakupu: cenaZakupu || null }).then(mapTowar),
  spis: (id: string, policzone: string, uwagi: string) => post<any>(`/towary/${encodeURIComponent(id)}/spis`, { policzone, uwagi }).then(mapTowar),
  historia: (id: string) => get<any[]>(`/towary/${encodeURIComponent(id)}/historia`).then(r => (Array.isArray(r) ? r : []).map((h): RuchTowaru => ({ id: h.id, rodzaj: h.rodzaj, ilosc: Number(h.ilosc), data: h.data,
    dostawca: h.dostawca ?? '', dokument: h.dokument ?? '', uwagi: h.uwagi ?? '', kto: h.kto ?? '', orderNo: h.order_no ?? '', clientName: h.client_name ?? '', cenaZakupu: h.cena_zakupu ?? null }))),
  /** Cena na WZ poprawiona w papierach; zostaje przy kliencie. */
  ustawCene: (orderId: string, towarId: string, cena: number) => post<any>('/towary/cena', { order_id: orderId, towar_id: towarId, cena }),
  /** Ceny zakupu (zł) pozycji WZ po `line_id`. */
  zakupWz: (wzId: string) => get<Record<string, number>>(`/towary/zakup-wz/${encodeURIComponent(wzId)}`),
  /** Papiery: czy towar idzie na fakturę, czy na WZ. */
  ustawStrone: (orderId: string, loadingId: string, strony: Record<string, 'fv' | 'wz'>) => post<any>('/towary/strona', { order_id: orderId, loading_id: loadingId, strony }),
}
export const companyApi = {
  gus: (nip: string) => get<NipCompany>(`/gus/${encodeURIComponent(nip)}`),
  vies: (vat: string) => get<ViesCompany>(`/vies/lookup?vat=${encodeURIComponent(vat)}`),
}

// ─── HDI ────────────────────────────────────────────────────────
export interface HdiBatch { partia: string; termin: string; qty: number }
export interface HdiItem { name: string; qty: number; kg: number; batches: HdiBatch[] }
export interface HdiDoc {
  id: string; number: string; clientName: string; language: string; status: string
  incomplete: boolean; issueDate: string
  header: Record<string, any>; items: HdiItem[]; totals: { qty: number; kg: number }
}

export interface HdiListRow {
  id: string; number: string; clientName: string; status: string
  incomplete: boolean; issueDate: string; createdAt: string
}

// ─── Loty ABP (produkty uboczne — ŻYWY stan; utylizacja/sprzedaż) ───
export const abpApi = {
  lots: (status?: 'open' | 'disposed') =>
    get<any[]>(`/byproducts${status ? `?status=${status}` : ''}`),
}

export const hdiApi = {
  /** `scope`: 'usluga' — HDI na towar usługobiorcy (pozycje usługowe), osobny numer. */
  generate: (orderId: string, preliminary = false, scope?: 'calosc' | 'usluga') =>
    post<{ id: string; number: string; status: string; incomplete: boolean; totals: { qty: number; kg: number } }>(`/hdi/generate?order_id=${encodeURIComponent(orderId)}${preliminary ? '&preliminary=true' : ''}${scope && scope !== 'calosc' ? `&scope=${scope}` : ''}`, {}),
  /** HDI do RĘCZNEGO WZ — sprzedaż wyrobu z magazynu, bez zamówienia. */
  generateFromWz: (wzId: string) =>
    post<{ id: string; number: string; status: string; incomplete: boolean; totals: { qty: number; kg: number } }>(`/hdi/z-wz?wz_id=${encodeURIComponent(wzId)}`, {}),
  get: (id: string) => get<any>(`/hdi/${id}`).then((r: any): HdiDoc => ({
    id: r.id, number: r.number, clientName: r.client_name ?? '', language: r.language ?? 'pl',
    status: r.status ?? 'wstepny', incomplete: !!r.incomplete, issueDate: r.issue_date ?? '',
    header: r.header ?? {}, items: r.items ?? [], totals: r.totals ?? { qty: 0, kg: 0 },
  })),
  list: () => get<any[]>('/hdi'),
  listDocs: () => get<any[]>('/hdi').then(rows => (rows ?? []).map((r): HdiListRow => ({
    id: r.id, number: r.number ?? '', clientName: r.client_name ?? '', status: r.status ?? '',
    incomplete: !!r.incomplete, issueDate: r.issue_date ?? '', createdAt: r.created_at ?? '',
  }))),
  pdfUrl: (id: string) => `${BASE}/hdi/${encodeURIComponent(id)}/pdf`,
  /** Anulowanie — numer zostaje SPALONY, dokument zostaje w rejestrze. */
  anuluj: (id: string) => post<any>(`/hdi/${encodeURIComponent(id)}/anuluj`, {}),
}

// ─── WZ (Wydanie Zewnętrzne) ────────────────────────────────────
export interface WzLine {
  name: string; qty: number; unit: string; price: number | null; value: number | null
  /** Nazwa jak na fakturze („Kebab mrożony kurczak / Frozen kebab chicken”) — wydruk scala po niej pozycje. */
  invoice_name?: string | null
  /** Nazwa zbiorcza wyrobu z magazynu — używana dopiero, gdy biuro wybierze „zbiorczo”. */
  nazwa_zbiorcza?: string | null
  /** Rozbicie pozycji zbiorczej na wagi — wydruk „wszystkie pozycje”. */
  szczegoly?: Array<{ name: string; qty: number; kg_per_unit: number; total_kg: number }>
  batch_no?: string | null
  kg_per_unit?: number | null   // waga 1 szt — pozycje FG wyceniane za kg
  vat_rate?: number | null      // stawka VAT w % — cecha POZYCJI, nie dokumentu
  total_kg?: number | null      // qty * kg_per_unit
  /** Towar klienta na WM: tylko go przewozimy, bez ceny. */
  wlasnosc_klienta?: boolean
  containers?: number | null    // pojemniki E2 (surowiec) — informacyjnie + HDI
  stock_type?: string | null    // 'raw'|'meat'|'byproduct'|'fg' — surowcowe wchodzą do tabeli HDI
  slaughter_date?: string | null // data uboju partii (stempel przy wystawieniu)
  expiry_date?: string | null    // data ważności partii (stempel przy wystawieniu)
  production_date?: string | null // data produkcji (rozbiór/ważenie/przyjęcie)
}
export interface WzLoadingDiff {
  name: string; batch_no: string | null
  doc_qty: number; loaded_qty: number; diff: number
}
export type TrybWydruku = 'zbiorczo' | 'wszystkie'
/** Ustawienie wydruku WZ; brak = jak dotąd (zbiorczo tylko WZ klienta z podziału). */
export interface WydrukWz { tryb: TrybWydruku; nazwy: Array<{ tryb: TrybWydruku; klucz: string; nazwa: string }> }
export interface WzDoc {
  wydruk?: WydrukWz | null
  id: string; number: string; sourceType?: string; sourceId?: string
  source_type?: string; source_id?: string
  /** Seria dokumentu — 'WZ' zwykły albo 'WM' wewnętrzny (podział wysyłki,
   *  Task 3). WM niesie CAŁĄ przesyłkę, także część spoza faktury, i nie
   *  może trafić do klienta — wydruk pokazuje dopisek ostrzegawczy, gdy
   *  ustawione na 'WM'. Backend zwraca to pole od Tasku 3. */
  doc_series?: string
  seller?: { name?: string; address?: string; nip?: string; email?: string }
  buyer_name?: string; buyer_address?: string; buyer_nip?: string
  valued: boolean; lines: WzLine[]; total_value: number
  place?: string; issued_date?: string; release_date?: string; status: string
  currency?: string             // 'PLN' | 'EUR'
  eur_rate?: number | null      // kurs średni NBP użyty przy EUR
  /** Czy ten WM pokazuje WIĘCEJ, niż pójdzie na fakturę (wysyłka z podziałem).
   *  Tylko wtedy wydruk niesie pasek „nie wydawać klientowi" — przy całości
   *  na fakturę WM nie ukrywa niczego i można go dać klientowi. */
  ukrywa_czesc_poza_faktura?: boolean
  /** Tylko WM: numer zamówienia i auto na wydruku. */
  order_no?: string | null
  loading_status?: 'potwierdzony' | 'rozjazd' | null  // weryfikacja przy załadunku
  loading_diff?: WzLoadingDiff[] | null
  vehicle_plate?: string | null
  loaded_at?: string | null
  /** Czy dokument wydaje wyrób gotowy — steruje przyciskiem HDI (uboczne
   *  mają identyfikację partii w sekcji HDI na samym WZ). */
  has_fg?: boolean
}
export interface QuantityChainLine {
  recipe_id: string; kg_per_unit: number; name: string
  ordered: number; planned: number; reported: number
  scanned: number; packed: number; shipped: number; documented: number
}
export interface QuantityChain {
  order_id: string; order_no: string; client_name?: string
  wz_number?: string | null; loading_status?: string | null; vehicle_plate?: string | null
  lines: QuantityChainLine[]
}

/** Kurs EUR z NBP — PRZEZ MES, nie prosto z przeglądarki.
 *
 *  Trzy ekrany woływały `api.nbp.pl` własnym `fetch`-em, więc powodzenie
 *  zależało od sieci i CSP komputera w biurze, a nie od serwera. Stąd
 *  zgłoszenie „czasem pobiera, a czasem muszę ręcznie wpisywać" — przy
 *  sprawnym backendzie, który w logach nie miał ANI JEDNEGO błędu NBP.
 *  Backend dokłada obsługę weekendów i świąt (szuka ostatniej tabeli
 *  wstecz), czego gołe `rates/a/eur/` nie robi. Patrz [[kebab-cors-wlasny-fetch]]. */
export const fxApi = {
  eurRate: (on = '') =>
    get<{ rate?: number; date?: string; table?: string }>(
      `/analytics/eur-rate${on ? `?on=${encodeURIComponent(on)}` : ''}`),
}

// ─── Rozrachunki z odbiorcami ─────────────────────────────────
export interface RozrachunkiPozycja {
  id?: string
  kind: string
  number: string
  doc_date: string
  amount: number
  termin?: string
  dni_po_terminie?: number
  note?: string
}
export interface RozrachunkiWplata {
  id: string; paid_date: string; amount: number; note: string
}
export interface RozrachunkiKarta {
  client: { id: string; name: string; nip: string }
  waluta: string
  otwarcie: { amount: number; as_of_date: string; note: string } | null
  obciazenia: RozrachunkiPozycja[]
  wplaty: RozrachunkiWplata[]
  saldo: {
    otwarcie: number; obciazenia: number; wplaty: number
    saldo: number; skonfigurowane: boolean
  }
  /** Dokumenty odrzucone z salda — dziś: niezgodna waluta. */
  ostrzezenia?: { inna_waluta: number }
  podstawa?: string
  na_dzien: string
}
export interface RozrachunkiWiersz {
  clientId: string; name: string; waluta: string
  saldo: number; skonfigurowane: boolean
}

export const rozrachunkiApi = {
  lista:  () => get<RozrachunkiWiersz[]>('/rozrachunki'),
  karta:  (id: string) => get<RozrachunkiKarta>(`/rozrachunki/${id}`),
  otwarcie: (id: string, dto: { amount: number; as_of_date: string; note?: string }) =>
    post<any>(`/rozrachunki/${id}/otwarcie`, dto),
  faktura: (id: string,
            dto: { number: string; doc_date: string; amount: number; note?: string }) =>
    post<any>(`/rozrachunki/${id}/faktura`, dto),
  wplata: (id: string, dto: { paid_date: string; amount: number; note?: string }) =>
    post<any>(`/rozrachunki/${id}/wplata`, dto),
  usunPozycje: (kind: string, entryId: string) =>
    del<{ ok: boolean }>(`/rozrachunki/pozycja/${kind}/${entryId}`),
  /** Blok „niezapłacone" drukowany NA dokumencie wydania. */
  naDokumencie: (wzId: string) =>
    // Kontrahenta ustala backend Z DOKUMENTU — ekran nie ma czym udowodnić,
    // czyj on jest, a `wz_documents` nie ma kolumny `client_id`.
    get<any>(`/rozrachunki/na-dokumencie/${wzId}`),
  /** Rozliczenie CAŁEJ dostawy — kartka dla klienta. Ceny za kilogram
   *  przychodzą per GRUPA, bo tak wypisuje je biuro. */
  dostawa: (orderId: string, ceny: Record<string, number>, loadingId?: string) =>
    post<any>(`/rozrachunki/dostawa/${orderId}`, { ceny, ...(loadingId ? { loading_id: loadingId } : {}) }),
}

// ─── Panel rozliczeń z odbiorcami (/api/rozliczenia) ────────────
// Księgi `wz` i `fv` zawsze osobno; minus = klient winien. Odpowiedzi to
// surowy JSON serwisu — mapowanie do modelu ekranu robi panel.
export type KsiegaRozliczen = 'wz' | 'fv'
export type FormaPlatnosci = 'gotowka' | 'przelew'

const rozlKlient = (id: string) => `/rozliczenia/klient/${encodeURIComponent(id)}`
/** `?a=1&b=2` z pominięciem pustych wartości. */
const rozlQuery = (q: Record<string, string | undefined>) => {
  const s = new URLSearchParams(
    Object.entries(q).filter(([, v]) => v) as [string, string][]).toString()
  return s ? `?${s}` : ''
}

/** Dokument w stanie na 1 stycznia; `zostalo` null — trzeba wpisać. */
export interface DokNowyRok {
  id: string; ksiega: KsiegaRozliczen; numer: string; data: string; termin: string
  kwota: number | null; zostalo: number | null
  /** Dopisany ręcznie (nie ma go w programie). */
  reczny: boolean
  /** Doszedł albo zmienił się po zapisaniu klienta. */
  nowy: boolean
}
export interface KlientNowyRok {
  id: string; nazwa: string; waluta: 'PLN' | 'EUR'; termin_wz: number; termin_fv: number
  stan: 'czeka' | 'wpisany' | 'sprawdz'; odcisk: string
  dokumenty: DokNowyRok[]; nadplata: Record<KsiegaRozliczen, number>; inna_waluta: string[]
}
export interface StanNowyRok {
  start: string; rozpoczety: boolean; mozna_zaczac: boolean; bez_kontrahenta: string[]; klienci: KlientNowyRok[]
}

export const rozliczeniaApi = {
  /** Stan klientów na 1 stycznia 2027 — roboczy, dopóki biuro nie zacznie nowego roku. */
  nowyRok: () => get<StanNowyRok>('/rozliczenia/nowy-rok'),
  zapiszNowyRok: (clientId: string, dto: {
    odcisk: string; nadplata: Record<KsiegaRozliczen, number>
    dokumenty: Array<{ id?: string; ksiega: KsiegaRozliczen; numer: string; data: string; termin: string; zostalo: number }>
  }) => put<KlientNowyRok>(`/rozliczenia/nowy-rok/${encodeURIComponent(clientId)}`, dto),
  zacznijNowyRok: () => post<{ klienci: number }>('/rozliczenia/nowy-rok/zacznij', {}),
  /** Lista kontrahentów; `od`/`do` (RRRR-MM-DD) — okres obrotu i kg
   *  (puste = od daty startu, bez końca). */
  lista: (od = '', do_ = '') => get<any>(`/rozliczenia${rozlQuery({ od, do: do_ })}`),
  ustawienia: () => get<{ start: string }>('/rozliczenia/ustawienia'),
  ustawStart: (start: string) => put<{ start: string }>('/rozliczenia/ustawienia', { start }),
  /** Rachunki bankowe do wpłat (PLN, EUR) — drukują się na dokumentach dla klienta. */
  konta: () => get<KontaDoWplat>('/rozliczenia/konta'),
  ustawKonta: (dto: KontaDoWplat) => put<KontaDoWplat>('/rozliczenia/konta', dto),
  /** Karta klienta. `od`/`do` — filtr listy dokumentów (po dacie);
   *  `okresOd`/`okresDo` — okres obrotu i kg (puste = od daty startu). */
  karta: (clientId: string, od = '', do_ = '', okresOd = '', okresDo = '') =>
    get<any>(`${rozlKlient(clientId)}${rozlQuery({
      od, do: do_, okres_od: okresOd, okres_do: okresDo })}`),
  ustawKlienta: (clientId: string, dto: Record<string, unknown>) =>
    put<{ ok: boolean }>(`${rozlKlient(clientId)}/ustawienia`, dto),
  /** Wyłączenie klienta z rozrachunków (true) albo przywrócenie (false). */
  ustawWylaczenie: (clientId: string, wylaczony: boolean) =>
    put<{ ok: boolean }>(`${rozlKlient(clientId)}/ustawienia`, { wylaczony }),
  ustawOtwarcie: (clientId: string, ksiega: KsiegaRozliczen,
                  dto: { kwota: number | string; zalegle_od?: string | null; uwagi?: string }) =>
    put<{ ok: boolean }>(`${rozlKlient(clientId)}/otwarcie/${ksiega}`, dto),
  dodajFakture: (clientId: string, dto: {
    numer: string; data: string; kwota: number | string
    termin?: string | null; forma?: FormaPlatnosci | null; uwagi?: string
    kg?: number | string | null
  }) => post<any>(`${rozlKlient(clientId)}/faktury`, dto),
  /** WZ wpisana ręcznie do księgi WZ (towar wydany poza MES); kwota brutto > 0. */
  dodajWzReczna: (clientId: string, dto: {
    numer: string; data: string; kwota: number | string
    termin?: string | null; forma?: FormaPlatnosci | null; uwagi?: string
    kg?: number | string | null
  }) => post<any>(`${rozlKlient(clientId)}/wz`, dto),
  /** Zaległe dokumenty sprzed startu (saldo otwarcia rozpisane na dokumenty).
   *  `kwota` — pozostała do zapłaty (> 0); `termin` pusty = data + termin klienta.
   *  Zapis w całości albo wcale; błąd wiersza zaczyna się od „Wiersz N:”.
   *  Zwraca `{ dokumenty: Dok[] }` (zrodlo 'otwarcie'). */
  dodajZalegle: (clientId: string, dokumenty: Array<{
    ksiega: KsiegaRozliczen; numer: string; data: string; kwota: number | string
    termin?: string | null; uwagi?: string
  }>) => post<{ dokumenty: any[] }>(`${rozlKlient(clientId)}/zalegle`, { dokumenty }),
  /** Zmiana zaległego dokumentu (kwota z powodem, numer, data sprzed startu,
   *  termin, uwagi) — ta sama trasa co `edytujDokument`. */
  edytujZalegly: (dokumentId: string,
                  zmiany: { kwota?: number | string; numer?: string; data?: string
                            termin?: string; uwagi?: string; powod?: string }) =>
    patch<any>(`/rozliczenia/dokumenty/${encodeURIComponent(dokumentId)}`, zmiany),
  /** Usunięcie zaległego dokumentu z powodem — ta sama trasa co `usunDokument`. */
  usunZalegly: (dokumentId: string, powod: string) =>
    post<{ ok: boolean }>(`/rozliczenia/dokumenty/${encodeURIComponent(dokumentId)}/usun`, { powod }),
  /** Wpisanie kwoty FV z papierów kursu („czeka na kwotę”). Pierwsza kwota bez
   *  powodu (faktura wchodzi do salda, termin z daty i terminu FV klienta);
   *  zmiana już wpisanej — z powodem. */
  wpiszKwoteFv: (dokumentId: string, kwota: number | string, powod = '') =>
    patch<any>(`/rozliczenia/dokumenty/${encodeURIComponent(dokumentId)}`,
      powod ? { kwota, powod } : { kwota }),
  podgladWplaty: (clientId: string,
                  dto: { ksiega: KsiegaRozliczen; kwota: number | string; dokument_id?: string | null }) =>
    post<any>(`${rozlKlient(clientId)}/wplaty/podglad`, dto),
  dodajWplate: (clientId: string, dto: {
    ksiega: KsiegaRozliczen; forma: FormaPlatnosci; kwota: number | string; data: string
    dokument_id?: string | null; uwagi?: string
  }) => post<any>(`${rozlKlient(clientId)}/wplaty`, dto),
  usunWplate: (wplataId: string, powod: string) =>
    post<{ ok: boolean }>(`/rozliczenia/wplaty/${encodeURIComponent(wplataId)}/usun`, { powod }),
  dokument: (dokumentId: string) =>
    get<any>(`/rozliczenia/dokumenty/${encodeURIComponent(dokumentId)}`),
  /** Zmiana pól dokumentu (kwota, termin, …) z opcjonalnym powodem. */
  edytujDokument: (dokumentId: string, zmiany: Record<string, unknown> & { powod?: string }) =>
    patch<any>(`/rozliczenia/dokumenty/${encodeURIComponent(dokumentId)}`, zmiany),
  usunDokument: (dokumentId: string, powod: string) =>
    post<{ ok: boolean }>(`/rozliczenia/dokumenty/${encodeURIComponent(dokumentId)}/usun`, { powod }),
  /** WZ „nie licz do rozrachunków” (albo cofnięcie) — powód obowiązkowy;
   *  dla FV serwer odmawia (400). Zwraca dokument po zmianie. */
  nieLicz: (dokumentId: string, nieLicz: boolean, powod: string) =>
    post<any>(`/rozliczenia/dokumenty/${encodeURIComponent(dokumentId)}/nie-licz`,
      { nie_licz: nieLicz, powod }),
  /** WZ bez kontrahenta → przypisanie do klienta. */
  przypiszWz: (dokumentId: string, clientId: string) =>
    post<{ ok: boolean }>(`/rozliczenia/dokumenty/${encodeURIComponent(dokumentId)}/przypisz`,
      { client_id: clientId }),
  dodajWpis: (clientId: string, tresc: string, przypomnij?: string | null) =>
    post<any>(`${rozlKlient(clientId)}/dziennik`, { tresc, przypomnij: przypomnij || null }),
  odhaczWpis: (wpisId: string) =>
    post<{ ok: boolean }>(`/rozliczenia/dziennik/${encodeURIComponent(wpisId)}/odhacz`, {}),
  /** Miękkie usunięcie notatki (powód opcjonalny, trafia do historii). */
  usunWpis: (wpisId: string, powod = '') =>
    post<{ ok: boolean }>(`/rozliczenia/dziennik/${encodeURIComponent(wpisId)}/usun`, { powod }),
  /** Historia zmian klienta (najnowsze pierwsze), także usunięte wpłaty i faktury. */
  historiaZmian: (clientId: string) => get<any>(`${rozlKlient(clientId)}/historia-zmian`),
  /** Dokumenty niezapłacone na dzień (domyślnie dziś); `wzId` oznacza „ten dokument”. */
  zestawienie: (clientId: string, naDzien = '', wzId = '') =>
    get<Zestawienie>(`${rozlKlient(clientId)}/zestawienie${rozlQuery({ na_dzien: naDzien, wz_id: wzId })}`),
  /** Tabelka salda pod drukowaną WZ — 404, gdy WZ jej nie dostaje (WM, bez kontrahenta). */
  naWz: (wzId: string) =>
    get<Zestawienie>(`/rozliczenia/na-wz/${encodeURIComponent(wzId)}`),
  historia: (clientId: string, od: string, do_: string) =>
    get<HistoriaOkresu>(`${rozlKlient(clientId)}/historia${rozlQuery({ od, do: do_ })}`),
}

export interface RachunekBankowy { numer: string; bank: string; swift: string }
export interface KontaDoWplat { pln: RachunekBankowy; eur: RachunekBankowy }

/** Adresy PDF (render serwerowy) — dla `downloadDocPdf` / `openDocument`. */
export const rozliczeniaPdf = {
  zestawienie: (clientId: string, naDzien = '') =>
    `${BASE}${rozlKlient(clientId)}/zestawienie/pdf${rozlQuery({ na_dzien: naDzien })}`,
  historia: (clientId: string, od: string, do_: string) =>
    `${BASE}${rozlKlient(clientId)}/historia/pdf${rozlQuery({ od, do: do_ })}`,
}

/** Pełny adres strony na serwerze MES (przeglądarka: ten sam host; PROTRIMA na Windows: serwer z `BASE`). */
export const adresSerwera = (sciezka: string) => `${BASE.replace(/\/api$/, '')}${sciezka}`
/** Szybki podgląd: strona wydruku z tokenem tylko do odczytu (ta sama, z której serwer robi PDF). */
export const podgladDrukuApi = {
  adres: (rodzaj: 'wz' | 'cmr' | 'hdi' | 'pojemniki', id: string) =>
    get<{ sciezka: string }>(`/wz/podglad/${rodzaj}/${encodeURIComponent(id)}`).then(r => adresSerwera(r.sciezka)),
}

/** Surowe listy dokumentów dla modułu PROTRIMA „Dokumenty” (pola jak z serwera). */
export const dokumentyApi = {
  wz: () => get<Array<Record<string, unknown>>>('/wz'),
  cmr: () => get<Array<Record<string, unknown>>>('/cmr'),
  hdi: () => get<Array<Record<string, unknown>>>('/hdi'),
  /** Druki palet zwrotnych z kursów (PAL/), z zamówieniami klienta w kursie. */
  palety: () => get<Array<Record<string, unknown>>>('/containers/docs?kind=palety_kursu'),
}

export interface LiniaWz {
  line_id?: string; stock_type?: string; stock_id?: string; name: string; qty: number; unit: string
  price?: number | null; value?: number | null; vat_rate?: number; batch_no?: string | null; total_kg?: number; dopisana_at?: string
}
export interface OpisPozycjiWz {
  para: 'jeden' | 'wm_wzk' | 'sam_wm'
  bez_recznej: string | null
  currency: 'PLN' | 'EUR'
  eur_rate: number | null
  valued: boolean
  buyer_nip?: string
  dokumenty: Array<{ id: string; number: string; doc_series: string; valued: boolean; lines: LiniaWz[] }>
}

export interface CenyPracownicze { partie: Record<string, { zakup: number; cena: number }>; ostatnie: Record<string, number> }
export const wzApi = {
  generate: (body: {
    sourceType?: string; sourceId?: string;
    buyer: { name: string; address?: string; nip?: string };
    items: { name: string; qty: number; unit?: string; price?: number; batch_no?: string }[];
    valued?: boolean; place?: string; issuedDate?: string; releaseDate?: string; notes?: string;
  }) => post<WzDoc>('/wz', body),
  list: () => get<WzDoc[]>('/wz'),

  /** Numer, który dostanie NASTĘPNY wystawiony WZ — pokazywany w nagłówku
   *  formularza. Po anulowaniu numery wracają do puli, więc podpowiedź czyta
   *  tę samą kolejkę co zapis. */
  nextNumber: () => get<{ number: string; seq: number; yearMonth: string; note: string }>('/wz/next-number'),

  byId: (id: string) => get<WzDoc>(`/wz/${id}`),
  /** `clientId` — nazwa pozycji ma być TĄ, którą wystawi dokument dla tego
   *  odbiorcy (kartoteka nazw). Bez odbiorcy: nazwa ogólna. */
  stockFg: (clientId = '') =>
    get<any[]>(`/wz/stock/finished-goods${clientId ? `?client_id=${encodeURIComponent(clientId)}` : ''}`),
  stockRaw: () => get<any[]>('/wz/stock/raw'),
  /** Domyślna cena pracownicza: zakup partii + 1 zł za kg (`typ|id`); reszta towarów — ostatnia cena po nazwie. */
  cenyPracownicze: () => get<CenyPracownicze>('/wz/ceny-pracownicze'),
  stanSurowca: (zuzyte = false) => get<StanSurowca>(`/wz/stock/stan-surowca${zuzyte ? '?zuzyte=true' : ''}`),
  stockRawCard: (stockType: string, stockId: string) =>
    get<any>(`/wz/stock/raw/card?stock_type=${encodeURIComponent(stockType)}&stock_id=${encodeURIComponent(stockId)}`),
  createManual: (body: {
    buyer: { name: string; address?: string; nip?: string };
    /** Zamówienie, z którego wyszedł dokument — zostaje z nim związany. */
    orderId?: string;
    items: { stockType: 'fg' | 'raw' | 'meat' | 'byproduct' | 'reczna'; stockId?: string; lineId?: string; name: string; unit: string; qty: number; price?: number; batchNo?: string; kgPerUnit?: number; containers?: number; productionDate?: string | null; vatRate?: number }[];
    valued?: boolean; place?: string; issuedDate?: string; releaseDate?: string; notes?: string;
    currency?: string; eurRate?: number | null;
    // Palety są na POZIOMIE DOKUMENTU (transport wiezie N palet łącznie);
    // pojemniki zostają na pozycjach, bo wynikają z masy partii.
    palletsH1?: number; palletsOther?: number; palletsOtherKind?: string;
    /** Liczba pojemników na dokumencie. null = weź sumę z pozycji;
     *  0 to ŚWIADOME zero i saldo wtedy stoi w miejscu. */
    containersTotal?: number | null;
    /** Zakup pracownika: serwer wystawia WM (nie WZ), a potrącenie powstaje razem z nim. */
    payrollDeduction?: { workerId: string; amount: number } | null;
  }) => post<WzDoc>('/wz/manual', body),
  /** Uzupełnienie cen. `currency`/`eurRate` opcjonalnie przestawiają walutę
   *  dokumentu — do 22.09.2026 walutę dało się ustawić WYŁĄCZNIE przy jego
   *  tworzeniu, więc WZ z kursu zostawał z PLN na zawsze. */
  updatePrices: (id: string, prices: { index: number; price: number }[],
                 currency?: string, eurRate?: number | null) =>
    patch<WzDoc>(`/wz/${encodeURIComponent(id)}/prices`,
      { prices, currency: currency ?? null, eur_rate: eurRate ?? null }),
  /** Dopisz pozycję do wystawionej WZ/WM (także z kursu): z ręki (bez stanu) albo z magazynu
   *  surowca (zdejmuje stan). Serwer rozkłada ją na WM/WZ klienta wg zasad podziału. */
  dopiszPozycje: (id: string, body: {
    lineId: string; rodzaj: 'reczna' | 'surowiec'; name: string; qty: number; unit: string
    price?: number; vatRate?: number; stockType?: 'raw' | 'meat' | 'byproduct'; stockId?: string; doZaplaty?: boolean
  }) => post<WzDoc>(`/wz/${encodeURIComponent(id)}/pozycje`, body),
  /** Dla okna „Dopisz pozycję”: waluta, para WM/WZ klienta i czy wolno dopisać pozycję z ręki. */
  opisPozycji: (id: string) => get<OpisPozycjiWz>(`/wz/${encodeURIComponent(id)}/pozycje`),
  /** Co pokazać na wydruku i pod jaką nazwą — pozycje, ceny i stany zostają bez zmian. */
  ustawWydruk: (id: string, tryb: TrybWydruku, nazwy: { klucz: string; nazwa: string }[]) =>
    patch<WzDoc>(`/wz/${encodeURIComponent(id)}/wydruk`, { tryb, nazwy }),
  usunPozycje: (id: string, lineId: string) =>
    del<WzDoc>(`/wz/${encodeURIComponent(id)}/pozycje/${encodeURIComponent(lineId)}`),
  // Edycja pozycji ręcznego WZ: cena/pojemniki swobodnie; ilość koryguje
  // stany magazynowe (różnica) — UI ostrzega o wpływie na traceability.
  updateLines: (id: string, edits: { index: number; qty?: number; price?: number; containers?: number | null }[]) =>
    patch<WzDoc>(`/wz/${encodeURIComponent(id)}/lines`, { edits }),
  // Anuluj WZ: pełny zwrot pozycji na magazyn (kg/szt + pojemniki), dokument
  // zostaje w bazie ze statusem 'anulowany' (nie jest usuwany).
  cancel: (id: string) =>
    patch<WzDoc>(`/wz/${encodeURIComponent(id)}/cancel`, {}),
  quantityChain: (orderId: string) =>
    get<QuantityChain>(`/client-orders/${encodeURIComponent(orderId)}/quantity-chain`),
  /** Wiersze magazynu pod „Wystaw WZ" na zamówieniu — do zwykłego formularza. */
  fromOrderPicks: (orderId: string) =>
    get<{
      order_id: string; order_no: string; client_id: string
      buyer: { name: string; address: string; nip: string }
      ordered: number
      picks: {
        stock_id: string; qty: number; batch_no: string | null
        /** Nazwa złożona przez backend — ta sama, którą wystawi dokument. */
        name?: string
        product_type_name: string; recipe_name: string
        kg_per_unit: number; qty_available: number
      }[]
    }>(`/wz/from-order/${encodeURIComponent(orderId)}/picks`),
  fromOrderPreview: (orderId: string) =>
    get<{
      order_id: string; order_no: string; buyer_name: string; buyer_nip: string
      produced: number; ordered: number; incomplete: boolean
      lines: WzLine[]
      existing: { id: string; number: string; valued: boolean } | null
    }>(`/wz/from-order/${encodeURIComponent(orderId)}/preview`),
  fromOrder: (orderId: string, opts?: {
    valued?: boolean; currency?: string; eurRate?: number | null
    prices?: { index: number; price: number }[]
  }) =>
    post<WzDoc & { incomplete?: boolean }>('/wz/from-order', { orderId, ...(opts || {}) }),
  pdfUrl: (id: string) => `${BASE}/wz/${encodeURIComponent(id)}/pdf`,
}

// ─── Saldo pojemników ───────────────────────────────────────────
// Znak qty: dodatnie = nośniki przyjechały DO NAS (my winni),
// ujemne = wyjechały OD NAS (oni winni). Saldo = suma qty.
// Rodzaje nośników — jedno źródło prawdy w @/lib/containers (lustro
// backendowego ASSET_TYPES). Alias, żeby nie utrzymywać dwóch unii.
import type { AssetType } from '@/lib/containers'
export type ContainerAsset = AssetType

export interface ContainerBalanceRow {
  id: string; nip: string; name: string; address: string
  e2: number; pallet_h1: number; pallet_other: number
  net_e1?: number; pallet_euro?: number; pallet_plastic?: number; pallet_wood?: number
  unconfirmed: number; last_movement: string | null; roles: string[]
}

export interface ContainerMovement {
  id: string; partnerId: string; assetType: ContainerAsset; qty: number
  sourceType: string; sourceId: string | null; sourceLabel: string
  docId: string | null; docNumber: string | null
  /** Numer faktury/WZ DOSTAWCY wpisany przy przyjęciu — kontrahent szuka
   *  na potwierdzeniu własnego dokumentu, nie naszego numeru partii. */
  partnerRef: string
  movementDate: string; confirmed: boolean; note: string
}

export interface ContainerPendingGroup {
  partnerId: string; sourceType: string; sourceId: string; sourceLabel: string
  date: string; note: string
  assets: Record<ContainerAsset, number>
}

export interface ContainerDocLine {
  assetType: ContainerAsset; label: string; inQty: number; outQty: number; balance: number
}

export interface ContainerDelivery {
  sourceType: string; sourceId: string; date: string; label: string
  /** 'in' = przyjechało do nas (przyjęcie), 'out' = wyjechało (WZ towaru) */
  direction: 'in' | 'out'
  settled: boolean
  assets: Record<ContainerAsset, number>
}

export interface ContainerDoc {
  id: string; number: string; status: string
  /** 'palety_kursu' — druk palet zwrotnych z kursu; '' — zwykły druk pojemników. */
  kind?: string
  /** Na druku palet z kursu: pełna nazwa z kartoteki klienta i język druku (pusty = z NIP). */
  partner: { id: string; name: string; nip: string; address: string; jezyk?: string }
  partnerId: string
  linkedSourceType: string | null; linkedSourceId: string | null
  linkedSources: { sourceType: string; sourceId: string }[]
  seller: { name: string; address: string; postal_code: string; city: string; nip: string; phone: string }
  docDate: string; driver: string; vehicle: string; notes: string
  balanceAfter: Record<ContainerAsset, number>
  lines: ContainerDocLine[]
}

export interface ContainerStatement {
  partner: { id: string; name: string; nip: string; address: string }
  from: string; to: string
  opening: Record<ContainerAsset, number>
  closing: Record<ContainerAsset, number>
  movements: (ContainerMovement & { balanceAfter: Record<ContainerAsset, number> })[]
}

export interface ContainerPartnerCard {
  partner: { id: string; name: string; nip: string; address: string; roles: string[] }
  balance: Record<ContainerAsset, number>
  movements: ContainerMovement[]
  pending: ContainerPendingGroup[]
  docs: ContainerDoc[]
}

export const containersApi = {
  calibers: () => get<{ value: string; label: string; kg: number | null }[]>('/containers/calibers'),
  balances: (opts?: { q?: string; nonzero?: boolean }) =>
    get<ContainerBalanceRow[]>(
      `/containers/balances?q=${encodeURIComponent(opts?.q ?? '')}&nonzero=${opts?.nonzero ? 'true' : 'false'}`),
  partner: (id: string) =>
    get<ContainerPartnerCard>(`/containers/partners/${encodeURIComponent(id)}`),
  movements: (opts?: { partnerId?: string; from?: string; to?: string; unconfirmed?: boolean }) =>
    get<ContainerMovement[]>(
      `/containers/movements?partnerId=${encodeURIComponent(opts?.partnerId ?? '')}` +
      `&from=${opts?.from ?? ''}&to=${opts?.to ?? ''}&unconfirmed=${opts?.unconfirmed ? 'true' : 'false'}`),
  createMovement: (body: {
    partnerId: string; assetType: ContainerAsset; qty: number; movementDate?: string; note?: string
  }) => post<{ id: string; balance: Record<ContainerAsset, number> }>('/containers/movements', body),
  // Korekta z biura: NIE nadpisuje ruchu — backend dopisuje różnicę.
  correctGroup: (body: {
    partnerId: string; sourceType: string; sourceId: string
    targets: Partial<Record<ContainerAsset, number>>; confirm: boolean
  }) => patch<{ balance: Record<ContainerAsset, number> }>('/containers/groups', body),
  docs: (partnerId?: string) =>
    get<ContainerDoc[]>(`/containers/docs?partnerId=${encodeURIComponent(partnerId ?? '')}`),
  doc: (id: string) => get<ContainerDoc>(`/containers/docs/${encodeURIComponent(id)}`),
  deliveries: (partnerId: string) =>
    get<ContainerDelivery[]>(`/containers/partners/${encodeURIComponent(partnerId)}/deliveries`),
  createDoc: (body: {
    partnerId?: string; refType?: string; refId?: string
    docDate: string; driver?: string; vehicle?: string; notes?: string
    // Powiązanie z dostawą: kolumna „Dostawa/odbiór" jest wtedy samą
    // referencją na druku — księguje się wyłącznie zwrot.
    linkedSourceType?: string; linkedSourceId?: string
    /** Kilka partii jednej dostawy na wspólnym druku */
    linkedSources?: { sourceType: string; sourceId: string }[]
    /** true = druk z PUSTĄ kolumną zwrotu; wpiszesz go po powrocie kierowcy */
    pendingReturn?: boolean
    lines: { assetType: ContainerAsset; inQty: number; outQty: number }[]
  }) => post<ContainerDoc>('/containers/docs', body),
  cancelDoc: (id: string) =>
    patch<ContainerDoc>(`/containers/docs/${encodeURIComponent(id)}/cancel`, {}),
  // Druk na pojemniki wprost z WZ towaru — kolumna „Zwrot" wychodzi PUSTA,
  // wypełnia ją odbiorca długopisem.
  docFromWz: (body: {
    wzId: string; driver?: string; vehicle?: string
    containers?: number; palletsH1?: number; palletsOther?: number; notes?: string
  }) => post<ContainerDoc>('/containers/docs/from-wz', body),
  // Zwrot wpisany po powrocie kierowcy. Zamyka dokument także przy zwrocie
  // częściowym — reszta zostaje na saldzie.
  settleDoc: (id: string, returns: Partial<Record<ContainerAsset, number>>) =>
    patch<ContainerDoc>(`/containers/docs/${encodeURIComponent(id)}/settle`, { returns }),
  /** Druk palet z kursu: poprawka liczby wydanych, dopóki zwrot nie jest wpisany. */
  poprawWydane: (id: string, liczby: Partial<Record<ContainerAsset, number>>) =>
    post<ContainerDoc>(`/containers/docs/${encodeURIComponent(id)}/wydane`, { liczby }),
  pdfUrl: (id: string) => `${BASE}/containers/docs/${encodeURIComponent(id)}/pdf`,
  /** PDF zestawienia salda palet/pojemników klienta za okres (PROTRIMA → Saldo palet). */
  statementPdfUrl: (partnerId: string, from: string, to: string) =>
    `${BASE}/containers/statement/pdf?partnerId=${encodeURIComponent(partnerId)}&from=${from}&to=${to}`,
  statement: (partnerId: string, from: string, to: string) =>
    get<ContainerStatement>(
      `/containers/statement?partnerId=${encodeURIComponent(partnerId)}&from=${from}&to=${to}`),
}

// ─── Przewoźnicy + CMR ──────────────────────────────────────────
export interface Carrier {
  id: string; name: string; address: string; postalCode: string; city: string
  country: string; nip: string; vatEu: string; defaultPlate: string; phone: string; notes: string
}
function mapCarrier(r: any): Carrier {
  return { id: r.id, name: r.name ?? '', address: r.address ?? '', postalCode: r.postal_code ?? '',
    city: r.city ?? '', country: r.country ?? '', nip: r.nip ?? '', vatEu: r.vat_eu ?? '',
    defaultPlate: r.default_plate ?? '', phone: r.phone ?? '', notes: r.notes ?? '' }
}
export interface CarrierInput {
  name: string; address?: string; postal_code?: string; city?: string; country?: string
  nip?: string; vat_eu?: string; default_plate?: string; phone?: string; notes?: string
}
export const carriersApi = {
  list: () => get<any[]>('/carriers').then(rs => (rs ?? []).map(mapCarrier)),
  create: (dto: CarrierInput) => post<any>('/carriers', dto).then(mapCarrier),
  update: (id: string, dto: CarrierInput) => put<any>(`/carriers/${id}`, dto).then(mapCarrier),
  deactivate: (id: string) => patch<any>(`/carriers/${id}/deactivate`, {}),
}

export interface CmrGoodsLine { name: string; qty: number; kg: number }
export interface CmrFormInput {
  carrier_id: string; plate: string; invoice_no: string; instructions: string
  franco?: string; goods_manual: CmrGoodsLine[]
}
export interface CmrListRow {
  id: string; number: string; clientName: string; status: string; issueDate: string; createdAt: string
}
export const cmrApi = {
  generate: (orderId: string, form: CmrFormInput) =>
    post<{ id: string; number: string; status: string }>(`/cmr/generate?order_id=${encodeURIComponent(orderId)}`, form),
  /** CMR dla wydania pojedynczych sztuk z kiosku magazynu. */
  generateDispatch: (dispatchId: string, form: CmrFormInput) =>
    post<{ id: string; number: string; status: string }>(`/cmr/generate-dispatch?dispatch_id=${encodeURIComponent(dispatchId)}`, form),
  get: (id: string) => get<any>(`/cmr/${id}`),
  list: () => get<any[]>('/cmr'),
  listDocs: () => get<any[]>('/cmr').then(rs => (rs ?? []).map((r): CmrListRow => ({
    id: r.id, number: r.number ?? '', clientName: r.client_name ?? '', status: r.status ?? '',
    issueDate: r.issue_date ?? '', createdAt: r.created_at ?? '',
  }))),
  update: (id: string, form: CmrFormInput) =>
    req<{ id: string; status: string }>('PATCH', `/cmr/${encodeURIComponent(id)}`, form),
  pdfUrl: (id: string) => `${BASE}/cmr/${encodeURIComponent(id)}/pdf`,
  getLayout: () => get<Record<string, any>>('/cmr/layout'),
  saveLayout: (positions: Record<string, any>) => put<Record<string, any>>('/cmr/layout', positions),
}

// ─── Karty HACCP (puste formularze do druku) ────────────────────
// Backend renderuje stronę wydruku do PDF; MES nie przechowuje wypełnionych
// kart — to dokumenty papierowe, tu tylko je numerujemy i wydajemy.
export const haccpFormsApi = {
  sanitaryPdfUrl: (day: string) =>
    `${BASE}/karty-haccp/arkusz-kontroli/pdf?data=${encodeURIComponent(day)}`,
  temperaturePdfUrl: (day: string) =>
    `${BASE}/karty-haccp/kontrola-temperatury/pdf?od=${encodeURIComponent(day)}`,
  receptionPdfUrl: (day: string) =>
    `${BASE}/karty-haccp/rejestr-przyjecia/pdf?od=${encodeURIComponent(day)}`,
  ddfipPdfUrl: (day: string) =>
    `${BASE}/karty-haccp/rejestr-ddfip/pdf?od=${encodeURIComponent(day)}`,
  receptionDetailPdfUrl: (day: string) =>
    `${BASE}/karty-haccp/rejestr-przyjecia-szczegolowy/pdf?od=${encodeURIComponent(day)}`,
}

// ─── Ustawienia firmy (do wydruków) ─────────────────────────────
export interface CompanySettings {
  name:       string
  nip:        string
  regon:      string
  address:    string
  city:       string
  postalCode: string
  phone:      string
  email:      string
  vetNumber:      string
  marketDomestic: boolean
  marketEu:       boolean
  loadPlace:      string
}

function mapCompany(raw: any): CompanySettings {
  return {
    name:       raw.name        ?? '',
    nip:        raw.nip         ?? '',
    regon:      raw.regon       ?? '',
    address:    raw.address     ?? '',
    city:       raw.city        ?? '',
    postalCode: raw.postal_code ?? raw.postalCode ?? '',
    phone:      raw.phone       ?? '',
    email:      raw.email       ?? '',
    vetNumber:      raw.vet_number      ?? raw.vetNumber      ?? '',
    marketDomestic: raw.market_domestic ?? raw.marketDomestic ?? true,
    marketEu:       raw.market_eu       ?? raw.marketEu       ?? true,
    loadPlace:      raw.load_place      ?? raw.loadPlace      ?? '',
  }
}

export const settingsApi = {
  getCompany: () =>
    get<any>('/settings/company').then(mapCompany),
  saveCompany: (dto: CompanySettings) =>
    put<any>('/settings/company', {
      name:        dto.name,
      nip:         dto.nip,
      regon:       dto.regon,
      address:     dto.address,
      city:        dto.city,
      postal_code: dto.postalCode,
      phone:       dto.phone,
      email:       dto.email,
      vet_number:      dto.vetNumber,
      market_domestic: dto.marketDomestic,
      market_eu:       dto.marketEu,
      load_place:      dto.loadPlace,
    }).then(mapCompany),
  getDeboningYield: () =>
    get<any>('/settings/deboning-yield').then(r => Number(r.deboningYieldPct ?? 70)),
  saveDeboningYield: (pct: number) =>
    put<any>('/settings/deboning-yield', { pct }).then(r => Number(r.deboningYieldPct ?? pct)),
  // Tary wózków rozbioru (ważenie RS232): GET dostępny dla panelu hali,
  // PUT tylko biuro — ścieżka pod /deboning, nie /settings (RBAC).
  getCartTares: () =>
    get<any>('/deboning/cart-tares').then(r => (r?.cartTares ?? []) as number[]),
  saveCartTares: (tares: number[]) =>
    put<any>('/deboning/cart-tares', { cartTares: tares }).then(r => (r?.cartTares ?? []) as number[]),
  // Własna kolejność partii na pasku HMI — wspólna dla całej hali.
  // Też pod /deboning, bo /settings jest zarezerwowane dla biura (RBAC),
  // a tę kolejność ustawia operator na kiosku.
  getBatchOrder: () =>
    get<any>('/deboning/batch-order').then(r => (r?.order ?? []) as string[]),
  saveBatchOrder: (order: string[]) =>
    put<any>('/deboning/batch-order', { order }).then(r => (r?.order ?? []) as string[]),
}

// ─── Zapotrzebowanie na surowiec ──────────────────────────────
export interface RequirementLineRow {
  meatTypeId: string; meatName: string; kgMeat: number
  rawTypeId: string; rawName: string; requiresDeboning: boolean; kgRaw: number
  lineIndex?: number
}
export interface RawRequirementTotal { rawTypeId: string; rawName: string; kgRaw: number; kgMeat: number }
export interface MaterialRequirements {
  lines: RequirementLineRow[]
  totalsByRaw: RawRequirementTotal[]
  yieldPct: number
}
export interface NetShortageRow {
  rawTypeId: string; rawName: string
  kgNeededRaw: number; kgMeat: number; kgAvailable: number; kgNetShortage: number
}
export interface RequirementsSummary {
  total: RawRequirementTotal[]
  remaining: RawRequirementTotal[]
  netShortage: NetShortageRow[]
  yieldPct: number
}
export interface PreviewItem {
  qty: number; kgPerUnit: number; recipeId: string; productTypeId: string
}

function mapReqLine(r: any): RequirementLineRow {
  return {
    meatTypeId: r.meat_type_id, meatName: r.meat_name, kgMeat: Number(r.kg_meat ?? 0),
    rawTypeId: r.raw_type_id, rawName: r.raw_name,
    requiresDeboning: !!r.requires_deboning, kgRaw: Number(r.kg_raw ?? 0),
    lineIndex: r.line_index,
  }
}
const mapRawTotal = (r: any): RawRequirementTotal =>
  ({ rawTypeId: r.raw_type_id, rawName: r.raw_name, kgRaw: Number(r.kg_raw ?? 0), kgMeat: Number(r.kg_meat ?? 0) })
function mapRequirements(raw: any): MaterialRequirements {
  return {
    lines: (raw.lines ?? []).map(mapReqLine),
    totalsByRaw: (raw.totals_by_raw ?? []).map(mapRawTotal),
    yieldPct: Number(raw.yield_pct ?? 70),
  }
}
const mapNetShortage = (r: any): NetShortageRow => ({
  rawTypeId: r.raw_type_id, rawName: r.raw_name,
  kgNeededRaw: Number(r.kg_needed_raw ?? 0), kgMeat: Number(r.kg_meat ?? 0),
  kgAvailable: Number(r.kg_available ?? 0), kgNetShortage: Number(r.kg_net_shortage ?? 0),
})

export const materialRequirementsApi = {
  preview: (items: PreviewItem[]) =>
    post<any>('/client-orders/preview-requirements', {
      items: items.map(i => ({
        qty: i.qty, kg_per_unit: i.kgPerUnit,
        recipe_id: i.recipeId, product_type_id: i.productTypeId,
      })),
    }).then(mapRequirements),
  forOrder: (id: string, basis: 'total' | 'remaining' = 'total') =>
    get<any>(`/client-orders/${id}/material-requirements?basis=${basis}`).then(mapRequirements),
  summary: (): Promise<RequirementsSummary> =>
    get<any>('/client-orders/material-requirements/summary').then(raw => ({
      total: (raw.total ?? []).map(mapRawTotal),
      remaining: (raw.remaining ?? []).map(mapRawTotal),
      netShortage: (raw.net_shortage ?? []).map(mapNetShortage),
      yieldPct: Number(raw.yield_pct ?? 70),
    })),
}

// ─── Plany produkcji ──────────────────────────────────────────
// BUGFIX: Backend zwraca snake_case, frontend oczekuje camelCase
// Bez tego mapowania: totalKg=NaN, planNo=undefined, kgPerUnit=NaN
function mapPlanLine(raw: any) {
  // batch_allocation peut être un objet JSON ou une chaîne
  let batchAllocation: Record<string, any> = {}
  const ba = raw.batch_allocation ?? raw.batchAllocation
  if (ba && typeof ba === 'object') batchAllocation = ba
  else if (ba && typeof ba === 'string') { try { batchAllocation = JSON.parse(ba) } catch {} }

  return {
    id:             raw.id ?? '',
    planId:         raw.plan_id         ?? raw.planId         ?? '',
    qty:            Number(raw.qty      ?? 0),
    kgPerUnit:      Number(raw.kg_per_unit   ?? raw.kgPerUnit   ?? 0),
    totalKg:        Number(raw.total_kg      ?? raw.totalKg     ?? 0),
    productTypeId:  raw.product_type_id  ?? raw.productTypeId  ?? '',
    productTypeName:raw.product_type_name ?? raw.productTypeName ?? '',
    recipeId:       raw.recipe_id        ?? raw.recipeId        ?? '',
    recipeName:     raw.recipe_name      ?? raw.recipeName      ?? '',
    packagingId:    raw.packaging_id     ?? raw.packagingId,
    packagingName:  raw.packaging_name   ?? raw.packagingName,
    // Ile tulei zeszło już ze stanu na tej pozycji (hala zdejmuje je na
    // bieżąco). Przy zmianie rodzaju tyle samo wraca na magazyn.
    packagingUsed:  Number(raw.packaging_used ?? raw.packagingUsed ?? 0),
    seasonedBatchId:  raw.seasoned_batch_id  ?? raw.seasonedBatchId,
    seasonedBatchNo:  raw.seasoned_batch_no  ?? raw.seasonedBatchNo,
    seasonedBatchIds: raw.seasoned_batch_ids ?? raw.seasonedBatchIds ?? [],
    seasonedBatchNos: raw.seasoned_batch_nos ?? raw.seasonedBatchNos ?? [],
    batchAllocation,
    kgAssigned:     Number(raw.kg_assigned   ?? raw.kgAssigned  ?? 0),
    clientOrderId:     raw.client_order_id      ?? raw.clientOrderId,
    clientOrderNo:     raw.client_order_no      ?? raw.clientOrderNo,
    clientOrderLineId: raw.client_order_line_id ?? raw.clientOrderLineId,
    clientName:        raw.client_name          ?? raw.clientName,
    status:            raw.status               ?? 'pending',
    qtyDone:           Number(raw.qty_done   ?? raw.qtyDone   ?? 0),
    lineStatus:        (raw.line_status      ?? raw.lineStatus ?? 'PLANNED') as 'PLANNED'|'IN_PROGRESS'|'DONE',
    workerEntries:     Array.isArray(raw.worker_entries ?? raw.workerEntries)
                        ? (raw.worker_entries ?? raw.workerEntries) : [],
    progressUpdatedAt: raw.progress_updated_at ?? raw.progressUpdatedAt ?? null,
    /** Palety pozycji (plan z PROTRIMA), w kolejności użycia. */
    pallets:           Array.isArray(raw.pallets) ? raw.pallets as SeasonedPallet[] : [],
    /** PILNE — wyjazd dzień po produkcji; na górze planu i HMI (19.12.2026). */
    priorytet:         Boolean(raw.priorytet ?? false),
    /** Dzień, z którego pozycja przeszła jako niezrobiona reszta. */
    przeniesionoZ:     (raw.przeniesiono_z ?? raw.przeniesionoZ ?? null) as string | null,
  }
}

export function mapTabletEntries(raw: any): Array<{ planLineId: string; qty: number; kgPerUnit: number; workerNames: string[] }> {
  let v = raw
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { v = [] } }
  return (Array.isArray(v) ? v : []).map((e: any) => ({
    planLineId:  e.plan_line_id ?? e.planLineId ?? '',
    qty:         Number(e.qty ?? 0),
    kgPerUnit:   Number(e.kg_per_unit ?? e.kgPerUnit ?? 0),
    workerNames: Array.isArray(e.worker_names ?? e.workerNames) ? (e.worker_names ?? e.workerNames) : [],
  }))
}

function mapPlan(raw: any): any {
  return {
    id:                 raw.id          ?? '',
    planNo:             raw.plan_no     ?? raw.planNo     ?? '',
    planDate:           raw.plan_date   ?? raw.planDate   ?? '',
    totalKg:            Number(raw.total_kg    ?? raw.totalKg    ?? 0),
    totalUnits:         Number(raw.total_units ?? raw.totalUnits ?? 0),
    status:             raw.status      ?? 'draft',
    notes:              raw.notes,
    createdAt:          raw.created_at  ?? raw.createdAt  ?? '',
    tabletFinishedAt:   raw.tablet_finished_at  ?? raw.tabletFinishedAt  ?? null,
    /** Blokada palet: hala bierze tylko palety z planu (skan SP|). */
    palletGate:         Boolean(raw.pallet_gate ?? raw.palletGate ?? false),
    officeConfirmedAt:  raw.office_confirmed_at ?? raw.officeConfirmedAt ?? null,
    // Wpisy z tabletu czekające na potwierdzenie biura (office-confirm tworzy z nich wyrób gotowy).
    tabletPendingEntries: mapTabletEntries(raw.tablet_pending_entries ?? raw.tabletPendingEntries),
    lines:              (raw.lines ?? []).map(mapPlanLine),
    /** Stan etykiet i palet planu (lista planów w PROTRIMA). */
    summary:            raw.summary ? mapPlanSummary(raw.summary) : null,
    /** Po zapisie aktywnego planu: sztuki do przedruku i etykiety do wyrzucenia. */
    unitsSync:          raw.unitsSync ?? raw.units_sync ?? null,
  }
}

export interface PlanSummary {
  units: number; labelsPrinted: number; pallets: number; palletsTaken: number
  palletsReturned: number; balanceReady: boolean
}

function mapPlanSummary(r: any): PlanSummary {
  return {
    units: Number(r.units ?? 0), labelsPrinted: Number(r.labelsPrinted ?? 0),
    pallets: Number(r.pallets ?? 0), palletsTaken: Number(r.palletsTaken ?? 0),
    palletsReturned: Number(r.palletsReturned ?? 0), balanceReady: Boolean(r.balanceReady),
  }
}

/** Paleta mięsa przyprawionego (`pallet_out` serwera). */
export interface SeasonedPallet {
  id: string; qr: string; palletNo: number | null; batchNo: string
  recipeId: string; recipeName: string; seasonedMeatId: string | null
  kgWeighed: number; status: 'in_cold' | 'on_hall' | 'closed'
  isRemainder: boolean; parentId: string | null; parentPalletNo?: number | null
  labelPrintedAt: string | null; noLabel?: boolean; takenAt: string | null; takenBy: string
  takenPlanId: string | null; returnedAt: string | null; kgReturned: number | null
  mixedAt?: string | null; kgTheory?: number | null; expiryDate?: string | null
  materialTypeId?: string; materialName?: string; planIds?: string[]
  /** Tylko w pozycji planu: miejsce palety w kolejności (1…). */
  position?: number
}

/** Wiersz bilansu partii (plan albo zakres dat). */
export interface BalanceRow {
  planId: string; planNo: string; planDate: string; batchNo: string
  recipeId: string; recipeName: string; kgTheory: number | null
  kgIn: number; kgGoods: number; kgReturned: number; kgLoss: number; lossPct: number
}

export interface BalanceRange {
  rows: BalanceRow[]
  days: Array<{ date: string; kgIn: number; kgLoss: number; lossPct: number }>
  recipes: Array<{ recipeId: string; recipeName: string; kgIn: number; kgLoss: number; lossPct: number }>
}

/** Sztuka planu do druku etykiety (GET /finished-units/for-plan). */
export interface UnitForLabel {
  id: string; qrCode: string; qrSeq: number; planLineId: string; linePosition: number
  batchNo: string; recipeName: string; productTypeName: string; packagingName: string
  clientName: string; weightKg: number; producedDate: string; status: string
  labelPrintedAt: string | null
  /** Projektor etykiet: dobór szablonu i termin (data produkcji + dni z receptury). */
  clientId?: string; productTypeId?: string; recipeId?: string; shelfLifeDays?: number
}

// ─── Projektor etykiet kebabów (PROTRIMA, 27.11.2026) ─────────────────────
export type LabelFieldKind =
  | 'weight' | 'batch' | 'prod_date' | 'freeze_date' | 'best_before' | 'org_code' | 'qr'
  | 'client' | 'recipe' | 'product_type' | 'unit_no' | 'static_text' | 'box'
export type LabelFont = 'arial' | 'times' | 'courier'
/** Pole etykiety; wymiary w mm (lewy-górny róg), tekst w pt. */
export interface LabelField {
  id: string; kind: LabelFieldKind; xMm: number; yMm: number
  wMm?: number; hMm?: number; font?: LabelFont; sizePt?: number; bold?: boolean
  align?: 'L' | 'C' | 'R'; rotation?: 0 | 90 | 180 | 270; text?: string; qrMm?: number
  fill?: 'none' | 'white'; thickMm?: number
}
export interface LabelDesignSummary {
  id: string; name: string; clientId: string; productTypeId: string; recipeId: string
  clientName: string; productTypeName: string; recipeName: string; printMode: 'a4' | 'zebra'; active: boolean
  widthMm: number; heightMm: number; labelsPerSheet: number; sourceName: string; updatedAt: string | null; updatedBy: string
}
export interface LabelDesign {
  id?: string; name: string; clientId: string; productTypeId: string; recipeId: string
  printMode: 'a4' | 'zebra'
  backgroundPdf?: string; backgroundPng?: string; backgroundZpl?: string
  widthMm: number; heightMm: number; dpi: number; sourceName?: string
  labelsPerSheet: 1 | 2; slotOffset: { dxMm: number; dyMm: number }
  calibration: { dxMm: number; dyMm: number; scale: number }
  fields: LabelField[]; slot2Fields: Record<string, LabelField>
  clientName?: string; updatedAt?: string | null; updatedBy?: string
}
export interface PrnImport {
  language: 'epl' | 'zpl'; widthDots: number; heightDots: number; widthMm: number; heightMm: number
  backgroundPng: string; backgroundZpl: string; warnings: string[]
}
export type DesignsForPlan = Record<string, { designId: string; name: string; printMode: 'a4' | 'zebra' } | null>

export const labelDesignsApi = {
  list: () => get<{ data: LabelDesignSummary[] }>('/label-designs').then(r => r.data ?? []),
  get: (id: string) => get<LabelDesign>(`/label-designs/${encodeURIComponent(id)}`),
  save: (d: LabelDesign) => put<{ id: string; revision: number }>('/label-designs', d),
  remove: (id: string) => del<{ ok: boolean }>(`/label-designs/${encodeURIComponent(id)}`),
  forPlan: (planId: string) => get<DesignsForPlan>(`/label-designs/for-plan/${encodeURIComponent(planId)}`),
  importPrn: async (file: File, rolka?: { widthMm: number; heightMm: number }): Promise<PrnImport> => {
    if (!file.size || file.size > 4 * 1024 * 1024) throw new Error('Plik jest pusty albo większy niż 4 MB')
    const body = new FormData()
    body.append('file', file)
    const q = rolka ? `?roll_width_mm=${rolka.widthMm}&roll_height_mm=${rolka.heightMm}` : ''
    const token = tokenStore.get()
    const res = await fetch(`${BASE}/label-designs/import-prn${q}`, { method: 'POST', body, headers: token ? { Authorization: `Bearer ${token}` } : {} })
    if (!res.ok) {
      const error = await res.json().catch(() => ({ detail: res.statusText }))
      throw new Error(typeof error.detail === 'string' ? error.detail : `Nie udało się wczytać pliku (HTTP ${res.status})`)
    }
    return res.json()
  },
}

// ─── Operatorzy stanowiska (bez tokenu — kiosk pyta przed zalogowaniem) ───
export const operatorsApi = {
  forDepartment: (department: string) =>
    get<{ id: string; name: string }[]>(`/auth/operators?department=${encodeURIComponent(department)}`),
}

// ─── Konto biura: zmiana własnego hasła (też wymuszona flagą must_change_password) ───
export const kontoApi = {
  zmienHaslo: (oldPassword: string, newPassword: string) =>
    post<{ ok: boolean }>('/auth/change-password', { old_password: oldPassword, new_password: newPassword }),
}

// ─── Materiały dnia produkcyjnego (folia stretch) ─────────────
export interface DayMaterialMove { kind: 'pobranie' | 'zwrot'; qty: number; at: string; by: string }
export interface DayMaterial {
  packagingId: string
  name: string
  unit: string
  pobrane: number
  zwrocone: number
  zuzyte: number
  moves: DayMaterialMove[]
}

function mapDayMaterial(r: any): DayMaterial {
  return {
    packagingId: r.packaging_id ?? r.packagingId ?? '',
    name:        r.name ?? '',
    unit:        r.unit ?? '',
    pobrane:     Number(r.pobrane ?? 0),
    zwrocone:    Number(r.zwrocone ?? 0),
    zuzyte:      Number(r.zuzyte ?? 0),
    moves:       (r.moves ?? []).map((m: any) => ({
      kind: m.kind, qty: Number(m.qty ?? 0), at: m.at ?? '', by: m.by ?? '',
    })),
  }
}

// ─── Foliowanie (kilogramy foliowczyków per dzień) ────────────
export interface WrappingEntry { workerId: string; workerName: string; kg: number; by?: string }

export const wrappingApi = {
  forDay: (date: string) =>
    get<WrappingEntry[]>(`/production-wrapping?date=${encodeURIComponent(date)}`)
      .then(r => (Array.isArray(r) ? r : [])),
  /** Zapis nadpisuje wpis osoby na ten dzień; 0 kg usuwa. */
  save: (workDate: string, entries: { workerId: string; workerName: string; kg: number }[], by = '') =>
    post<{ ok: boolean; entries: number }>('/production-wrapping', { workDate, entries, by }),
}

export const dayMaterialsApi = {
  forDay: (date: string) =>
    get<any[]>(`/production-day-materials?date=${encodeURIComponent(date)}`)
      .then(r => (Array.isArray(r) ? r : []).map(mapDayMaterial)),
  /** Pobranie z magazynu — stan schodzi od razu. */
  take: (workDate: string, packagingId: string, qty: number, by = '') =>
    post<{ ok: boolean }>('/production-day-materials/take', { workDate, packagingId, qty, by }),
  /** Zwrot niewykorzystanego przy zamykaniu dnia. */
  giveBack: (workDate: string, packagingId: string, qty: number, by = '') =>
    post<{ ok: boolean }>('/production-day-materials/return', { workDate, packagingId, qty, by }),
}

export const productionPlansApi = {
  list:         () => get<any[]>('/production-plans').then(r => r.map(mapPlan)),
  byId:         (id: string) => get<any>(`/production-plans/${id}`).then(mapPlan),
  create:       (dto: CreateProductionPlanDto) => post<any>('/production-plans', toSnake(dto)).then(mapPlan),
  update:       (id: string, dto: CreateProductionPlanDto) => put<any>(`/production-plans/${id}`, toSnake(dto)).then(mapPlan),
  /** Usuń plan, którego hala jeszcze nie zaczęła (szkic albo aktywny bez
   *  wyprodukowanej sztuki). Rezerwacje mięsa wracają do puli. */
  remove: (id: string) => del<{ ok: boolean }>(`/production-plans/${id}`),
  updateStatus: (id: string, status: string) => patch<void>(`/production-plans/${id}/status`, { status }),
  updateLineProgress: (
    planId: string,
    lineId: string,
    body: { qtyDone: number; lineStatus: 'PLANNED'|'IN_PROGRESS'|'DONE';
            workerEntries: { workerId: string; workerName: string; pieces: number; addedAt: string }[] },
  ) => patch<any>(`/production-plans/${planId}/lines/${lineId}/progress`, {
    qty_done: body.qtyDone,
    line_status: body.lineStatus,
    worker_entries: body.workerEntries,
  }),
  /** Przepisanie sztuk z jednego pracownika na drugiego (pomyłka operatora).
   *  Postęp pozycji się nie zmienia — zmienia się tylko przypisanie pracy. */
  moveLinePieces: (
    planId: string, lineId: string,
    body: { fromWorkerId: string; toWorkerId: string; toWorkerName?: string; pieces: number; by?: string },
  ) => post<{ ok: boolean; moved?: number; unchanged?: boolean }>(
    `/production-plans/${planId}/lines/${lineId}/move-pieces`, body),
  /** Zmiana tulei pozycji z hali (np. METAL 65 → KARTON 65).
   *  Tuleje już zdjęte ze stanu wracają na magazyn, nowe schodzą. */
  changeLinePackaging: (planId: string, lineId: string, packagingId: string) =>
    patch<{ ok: boolean; moved?: number; unchanged?: boolean }>(
      `/production-plans/${planId}/lines/${lineId}/packaging`, { packagingId }),
  /** Przerwy zmiany — zapisywane na serwerze, bo ekran gubił je przy odświeżeniu. */
  startBreak: (planId: string) => post<{ ok: boolean }>(`/production-plans/${planId}/breaks/start`, {}),
  endBreak:   (planId: string) => post<{ ok: boolean }>(`/production-plans/${planId}/breaks/end`, {}),
  breaks:     (planId: string) =>
    get<{ id: string; startedAt: string; endedAt: string | null }[]>(`/production-plans/${planId}/breaks`),
  tabletFinish:  (planId: string, entries: any[]) =>
    post<any>(`/production-plans/${planId}/tablet-finish`, { entries }),
  tabletReopen:  (planId: string) =>
    post<any>(`/production-plans/${planId}/tablet-reopen`, {}),
  officeConfirm: (planId: string) =>
    post<any>(`/production-plans/${planId}/office-confirm`, {}),
  /** Bilans partii planu (palety → wyroby → końcówki → strata). */
  balance: (planId: string) =>
    get<{ data: any[] } | any[]>(`/production-plans/${planId}/balance`)
      .then((r: any) => (Array.isArray(r) ? r : r?.data ?? [])),
  /** Blokada palet w planie — tylko w szkicu. */
  setPalletGate: (planId: string, enabled: boolean) =>
    patch<any>(`/production-plans/${planId}/pallet-gate`, { enabled }),
  /** Powtórz bilans partii, gdy przy potwierdzeniu wrócił `balanceError`. */
  settleBalance: (planId: string) =>
    post<any>(`/production-plans/${planId}/settle-balance`, {}),
  /** Straty mięsa za zakres dat planów (partie, dni, receptury). */
  balanceRange: (from: string, to: string) =>
    get<BalanceRange>(`/production-plans/balance-range?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
}

// ─── Palety mięsa przyprawionego (wywóz na halę, zwrot końcówki) ───
export const seasonedPalletsApi = {
  list: (status?: string, planId?: string) => {
    const q = new URLSearchParams()
    if (status) q.set('status', status)
    if (planId) q.set('plan_id', planId)
    const qs = q.toString()
    return get<any>(`/seasoned-pallets${qs ? `?${qs}` : ''}`)
      .then((r: any) => (Array.isArray(r) ? r : r?.data ?? []))
  },
  /** `planId` — plan widoczny na tablecie; paleta musi należeć do niego. */
  take: (code: string, workerName?: string, planId?: string) =>
    post<any>('/seasoned-pallets/take', { code, workerName: workerName ?? '', planId: planId ?? null }),
  return: (code: string, kg: number) =>
    post<any>('/seasoned-pallets/return', { code, kg }),
  /** Biuro wydrukowało etykiety palet/końcówek z QR. */
  markLabelsPrinted: (ids: string[]) =>
    post<{ marked: number }>('/seasoned-pallets/label-printed', { ids }),
}

// ─── Tempo produkcji (prognoza zakończenia) ──────────────────
export interface ProductionRates {
  seed: number
  global: number
  plannedBreakMinutes: number
  byRecipe: Record<string, number>
}

export const productionRatesApi = {
  current: () => get<ProductionRates>('/production-rates'),
}

// ─── Day closures ────────────────────────────────────────────
export interface DayClosure {
  id: string
  closureDate: string
  section: 'rozbior' | 'masownia' | 'produkcja'
  closedAt: string
  closedBy: string
  notes: string
}

function mapDayClosure(r: any): DayClosure {
  return {
    id:          r.id ?? '',
    closureDate: r.closure_date ?? r.closureDate ?? '',
    section:     (r.section ?? '') as DayClosure['section'],
    closedAt:    r.closed_at ?? r.closedAt ?? '',
    closedBy:    r.closed_by ?? r.closedBy ?? '',
    notes:       r.notes ?? '',
  }
}

export const dayClosuresApi = {
  listToday: () =>
    get<any[]>('/day-closures').then(r => (Array.isArray(r) ? r : []).map(mapDayClosure)),
  close: (section: DayClosure['section'], notes = '', closedBy = '') =>
    post<any>('/day-closures', { section, notes, closed_by: closedBy }).then(mapDayClosure),
  reopen: (section: DayClosure['section']) =>
    del<{ ok: boolean }>(`/day-closures/${section}`),
}

// ─── Mięso przyprawione ───────────────────────────────────────
// ─── Mięso przyprawione ───────────────────────────────────────
// BUGFIX: Backend nie zwracał rawBatchNos, meatLots, slaughterDates itp.
// → biały ekran na stronie magazynu + NaN w planowaniu produkcji
function mapSeasonedMeat(raw: any): SeasonedMeatBatch {
  const meatLots = (raw.meat_lots ?? raw.meatLots ?? []).map((l: any) => ({
    meatLotId:  l.meat_lot_id  ?? l.meatLotId  ?? l.id ?? '',
    meatLotNo:  l.meat_lot_no  ?? l.meatLotNo  ?? l.lot_no ?? '',
    rawBatchId: l.raw_batch_id ?? l.rawBatchId ?? '',
    rawBatchNo: l.raw_batch_no ?? l.rawBatchNo ?? '',
    kgPlanned:  Number(l.kg_planned ?? l.kgPlanned ?? 0),
    kgActual:   Number(l.kg_actual  ?? l.kgActual  ?? 0),
    expiryDate: String(l.expiry_date ?? l.expiryDate ?? ''),
  }))

  return {
    id:             raw.id,
    batchNo:        raw.batch_no        ?? raw.batchNo        ?? '',
    recipeName:     raw.recipe_name     ?? raw.recipeName     ?? '',
    recipeId:       raw.recipe_id       ?? raw.recipeId       ?? '',
    mixingOrderNo:  raw.mixing_order_no ?? raw.mixingOrderNo  ?? '',
    mixingOrderId:  raw.mixing_order_id ?? raw.mixingOrderId  ?? '',
    kgProduced:     Number(raw.kg_produced  ?? raw.kgProduced  ?? 0),
    kgAvailable:    Number(raw.kg_available ?? raw.kgAvailable ?? 0),
    kgUsed:         Number(raw.kg_used      ?? raw.kgUsed      ?? 0),
    kgReserved:     Number(raw.kg_reserved  ?? raw.kgReserved  ?? 0),
    materialTypeId: raw.material_type_id ?? raw.materialTypeId ?? '',
    materialName:   raw.material_name    ?? raw.materialName   ?? '',
    kgFree:         Number(
      raw.kg_free ?? raw.kgFree
      ?? (Number(raw.kg_available ?? raw.kgAvailable ?? 0)
          - Number(raw.kg_reserved  ?? raw.kgReserved  ?? 0))
    ),
    machineId:      raw.machine_id      ?? raw.machineId,
    meatLots,
    rawBatchIds:    raw.raw_batch_ids   ?? raw.rawBatchIds    ?? [],
    rawBatchNos:    raw.raw_batch_nos   ?? raw.rawBatchNos    ??
                    [...new Set(meatLots.map((l: any) => l.rawBatchNo).filter(Boolean))],
    deboningEntryIds:  raw.deboning_entry_ids  ?? raw.deboningEntryIds  ?? [],
    supplierIds:       raw.supplier_ids        ?? raw.supplierIds        ?? [],
    slaughterDates:    raw.slaughter_dates     ?? raw.slaughterDates     ?? [],
    productTypeId:     raw.product_type_id     ?? raw.productTypeId,
    productTypeName:   raw.product_type_name   ?? raw.productTypeName,
    status:            raw.status              ?? 'available',
    completedAt:       String(raw.completed_at ?? raw.completedAt ?? raw.created_at ?? ''),
    expiryDate:        String(raw.expiry_date  ?? raw.expiryDate  ?? ''),
    notes:             raw.notes,
  } as SeasonedMeatBatch
}

// Karta 2.5.1 — ZALECENIE PRODUKCYJNE (raport z realizacji produkcji)
export const productionReportsApi = {
  days: (limit = 60) => get<any[]>(`/zalecenia-produkcyjne?limit=${limit}`),
  card: (planDate: string, recipeId: string) =>
    get<any>(`/zalecenia-produkcyjne/${planDate}/${recipeId}`),
}

export const seasonedMeatApi = {
  list: () =>
    get<any>('/seasoned-meat').then(r => {
      const items = Array.isArray(r) ? r : (Array.isArray(r?.data) ? r.data : [])
      return items.map(mapSeasonedMeat)
    }),
  all: () =>
    get<any[]>('/seasoned-meat/all').then(r =>
      (Array.isArray(r) ? r : []).map(mapSeasonedMeat)
    ),
  byId:            (id: string) =>
    get<any>(`/seasoned-meat/${id}`).then(mapSeasonedMeat),
  // createFromOrder usunięty — backend zwraca 410, właściwy flow to
  // mixingOrdersApi.finishSession (PATCH /api/mixing-orders/{id}/finish-session).
  getFullTrace: (id: string) => get<any>(`/seasoned-meat/${id}/trace`),
  // Ręczna korekta/zamknięcie partii (uzgodnienie teoria↔fizyka). close=true
  // zamyka do 0 (spisanie resztki); inaczej ustawia realną wagę (np. 119→120).
  reconcile: (id: string, opts: { targetKg?: number; reason?: string; close?: boolean }) =>
    post<any>(`/seasoned-meat/${id}/reconcile`, opts).then(mapSeasonedMeat),

  // ── Zamknięcie dnia produkcji (grupa receptura+dzień, ścinki/straty) ──
  productionDays: (day: string) =>
    get<any[]>(`/seasoned-meat/production-days?day=${encodeURIComponent(day)}`),
  reconcileDay: (opts: { recipeId: string; productionDay: string; actualKg: number; reason?: string }) =>
    post<any>('/seasoned-meat/production-days/reconcile', opts),
  productionDayHistory: (limit = 100) =>
    get<any[]>(`/seasoned-meat/production-days/history?limit=${limit}`),
}

// ─── Zlecenia masowania ───────────────────────────────────────
// BUGFIX: Backend zwraca snake_case, frontend oczekuje camelCase
// Brak tego mapowania powodował NaN kg w liście zleceń i crash tabletu masowania
function mapMixingOrderMeatLot(raw: any) {
  return {
    meatLotId:   raw.meat_lot_id   ?? raw.meatLotId   ?? '',
    meatLotNo:   raw.meat_lot_no   ?? raw.meatLotNo   ?? '',
    rawBatchId:  raw.raw_batch_id  ?? raw.rawBatchId  ?? '',
    rawBatchNo:  raw.raw_batch_no  ?? raw.rawBatchNo  ?? '',
    materialTypeId: raw.material_type_id ?? raw.materialTypeId ?? '',
    materialName:   raw.material_name   ?? raw.materialName   ?? '',
    supplierName:   raw.supplier_name   ?? raw.supplierName   ?? '',
    kgPlanned:   Number(raw.kg_planned  ?? raw.kgPlanned  ?? 0),
    kgActual:    Number(raw.kg_actual   ?? raw.kgActual   ?? 0),
    expiryDate:  raw.expiry_date   ?? raw.expiryDate  ?? '',
  }
}

function mapMixingOrderStep(raw: any) {
  return {
    stepNo:         Number(raw.step_no          ?? raw.stepNo          ?? 0),
    ingredientId:   raw.ingredient_id           ?? raw.ingredientId    ?? '',
    ingredientName: raw.ingredient_name         ?? raw.ingredientName  ?? '',
    unit:           raw.unit                    ?? 'kg',
    qtyRequired:    Number(raw.qty_required     ?? raw.qtyRequired     ?? 0),
    qtyConfirmed:   raw.qty_confirmed !== undefined
                      ? Number(raw.qty_confirmed ?? raw.qtyConfirmed)
                      : undefined,
    confirmed:      raw.confirmed               ?? false,
    isUnlimited:    raw.is_unlimited            ?? raw.isUnlimited     ?? false,
  }
}

function mapMixingSession(raw: any) {
  return {
    sessionId:   raw.session_id  ?? raw.sessionId  ?? '',
    machineId:   raw.machine_id  ?? raw.machineId,
    kgMeat:      Number(raw.kg_meat   ?? raw.kgMeat   ?? 0),
    kgOutput:    Number(raw.kg_output ?? raw.kgOutput ?? 0),
    startedAt:   raw.started_at  ?? raw.startedAt  ?? '',
    completedAt: raw.completed_at ?? raw.completedAt ?? '',
    batchNo:     raw.batch_no    ?? raw.batchNo,
  }
}

function mapMixingOrder(raw: any): MixingOrder {
  return {
    id:             raw.id,
    orderNo:        raw.order_no         ?? raw.orderNo         ?? '',
    productTypeId:  raw.product_type_id  ?? raw.productTypeId,
    productTypeName:raw.product_type_name ?? raw.productTypeName,
    materialTypeId: raw.material_type_id  ?? raw.materialTypeId,
    materialName:   raw.material_name     ?? raw.materialName,
    recipeId:       raw.recipe_id        ?? raw.recipeId        ?? '',
    recipeName:     raw.recipe_name      ?? raw.recipeName      ?? '',
    meatKg:         Number(raw.meat_kg          ?? raw.meatKg          ?? 0),
    kgDone:         Number(raw.kg_done          ?? raw.kgDone          ?? 0),
    kgRemaining:    Number(raw.kg_remaining     ?? raw.kgRemaining     ?? raw.meat_kg ?? raw.meatKg ?? 0),
    plannedOutputKg:Number(raw.planned_output_kg ?? raw.plannedOutputKg ?? 0),
    meatLots:       (raw.meat_lots ?? raw.meatLots ?? []).map(mapMixingOrderMeatLot),
    machineId:      raw.machine_id       ?? raw.machineId,
    steps:          (raw.steps ?? []).map(mapMixingOrderStep),
    status:         raw.status           ?? 'planned',
    daySeq:         Number(raw.day_seq   ?? raw.daySeq          ?? 0),
    notes:          raw.notes,
    createdAt:      raw.created_at       ?? raw.createdAt       ?? '',
    startedAt:      raw.started_at       ?? raw.startedAt,
    completedAt:    raw.completed_at     ?? raw.completedAt,
    kgInMachine:    Number(raw.kgInMachine ?? raw.kg_in_machine ?? 0),
    sessions:       (raw.sessions ?? []).map(mapMixingSession),
  } as MixingOrder
}

export const mixingOrdersApi = {
  list:              (status?: string) =>
    get<any[]>(`/mixing-orders${status ? `?status=${status}` : ''}`)
      .then(r => (Array.isArray(r) ? r : (r as any).data ?? []).map(mapMixingOrder)),
  byId:              (id: string) =>
    get<any>(`/mixing-orders/${id}`).then(mapMixingOrder),
  // Plan masowania dla danego dnia (domyślnie dziś): kolejka 1→n + rev
  // (wykrywanie zmian planu na panelu)
  dayPlan:           (date?: string) =>
    get<any>(`/mixing-orders/day-plan${date ? `?date=${date}` : ''}`).then(r => ({
      items: (r?.items ?? []).map(mapMixingOrder),
      rev:   r?.rev ?? '',
      planDate: r?.plan_date ?? r?.planDate ?? date ?? '',
    })),
  saveDayPlan:       (items: {
    id?: string
    recipeId: string
    meatKg: number
    seq: number
    meatLots: { meatLotId: string; kgPlanned: number }[]
    /** Uwagi dla operatora. `undefined` = nie ruszaj (stary ekran), '' = skasuj. */
    notes?: string
    /** Rodzaj mięsa pozycji (udko / filet), zanim dobierzesz partie. */
    materialTypeId?: string
  }[], date?: string) =>
    put<any>('/mixing-orders/day-plan', {
      date,
      items: items.map(i => ({
        id: i.id,
        recipeId: i.recipeId,
        meatKg: i.meatKg,
        seq: i.seq,
        ...(i.notes !== undefined ? { notes: i.notes } : {}),
        ...(i.materialTypeId ? { materialTypeId: i.materialTypeId } : {}),
        meatLots: i.meatLots.map(l => ({
          meatLotId: l.meatLotId,
          kgPlanned: l.kgPlanned,
        })),
      })),
    }).then(r => ({
      items: (r?.items ?? []).map(mapMixingOrder),
      rev:   r?.rev ?? '',
      planDate: r?.plan_date ?? r?.planDate ?? date ?? '',
    })),
  create:            (dto: CreateMixingOrderDto) =>
    post<any>('/mixing-orders', {
      product_type_id: dto.productTypeId,
      recipe_id:       dto.recipeId,
      meat_kg:         dto.meatKg,
      notes:           dto.notes,
      meat_lots:       dto.meatLots.map(l => ({
        meat_lot_id: l.meatLotId,
        kg_planned:  l.kgPlanned,
      })),
    }).then(mapMixingOrder),
  start:             (id: string, dto: any) =>
    patch<any>(`/mixing-orders/${id}/start`, toSnake(dto)).then(mapMixingOrder),
  replaceMeatLots: (id: string, lots: { meatLotId: string; kgPlanned: number }[]) =>
    patch<any>(`/mixing-orders/${id}/meat-lots`, {
      meat_lots: lots.map(l => ({ meat_lot_id: l.meatLotId, kg_planned: l.kgPlanned })),
    }).then(mapMixingOrder),
  allocateToMachine: (id: string, m: MachineId, kg: number) =>
    patch<any>(`/mixing-orders/${id}/allocate`, { machine_id: m, kg }).then(mapMixingOrder),
  confirmStep:   (id: string, dto: any) =>
    patch<any>(`/mixing-orders/${id}/confirm-step`, toSnake(dto)).then(mapMixingOrder),
  finishSession: (id: string, kg: number, batchNo: string, lotAllocations?: any[]) =>
    patch<any>(`/mixing-orders/${id}/finish-session`, {
      kg_actual: kg,
      batch_no: batchNo || '',
      lot_allocations: lotAllocations ?? [],
    }).then(mapMixingOrder),
  undoConfirm: (id: string) =>
    patch<any>(`/mixing-orders/${id}/undo-confirm`, {}).then(mapMixingOrder),
  confirm:     (id: string) =>
    patch<any>(`/mixing-orders/${id}/confirm`, {}).then(mapMixingOrder),
  autoApprove: (id: string) =>
    patch<any>(`/mixing-orders/${id}/auto-approve`, {}).then(mapMixingOrder),
  cancel:      (id: string) =>
    patch<any>(`/mixing-orders/${id}/cancel`, {}).then(mapMixingOrder),
  /** Potrzeby masowania z otwartych zamówień, per receptura (PROTRIMA). */
  demand:      (date?: string) =>
    get<{ planDate: string; items: MixingDemandRow[] }>(`/mixing-orders/demand${date ? `?date=${date}` : ''}`),
  /** Niewykonane zlecenia z minionych dni — trzymają rezerwacje mięsa. */
  stale:       () =>
    get<any[]>('/mixing-orders/stale').then(r => (Array.isArray(r) ? r : []).map(o => ({
      ...mapMixingOrder(o), planDate: String(o.planDate ?? ''), reservedKg: Number(o.reservedKg ?? 0),
    }) as StaleMixingOrder)),
  /** Przenieś niewykonane zlecenie (z rezerwacjami mięsa) na inny dzień. */
  move:        (id: string, date: string) =>
    patch<any>(`/mixing-orders/${id}/move`, { date }).then(mapMixingOrder),
}

export interface MixingDemandRow {
  recipeId: string
  recipeName: string
  /** Każde mięso masuje się osobno — mix ma wiersz na udko i wiersz na filet. */
  materialTypeId?: string
  materialName?: string
  /** false = dodatek do mixu: tyle kg, ile trzeba, bez zaokrąglania do 200. */
  pelneWsady?: boolean
  /** Niezrobiona część otwartych zamówień (kg wyrobu = kg półproduktu). */
  orderedKg: number
  seasonedFreeKg: number
  productionPlanKg: number
  plannedMixingKg: number
  plannedMixingThisDayKg: number
  missingOutputKg: number
  missingMeatKg: number
  nearestDelivery: string | null
  orders: Array<{ id: string; orderNo: string; clientName: string; deliveryDate: string | null; kg: number }>
}
export type StaleMixingOrder = MixingOrder & { planDate: string; reservedKg: number }

// ─── Blokady maszyn ───────────────────────────────────────────
function mapMachineLock(raw: any): MachineLock {
  return {
    machineId: raw.machine_id ?? raw.machineId,
    orderId:   raw.order_id   ?? raw.orderId   ?? '',
    orderNo:   raw.order_no   ?? raw.orderNo   ?? '',
    lockedAt:  raw.locked_at  ?? raw.lockedAt  ?? '',
    // Backend używa expires_at, frontend oczekuje unlocksAt
    unlocksAt: raw.unlocks_at ?? raw.unlocksAt ?? raw.expires_at ?? '',
  } as MachineLock
}

export const machineLockApi = {
  list:     () =>
    get<any[]>('/machine-locks')
      .then(r => (Array.isArray(r) ? r : []).map(mapMachineLock)),
  lock:     (m: MachineId, orderId: string, orderNo: string, mins: number) =>
    post<any>('/machine-locks', { machine_id: m, order_id: orderId, order_no: orderNo, minutes: mins })
      .then(mapMachineLock),
  unlock:   (m: MachineId) => del<void>(`/machine-locks/${m}`),
  isLocked: (m: MachineId) => get<{ locked: boolean }>(`/machine-locks/${m}`),
}

// ─── Logi systemowe ───────────────────────────────────────────
export const systemLogsApi = {
  list: () => get<any[]>('/system-logs'),
}

export const rawBatchHistoryApi = {
  forBatch: (id: string) => get<any[]>(`/raw-batches/${id}/history`),
  all:      () => get<any[]>('/batch-history'),
}

// ─── Wyroby gotowe ────────────────────────────────────────────
// BUGFIX: Backend zwraca snake_case, frontend oczekuje camelCase
function mapFinishedGoodsSession(raw: any) {
  return {
    qty:             Number(raw.qty             ?? 0),
    kgPerUnit:       Number(raw.kg_per_unit     ?? raw.kgPerUnit     ?? 0),
    totalKg:         Number(raw.total_kg        ?? raw.totalKg       ?? 0),
    seasonedBatchNos: raw.seasoned_batch_nos    ?? raw.seasonedBatchNos ?? [],
    workerNames:     raw.worker_names           ?? raw.workerNames    ?? [],
    addedAt:         raw.added_at               ?? raw.addedAt        ?? '',
  }
}

function mapFinishedGoodsItem(raw: any): FinishedGoodsItem {
  return {
    id:              raw.id,
    batchNo:         raw.batch_no           ?? raw.batchNo           ?? '',
    planNo:          raw.plan_no            ?? raw.planNo            ?? '',
    productTypeId:   raw.product_type_id    ?? raw.productTypeId     ?? '',
    productTypeName: raw.product_type_name  ?? raw.productTypeName   ?? '',
    recipeId:        raw.recipe_id          ?? raw.recipeId          ?? '',
    recipeName:      raw.recipe_name        ?? raw.recipeName        ?? '',
    packagingId:     raw.packaging_id       ?? raw.packagingId,
    packagingName:   raw.packaging_name     ?? raw.packagingName,
    clientName:      raw.client_name        ?? raw.clientName,
    clientOrderNo:   raw.client_order_no    ?? raw.clientOrderNo,
    qty:             Number(raw.qty         ?? 0),
    kgPerUnit:       Number(raw.kg_per_unit ?? raw.kgPerUnit         ?? 0),
    totalKg:         Number(raw.total_kg    ?? raw.totalKg           ?? 0),
    qtyAvailable:    Number(raw.qty_available ?? raw.qtyAvailable    ?? 0),
    qtyShipped:      Number(raw.qty_shipped   ?? raw.qtyShipped      ?? 0),
    producedDate:    raw.produced_date      ?? raw.producedDate      ?? '',
    producedBy:      raw.produced_by        ?? raw.producedBy        ?? [],
    seasonedBatchNos: raw.seasoned_batch_nos ?? raw.seasonedBatchNos ?? [],
    createdAt:       raw.created_at         ?? raw.createdAt         ?? '',
    subEntries:      (raw.sub_entries ?? raw.subEntries ?? []).map(mapFinishedGoodsSession),
  } as any
}

export const finishedGoodsApi = {
  /** Korekta rodzaju na wierszu magazynu — działa, dopóki nic nie wyjechało. */
  zmienRodzaj: (goodsId: string, productTypeId: string) =>
    patch<{ id: string; productTypeId: string; productTypeName: string; poprzedni: string }>(
      `/finished-goods/${encodeURIComponent(goodsId)}/rodzaj?product_type_id=${encodeURIComponent(productTypeId)}`, {}),
  /** Korekta receptury — bliźniak korekty rodzaju, ta sama zasada. */
  zmienRecepture: (goodsId: string, recipeId: string) =>
    patch<{ id: string; recipeId: string; recipeName: string; poprzednia: string }>(
      `/finished-goods/${encodeURIComponent(goodsId)}/receptura?recipe_id=${encodeURIComponent(recipeId)}`, {}),
  list: async () => {
    const items = await get<any[]>('/finished-goods')
    return items.map(mapFinishedGoodsItem)
  },
  create: (dto: any) => post<FinishedGoodsItem>('/finished-goods', toSnake(dto)),
  /** Kilka wyrobów naraz — backend zapisuje je JEDNĄ transakcją, więc błąd
   *  na trzeciej pozycji cofa całość zamiast zostawiać połowę dnia. */
  createBulk: (items: any[]) => post<any[]>('/finished-goods/bulk', items.map(toSnake)),
  finishProductionDay: (planId: string, entries: any[]) =>
    post<any>('/finished-goods/finish-day', { plan_id: planId, entries: entries.map(toSnake) }),
}

// ─── Karton magazynowy (jednostka pakowa bez zamówienia) ──────────
export interface StockCartonLine {
  id: string
  recipeId: string
  recipeName: string
  productTypeId: string
  productTypeName: string
  packagingId: string
  packagingName: string
  kgPerUnit: number
  targetQty: number
  packedQty: number
}

export interface StockCarton {
  id: string
  cartonNo: number | null
  /** Odbiorca kartonu — po id kartoteka daje jego własne nazwy receptur. */
  clientId: string
  clientName: string
  /** Skład kartonu (pozycje). Karton jednorodny = jedna pozycja. */
  lines: StockCartonLine[]
  /** Nazwa pierwszej pozycji — skrótowy podpis kartonu w listach. */
  recipeName: string
  productTypeName: string
  packagingName: string
  kgPerUnit: number
  targetQty: number
  packedQty: number
  status: string
  /** Zamówienie, do którego biuro przypięło karton (PROTRIMA pokazuje je na liście kartonów). */
  linkedOrderId?: string
  linkedOrderNo?: string
  createdAt?: string
}

function mapStockCartonLine(l: any): StockCartonLine {
  return {
    id: l.id ?? '',
    recipeId: l.recipe_id ?? l.recipeId ?? '',
    recipeName: l.recipe_name ?? l.recipeName ?? '',
    productTypeId: l.product_type_id ?? l.productTypeId ?? '',
    productTypeName: l.product_type_name ?? l.productTypeName ?? '',
    packagingId: l.packaging_id ?? l.packagingId ?? '',
    packagingName: l.packaging_name ?? l.packagingName ?? '',
    kgPerUnit: Number(l.kg_per_unit ?? l.kgPerUnit ?? 0),
    targetQty: Number(l.target_qty ?? l.targetQty ?? 0),
    packedQty: Number(l.packed_qty ?? l.packedQty ?? 0),
  }
}

function mapStockCarton(r: any): StockCarton {
  const lines: StockCartonLine[] = (r.lines ?? []).map(mapStockCartonLine)
  const first = lines[0]
  return {
    id: r.id,
    cartonNo: r.carton_no ?? r.cartonNo ?? null,
    clientId: r.client_id ?? r.clientId ?? '',
    clientName: r.client_name ?? '',
    lines,
    recipeName: first?.recipeName ?? r.recipe_name ?? '',
    productTypeName: first?.productTypeName ?? r.product_type_name ?? '',
    packagingName: first?.packagingName ?? r.packaging_name ?? '',
    kgPerUnit: first?.kgPerUnit ?? Number(r.kg_per_unit ?? 0),
    targetQty: Number(r.target_qty ?? 0),
    packedQty: Number(r.packed_qty ?? 0),
    status: r.status ?? 'open',
    linkedOrderId: r.linked_order_id ?? r.linkedOrderId ?? undefined,
    linkedOrderNo: r.linked_order_no ?? r.linkedOrderNo ?? undefined,
    createdAt: r.created_at ?? r.createdAt ?? undefined,
  }
}

export interface StockCartonScanResult {
  ok: boolean; cartonNo: string; packedQty: number; targetQty: number
  full: boolean; batchNo: string
}

export const stockCartonsApi = {
  create:   (dto: StockCartonCreateDto) => post<any>('/stock-cartons', toSnake(dto)).then(mapStockCarton),
  /** Seria takich samych kartonów (produkcja na magazyn) — wszystkie albo żaden. */
  createBatch: (dto: StockCartonCreateDto, count: number) =>
    post<any[]>('/stock-cartons/batch', { ...toSnake(dto), count }).then(rows => (rows ?? []).map(mapStockCarton)),
  list:     () => get<any[]>('/stock-cartons').then(rows => (rows ?? []).map(mapStockCarton)),
  listOpen: () => get<any[]>('/stock-cartons/open').then(rows => (rows ?? []).map(mapStockCarton)),
  get:      (id: string) => get<any>(`/stock-cartons/${id}`).then(mapStockCarton),
  scan:     (id: string, code: string) => post<StockCartonScanResult>(`/stock-cartons/${id}/scan`, { code }),
  // Uprawnione sztuki (prefetch do walidacji lokalnej offline) → kody QR
  eligibleUnits: (id: string) =>
    get<any[]>(`/stock-cartons/${id}/eligible-units`).then(rows => (rows ?? []).map((r: any) => r.code as string)),
  // Snapshot uprawnionych sztuk per pozycja (+ wolne miejsce) — walidacja offline per pozycja
  eligibleByLine: (id: string) =>
    get<any[]>(`/stock-cartons/${id}/eligible-by-line`).then(rows => (rows ?? []).map((r: any) => ({
      lineId: (r.lineId ?? r.line_id ?? '') as string,
      remaining: Number(r.remaining ?? 0),
      codes: ((r.codes ?? []) as string[]),
    }))),
  // Sztuki uprawnione do konkretnej pozycji (podgląd w biurze)
  lineEligible: (lineId: string) =>
    get<any[]>(`/stock-cartons/lines/${lineId}/eligible-units`)
      .then(rows => (rows ?? []).map((r: any) => ({ code: r.code as string, batchNo: (r.batchNo ?? r.batch_no ?? '') as string }))),
  // Biuro: dorzuć N uprawnionych sztuk z magazynu do pozycji (FIFO)
  addToLine: (cartonId: string, lineId: string, qty: number) =>
    post<{ ok: boolean; added: number }>(`/stock-cartons/${cartonId}/lines/${lineId}/add`, { qty }),
  // Biuro: usuń PUSTY karton (serwer odmawia, gdy jest w nim choć jedna sztuka)
  removeEmpty: (id: string) => del<{ ok: boolean; cartonNo: string }>(`/stock-cartons/${id}`),
}

// ─── Kiosk magazynu: pakowanie kartonów ─────────────────────────
/** Pozycja otwartego kartonu — to, co jest na etykiecie kartonu. */
export interface KartonPozycja {
  productTypeName: string; recipeName: string; packagingName: string
  kgPerUnit: number; targetQty: number; packedQty: number
}

/** Otwarty karton: paleta zamówienia (`order`) albo karton magazynowy
 *  (`stock`). Dla magazyniera to JEDNO — ten sam numer, ta sama etykieta. */
export interface OtwartyKarton {
  kind: 'order' | 'stock'
  id: string
  cartonNo: string
  clientName: string
  orderNo: string
  palletNo: number
  deliveryDate: string
  openedAt: string
  /** Pozostali klienci wspólnego kartonu („BETA”); '' = zwykły karton. */
  wspolnyZ?: string
  targetQty: number
  packedQty: number
  lines: KartonPozycja[]
}

export interface PulaPozycja {
  producedDate: string; clientName: string; recipeName: string
  productTypeName: string; tuleja: string; kgPerUnit: number; qty: number
}

export type WynikPakowania =
  | 'ACTIVE' | 'OTHER' | 'ALREADY' | 'NO_PLACE' | 'NOT_PRODUCED' | 'INVALID'

export interface SkanPakowania {
  result: WynikPakowania
  /** „YALCIN · KIRMIZI 15 kg" — opis sztuki z etykiety. */
  unit: string
  container: OtwartyKarton | null
  full?: boolean
  activeClosed?: boolean
  where?: string
  sameCarton?: boolean
  status?: string
}

export interface PodsumowanieMagazynu {
  kartony: {
    otwarte: number; sztukDoSpakowania: number; zalegle: number; brakujeWKartonach: number
    dni?: { data: string; sztuk: number; zalegle: boolean }[]
    doSpakowania?: number; doDokonczenia?: number
    zaczete?: { cartonNo: string; klient: string; packedQty: number; targetQty: number }[]
  }
  wydanie: { zamowien: number; kg: number; lista?: { klient: string; kg: number }[] }
  mroznia: { palet: number; lista?: { klient: string; palet: number }[] }
}

/** Wynik przyjęcia na magazynie: kto podpisał, ile pustych oddano, czy biuro już zatwierdziło. */
export interface PrzyjecieHala { acceptedAt: string; acceptedBy: string; verdict: 'K' | 'N'; retE2: number; retH1: number; checked: boolean }
export interface DostawaHala {
  id: string; no: string; supplier: string; hdiNo: string; documentNo: string; notes: string; receivedDate: string; createdAt: string
  kg: number; containers: number; palletsH1: number; palletsOther: number; otherKind: string | null
  batches: Array<{
    id: string; no: string; material: string; category: string | null; storageState: string; kg: number; containers: number
    palletsH1: number; palletsOther: number; otherKind: string | null; expiryDate: string
    supplierBatches: Array<{ no: string; kg: number | null; expiryDate: string }>
  }>
  hall?: PrzyjecieHala | null
}
/** Zapisane przyjęcie do podglądu na panelu — dostawa razem z wynikiem kontroli. */
export interface DostawaZapisana extends DostawaHala {
  check: { tempMeat: number | null; tempChamber: number | null; visual: 'bz' | 'N' | null; kgMatch: 'bz' | 'N' | null; verdict: 'K' | 'N' | null; ncDescription: string; ncAction: string }
}

// ─── Wyjazd sztuk i „Powiadom magazyn” (31.12.2026) ─────────────
export interface PartiaDoWziecia { goods_id: string; pallet_id: string | null; partia: string; karton: string; szt: number; /** Nazwa innego klienta, dla którego sztuki były robione. */ obcy: string; tuleja: string }
export interface PozycjaSztuk {
  id: string; product_type_id: string; recipe_id: string; rodzaj: string; receptura: string; kg_per_unit: number; qty: number; bez_partii: number; gotowe: number
  wybrane: Array<{ id: string; goods_id: string; pallet_id: string | null; unit_id: string | null; qty: number; partia: string; karton: string }>
  zrodla?: PartiaDoWziecia[]; na_stanie?: number
}
export interface TowarSztuk { id: string; towar_id: string; nazwa: string; jednostka: string; ilosc: number; jest: boolean; klienta: boolean }
export interface WyjazdSztuk {
  id: string; client_id: string; klient: string; data: string; plate: string; uwagi: string; faktura: 'pozniej' | 'od_razu'
  status: 'szkic' | 'wyslany' | 'zaladowany' | 'anulowany'; cudze: boolean; zaladowal: string; order_id: string | null; order_no: string | null; loading_id: string | null; rozladunek?: string
  pozycje: PozycjaSztuk[]; towary: TowarSztuk[]; zmiany: Array<{ id: number; skad: 'biuro' | 'magazyn'; kto: string; opis: string; kiedy: string }>
  /** Nowa wartość = magazyn ma zadzwonić jeszcze raz. */ dzwonek: string
  szt: number; kg: number; czeka_na_partie: boolean; dokumenty: { wm: string; hdi: string | null } | null; /** Numery faktur z tym wyjazdem. */ faktury?: string[]; /** Dlaczego WM i HDI nie powstały od razu. */ powod?: string
}
export interface WyjazdSztukForm {
  client_id: string; data: string; plate: string; uwagi: string; faktura: 'pozniej' | 'od_razu'; rozladunek?: string
  pozycje: Array<{ product_type_id: string; recipe_id: string; kg_per_unit: number; qty: number }>; towary: Array<{ towar_id: string; ilosc: string }>
}
/** Poprawka po załadunku: co pojechało według programu i z jakich partii można to zmienić. */
export interface PartiaPoprawki { goods_id: string; pallet_id: string | null; partia: string; karton: string; obcy: string; /** Tyle jest teraz w wyjeździe. */ szt: number; /** Tyle najwyżej może być. */ max: number }
export interface OknoPoprawki {
  przeszkoda: string; /** Grupa klienta: po niej poznajemy towar, który dla niego trzymamy. */ pula: string; towary: TowarSztuk[]
  pozycje: Array<{ id: string; rodzaj: string; receptura: string; kg_per_unit: number; qty: number; partie: PartiaPoprawki[] }>
  client_id?: string; /** Firmy tego samego klienta, na które można przepisać wyjazd. */ firmy?: FirmaKlienta[]; /** Wybrane miejsce rozładunku na HDI; puste = z kartoteki firmy. */ rozladunek?: string
  /** Kebab na stanie, którego w wyjeździe nie ma. */
  mozna_dodac?: KebabDoDodania[]
}
export interface FirmaKlienta { id: string; nazwa: string; miasto: string; nip: string; /** Miejsce rozładunku, jakie trafi na HDI z kartoteki tej firmy. */ rozladunek?: string }
export interface KebabDoDodania { product_type_id: string; recipe_id: string; rodzaj: string; receptura: string; kg_per_unit: number; partie: PartiaPoprawki[] }
export interface PoprawkaWyjazdu { client_id?: string; rozladunek?: string; pozycje: Array<{ id: string; nowy?: { product_type_id: string; recipe_id: string; kg_per_unit: number }; partie: Array<{ goods_id: string; pallet_id: string | null; qty: number }> }>; towary: Array<{ towar_id: string; ilosc: string }> }
export interface WezwanieAuta { vehicle_id: string; id: string; auto: string; plate: string; uwagi: string; wezwal: string; wezwano_at: string; odebral: string; odebrano_at: string | null
  zamowienia: Array<{ id: string; numer: string; klient: string; szt: number; kg: number }> }
export type SkanSztuki = { result: 'OK' | 'JUZ_JEST' | 'INNY_WYJAZD' | 'WYDANA' | 'BEZ_PRODUKCJI' | 'INNY_WYROB' | 'NADMIAR' | 'CUDZA' | 'BRAK_NA_STANIE' | 'NIEZNANA' | 'KTORY_KARTON'; /** Do KTORY_KARTON: gdzie ta sztuka może leżeć ('' = luzem). */ miejsca?: Array<{ pallet_id: string; karton: string; szt: number }>; kg?: number; partia?: string; klient?: string; wyjazd?: WyjazdSztuk }
const wyjazd = (id: string, reszta = '') => `/wyjazdy-sztuk/${encodeURIComponent(id)}${reszta}`
export const wyjazdySztukApi = {
  lista: () => get<WyjazdSztuk[]>('/wyjazdy-sztuk'),
  jeden: (id: string) => get<WyjazdSztuk>(wyjazd(id)),
  ostatni: (clientId: string) => get<WyjazdSztuk | null>(wyjazd('ostatni', `/${encodeURIComponent(clientId)}`)),
  firmy: (clientId: string) => get<FirmaKlienta[]>(wyjazd('firmy', `/${encodeURIComponent(clientId)}`)),
  stan: (clientId: string, pozycje: WyjazdSztukForm['pozycje'], id = '') => post<Array<{ na_stanie: number; u_innych: number }>>('/wyjazdy-sztuk/stan', { client_id: clientId, pozycje, wyjazd_id: id }),
  zapisz: (f: WyjazdSztukForm, id?: string) => (id ? put<WyjazdSztuk>(wyjazd(id), f) : post<WyjazdSztuk>('/wyjazdy-sztuk', f)),
  wyslij: (id: string) => post<WyjazdSztuk>(wyjazd(id, '/wyslij'), {}),
  anuluj: (id: string) => del<{ ok: boolean }>(wyjazd(id)),
  cudze: (id: string, zgoda: boolean) => post<WyjazdSztuk>(wyjazd(id, '/cudze'), { zgoda }),
  partia: (id: string, pozycjaId: string, z: { goods_id: string; pallet_id: string | null }, qty: number) =>
    post<WyjazdSztuk>(wyjazd(id, '/partia'), { pozycja_id: pozycjaId, goods_id: z.goods_id, pallet_id: z.pallet_id, qty }),
  dokumenty: (id: string) => post<WyjazdSztuk>(wyjazd(id, '/dokumenty'), {}),
  oknoPoprawki: (id: string) => get<OknoPoprawki>(wyjazd(id, '/poprawka')),
  popraw: (id: string, p: PoprawkaWyjazdu) => post<WyjazdSztuk>(wyjazd(id, '/poprawka'), p),
  auta: () => get<WezwanieAuta[]>('/wyjazdy-sztuk/auta'),
  powiadom: (vehicleId: string, orderIds: string[], uwagi: string) => post<WezwanieAuta>('/wyjazdy-sztuk/auta', { vehicle_id: vehicleId, order_ids: orderIds, uwagi }),
}
const hala = (id: string, reszta = '') => `/magazyn/wyjazdy/${encodeURIComponent(id)}${reszta}`

export const magazynApi = {
  /** Na co magazyn ma dzwonek: wyjazdy sztuk i auta, które podjechały. */
  wyjazdy: () => get<{ sztuki: WyjazdSztuk[]; auta: WezwanieAuta[] }>('/magazyn/wyjazdy'),
  wyjazdAutoOdebrane: (vehicleId: string) => post<{ ok: boolean }>(hala('auto', `/${encodeURIComponent(vehicleId)}/odbierz`), {}),
  wyjazdSkan: (id: string, code: string, karton?: string) => post<SkanSztuki>(hala(id, '/skan'), { code, karton }),
  wyjazdPartia: (id: string, pozycjaId: string, z: { goods_id: string; pallet_id: string | null }, qty: number) =>
    post<WyjazdSztuk>(hala(id, '/partia'), { pozycja_id: pozycjaId, goods_id: z.goods_id, pallet_id: z.pallet_id, qty }),
  wyjazdBezPartii: (id: string, pozycjaId: string, qty: number) => post<WyjazdSztuk>(hala(id, '/bez-partii'), { pozycja_id: pozycjaId, qty }),
  wyjazdCofnij: (id: string, wierszId: string) => del<WyjazdSztuk>(hala(id, `/partia/${encodeURIComponent(wierszId)}`)),
  wyjazdTowar: (id: string, wierszId: string, jest: boolean) => post<WyjazdSztuk>(hala(id, '/towar'), { id: wierszId, jest }),
  wyjazdIlosc: (id: string, wierszId: string, qty: number, powod: string) => post<WyjazdSztuk>(hala(id, '/ilosc'), { id: wierszId, qty, powod }),
  wyjazdZaladowane: (id: string, niepelny: boolean) => post<WyjazdSztuk>(hala(id, '/zaladowane'), { niepelny }),
  /** Dostawy z biura, które czekają na magazyn, i przyjęte dzisiaj. */
  przyjecia: () => get<{ czekaja: DostawaHala[]; przyjete: DostawaHala[] }>('/magazyn/przyjecia'),
  /** Przyjęcia zapisane w ostatnich 14 dniach, najnowsze pierwsze. */
  przyjeciaHistoria: () => get<DostawaZapisana[]>('/magazyn/przyjecia/historia'),
  przyjeciaOsoby: () => get<Array<{ id: string; name: string }>>('/magazyn/przyjecia/osoby'),
  przyjmij: (id: string, dto: Record<string, unknown>) =>
    post<DostawaHala>(`/magazyn/przyjecia/${encodeURIComponent(id)}`, dto),
  mrozniaPlan: () => get<PlanMrozniDane>('/magazyn/mroznia/plan'),
  mrozniaZamiana: (body: { first: KartonDoZamiany; second: KartonDoZamiany }) =>
    post<{ first: MiejsceMrozni; second: MiejsceMrozni }>('/magazyn/mroznia/zamiana', body),
  mrozniaZajete: (body: { slot: string; description: string; expected_revision: string | null }) =>
    put<ZajeteMiejsceMrozni>('/magazyn/mroznia/zajete', body),
  mrozniaZwolnij: (body: { slot: string; expected_revision: string }) =>
    post<{ ok: boolean }>('/magazyn/mroznia/zajete/zwolnij', body),
  mrozniaLokalizacja: (body: { kind: 'order' | 'stock' | 'waiting'; container_id: string; slot: string; rotation: 0 | 90; expected_revision: string | null }) =>
    put<MiejsceMrozni>('/magazyn/mroznia/lokalizacja', body),
  cofnij: (code: string, containerId: string) =>
    post<{ ok: boolean }>('/magazyn/pakowanie/cofnij', { code, container_id: containerId }),
  podsumowanie: () => get<PodsumowanieMagazynu>('/magazyn/podsumowanie'),
  /** `spakowane` — pełne kartony, które jeszcze nie wjechały do mroźni. */
  pakowanie: () => get<{ kontenery: OtwartyKarton[]; spakowane?: OtwartyKarton[]; pula: PulaPozycja[] }>('/magazyn/pakowanie'),
  skan: (code: string, activeId: string | null) =>
    post<SkanPakowania>('/magazyn/pakowanie/skan', { code, active_id: activeId }),
  /** Karta PEŁNEGO kartonu magazynowego = wjazd do mroźni. */
  mrozniaKarton: (code: string) =>
    post<{ result: 'SUCCESS' | 'ALREADY_SCANNED' | 'NOT_FULL' | 'INVALID'; cartonNo?: string; clientName?: string }>(
      '/magazyn/mroznia/karton', { code }),
  mrozniaKartony: () =>
    get<{ id: string; cartonNo: string; clientName: string; packedQty: number; targetQty?: number; full?: boolean; kg: number; coldStorageAt: string }[]>(
      '/magazyn/mroznia/kartony'),
  /** Tary palet do ważenia przy mroźni (lista z biura). */
  paletyMrozni: () => get<{ pallets: PaletaMrozni[] }>('/magazyn/mroznia/palety').then(r => r?.pallets ?? []),
  zapiszPaletyMrozni: (pallets: PaletaMrozni[]) =>
    put<{ pallets: PaletaMrozni[] }>('/magazyn/mroznia/palety', { pallets }).then(r => r?.pallets ?? []),
  /** Co to za karton i czy pełny (= ważenie obowiązkowe). */
  mrozniaSprawdz: (code: string) => post<KartonDoWazenia>('/magazyn/mroznia/sprawdz', { code }),
  /** Zapis ważenia + wjazd do mroźni. Werdykt liczy serwer. */
  mrozniaWazenie: (b: { code: string; palletTypeId: string; grossKg: number; mode: 'auto' | 'manual'; dolozone?: boolean }) =>
    post<WazenieMrozni>('/magazyn/mroznia/wazenie',
      { code: b.code, pallet_type_id: b.palletTypeId, gross_kg: b.grossKg, mode: b.mode, ...(b.dolozone ? { dolozone: true } : {}) }),
  /** Wyjazd kartonu z mroźni do pakowania — poprawki (29.09.2026). */
  /** „Nie ma z czego dołożyć” przy załadunku: karton i zamówienie maleją, karton czeka na wagę. */
  zmniejszKarton: (code: string) => post<KartonDoWazenia>('/magazyn/zaladunek/zmniejsz-karton', { code }),
  mrozniaWyjazd: (code: string) =>
    post<{ result: 'SUCCESS' | 'NOT_IN_COLD' | 'GONE' | 'INVALID'; cartonNo?: string; clientName?: string }>(
      '/magazyn/mroznia/wyjazd', { code }),
  /** Ostatnie ważenie każdego kartonu w mroźni; brak klucza = niezważony. */
  mrozniaWazenia: () =>
    get<Record<string, WazenieWMrozni>>('/magazyn/mroznia/wazenia'),
  mrozniaOstatnieWazenie: (containerId: string) =>
    get<WazenieMrozni>(`/magazyn/mroznia/wazenie/${encodeURIComponent(containerId)}`),

  // ── Wydanie pojedynczych sztuk (30.09.2026) ──
  wydanieSztukKlienci: () => get<KlientWydania[]>('/magazyn/wydanie-sztuk/klienci'),
  wydanieSztukOtwarte: () => get<WydanieSztuk[]>('/magazyn/wydanie-sztuk'),
  wydanieSztukDoWystawienia: () => get<WydanieSztuk[]>('/magazyn/wydanie-sztuk/do-wystawienia'),
  zalozWydanieSztuk: (body: { client_id: string; pickup: 'klient' | 'nasze'; vehicle_id?: string | null }) =>
    post<WydanieSztuk>('/magazyn/wydanie-sztuk', body),
  skanWydaniaSztuk: (id: string, code: string) =>
    post<SkanWydaniaSztuk>(`/magazyn/wydanie-sztuk/${encodeURIComponent(id)}/skan`, { code }),
  cofnijZWydaniaSztuk: (id: string, unitId: string) =>
    post<WydanieSztuk & { backToCarton: boolean; cartonNo: string }>(
      `/magazyn/wydanie-sztuk/${encodeURIComponent(id)}/cofnij`, { unit_id: unitId }),
  przekazWydanieSztuk: (id: string) =>
    post<WydanieSztuk>(`/magazyn/wydanie-sztuk/${encodeURIComponent(id)}/przekaz`, {}),
  porzucWydanieSztuk: (id: string) => del<{ ok: boolean }>(`/magazyn/wydanie-sztuk/${encodeURIComponent(id)}`),
}

export interface KlientWydania { id: string; name: string; displayName: string }

export interface SztukaNaWydaniu {
  id: string
  kg: number
  batchNo: string
  recipeName: string
  productTypeName: string
  /** Karton, z którego sztuka wyszła (pusty = leżała luzem). */
  fromCartonNo: string
  fromClient: string
}

export interface WydanieSztuk {
  id: string
  /** open = kiosk skanuje; ready = przekazane do biura; shipped = WZ wystawiona. */
  status: 'open' | 'ready' | 'shipped'
  clientId: string
  clientName: string
  pickup: 'klient' | 'nasze' | ''
  vehicleId: string
  operator: string
  notes: string
  createdAt: string
  handedAt: string
  qty: number
  kg: number
  units: SztukaNaWydaniu[]
}

export type SkanWydaniaSztuk =
  | ({ result: 'OK'; from: { kind: 'stock' | 'order' | 'loose'; cartonNo?: string; clientName?: string; orderNo?: string } } & WydanieSztuk)
  | ({ result: 'ALREADY' } & WydanieSztuk)
  | { result: 'OTHER_DISPATCH' | 'SHIPPED' | 'NOT_PRODUCED' | 'INVALID'; status?: string; code?: string }

/** Ostatnie ważenie kartonu stojącego w mroźni (lista mroźni). */
export interface WazenieWMrozni {
  ok: boolean
  grossKg: number
  diffKg: number
  /** Starszy serwer tych pól nie zwraca. */
  weighedAt?: string
  operator?: string
  weighMode?: string
}

export interface PaletaMrozni {
  id: string
  name: string
  /** Paleta zwrotna — liczy się klientowi do salda palet (spec 2026-12-19). */
  returnable?: boolean
  /** Rodzaj w saldzie: pallet_euro / pallet_plastic / pallet_wood / pallet_other. */
  assetType?: string
  tareMinKg: number
  tareMaxKg: number
  /** Zapas netto w % (tuleje, folia, działka wagi). */
  marginPct: number
}

export interface PozycjaSkladu {
  qty: number; kgPerUnit: number; recipeName: string; productTypeName: string
  packagingName?: string; source?: 'plan' | 'scans'
}

export interface MiejsceMrozni { slot: string; rotation: 0 | 90; revision: string }
export interface KartonDoZamiany { kind: 'order' | 'stock' | 'waiting'; container_id: string; expected_revision: string }
export interface KartonNaPlanie {
  /** `waiting` = paleta z usuniętego/anulowanego zamówienia: stoi w mroźni, czeka na nowe zamówienie. */
  kind: 'order' | 'stock' | 'waiting'; id: string; code: string; cartonNo: string; clientName: string; orderNo: string
  /** Short trade name from the client catalogue ('' = none; show clientName). Sent by the
   *  server because the warehouse HMI may not read /api/clients. */
  clientShortName?: string
  orderId?: string | null
  location: MiejsceMrozni | null; lines: PozycjaSkladu[]
}
export interface ZajeteMiejsceMrozni { slot: string; description: string; revision: string; operator: string; updatedAt: string }
export interface PlanMrozniDane { columns: string[]; rows: number; cartons: KartonNaPlanie[]; blocked?: ZajeteMiejsceMrozni[] }

/** Ile sztuk z której partii leży w kartonie („3 szt · 290926 591"). */
export interface PartiaWKartonie { batchNo: string; qty: number }

export interface KartonDoWazenia {
  location?: MiejsceMrozni | null
  /** Ważenie według rozpisu, bez potwierdzenia skanami sztuk. */
  scannerless?: boolean
  result: 'OK' | 'INVALID' | 'GONE' | 'WAITING'
  /** Zdanie serwera dla `WAITING` (paleta czeka na zamówienie). */
  message?: string
  /** Gdzie karton jest w procesie — do karty kartonu. */
  status?: 'planned' | 'packing' | 'full' | 'cold_storage' | 'loaded' | 'shipped'
  /** `waiting` = paleta bez zamówienia stojąca w mroźni (tylko przy `WAITING`). */
  kind?: 'order' | 'stock' | 'waiting'
  id?: string
  code?: string
  cartonNo?: string
  clientName?: string
  orderNo?: string
  palletNo?: number
  full?: boolean
  /** W trakcie pakowania — skan kartki otwiera go do pakowania. */
  open?: boolean
  inColdStorage?: boolean
  netKg?: number
  qty?: number
  lines?: PozycjaSkladu[]
  batches?: PartiaWKartonie[]
  lastWeighing?: WazenieMrozni | null
  /** Biuro ujęło sztuki z tego kartonu — ostrzeżenie do ważenia. */
  ujecia?: UjecieKartonu[]
  nowaKartka?: boolean
  wspolny?: CzescKartonu[]
}

export interface WazenieMrozni {
  scannerless?: boolean
  id: string
  /** Kod kartki kartonu (PAL|… / SCARTON|…) — do QR na etykiecie. */
  code: string
  containerKind: 'order' | 'stock'
  containerId: string
  cartonNo: string
  clientName: string
  orderNo: string
  lines: PozycjaSkladu[]
  batches: PartiaWKartonie[]
  palletTypeId: string
  palletTypeName: string
  tareMinKg: number
  tareMaxKg: number
  tareKg: number
  marginPct: number
  grossKg: number
  netKg: number
  diffKg: number
  ok: boolean
  weighMode: 'auto' | 'manual'
  operator: string
  weighedAt: string
}

// ─── Health ───────────────────────────────────────────────────
export const healthApi = {
  check: () => get<any>('/health'),
}

// ─── Samochody do załadunku ───────────────────────────────────
export type VehicleKind = 'own' | 'external'
export type VehicleType = 'dostawczy' | 'tir' | 'solo' | 'inny'

export interface Vehicle {
  id:          string
  name:        string
  plate:       string
  kind:        VehicleKind
  vehicleType: VehicleType
  sortOrder:   number
  notes:       string
  active:      boolean
}

export interface VehicleInput {
  name:        string
  plate:       string
  kind:        VehicleKind
  vehicleType: VehicleType
  sortOrder:   number
  notes:       string
  active?:     boolean
}

function mapVehicle(raw: any): Vehicle {
  return {
    id:          raw.id,
    name:        raw.name ?? '',
    plate:       raw.plate ?? '',
    kind:        (raw.kind ?? 'own') as VehicleKind,
    vehicleType: (raw.vehicle_type ?? raw.vehicleType ?? 'dostawczy') as VehicleType,
    sortOrder:   Number(raw.sort_order ?? raw.sortOrder ?? 0),
    notes:       raw.notes ?? '',
    active:      raw.active !== false,
  }
}

function vehiclePayload(dto: VehicleInput): any {
  return {
    name:         dto.name,
    plate:        dto.plate,
    kind:         dto.kind,
    vehicle_type: dto.vehicleType,
    sort_order:   dto.sortOrder,
    notes:        dto.notes,
    active:       dto.active ?? true,
  }
}

export const vehiclesApi = {
  list: (includeInactive = false) =>
    get<any[]>(`/vehicles${includeInactive ? '?include_inactive=true' : ''}`)
      .then(r => (Array.isArray(r) ? r : []).map(mapVehicle)),
  create: (dto: VehicleInput) =>
    post<any>('/vehicles', vehiclePayload(dto)).then(mapVehicle),
  update: (id: string, dto: VehicleInput) =>
    put<any>(`/vehicles/${id}`, vehiclePayload(dto)).then(mapVehicle),
  remove: (id: string) =>
    del<{ ok: boolean; id: string }>(`/vehicles/${id}`),
}

// ─── Traceability ─────────────────────────────────────────────
export const traceabilityApi = {
  // backend Query alias = "batchId" (camelCase) — bez tego zwraca pustą strukturę
  backward: (batchId: string) =>
    get<any>(`/traceability?batchId=${encodeURIComponent(batchId)}&direction=backward`),
  forward:  (batchId: string) =>
    get<any>(`/traceability?batchId=${encodeURIComponent(batchId)}&direction=forward`),
  batchReport: (batchNo: string) =>
    get<any>(`/traceability/batch-report/${encodeURIComponent(batchNo)}`),
}

// ─── Recall (Wycofanie partii) ────────────────────────────────
export const recallApi = {
  get: (batchId: string) => get<any>(`/recall/${encodeURIComponent(batchId)}`),
}

// ─── Śledzenie surowca (drzewo trace) ─────────────────────────
export const traceApi = {
  tree: (q: string) => get<any>(`/trace/tree?q=${encodeURIComponent(q)}`),
}

// Re-eksportuj typy z mockApi (niezmienione)
export type {
  PurchaseInvoice, CreatePurchaseInvoiceDto,
  InvoiceCategory,
  Client, CreateClientDto,
  ClientOrder, CreateClientOrderDto,
  OrderLine,
  PackagingItem, CreatePackagingDto, PackagingType,
  ProductionPlan, ProductionPlanLine, CreateProductionPlanDto, CreatePlanLineDto,
  FinishedGoodsItem,
  MixingOrder, MixingOrderMeatLot,
  SeasonedMeatBatch,
  MachineLock, MachineId,
} from './mockApi'

export { INVOICE_CATEGORY_LABELS } from './mockApi'

export { BASE as API_BASE }


// ── Rejestr wydruków (okno druku, 19.11.2026) ─────────────────────────
export const drukApi = {
  rejestr: (wpis: object) => req<Record<string, unknown>>('POST', '/druk/rejestr', wpis),
  lista: (orderId: string) => req<Record<string, unknown>[]>('GET', `/druk/rejestr?order_id=${encodeURIComponent(orderId)}`),
  // Druk z telefonu na drukarce w biurze (2.01.2027)
  komputery: () => req<KomputerDruku[]>('GET', '/druk/komputery'),
  pobierz: (komputer: string, o: { drukarka: string; subiekt: boolean }) => req<{ zlecenie: ZlecenieDruku | null }>('POST', `/druk/komputery/${encodeURIComponent(komputer)}/pobierz`, o),
  wynik: (id: string, w: { proba: number; ok: boolean; powod?: string; drukarka?: string; zasobnik?: string; stron?: number }) => req<{ ok: boolean }>('POST', `/druk/zlecenia/${encodeURIComponent(id)}/wynik`, w),
  zlec: (z: { komputerId: string; paczka: string; dokumenty: DokumentDoDruku[] }) => req<WydrukZdalny[]>('POST', '/druk/zlecenia', z),
  paczka: (id: string) => req<WydrukZdalny[]>('GET', `/druk/paczki/${encodeURIComponent(id)}`),
  anuluj: (id: string) => req<{ ok: boolean }>('POST', `/druk/paczki/${encodeURIComponent(id)}/anuluj`),
  ponow: (id: string) => req<{ ok: boolean }>('POST', `/druk/zlecenia/${encodeURIComponent(id)}/ponow`),
  wyszlo: (id: string) => req<{ ok: boolean }>('POST', `/druk/zlecenia/${encodeURIComponent(id)}/wyszlo`),
}
/** Komputer z otwartą i zalogowaną PROTRIMĄ. `drukarka` pusta = nie drukował jeszcze dokumentów. */
export interface KomputerDruku { id: string; subiekt: boolean; drukarka: string; kto: string }
export interface DokumentDoDruku { rodzaj: RodzajDruku; tytul: string; /** Ścieżka na serwerze, bez `BASE`. */ url: string; kopie: number }
export interface ZlecenieDruku extends DokumentDoDruku { id: string; proba: number; zlecil: string }
export interface WydrukZdalny { id: string; tytul: string; rodzaj: RodzajDruku; kopie: number; powod: string; komputer: string
  stan: 'czeka' | 'drukuje' | 'wydrukowane' | 'blad' | 'niepewne' | 'wygaslo' | 'anulowane' }

// ── Zamówienia z biura (26.11.2026): kurs, wyjazd kartonem, przeniesienie sztuk ──
export interface ZaladunekZamowienie {
  orderId: string; orderNo: string; clientName: string; clientShortName: string; position: number
  unitsHere: number; unitsShippedBefore: number; unitsTotal: number; kgHere: number; kgTotal: number
  /** Jednostki tego zamówienia stojące na INNYM ładowanym aucie (zamówienie na dwa auta). */
  unitsOtherVehicles?: number
  complete: boolean; orderStatus: string
}
export interface ZaladunekAuta {
  vehicleId: string; name: string; plate: string; startedAt: string | null; lastLoadedAt: string | null
  unitsLoaded: number; unitsToLoad: number; kgLoaded: number; kgToLoad: number; orders: ZaladunekZamowienie[]
}
export interface KursOtwarty {
  vehicleId: string; name: string; plate: string; loadedSince: string | null
  orders: Array<{ orderId: string; orderNo: string; clientName: string; orderStatus: string; cartons: string[]; szt: number; kg: number }>
}
export interface KartonDoWyjazdu {
  id: string; kind: 'order' | 'stock'; palletNo: number | null; cartonNo: string
  status: string; vehicleId: string | null; szt: number; kg: number
  wspolny?: CzescKartonu[]
}
export interface PozycjaDoPrzeniesienia {
  lineId: string; recipeId: string; recipeName: string; productTypeId: string; productTypeName: string
  packagingId: string; packagingName: string; kgPerUnit: number; qty: number
}
export interface CelPrzeniesienia {
  orderId: string; orderNo: string; clientId: string; clientName: string; delivery: string | null
  lines: Array<PozycjaDoPrzeniesienia & { free: number }>
}
export interface PrzeniesienieOpcje {
  palletId: string; palletNo: number; cartonNo: string; status: string
  orderId: string; orderNo: string; clientId: string; clientName: string
  items: PozycjaDoPrzeniesienia[]; orders: CelPrzeniesienia[]
}
/** Wynik „Przenieś sztuki”. `wholeCarton` — przeszedł ten sam karton (numer bez zmian, 18.12.2026);
 *  `labelClientChanged` — kartka ma starego odbiorcę, trzeba ją wydrukować dla nowego. */
export interface WynikPrzeniesieniaSztuk {
  ok: boolean; targetOrderId: string; targetOrderNo: string; palletId: string; palletNo: number
  cartonNo: string; sourceCartonNo: string; sourceWithdrawnFromColdStorage: boolean
  wholeCarton: boolean; labelClientChanged: boolean
}
export interface UjecieOpcje {
  palletId: string; palletNo: number; cartonNo: string; status: string; orderId: string; orderNo: string; clientName: string
  items: PozycjaDoPrzeniesienia[]
  /** Zamówienia, którym brakuje wyrobu z kartonu; `brakuje` per pozycja kartonu. */
  orders: Array<{ orderId: string; orderNo: string; clientName: string; delivery: string | null; brakuje: Record<string, number> }>
}
export interface WynikKursu {
  ok: boolean; plate?: string
  orders: Array<{ order_id: string; order_no: string; client_name: string; pallets: number; skipped?: string; wz_number?: string | null; wz_status?: string; hdi_number?: string | null; hdi_error?: string | null }>
}
export type StanDzialu = 'trwa' | 'przerwa' | 'koniec' | 'czeka'
export interface StatusDzialu { stan: StanDzialu; od: string | null; ostatnio: string | null }
/** Kropki działów na Pulpicie — z zapisów hali z dziś. */
export interface StatusyDnia {
  przyjecia: StatusDzialu & { dostaw: number }
  rozbior: StatusDzialu & { cwiartkaKg: number; miesoKg: number }
  masowanie: StatusDzialu
  /** `mroznia` = hala nie skanuje sztuk, godziny z kartonów wstawianych do mroźni. */
  realizacja: StatusDzialu & { zrodlo: 'sztuki' | 'mroznia' }
  wysylki: StatusDzialu & { zaladowaneKg: number; autaDoZaladunku: number }
}
export const biuroApi = {
  statusyDnia: () => req<StatusyDnia>('GET', '/biuro/statusy-dnia'),
  kursyOtwarte: () => req<KursOtwarty[]>('GET', '/biuro/kursy-otwarte'),
  /** Pulpit: auta, które się teraz ładują (postęp palet/kg, zamówienia, klienci). */
  zaladunekNaZywo: () => req<ZaladunekAuta[]>('GET', '/biuro/zaladunek-na-zywo'),
  zakonczKurs: (vehicleId: string, partialConfirmation?: string) =>
    req<WynikKursu>('POST', `/biuro/kursy/${encodeURIComponent(vehicleId)}/zakoncz`, { partial_confirmation: partialConfirmation ?? null }),
  kartonyDoWyjazdu: (orderId: string) => req<KartonDoWyjazdu[]>('GET', `/biuro/zamowienia/${encodeURIComponent(orderId)}/kartony-do-wyjazdu`),
  wyjazd: (orderId: string, vehicleId: string, containerIds: string[], partialConfirmation?: string) =>
    req<WynikKursu>('POST', `/biuro/zamowienia/${encodeURIComponent(orderId)}/wyjazd`,
      { vehicle_id: vehicleId, container_ids: containerIds, partial_confirmation: partialConfirmation ?? null }),
  przeniesienieOpcje: (palletId: string) => req<PrzeniesienieOpcje>('GET', `/biuro/palety/${encodeURIComponent(palletId)}/przeniesienie`),
  przenies: (palletId: string, body: { targetOrderId: string; zrodlo: 'zmniejsz' | 'dorob'; items: Array<{ lineId: string; qty: number; targetLineId: string; changePackaging: boolean }> }) =>
    req<WynikPrzeniesieniaSztuk>(
      'POST', `/biuro/palety/${encodeURIComponent(palletId)}/przeniesienie`, {
        target_order_id: body.targetOrderId, zrodlo: body.zrodlo,
        items: body.items.map(i => ({ line_id: i.lineId, qty: i.qty, target_line_id: i.targetLineId, change_packaging: i.changePackaging })),
      }),
  /** Wspólny karton (30.12.2026): `z_kartonu` — sztuki już leżą w pudle (pozycje kartonu);
   *  `dokladam` — dochodzą nierozpisane sztuki pozycji drugiego zamówienia. */
  dolozKlienta: (palletId: string, b: { targetOrderId: string; sposob: 'z_kartonu' | 'dokladam'; zrodlo?: 'zmniejsz' | 'dorob'; items: Array<{ lineId: string; qty: number; targetLineId?: string; changePackaging?: boolean }> }) =>
    req<{ ok: boolean; cartonNo: string; wspolny: CzescKartonu[]; withdrawnFromColdStorage: boolean }>(
      'POST', `/biuro/palety/${encodeURIComponent(palletId)}/wspolny`, {
        target_order_id: b.targetOrderId, sposob: b.sposob, zrodlo: b.zrodlo ?? 'zmniejsz',
        items: b.items.map(i => ({ line_id: i.lineId, qty: i.qty, target_line_id: i.targetLineId ?? '', change_packaging: !!i.changePackaging })),
      }),
  rozdzielKarton: (palletId: string) =>
    req<{ ok: boolean; cartonNo: string; orderId: string; palletNo: number; withdrawnFromColdStorage: boolean
      nowe: Array<{ palletId: string; palletNo: number; orderId: string; orderNo: string; clientName: string; cartonNo: string }> }>(
      'POST', `/biuro/palety/${encodeURIComponent(palletId)}/wspolny/rozdziel`),
  /** Ujęcie sztuk ze spakowanego kartonu — karton zostaje, nowy nie powstaje (22.12.2026). */
  ujecieOpcje: (palletId: string) => req<UjecieOpcje>('GET', `/biuro/palety/${encodeURIComponent(palletId)}/ujecie`),
  ujmij: (palletId: string, b: { targetOrderId: string; tryb: 'dorob' | 'mniejszy'; items: Array<{ lineId: string; qty: number }> }) =>
    req<{ ok: boolean; cartonNo: string; qty: number; targetOrderNo: string }>('POST', `/biuro/palety/${encodeURIComponent(palletId)}/ujecie`,
      { target_order_id: b.targetOrderId, tryb: b.tryb, items: b.items.map(i => ({ line_id: i.lineId, qty: i.qty })) }),
  ujecieDecyzja: (palletId: string, decyzja: 'dolozone' | 'zmniejsz') =>
    req<{ ok: boolean }>('POST', `/biuro/palety/${encodeURIComponent(palletId)}/ujecie/decyzja`, { decyzja }),
  usunKartonMagazynowy: (cartonId: string) =>
    req<{ ok: boolean; cartonNo: string; unitsReleased: number }>('DELETE', `/biuro/kartony-magazynowe/${encodeURIComponent(cartonId)}`),
  /** Pojedyncze sztuki z wyrobu gotowego do innego zamówienia — bez kartonu (właściciel 22.12.2026). */
  przeniesWyrob: (orderId: string, items: Array<{ goodsId: string; qty: number }>) =>
    req<{ ok: boolean; targetOrderId: string; targetOrderNo: string; qty: number }>('POST', `/biuro/zamowienia/${encodeURIComponent(orderId)}/przenies-wyrob`, {
      items: items.map(i => ({ goods_id: i.goodsId, qty: i.qty })),
    }),
  /** Całe palety (także zważone) do innego zamówienia klienta albo do nowego; stare kartki działają dalej. */
  przeniesPalety: (orderId: string, body: { palletIds: string[]; targetOrderId?: string; newDeliveryDate?: string }) =>
    req<WynikPrzeniesieniaPalet>('POST', `/biuro/zamowienia/${encodeURIComponent(orderId)}/przenies-palety`, {
      pallet_ids: body.palletIds, target_order_id: body.targetOrderId ?? '', new_delivery_date: body.newDeliveryDate ?? '',
    }),
  /** Część D: palety i/lub nierozpisane sztuki na następną dostawę — nowe zamówienie z datą. */
  podziel: (orderId: string, body: { palletIds: string[]; lines: Array<{ lineId: string; qty: number }>; deliveryDate: string }) =>
    req<WynikPodzialu>('POST', `/biuro/zamowienia/${encodeURIComponent(orderId)}/podziel`, {
      pallet_ids: body.palletIds, lines: body.lines.map(l => ({ line_id: l.lineId, qty: l.qty })), delivery_date: body.deliveryDate,
    }),
  /** Palety do poczekalni magazynu — karton i mroźnia zostają, dołączą do następnego zamówienia. */
  naMagazyn: (orderId: string, body: { palletIds: string[]; zrodlo: 'zmniejsz' | 'dorob' }) =>
    req<{ ok: boolean; parked: number }>('POST', `/biuro/zamowienia/${encodeURIComponent(orderId)}/na-magazyn`, {
      pallet_ids: body.palletIds, zrodlo: body.zrodlo,
    }),
  /** Kartony z magazynu różniące się od pozycji tylko tuleją. */
  propozycjeMagazynu: (orderId: string) =>
    req<PropozycjaMagazynu[]>('GET', `/biuro/zamowienia/${encodeURIComponent(orderId)}/magazyn-propozycje`),
  przypiszZMagazynu: (orderId: string, body: { orphanId: string; lineId: string }) =>
    req<{ ok: boolean; palletNo: number; cartonNo: number | null }>('POST', `/biuro/zamowienia/${encodeURIComponent(orderId)}/magazyn-przypisz`, {
      orphan_id: body.orphanId, line_id: body.lineId,
    }),
}
export interface WynikPodzialu {
  ok: boolean; targetOrderId: string; targetOrderNo: string; units: number
  pallets: Array<{ palletId: string; fromPalletNo: number; palletNo: number; cartonNo: number | null }>
}
export interface PropozycjaMagazynu {
  orphanId: string; cartonNo: number | null; palletNo: number; sourceOrderNo: string
  lineId: string; linePackaging: string
  items: Array<{ recipeName: string; kgPerUnit: number; qty: number; packagingName: string }>
}
export interface WynikPrzeniesieniaPalet {
  ok: boolean; targetOrderId: string; targetOrderNo: string; created: boolean; units: number
  pallets: Array<{ palletId: string; fromPalletNo: number; palletNo: number; cartonNo: number | null }>
}

// ─── Karty realizacji produkcji PK (oPRP 2.5.1) ────────────────────────────
// Backend odpowiada snake_case; klucze mapujemy rekurencyjnie. Klucze map
// (`meatSplit`: numer partii → wsad → kg) nie mają podkreśleń, więc zostają.
function kartyCamel(obj: any): any {
  if (obj === null || obj === undefined) return obj
  if (Array.isArray(obj)) return obj.map(kartyCamel)
  if (typeof obj !== 'object') return obj
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), kartyCamel(v)]))
}
export type LotKind = 'ingredient_stock' | 'reception_packaging' | 'reczna'
export interface RozpisKarty {
  lotKind: LotKind; lotRef: string | null; dfNo: string; qty: number
  supplierBatchNo?: string | null; expiryDate?: string | null; chosenBy: string
}
export interface WierszKarty {
  itemId: string | null; kind: 'przyprawa' | 'opakowanie'; itemRef: string; name: string; unit: string
  qty: number; source: 'receptura' | 'sztuki' | 'reczne'; bezDostawy: boolean; rozpis: RozpisKarty[]
  tryb?: 'fifo' | 'reczny' | 'zapisany' | 'nie-dotyczy'; brak?: number
}
export interface WyrobKarty {
  batchNo: string; productTypeName: string | null; kgPerUnit: number; clientName: string | null
  szt: number; kg: number; tps: string; wsady: string[]
}
export interface MiesoKarty {
  grupa: string; wsad: string; kgGrupy: number; kg: number; znaleziona: boolean
  materialName: string | null; receptionNo: string | null; receivedDate: string | null
  supplierName: string | null; documentNo: string | null
  supplierBatches: { no: string; slaughterDate: string | null; kg: number }[]
}
export interface PolaKarty {
  freezeTempC: number | null; freezeHours: number | null; organoleptic: string | null
  organolepticNote: string | null; lossKg: number | null; notes: string; doneBy: string | null
}
export interface KartaPk {
  cardId: string; cardNo: string; date: string; recipe: { id: string; name: string }
  status: 'szkic' | 'zatwierdzona'; revision: number; confirmedAt: string | null; confirmedBy: string | null
  confirmNote: string | null; kgWyrobu: number; kgMiesa: number; udzialMiesa: number
  wyroby: WyrobKarty[]; mieso: MiesoKarty[]; skladniki: WierszKarty[]; opakowania: WierszKarty[]
  ostrzezenia: string[]; blokuja: string[]; zmianyOdZatwierdzenia: boolean; pola: PolaKarty
  zrodlo?: 'fakty' | 'receptura'; czescBezSkanu?: boolean; ubytekProdukcjiKg?: number
}
export interface KartaNaLiscie {
  cardId: string | null; cardNo: string | null; recipeId: string; recipeName: string
  szt: number; kg: number; status: 'nowa' | 'szkic' | 'zatwierdzona'; confirmedAt: string | null; confirmedBy: string | null
}
export interface DzienKart { date: string; cards: KartaNaLiscie[] }
export interface DostawaDoWyboru {
  lotKind: LotKind; lotRef: string; dfNo: string; supplierBatchNo: string | null; expiryDate: string | null
  zostalo: number; receivedDate: string | null; supplierName: string | null
}
export interface BilansDostawy {
  lotKind: LotKind; lotRef: string; kind: 'przyprawa' | 'opakowanie'; itemRef: string; dfNo: string
  name: string; unit: string; receivedDate: string | null; przyjeto: number; otwarcie: number | null
  rozpisano: number; zostalo: number; przekroczenie: boolean
  karty: { cardId: string; cardNo: string; date: string; qty: number }[]
}
export interface DostawaOtwarcia {
  lotKind: 'ingredient_stock' | 'reception_packaging'; lotRef: string; kind: 'przyprawa' | 'opakowanie'
  dfNo: string; name: string; unit: string; przyjeto: number; podpowiedz: number | null; remaining: number | null
}
export interface StanOtwarcia { start: string | null; dostawy: DostawaOtwarcia[] }
export interface SzkicKartyDto {
  pola: Partial<PolaKarty>; meatSplit: Record<string, Record<string, number>>
  wiersze: Omit<WierszKarty, 'itemId' | 'bezDostawy' | 'tryb' | 'brak'>[]
}
/** Odmowa zatwierdzenia: blokady (brak numeru dostawy) albo ostrzeżenia do wyjaśnienia. */
export interface OdmowaZatwierdzenia { blokady: string[]; ostrzezenia: string[]; wymagaUwag?: boolean }

const pkPath = (s: string) => encodeURIComponent(s)
export const productionCardsApi = {
  days: (od?: string, doDnia?: string) => {
    const q = new URLSearchParams(); if (od) q.set('from', od); if (doDnia) q.set('to', doDnia)
    return get<any>(`/production-cards/days${q.toString() ? `?${q}` : ''}`).then(r => kartyCamel(r) as DzienKart[])
  },
  card: (date: string, recipeId: string) => get<any>(`/production-cards/${pkPath(date)}/${pkPath(recipeId)}`).then(r => kartyCamel(r) as KartaPk),
  saveDraft: (cardId: string, dto: SzkicKartyDto) => {
    // meatSplit ma klucze-partie: nie wolno ich przepuścić przez toSnake (zmieniłby wielkość liter).
    const { meatSplit, ...reszta } = dto
    return put<any>(`/production-cards/${pkPath(cardId)}`, { ...toSnake(reszta), meat_split: meatSplit }).then(r => kartyCamel(r) as KartaPk)
  },
  confirm: (cardId: string, uwagi?: string) =>
    post<any>(`/production-cards/${pkPath(cardId)}/confirm`, uwagi ? { uwagi } : {}).then(r => kartyCamel(r) as KartaPk),
  reopen: (cardId: string, reason: string) =>
    post<any>(`/production-cards/${pkPath(cardId)}/reopen`, { reason }).then(r => kartyCamel(r) as KartaPk),
  lots: (kind: 'przyprawa' | 'opakowanie', itemRef: string, date: string, cardId?: string | null) => {
    const q = new URLSearchParams({ kind, item_ref: itemRef, date }); if (cardId) q.set('card_id', cardId)
    return get<any>(`/production-cards/lots?${q}`).then(r => kartyCamel(r) as DostawaDoWyboru[])
  },
  lotBalance: (kind?: 'przyprawa' | 'opakowanie') =>
    get<any>(`/production-cards/lot-balance${kind ? `?kind=${kind}` : ''}`).then(r => kartyCamel(r) as BilansDostawy[]),
  opening: () => get<any>('/production-cards/opening').then(r => kartyCamel(r) as StanOtwarcia),
  saveOpening: (dto: { start: string; dostawy: { lotKind: string; lotRef: string; remaining: number }[] }) =>
    put<any>('/production-cards/opening', toSnake(dto)).then(r => kartyCamel(r) as StanOtwarcia),
}
/** Szczegóły odmowy z `HTTPException(409, {...})` (pole `detail` w treści błędu). */
export const odmowaZatwierdzenia = (e: unknown): OdmowaZatwierdzenia | null => {
  const d = (e as { detail?: any; body?: any } | null)?.detail ?? (e as any)?.body?.detail
  if (!d || typeof d !== 'object') return null
  const k = kartyCamel(d)
  return { blokady: k.blokady ?? [], ostrzezenia: k.ostrzezenia ?? [], wymagaUwag: k.wymagaUwag }
}

// ─── Śledzenie partii (wstecz / do przodu) ─────────────────────────────────
export type TypStartu = 'partia_wyrobu' | 'wsad' | 'przyjecie' | 'partia_dostawcy' | 'dostawa_df' | 'karta_pk' | 'hdi' | 'wydanie'
export interface SledzenieTrafienie { typ: TypStartu; klucz: string; opis: string }
export interface SledzenieSurowiec {
  wsad: string; znaleziona: boolean; material: string | null; receptionNo: string | null; receivedDate: string | null
  supplier: string | null; documentNo: string | null; supplierBatches: { no: string; slaughterDate: string | null; kg: number }[]
  rozbior: { dni: { date: string; kg: number }[]; kgMiesa: number }
}
export interface SledzenieKarta {
  cardId: string | null; cardNo: string | null; date: string; recipe: string; recipeId: string
  status: 'zatwierdzona' | 'szkic' | 'brak'; dostawy: { name: string; unit: string; dfNo: string; qty: number }[]
}
export interface SledzenieHdi { number: string; client: string; clientId: string | null; dateIso: string | null; szt: number; kg: number; wariant: boolean; powod: string | null }
export interface SledzeniePartia {
  batchNo: string; recipe: string | null; producedDate: string | null; szt: number; kg: number; wMrozniSzt: number; wyslanoSzt: number
  hdi: SledzenieHdi[]; wydania: { number: string; date: string | null; szt: number }[]
}
export interface SledzenieKlient {
  clientId: string | null; name: string; address: string | null; phone: string | null; email: string | null; contact: string | null
  szt: number; kg: number; dokumenty: string[]; bezHdi: boolean
  /** Te same dokumenty z rodzajem i identyfikatorem do podglądu. */
  papiery?: { rodzaj: 'hdi' | 'wz'; id: string; numer: string; data: string | null }[]
}
export interface SledzenieBilans {
  wyprodukowanoSzt: number; wyprodukowanoKg: number; wyslanoSzt: number; wMrozniSzt: number; naHdiSzt: number; naHdiKg: number
  roznicaSzt: number; hdiMinusWyslaneSzt: number; wydanoBezHdiSzt: number
}
export interface SledzenieWynik {
  start: SledzenieTrafienie; czasMs: number
  wstecz: { surowiec: SledzenieSurowiec[]; karty: SledzenieKarta[] }
  doPrzodu: { partie: SledzeniePartia[]; klienci: SledzenieKlient[]; bilans: SledzenieBilans }
}
export interface SledzenieBrak {
  rodzaj: 'wyrob_bez_miesa' | 'mieso_bez_wyrobu' | 'bez_nr_dostawcy'; typ: TypStartu; numer: string
  data: string | null; nazwa: string | null; dostawca: string | null; kg: number; szt: number | null
}
/** Komplet dokumentów partii dla weterynarii. `tytul` = tytuł PDF-u kompletnej strony (null: nie sprawdzamy). */
export interface DokumentTeczki { grupa: string; klucz: string; nazwa: string; opis: string; url: string; tytul: string | null; domyslnie: boolean }
/** `receptionId`: brakujący skan HDI tego przyjęcia można dołączyć od razu. */
export interface BrakTeczki { nazwa: string; opis: string; receptionId?: string; receptionNo?: string }
export interface TeczkaPartii { start: SledzenieTrafienie; dokumenty: DokumentTeczki[]; braki: BrakTeczki[]
  /** Tylko numery: podpisane CMR leżą w biurze i nie są drukowane. */
  cmr: { numer: string; opis: string }[] }
export const teczkaApi = {
  lista: (typ: TypStartu, klucz: string) =>
    get<any>(`/sledzenie/teczka?typ=${encodeURIComponent(typ)}&klucz=${encodeURIComponent(klucz)}`).then(r => kartyCamel(r) as TeczkaPartii),
  plik: (d: DokumentTeczki) => fetchBlob(`${BASE}${d.url}`),
}
export const sledzenieApi = {
  braki: (od: string, doDnia: string) => get<any>(`/sledzenie/braki?od=${od}&do=${doDnia}`).then(r => kartyCamel(r) as SledzenieBrak[]),
  szukaj: (q: string) => get<any>(`/sledzenie/szukaj?q=${encodeURIComponent(q)}`).then(r => kartyCamel(r) as SledzenieTrafienie[]),
  wynik: (typ: TypStartu, klucz: string) =>
    get<any>(`/sledzenie/wynik?typ=${encodeURIComponent(typ)}&klucz=${encodeURIComponent(klucz)}`).then(r => kartyCamel(r) as SledzenieWynik),
}

// ─── Wycofanie z rynku (oPRP 2.7) ──────────────────────────────────────────
export interface OdbiorcaWycofania {
  id: string; clientId: string | null; name: string; address: string | null; phone: string | null; email: string | null; contact: string | null
  shippedSzt: number; shippedKg: number; documents: string[]; bezHdi: boolean
  notifiedAt: string | null; notifiedHow: string | null; confirmedAt: string | null; confirmedBy: string | null
  reportedSzt: number | null; returnedSzt: number; utilizedSzt: number; unrecoverableSzt: number; notes: string
  poTerminie: boolean; komunikat?: string
}
export interface BilansWycofania {
  wyprodukowano: number; wyslano: number; wZakladzieStan: number; uOdbiorcowZwrocono: number; uOdbiorcowZutylizowano: number
  nieodzyskiwalne: number; wZakladzieZablokowano: number; wZakladzieZutylizowano: number; nierozliczone: number
}
export interface SprawaWycofania {
  id: string; number: string; kind: 'wycofanie' | 'test'; status: 'otwarta' | 'zakonczona'; startTyp: string; startKlucz: string
  productName: string | null; packaging: string | null; tps: string | null; reasonKind: string | null; reasonText: string
  initiator: string | null; scope: string | null; responsible: string | null; phone24h: string | null
  plwNotifiedAt: string | null; plwNotes: string; plantBlockedSzt: number; plantUtilizedSzt: number
  causeAnalysis: string; preventiveActions: string; assessment: string; closeNote: string | null
  startedAt: string; closedAt: string | null; createdBy: string | null
  snapshot: { doPrzodu: { partie: { batchNo: string }[] } } & Record<string, any>
  odbiorcy: OdbiorcaWycofania[]; bilans: BilansWycofania; zdarzenia: { at: string; by: string | null; text: string }[]
  czasMin: number; wTerminie: boolean
}
export interface SprawaNaLiscie {
  id: string; number: string; kind: 'wycofanie' | 'test'; status: 'otwarta' | 'zakonczona'; startKlucz: string
  productName: string | null; startedAt: string; closedAt: string | null; odbiorcow: number
}
const wyMap = (r: any) => {
  const s = kartyCamel(r)
  // `phone_24h` → `phone24h` (camel z cyfrą)
  if (r && 'phone_24h' in r) s.phone24h = r.phone_24h
  return s
}
const wyDto = (dto: Record<string, unknown>) => {
  const { phone24h, ...reszta } = dto as any
  return { ...toSnake(reszta), ...(phone24h !== undefined ? { phone_24h: phone24h } : {}) }
}
export const wycofanieApi = {
  lista: () => get<any>('/wycofanie').then(r => kartyCamel(r) as SprawaNaLiscie[]),
  sprawa: (id: string) => get<any>(`/wycofanie/${encodeURIComponent(id)}`).then(r => wyMap(r) as SprawaWycofania),
  zaloz: (typ: string, klucz: string, kind: 'wycofanie' | 'test') => post<any>('/wycofanie', { typ, klucz, kind }).then(r => wyMap(r) as SprawaWycofania),
  zmien: (id: string, dto: Partial<SprawaWycofania>) => put<any>(`/wycofanie/${encodeURIComponent(id)}`, wyDto(dto)).then(r => wyMap(r) as SprawaWycofania),
  zmienOdbiorce: (id: string, rid: string, dto: Partial<OdbiorcaWycofania>) =>
    put<any>(`/wycofanie/${encodeURIComponent(id)}/odbiorcy/${encodeURIComponent(rid)}`, toSnake(dto)).then(r => wyMap(r) as SprawaWycofania),
  dopisz: (id: string, dto: { name: string; phone?: string; email?: string; address?: string; contact?: string; shippedSzt?: number }) =>
    post<any>(`/wycofanie/${encodeURIComponent(id)}/odbiorcy`, toSnake(dto)).then(r => wyMap(r) as SprawaWycofania),
  zakoncz: (id: string, uwagi?: string) => post<any>(`/wycofanie/${encodeURIComponent(id)}/zakoncz`, uwagi ? { uwagi } : {}).then(r => wyMap(r) as SprawaWycofania),
}

// ─── Karta identyfikowalności dostawy (pełny przepływ) ─────────────────────
export interface KdKontrola { tempKomory: number | null; tempMiesa: number | null; wygladZgodny: boolean; masaZgodna: boolean; przyjeto: boolean }
export interface KdDostawa {
  nr: string; data: string | null; dokument: string | null; hdi: string | null; kgDok: number | null; dostawca: string | null
  wni: string | null; adres: string | null; surowiec: string | null; kontrola: KdKontrola | null
}
export interface KdMasowanie {
  zrodlo: 'wsad' | 'sesja'; zlecenie: string; receptura: string | null; recipeId: string | null; data: string | null
  start: string | null; koniec: string | null; kgZPartii: number; kgMiesa: number; wodaL: number | null; partiaM: string | null; kgM: number
  paletyM: { nr: number; kg: number }[]
  przyprawy: { nazwa: string; ilosc: number; jednostka: string; odwazono: boolean; dostawaDf: string | null }[]
}
export interface KdPartia {
  nr: string; material: string | null; kg: number
  dostawcy: { nr: string; uboj: string | null; tps: string | null; kg: number }[]
  rozbior: { dni: { data: string; cwiartka: number; mieso: number }[]; zwazono: number; mieso: number; grzbiety: number; kosci: number; ubytek: number; roznicaPrzyjecie: number }
  paletyMiesa: { nr: string; kg: number; data: string | null; wsad: string | null }[]
  uboczne: { rodzaj: string; kg: number; dokument: string; data: string | null; odbiorca: string | null }[]
  masowanie: KdMasowanie[]
  produkcja: { data: string | null; receptura: string | null; wyrob: string | null; partia: string; szt: number; kg: number; zMasowania: string | null; wspolnieZ: string[]; tps: string | null }[]
  odbiorcy: { odbiorca: string; partia: string; dokument: string; data: string | null; szt: number; kg: number; bezHdi: boolean }[]
  wMrozniSzt: number; wyprodukowanoSzt: number
  bilans: { mieso: number; doMasowania: number; bezMasowania: number; wspolne: number; nierozliczone: number }
  bilansM: { partiaM: string | null; kgM: number; wWyrobach: number; pozostalo: number }[]
}
export interface KartaDostawy { dostawa: KdDostawa; partie: KdPartia[]; sumy: { przyjeto: number; mieso: number; wyprodukowanoSzt: number; wMrozniSzt: number; wyslanoSzt: number } }
export const kartaDostawyApi = {
  dostawy: (typ: TypStartu, klucz: string) =>
    get<string[]>(`/sledzenie/dostawy?typ=${encodeURIComponent(typ)}&klucz=${encodeURIComponent(klucz)}`),
  karta: (przyjecie: string) => get<any>(`/sledzenie/karta-dostawy?przyjecie=${encodeURIComponent(przyjecie)}`).then(r => kartyCamel(r) as KartaDostawy),
}


// ── Planowanie produkcji i masowania (19.12.2026) ────────────────────────
export type Dzial = 'masownia' | 'produkcja' | 'magazyn' | 'wyjazdy'
/** Co zostało przed wyjazdem; null = już wysłane, brak pola = starszy serwer. */
export interface PlanWyjazdStan {
  brakKg: number; doSpakowaniaKg: number; doSpakowaniaKartonow: number; bezRozpisuKg: number
  doMrozniKartonow: number; doPoprawyKartonow: number; naAucie: boolean
}
export interface PlanWyjazd { orderId: string; orderNo: string; klient: string; kg: number; status: string; stan?: PlanWyjazdStan | null }
export interface PlanDzien {
  data: string
  pracuje: Record<Dzial, boolean>
  wyjazdy: PlanWyjazd[]
  masowanieZaplanowaneKg: number
  masowanieDoZaplanowaniaKg: number
  masowanieSzkicKg: number
  ponadCel: boolean
  produkcjaZaplanowanaKg: number
  produkcjaDoZaplanowaniaKg: number
  limitProdukcjiKg: number | null
  mieso: { twarde: boolean; rodzaje: Array<{ rodzaj: string; nazwa: string; potrzeba: number; dostepne: number; brak: number }> } | null
}
export interface PlanPrzydzial {
  dzienMasowania: string; dzienProdukcji: string; orderId: string; orderNo: string; klient: string
  recipeId: string; recipeName: string; grupa: number; /** '' = zamówienie bez terminu */ wyjazd: string; kgMiesa: number; kgWyrobu: number; ponadCel: boolean
}
export interface PlanOstrzezenie { typ: string; tekst: string; kg?: number; order_no?: string; dzien?: string }
export interface PlanWidok {
  dzis: string; od: string; dni: PlanDzien[]; przydzialy: PlanPrzydzial[]; ostrzezenia: PlanOstrzezenie[]
  /** Masowanie dnia pełnymi wsadami (kg mięsa, wielokrotność 200) — białe, potem żółte. */
  masowanieDnia?: Array<{ dzien: string; recipeId: string; recipeName: string; materialTypeId?: string; materialName?: string; grupa: number; kgMiesa: number }>
  ustawienia: { celKg: number; maxKg: number }
}
export interface PlanZagrozenie { typ: string; waga: number; tekst: string; mixingOrderId?: string; orderId?: string; planId?: string; dzien?: string }
export interface PlanWskazniki {
  dzis: Record<'masowanie' | 'produkcja', { planKg: number; wykonaneKg: number; tempo: 'zdąży' | 'zagrożone' | null }>
  okres7: Record<'masowanie' | 'produkcja', number | null>
  okres30: Record<'masowanie' | 'produkcja', number | null>
  dni: Array<{ data: string; masowanie: number | null; produkcja: number | null }>
  zagrozenia: PlanZagrozenie[]
}
export interface KalendarzDzien { data: string; pracuje: Record<Dzial, boolean>; zmienione: Record<Dzial, boolean>; produkcjaKg: number | null }

export interface DoPrzoduPozycja {
  clientId: string; recipeId: string; recipeName: string; productTypeId: string; productTypeName: string; packagingId: string; packagingName: string
  kgPerUnit: number; propozycja: number; gotowe: number; doPrzodu: number; otwarte: number; okresy: number[]; coIleDni: number | null; ostatnio: string | null
}
export interface DoPrzoduWidok {
  dzis: string; dni: number; wolne: Array<{ data: string; kg: number }>
  klienci: Array<{ id: string; klient: string; trafnosc: number | null; pozycje: DoPrzoduPozycja[] }>
}
export const planowanieApi = {
  doPrzodu:   () => get<DoPrzoduWidok>('/planowanie/do-przodu'),
  dodajDoPrzodu: (pozycje: Array<Pick<DoPrzoduPozycja, 'clientId' | 'recipeId' | 'productTypeId' | 'packagingId' | 'kgPerUnit'> & { qty: number }>) =>
    post<{ ok: boolean; zamowienia: string[] }>('/planowanie/do-przodu', { pozycje }),
  widok:      (od: string, dni = 5) => get<PlanWidok>(`/planowanie?od=${od}&dni=${dni}`),
  wskazniki:  () => get<PlanWskazniki>('/planowanie/wskazniki'),
  kalendarz:  (miesiac: string) => get<{ miesiac: string; dni: KalendarzDzien[] }>(`/planowanie/kalendarz?miesiac=${miesiac}`),
  zapiszDzien: (dto: { dzien: string; dzial: Dzial | '_limit'; pracuje?: boolean | null; produkcjaKg?: number | null }) =>
    put<{ miesiac: string; dni: KalendarzDzien[] }>('/planowanie/kalendarz', dto),
  ustawienia: (celKg: number, maxKg: number) => put<{ celKg: number; maxKg: number }>('/planowanie/ustawienia', { celKg, maxKg }),
  szkic:      (dzien: string) => post<{ mixingOrderIds: string[]; productionPlanId: string | null; dzienMasowania: string; dzienProdukcji: string }>('/planowanie/szkic', { dzien }),
  szkiceMasowania: (date: string) => get<any[]>(`/mixing-orders/szkice?date=${date}`),
  zatwierdzSzkic: (id: string, meatLots: Array<{ meatLotId: string; kgPlanned: number }>) => post<any>(`/mixing-orders/${id}/zatwierdz`, { meatLots }),
  usunSzkic:  (id: string) => del<{ ok: boolean }>(`/mixing-orders/${id}/szkic`),
  priorytet:  (planId: string, lineId: string, priorytet: boolean) => patch<{ ok: boolean }>(`/production-plans/${planId}/lines/${lineId}/priorytet`, { priorytet }),
  przeniesReszte: (planId: string, dzien?: string) => post<{ planId: string | null; dzien: string; linie: number }>(`/production-plans/${planId}/przenies-reszte`, { dzien: dzien ?? null }),
}

// ── Inwentaryzacja (20.12.2026) ─────────────────────────────────────────
export type SekcjaSpisu = 'surowiec' | 'mieso' | 'przyprawione' | 'uboczne' | 'przyprawy' | 'opakowania' | 'wyrob'
export interface SpisWiersz {
  id: string; sekcja: SekcjaSpisu; lp: number; refTyp: string; refId: string | null
  nazwa: string; partia: string; data: string | null; jednostka: string
  stanSystemu: number; policzono: number | null; dopisany: boolean; ref: Record<string, unknown>; uwagi: string | null
}
export interface Spis {
  id: string; numer: string; dataSpisu: string; liczacy: string; status: 'szkic' | 'zatwierdzony'
  utworzono: string; zatwierdzono: string | null; zatwierdzil: string | null
  wiersze: SpisWiersz[]; pozycji?: number; wpisanych?: number
}
export interface SpisRoznice {
  sekcje: Array<{ sekcja: SekcjaSpisu; pozycji: number; wpisanych: number; plus: number; minus: number; roznicaSuma: number }>
  puste: Array<{ sekcja: SekcjaSpisu; lp: number }>
}
// ── Zamknięcie dnia (20.12.2026) ─────────────────────────────────────────
export interface WpisReszty { kgWpisane: number; ubytekKg: number; ubytekProc: number; skonczona: boolean; kto: string; kiedy: string }
export interface PartiaDnia {
  seasonedId: string; partia: string; receptura: string; zeszloKg: number; zeszloSzt: number
  stanKg: number; zarezerwowaneKg: number; brakKg: number; wpis: WpisReszty | null; ostrzezenia: string[]
}
export interface PrzegladDnia {
  dzien: string
  zamkniety: { kto: string; kiedy: string; otwarte: number } | null
  przyprawione: PartiaDnia[]
  plany: Array<{ planId: string; planNo: string; dzien: string; receptury: string; zrobione: number; razem: number; moznaUsunac: boolean }>
  masowanie: Array<{ orderId: string; orderNo: string; dzien: string | null; receptura: string; status: string; masownica: string | number }>
  rozbior: Array<{ id: string; opis: string; od: string | null }>
  zaladunki: Array<{ vehicleId: string; opis: string; od: string | null }>
  ostrzezenia: Array<{ typ: string; tekst: string }>
  doZrobienia: number
}
// ── Bilans dnia (spec 2026-12-21-bilans-dnia) ──
export type PartiaBilansu = { batchNo: string; wejscieKg: number; wyjscieKg: number | null; ubytekKg: number; ubytekProc: number | null; oczekiwaneKg?: number }
export type EtapBilansu = {
  klucz: 'rozbior' | 'masowanie' | 'produkcja'; wejscieKg: number; wyjscieKg: number; ubytekKg: number; ubytekProc: number | null
  czerwony: boolean; brakDanych: boolean; staraDroga: boolean; partie: PartiaBilansu[]; oczekiwaneKg?: number; miesoZsKg?: number | null
}
export type StrataReceptury = { recipeId: string; recipeName: string; dni: number; ubytekKg: number; zuzycieKg: number; proc: number | null; zaMaloDanych: boolean }
export type BilansDnia = {
  dzien: string; etapy: EtapBilansu[]
  stany: { doMagazynuZs: number | null; przyprawioneZostalo: number | null }
  stratyReceptur: StrataReceptury[]
}
export const bilansDniaApi = {
  pobierz: (dzien?: string) => get<BilansDnia>(`/bilans-dnia${dzien ? `?dzien=${dzien}` : ''}`),
}

// ── Produkcja i sprzedaż (właściciel 25.12.2026): wyprodukowano, na faktury, na WZ ──
export type Ilosc = { kg: number; szt: number }
export type RuchWyrobu = { produkcja: Ilosc; faktury: Ilosc; wz: Ilosc; usluga: Ilosc; bezPodzialu: Ilosc; bezDokumentow: Ilosc }
export type WyrobRuch = {
  od: string; do: string; razem: RuchWyrobu; stan: Ilosc; bezFaktury: { kg: number; wysylki: number }
  dni: Array<RuchWyrobu & { data: string }>; rodzaje: Array<RuchWyrobu & { nazwa: string }>
}
export const wyrobRuchApi = { pobierz: (od: string, doDnia: string) => get<WyrobRuch>(`/wyrob-ruch?od=${od}&do=${doDnia}`) }

export const zamkniecieDniaApi = {
  przeglad:        (dzien?: string) => get<PrzegladDnia>(`/zamkniecie-dnia${dzien ? `?dzien=${dzien}` : ''}`),
  zapiszReszte:    (dzien: string, seasonedId: string, skonczona: boolean, kg: number | null) =>
    post<PartiaDnia>('/zamkniecie-dnia/przyprawione', { dzien, seasonedId, skonczona, kg }),
  zamknij:         (dzien: string) => post<{ dzien: string; kto: string; kiedy: string; otwarte: number }>('/zamkniecie-dnia/zamknij', { dzien }),
  przeniesWszystkie: (dzien: string) => post<{ przeniesiono: number; bledy: string[] }>('/zamkniecie-dnia/plany/przenies-wszystkie', { dzien }),
  przeniesPlan:    (planId: string) => post<unknown>(`/production-plans/${planId}/przenies-reszte`, { dzien: null }),
  zamknijPlan:     (planId: string) => patch<unknown>(`/production-plans/${planId}/status`, { status: 'done' }),
  usunPlan:        (planId: string) => del<unknown>(`/production-plans/${planId}`),
  przeniesMasowanie: (orderId: string, date: string) => patch<unknown>(`/mixing-orders/${orderId}/move`, { date }),
  anulujMasowanie: (orderId: string) => patch<unknown>(`/mixing-orders/${orderId}/cancel`, {}),
}

export const inwentaryzacjaApi = {
  lista:     () => get<Array<Omit<Spis, 'wiersze'> & { pozycji: number; wpisanych: number }>>('/inwentaryzacja'),
  utworz:    (dataSpisu: string, liczacy: string) => post<Spis>('/inwentaryzacja', { dataSpisu, liczacy }),
  pobierz:   (id: string) => get<Spis>(`/inwentaryzacja/${id}`),
  wpisz:     (id: string, wid: string, policzono: number | null, uwagi?: string) =>
    put<SpisWiersz>(`/inwentaryzacja/${id}/wiersze/${wid}`, { policzono, uwagi: uwagi ?? null }),
  dopisz:    (id: string, body: { sekcja: SekcjaSpisu; nazwa: string; ilosc: number; jednostka: string; ref: Record<string, unknown> }) =>
    post<SpisWiersz>(`/inwentaryzacja/${id}/wiersze`, body),
  zero:      (id: string, sekcja: SekcjaSpisu) => post<{ ustawiono: number }>(`/inwentaryzacja/${id}/sekcje/${sekcja}/zero`, {}),
  roznice:   (id: string) => get<SpisRoznice>(`/inwentaryzacja/${id}/roznice`),
  zatwierdz: (id: string) => post<{ numer: string; korekt: number; nowychPartii: number }>(`/inwentaryzacja/${id}/zatwierdz`, {}),
}
