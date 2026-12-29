/**
 * DeboningHmiV10Page — HMI v10.
 *
 * Biały motyw z jednym akcentem (indygo), w duchu HMI v5 „Clinical Light" i v7
 * „Precision Light" — nie temat/metafora, tylko czysty, jasny, przyjazny UI z
 * jednym mocnym kolorem selekcji. Szkielet 3-kolumnowy (pracownicy | wpis ①②③ |
 * sterownia) i logika sesji/wpisów/alarmów przeniesione 1:1 z poprzedniej
 * iteracji — zmieniła się wyłącznie warstwa wizualna
 * (docs/superpowers/specs/2026-07-03-rozbior-hmi-v10-design.md, rewizja po
 * odrzuceniu tematu „Rzemiosło").
 */
import { useState, useRef, useEffect, useMemo, useCallback, memo, type CSSProperties } from 'react'
import { useApi } from '@/hooks/useApi'
import { useLiveRefresh } from '@/hooks/useLiveRefresh'
import { rawBatchesApi, usersApi, settingsApi, byproductsApi, meatPalletsApi, meatStockApi, type BatchByproducts } from '@/lib/apiClient'
import { Spinner } from '@/components/ui/widgets'
import { fmtKg, fmtPct, cn } from '@/lib/utils'
import { getExpiryStatus } from '@/lib/utils/fefo'
import { mergeBatchOrder, moveBatch } from './batchOrder'
import { Play, Lock, Save, Flag, LogOut, Delete, X, BarChart3, Bell, BellOff, ListOrdered, Check, Scale, Minus, Plus, Undo2, Clock, Wifi, WifiOff, Layers, Printer } from 'lucide-react'
import { BASE, takeSettlementApi } from '@/lib/api'
import type { MeatPallet } from '@/lib/api'
import { TakeSettlementWizard } from '@/features/deboning/TakeSettlementWizard'
import { useTileSettlement, tileStage } from '@/features/deboning/useTileSettlement'
import { SettlementSummaryCard } from '@/features/deboning/SettlementSummaryCard'
import { SettlementBalancePanel } from '@/features/deboning/SettlementBalancePanel'
import { SettlementExceptionModal } from '@/features/deboning/SettlementExceptionModal'
import { ServiceCodeModal } from '@/features/deboning/ServiceCodeModal'
import { ByproductPalletCheckModal } from '@/features/deboning/ByproductPalletCheckModal'
import { SERVICE_CODE } from '@/features/deboning/ServiceMenu'
import { useServerOnline } from '@/features/kiosk/useServerOnline'
import { SETTLEMENT_LABEL, SETTLEMENT_STAGES, type TakeSettlement, type SettlementInitial, type SettlementKind, type SettlementStage, type SettlementMeasurement } from '@/features/deboning/settlement'
import type { RawBatch, User } from '@/types'
import type { DeboningEntry } from '@/features/deboning/types'
import { useProductionSession, useDeboningEntries } from '@/features/deboning/hooks'
import {
  splitEntriesByStatus, entryTime, decideTakeSave, takenOnProductionDay,
  takeProgress, YIELD_NORM_PCT, yieldNorm, type TakeProgress, type MeatType,
} from '@/features/deboning/utils'
import { workerTakeState, type QueuedTake, type WorkerTakeState } from '@/features/deboning/utils/workerTakeQueue'
import { useScale } from '@/features/deboning/useScale'
import {
  computeWeighing, sanitizeCartTares, CART_TARES_KG, E2_TARE_KG, KG_PER_E2_MIN, KG_PER_E2_MAX,
  DRIVE_OFF_IDLE, driveOffStep, yieldBandError, type DriveOffTracker,
} from '@/features/deboning/utils/weighing'
import { YieldGuardModal } from '@/features/deboning/YieldGuardModal'
import {
  buildMeatSnapshot, meatPromptVariant, meatSaveDto,
  type MeatSnapshot, type MeatPromptAction,
} from '@/features/deboning/utils/meatDriveOff'
import { useAuth } from '@/features/auth/AuthContext'
import { useServiceHold, ServiceMenuModal } from '@/features/deboning/ServiceMenu'
import { ByproductsWizard } from '@/features/deboning/ByproductsWizard'
import { batchForLabel } from '@/features/deboning/batchForLabel'
import { BezEtykiety, NajpierwLaczony, SlupekEkran, type SlupekDoDruku } from '@/features/deboning/SlupekPanel'
import { CEL_SLUPKA_KG, bezEtykiety, partiaLaczonego, resztyStarych } from '@/features/deboning/slupek'
import { BatchMeatPanel } from '@/features/deboning/BatchMeatPanel'
import { buildBatchMeatSummary } from '@/features/deboning/batchMeatSummary'
import type { MeatStock } from '@/types'
import { SETTLEMENT_AUTO_LABEL_KG, isSettlementAutoLabel, quickPalletDraft, type LotPick } from '@/features/deboning/meatPallet'
import { meatPalletLabelZpl } from '@/features/deboning/meatPalletLabelZpl'
import { getDevices, sendZpl, probeBrowserPrint } from '@/lib/zebra'
import { getProductionDate } from '@/features/deboning/utils'
import '@/features/hmi-theme/hmi-font.css'
import { HMI_VARS } from '@/features/hmi-theme/vars'
import { useNaZywo } from '@/hooks/useNaZywo'

// Wstrzyknięte przez Vite (vite.config.ts) z tauri.rozbior-v10.conf.json —
// widoczne na ekranie, żeby dało się na oko zweryfikować że cichy auto-update
// faktycznie podmienił wersję.
declare const __ROZBIOR_V10_VERSION__: string

const KG_PER_CONTAINER = 15
// Wariant prowadzony (v11): domyślna liczba pojemników E2 po starcie i po zapisie.
const GUIDED_DEFAULT_E2 = 5

// Wyjścia z okna „zważone — nie zapisano" (zjazd z wagi bez ZAPISZ).
const DRIVE_OFF_LABEL: Record<MeatPromptAction, string> = {
  part: 'ZAPISZ PORCJĘ — RESZTA DOJEDZIE',
  complete: 'TO CAŁOŚĆ — ZAMKNIJ POBRANIE',
  entry: 'ZAPISZ WPIS',
  'entry-part': 'TO DOPIERO CZĘŚĆ — POBRANIE ZOSTAJE OTWARTE',
}
const YIELD_BAND_LO = 65   // % — dolna granica pasma celu
const YIELD_BAND_HI = 80   // % — górna granica pasma celu
const TEMPO_TARGET  = 800  // kg/h — cel linii

type ActiveField = 'taken' | 'meat'
type StatsSort = 'taken' | 'meat' | 'yield' | 'count'

/** Paleta stanowisk hali — jedno źródło w features/hmi-theme. */
const VARS = HMI_VARS

// Progi wydajności (decyzja operatora 2026-07-07): >=66% dobra/super (zielona),
// 65% „w miarę" (bursztyn), poniżej 65% słaba (czerwona).
function yieldInk(pct: number): string {
  if (pct <= 0) return 'var(--mut)'
  if (pct < 65) return 'var(--red)'
  if (pct < 66) return 'var(--amb)'
  return 'var(--success)'
}

// ─── Zegar (izolowany) ──────────────────────────────────────────────
const TopClock = memo(function TopClock() {
  const [t, setT] = useState(() => new Date())
  useEffect(() => {
    const i = setInterval(() => setT(new Date()), 1000)
    return () => clearInterval(i)
  }, [])
  return (
    <span className="hmi-v10-mono text-xl font-bold" style={{ color: 'var(--ink)' }}>
      {t.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
    </span>
  )
})

// ─── Pierścień postępu (czysty, bez tarczy/kresek) ──────────────────
const CircleGauge = memo(function CircleGauge({ value, min, max, color }: {
  value: number; min: number; max: number; color: string
}) {
  const frac = Math.min(1, Math.max(0, (value - min) / (max - min)))
  return (
    <svg viewBox="0 0 80 80" width={64} height={64}>
      <circle cx={40} cy={40} r={32} fill="none" stroke="var(--lineSoft)" strokeWidth={9} />
      <circle cx={40} cy={40} r={32} fill="none" stroke={color} strokeWidth={9} strokeLinecap="round"
        pathLength={100} strokeDasharray={100} strokeDashoffset={100 - frac * 100}
        transform="rotate(-90 40 40)" style={{ transition: 'stroke-dashoffset .3s ease' }} />
    </svg>
  )
})

// ─── Krok ①②③ ────────────────────────────────────────────────────────
function StepDot({ no, done }: { no: number; done: boolean }) {
  return (
    <span className="hmi-v10-mono w-[22px] h-[22px] rounded-full flex items-center justify-center text-[11px] font-bold flex-shrink-0"
      style={done
        ? { background: 'var(--accent)', color: '#fff' }
        : { border: '1.5px solid var(--line)', color: 'var(--mut)' }}>
      {done ? <Check size={13} strokeWidth={3} /> : no}
    </span>
  )
}
function SectionStep({ no, done, children }: { no: number; done: boolean; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 min-w-0 flex-1">
      <StepDot no={no} done={done} />
      <span className="text-[12px] font-semibold uppercase truncate" style={{ color: done ? 'var(--ink)' : 'var(--mut)', letterSpacing: '.04em' }}>
        {children}
      </span>
    </div>
  )
}

// ─── Kafel partii ──────────────────────────────────────────────────
const BatchTileV10 = memo(function BatchTileV10({ batch, selected, onSelect, onLongPress, pendingMeatKg, arranging, index, dragging, onDragStart, onDragMove, onDragEnd, onTripleTap }: {
  batch: RawBatch; selected: boolean; onSelect: (b: RawBatch) => void
  onLongPress?: (b: RawBatch) => void
  /** Suma kg otwartych pobrań — kafel pokazuje „czeka na mięso" i nie znika. */
  pendingMeatKg?: number
  /** Tryb układania kolejności: kafel pokazuje strzałki i nie wybiera partii. */
  arranging?: boolean
  /** Pozycja kafla — potrzebna, żeby strona wyliczyła cel przeciągnięcia. */
  index?: number
  /** Ten kafel jest właśnie ciągnięty palcem. */
  dragging?: boolean
  onDragStart?: (batchNo: string) => void
  onDragMove?: (batchNo: string, clientX: number) => void
  onDragEnd?: () => void
  /** Trzy szybkie dotknięcia kafla → tryb układania kolejności. */
  onTripleTap?: () => void
}) {
  const { daysLeft } = getExpiryStatus(batch.expiryDate)
  const kg = Number(batch.kgAvailable)
  const expired = daysLeft < 0
  const daysColor = selected ? 'rgba(255,255,255,.85)' : (expired || daysLeft === 0 ? 'var(--red)' : daysLeft <= 3 ? 'var(--amb)' : 'var(--mut)')
  // Przytrzymanie (0,6 s) = ważenie kości/grzbietów w trakcie rozbioru;
  // krótkie dotknięcie = wybór partii (jak dotychczas).
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longRef = useRef(false)
  const down = () => {
    // W trybie układania przytrzymanie NIE otwiera ważenia ubocznych —
    // operator celuje wtedy w strzałki i łatwo o przypadkowe przytrzymanie.
    if (!onLongPress || arranging) return
    longRef.current = false
    timerRef.current = setTimeout(() => { longRef.current = true; onLongPress(batch) }, 600)
  }
  const up = () => { if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null } }

  // Trzy szybkie dotknięcia = tryb układania kolejności paska. Licznik zeruje
  // się po 600 ms przerwy, więc zwykłe klikanie w partie go nie uzbiera.
  // Wybór partii zostaje przy pierwszym dotknięciu — kolejne trafiają w tę
  // samą partię, a pickBatch nie czyści już wtedy wpisanych kilogramów.
  const tapsRef = useRef(0)
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const registerTap = () => {
    if (!onTripleTap) return
    tapsRef.current += 1
    if (tapTimerRef.current) clearTimeout(tapTimerRef.current)
    if (tapsRef.current >= 3) {
      tapsRef.current = 0
      onTripleTap()
      return
    }
    tapTimerRef.current = setTimeout(() => { tapsRef.current = 0 }, 600)
  }

  if (arranging) {
    // Przeciąganie palcem. Pointer capture sprawia, że kafel dostaje zdarzenia
    // także wtedy, gdy palec zjedzie poza niego, a touchAction:'none' wyłącza
    // natywne przewijanie paska — bez tego pasek ucieka pod palcem.
    return (
      <div data-batch-idx={index}
        onPointerDown={e => {
          e.currentTarget.setPointerCapture?.(e.pointerId)
          onDragStart?.(batch.internalBatchNo)
        }}
        onPointerMove={e => { if (dragging) onDragMove?.(batch.internalBatchNo, e.clientX) }}
        onPointerUp={() => onDragEnd?.()}
        onPointerCancel={() => onDragEnd?.()}
        className="flex flex-col justify-between h-full flex-shrink-0 select-none"
        style={{
          width: 244, padding: '14px 18px', borderRadius: 12,
          background: 'var(--panel)', color: 'var(--ink)',
          border: `2px dashed ${dragging ? 'var(--accent)' : 'var(--line)'}`,
          touchAction: 'none', cursor: 'grab',
          transform: dragging ? 'scale(1.04)' : undefined,
          boxShadow: dragging ? '0 12px 28px rgba(0,0,0,.35)' : undefined,
          opacity: dragging ? .92 : 1,
          transition: 'transform .12s, box-shadow .12s',
        }}>
        <div className="flex items-start justify-between gap-2">
          <span className="hmi-v10-mono font-bold text-2xl leading-none">{batch.internalBatchNo}</span>
          <span className="text-[13px] font-bold uppercase leading-none" style={{ color: daysColor }}>
            {expired ? 'przeterm.' : daysLeft === 0 ? 'dziś!' : `${daysLeft} dni`}
          </span>
        </div>
        <div className="hmi-v10-mono text-lg font-bold leading-none mt-2">{fmtKg(kg, 0)} kg</div>
        <div className="flex items-center justify-center gap-3 mt-2 text-2xl font-bold leading-none"
          style={{ color: 'var(--mut)', height: 44 }} aria-hidden>
          ‹ ⣿ ›
        </div>
      </div>
    )
  }

  return (
    <button type="button" onClick={() => { if (!longRef.current) { onSelect(batch); registerTap() } }} disabled={expired}
      onPointerDown={down} onPointerUp={up} onPointerLeave={up} onPointerCancel={up}
      className={cn('flex flex-col justify-between text-left h-full flex-shrink-0 select-none transition-all', expired && 'opacity-50')}
      style={{
        width: 244, padding: '14px 18px', borderRadius: 12,
        background: selected ? 'var(--accent)' : 'var(--panel)',
        border: `1px solid ${selected ? 'var(--accent)' : 'var(--line)'}`,
        color: selected ? '#fff' : 'var(--ink)',
      }}>
      <div className="flex items-start justify-between gap-2">
        <span className="hmi-v10-mono font-bold text-2xl leading-none">{batch.internalBatchNo}</span>
      </div>
      <div className="flex items-center justify-between mt-2 leading-none">
        <span className="hmi-v10-mono text-lg font-bold leading-none">{fmtKg(kg, 0)} kg</span>
        <span className="text-[13px] font-bold uppercase leading-none" style={{ color: daysColor }}>
          {expired ? 'przeterm.' : daysLeft === 0 ? 'dziś!' : `${daysLeft} dni`}
        </span>
      </div>
      {pendingMeatKg != null && pendingMeatKg > 0 ? (
        <div className="text-[12px] font-bold uppercase truncate mt-1.5 block"
          style={{ color: selected ? 'rgba(255,255,255,.9)' : 'var(--amb)', lineHeight: 1.3 }}>
          ⏳ czeka na mięso · {fmtKg(pendingMeatKg, 0)} kg
        </div>
      ) : (
        <div className="text-[13px] font-medium truncate mt-1.5 block" style={{ color: selected ? 'rgba(255,255,255,.75)' : 'var(--mut)', lineHeight: 1.3 }}>
          {batch.supplierDisplayName ?? batch.supplierName ?? '—'} · {Math.floor(kg / KG_PER_CONTAINER)} poj.
        </div>
      )}
    </button>
  )
})

// ─── Kafel partii OCZEKUJĄCEJ na ważenie ubocznych (szary) ──────────
const PendingBatchTile = memo(function PendingBatchTile({ rec, onOpen }: {
  rec: BatchByproducts; onOpen: () => void
}) {
  const need: string[] = []
  if (!rec.backsDone) need.push('grzbiety')
  if (!rec.bonesDone) need.push('kości')
  // Obie frakcje coś mają, ale bilans masy się nie domyka (połowa zważona
  // w trakcie rozbioru) — kafel mówi wprost, ile kg ubocznych brakuje.
  if (need.length === 0 && !rec.balanced) need.push(`resztę (~${fmtKg(rec.missingKg ?? 0, 0)} kg)`)
  // Partia per pracownik: zielona „rozebrana ✓” do końca dnia (jak partia zważona zbiorczo);
  // dotknięcie = ważenie palety grzbietów/kości dla magazynu, nigdy ważenie zbiorcze.
  if (rec.mode === 'worker') {
    return (
      <button type="button" onClick={onOpen}
        className="flex flex-col justify-between text-left h-full flex-shrink-0 select-none"
        style={{ width: 244, padding: '14px 18px', borderRadius: 12, background: '#F0FDF4', border: '1px dashed #86EFAC', color: 'var(--mut)' }}>
        <div className="flex items-center justify-between gap-2">
          <span className="hmi-v10-mono font-bold text-2xl leading-none" style={{ color: 'var(--ink)' }}>{rec.rawBatchNo}</span>
          <span className="text-[10px] font-bold uppercase px-2 py-0.5" style={{ borderRadius: 6, background: '#DCFCE7', color: '#15803D', border: '1px solid #86EFAC', letterSpacing: '.06em' }}>rozebrana ✓</span>
        </div>
        <div className="text-[13px] font-bold uppercase mt-1" style={{ color: '#15803D', letterSpacing: '.03em' }}>
          grzbiety {fmtKg(rec.backsKg ?? 0, 0)} · kości {fmtKg(rec.bonesKg ?? 0, 0)} kg
        </div>
        <div className="text-[12px] font-semibold" style={{ color: 'var(--mut)' }}>
          ćwiartka {fmtKg(rec.quarterKg, 0)} kg · dotknij: paleta
        </div>
      </button>
    )
  }
  // Bilans domknięty: dzisiejsza partia NIE znika samoczynnie — zielony
  // kafel „zważona ✓", klik pozwala poprawić/doważyć.
  if (rec.balanced) {
    return (
      <button type="button" onClick={onOpen}
        className="flex flex-col justify-between text-left h-full flex-shrink-0 select-none"
        style={{ width: 244, padding: '14px 18px', borderRadius: 12, background: '#F0FDF4', border: '1px dashed #86EFAC', color: 'var(--mut)' }}>
        <div className="flex items-center justify-between gap-2">
          <span className="hmi-v10-mono font-bold text-2xl leading-none" style={{ color: 'var(--ink)' }}>{rec.rawBatchNo}</span>
          <span className="text-[10px] font-bold uppercase px-2 py-0.5" style={{ borderRadius: 6, background: '#DCFCE7', color: '#15803D', border: '1px solid #86EFAC', letterSpacing: '.06em' }}>zważona ✓</span>
        </div>
        <div className="text-[13px] font-bold uppercase mt-1" style={{ color: '#15803D', letterSpacing: '.03em' }}>
          grzbiety {fmtKg(rec.backsKg ?? 0, 0)} · kości {fmtKg(rec.bonesKg ?? 0, 0)} kg
        </div>
        <div className="text-[12px] font-semibold" style={{ color: 'var(--mut)' }}>
          dotknij, aby poprawić / doważyć
        </div>
      </button>
    )
  }
  return (
    <button type="button" onClick={onOpen}
      className="flex flex-col justify-between text-left h-full flex-shrink-0 select-none"
      style={{ width: 244, padding: '14px 18px', borderRadius: 12, background: '#EEF0F3', border: '1px dashed var(--mut)', color: 'var(--mut)' }}>
      <div className="flex items-center justify-between gap-2">
        <span className="hmi-v10-mono font-bold text-2xl leading-none" style={{ color: 'var(--ink)' }}>{rec.rawBatchNo}</span>
        <span className="text-[10px] font-bold uppercase px-2 py-0.5" style={{ borderRadius: 6, background: 'var(--ambSoft)', color: 'var(--amb)', border: '1px solid var(--ambLine)', letterSpacing: '.06em' }}>zakończona</span>
      </div>
      <div className="text-[13px] font-bold uppercase mt-1" style={{ color: 'var(--amb)', letterSpacing: '.03em' }}>
        Doważyć: {need.join(' + ')}
      </div>
      <div className="text-[12px] font-semibold" style={{ color: 'var(--mut)' }}>
        dotknij, aby zważyć · ćwiartka {fmtKg(rec.quarterKg, 0)} kg
      </div>
    </button>
  )
})

/** Kafle pracowników: stała liczba kolumn, a wysokość rzędu z wolnego miejsca.
 *  Kwadratowe nie mieściły się nad „Zważ słupek" i hala musiała przewijać. */
const KAFLE_W_RZEDZIE = 4

// ─── Kafel pracownika ──────────────────────────────────────────────
const WorkerTileV10 = memo(function WorkerTileV10({ worker, selected, entryCount, kgToday, pendingKg, pendingWeighedKg, pendingBatchNo, pendingKind, settlementStage, otherKindKg, otherKind, blocked, disabled, onSelect, onLongPress }: {
  worker: User; selected: boolean; entryCount: number; kgToday: number
  /** Otwarte pobranie ćwiartki (kg) RODZAJU ustawionego na suwaku — kafel
   *  pokazuje „czeka na zważenie", a klik wraca do domknięcia mięsem. */
  pendingKg?: number
  /** Suma porcji z częściowych ważeń — kafel pokazuje „zważono X/Y kg". */
  pendingWeighedKg?: number
  settlementStage?: DeboningEntry['settlementStage']
  /** Numer partii otwartego pobrania — mięso wraca pod TĘ partię. */
  pendingBatchNo?: string
  /** Rodzaj pokazywanego pobrania — przy b/s kafel woła to głośno, bo to
   *  rzadkość i operator musi widzieć, że suwak zmienia, co ma przed sobą. */
  pendingKind?: MeatType
  /** Ile kg czeka w DRUGIM rodzaju — znacznik, żeby o nim nie zapomnieć
   *  (Anatoli może mieć naraz 150 kg z/s i 15 kg b/s). */
  otherKindKg?: number
  otherKind?: MeatType
  /** Wybrana jest INNA partia niż pobranie — kafel przygaszony (klik = toast). */
  blocked?: boolean
  /** Partia wybrana jest w całości rozdana (czeka tylko na mięso) i TEN
   *  pracownik nie ma tu nic w toku — kafel szary i całkiem nieklikalny
   *  (nie ma czego wybrać: brak ćwiartki do wzięcia, brak mięsa do zważenia). */
  disabled?: boolean
  onSelect: (w: User) => void; onLongPress: (w: User) => void
}) {
  const label = workerTileLabel(worker.name)
  // Przytrzymanie (0,5 s) = szczegóły/edycja pracownika; krótkie dotknięcie = wybór.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longRef = useRef(false)
  const down = () => { if (disabled) return; longRef.current = false; timerRef.current = setTimeout(() => { longRef.current = true; onLongPress(worker) }, 500) }
  const up = () => { if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null } }
  return (
    <button type="button" disabled={disabled}
      onClick={() => { if (!disabled && !longRef.current) onSelect(worker) }}
      onPointerDown={down} onPointerUp={up} onPointerLeave={up} onPointerCancel={up}
      className={cn('relative flex flex-col items-center justify-center gap-1 select-none transition-all px-1.5 min-w-0 min-h-0 overflow-hidden',
        disabled ? 'cursor-not-allowed grayscale' : 'active:scale-[0.98]')}
      style={{
        borderRadius: 10,
        background: selected ? 'var(--accent)' : disabled ? 'var(--bg)' : 'var(--panel)',
        border: `1px solid ${blocked ? 'var(--ambLine)' : selected ? 'var(--accent)' : 'var(--line)'}`,
        color: selected ? '#fff' : disabled ? 'var(--mut)' : 'var(--ink)',
        opacity: disabled ? 0.5 : blocked ? 0.55 : 1,
      }}>
      {/* Duże imię i mniejszy numer pracownika — bez skrótu z liter („I8” mylił się w oczach, hala 2026-11-06). */}
      <span className="font-extrabold leading-tight text-center w-full line-clamp-2 break-words" style={{ fontSize: Math.max(...label.name.split(/\s+/).map(x => x.length)) > 9 ? 16 : 20 }}>{label.name}
        {label.no ? <span className="hmi-v10-mono font-bold text-base whitespace-nowrap" style={{ opacity: 0.8 }}> {label.no}</span> : null}</span>
      {pendingKg != null ? (
        <span className="text-[12px] font-bold uppercase text-center leading-tight px-0.5 py-0.5 w-full"
          style={{ borderRadius: 6, background: selected ? 'rgba(255,255,255,.2)' : 'var(--ambSoft)', color: selected ? '#fff' : 'var(--amb)', letterSpacing: '.02em' }}>
          ⏳ {pendingKind === 'bs' ? 'B/S · ' : ''}{pendingBatchNo ? `${pendingBatchNo} · ` : 'czeka '}
          {settlementStage && settlementStage !== 'meat'
            ? settlementStage === 'backs' ? 'do zważenia: grzbiety i kości' : settlementStage === 'bones' ? 'do zważenia: kości' : 'sprawdź bilans pobrania'
            : (pendingWeighedKg ?? 0) > 0
            ? `zważono ${fmtKg(pendingWeighedKg ?? 0, 0)}/${fmtKg(pendingKg ?? 0, 0)} kg`
            : `${fmtKg(pendingKg, 1)} kg`}
        </span>
      ) : kgToday > 0 && (
        <span className="hmi-v10-mono text-[13px] font-bold" style={{ color: selected ? 'rgba(255,255,255,.75)' : 'var(--mut)' }}>{fmtKg(kgToday, 0)} kg</span>
      )}
      {otherKindKg != null && otherKindKg > 0 && (
        <span className="hmi-v10-mono absolute top-2 left-2 h-5 px-1.5 rounded-full flex items-center justify-center text-[9px] font-bold"
          style={{ background: selected ? 'rgba(255,255,255,.25)' : 'var(--ambSoft)', color: selected ? '#fff' : 'var(--amb)' }}>
          +{fmtKg(otherKindKg, 0)} {otherKind === 'bs' ? 'B/S' : 'Z/S'}
        </span>
      )}
      {entryCount > 0 && (
        <span className="hmi-v10-mono absolute top-2 right-2 min-w-[22px] h-6 px-1.5 rounded-full flex items-center justify-center text-xs font-bold"
          style={{ background: selected ? 'rgba(255,255,255,.25)' : 'var(--accentSoft)', color: selected ? '#fff' : 'var(--accent)' }}>
          {entryCount}
        </span>
      )}
    </button>
  )
})

// ─── Pole odczytu ────────────────────────────────────────────────────
function ReadoutV10({ label, value, unit, active, error, sub, onActivate, extraHeader }: {
  label: string; value: string; unit: string; active: boolean; error?: boolean
  sub?: string; onActivate: () => void; extraHeader?: React.ReactNode
}) {
  return (
    <button type="button" onClick={onActivate}
      className="flex-1 text-left transition-all flex flex-col justify-between min-w-0"
      style={{
        borderRadius: 10, padding: '12px 14px', background: 'var(--panel)',
        border: `1.5px solid ${error ? 'var(--red)' : active ? 'var(--accent)' : 'var(--line)'}`,
        boxShadow: active && !error ? '0 0 0 3px var(--accentSoft)' : undefined,
      }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase" style={{ letterSpacing: '.1em', color: error ? 'var(--red)' : active ? 'var(--accent)' : 'var(--mut)' }}>
          {label}
        </span>
        {extraHeader}
      </div>
      <div className="flex items-baseline gap-2">
        <span className="hmi-v10-mono font-bold leading-none" style={{ fontSize: 'clamp(34px, 3vw, 44px)', color: error ? 'var(--red)' : 'var(--ink)' }}>
          {value || '0'}
        </span>
        <span className="text-base font-bold" style={{ color: 'var(--mut)' }}>{unit}</span>
      </div>
      <div className="text-[11px] font-semibold truncate" style={{ color: error ? 'var(--red)' : 'var(--mut)', minHeight: 14 }}>{sub || ''}</div>
    </button>
  )
}

// ─── Numpad ────────────────────────────────────────────────────────
const KEYS = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', '⌫'] as const
const NumpadV10 = memo(function NumpadV10({ onKey, onBackStart, onBackEnd, onServiceStart, onServiceEnd, disabled }: {
  onKey: (k: string) => void; onBackStart: () => void; onBackEnd: () => void
  onServiceStart: () => void; onServiceEnd: () => void; disabled: boolean
}) {
  // Uwaga: przy disabled numpad jest tylko wyszarzony (bez pointer-events-none),
  // żeby przytrzymanie "." nadal otwierało menu serwisowe — same klawisze
  // ignorują wtedy onKey.
  return (
    <div className={cn('grid grid-cols-3 gap-2 flex-1 min-h-0', disabled && 'opacity-40')}>
      {KEYS.map(k => (
        <button key={k} type="button" onClick={() => { if (!disabled) onKey(k) }}
          onPointerDown={k === '⌫' ? (disabled ? undefined : onBackStart) : k === '.' ? onServiceStart : undefined}
          onPointerUp={k === '⌫' ? onBackEnd : k === '.' ? onServiceEnd : undefined}
          onPointerLeave={k === '⌫' ? onBackEnd : k === '.' ? onServiceEnd : undefined}
          onPointerCancel={k === '⌫' ? onBackEnd : k === '.' ? onServiceEnd : undefined}
          className={cn('hmi-v10-mono flex items-center justify-center font-bold select-none transition-colors',
            !disabled && 'active:bg-[var(--ink)] active:text-white active:border-[var(--ink)]')}
          style={{
            borderRadius: 11, fontSize: 'clamp(24px,2.5vw,34px)', minHeight: 50,
            background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)',
          }}>
          {k === '⌫' ? <Delete size={28} /> : k}
        </button>
      ))}
    </div>
  )
})

interface HmiAlarm { id: string; level: 'red' | 'amb'; text: string }

/** Pasek postępu ważenia DZIELONEGO jednego pobrania.
 *
 * Operator waży 300 kg pobrania na raty (wózek po wózku) i między porcjami
 * gubi rachubę: ile już zważył, ile to procent, ile brakuje do normy. Pasek
 * pokazuje sumę narastającą (ciemna część = zapisane porcje, jasna = porcja
 * stojąca właśnie na wadze, więc rośnie JESZCZE PRZED zapisem) i pasmo normy
 * 64–68% jako cel na osi. Skala paska to zawsze CAŁE pobranie, żeby „ile
 * jeszcze" dało się ocenić okiem, bez czytania liczb. */
const TakeProgressBarV10 = memo(function TakeProgressBarV10({ p, compact = false }: {
  p: TakeProgress
  compact?: boolean
}) {
  const clamp = (v: number) => Math.max(0, Math.min(100, v))
  const weighedW = clamp(p.weighedPct)
  const portionW = clamp(p.pct) - weighedW
  const tone = p.status === 'below' ? 'var(--amb)' : p.status === 'above' ? 'var(--red)' : 'var(--success)'
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[11px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>
          Zważono {fmtKg(p.totalKg, 1)} z {fmtKg(p.takenKg, 1)} kg
          {p.portionKg > 0 && <span style={{ color: 'var(--accent)' }}> · na wadze {fmtKg(p.portionKg, 1)}</span>}
        </span>
        <span className="hmi-v10-mono font-extrabold" style={{ color: tone, fontSize: compact ? 18 : 22 }}>
          {fmtPct(p.pct, 1)}
        </span>
      </div>
      <div className="relative w-full overflow-hidden" style={{ height: compact ? 10 : 16, borderRadius: 8, background: 'var(--lineSoft)' }}>
        {/* pasmo normy na osi pobrania — cel, w który operator ma trafić */}
        <div className="absolute inset-y-0" style={{
          left: `${YIELD_NORM_PCT.lo}%`, width: `${YIELD_NORM_PCT.hi - YIELD_NORM_PCT.lo}%`,
          background: 'var(--barBg)', borderLeft: '2px solid var(--accent)', borderRight: '2px solid var(--accent)',
        }} />
        <div className="absolute inset-y-0 left-0" style={{ width: `${weighedW}%`, background: 'var(--accent)' }} />
        {portionW > 0 && (
          <div className="absolute inset-y-0" style={{
            left: `${weighedW}%`, width: `${portionW}%`, background: 'var(--accent)', opacity: 0.45,
          }} />
        )}
      </div>
      <div className="flex items-center justify-between gap-3 text-[11px] font-bold">
        <span style={{ color: 'var(--mut)' }}>
          norma {YIELD_NORM_PCT.lo}–{YIELD_NORM_PCT.hi}% = {fmtKg(p.normLoKg, 1)}–{fmtKg(p.normHiKg, 1)} kg
        </span>
        <span style={{ color: tone }}>
          {p.status === 'below'
            ? `do normy brakuje ${fmtKg(p.missingToNormKg, 1)} kg (${fmtPct(p.missingToNormPct, 1)})`
            : p.status === 'above' ? 'powyżej normy — sprawdź pobranie' : 'w normie ✓'}
        </span>
      </div>
    </div>
  )
})

/** „IVAN 8” → numer 8 + imię IVAN. Bez numeru na końcu — samo imię. */
export function workerTileLabel(name: string): { no: string | null; name: string } {
  const m = /^(.*\S)\s+(\d{1,3})$/.exec(name.trim())
  return m ? { no: m[2], name: m[1] } : { no: null, name: name.trim() }
}

/** Kafelek podsumowania po zapisie — operator widzi na oko CO zapisał, bez
 * szukania w gęstej tabeli „Ostatnie wpisy". `meatKg: null` = tylko pobranie
 * (mięso czeka na zważenie); `kind: 'partial'` = porcja zapisana, pobranie
 * ZOSTAJE otwarte (operator wraca po resztę). */
interface SaveSummary {
  batchNo: string
  workerName: string
  takenKg: number
  meatKg: number | null
  kind: 'saved' | 'partial' | 'taken'
  /** Rodzaj mięsa — pasek postępu ma pokazać normę b/s (50–55), nie z/s. */
  meatType?: MeatType
  /** Rozliczone pobranie (mięso → grzbiety → kości): cały bilans, nie samo mięso. */
  settlement?: {
    backsKg: number; bonesKg: number; totalKg: number
    differenceKg: number; balancePct: number; withinTolerance: boolean
    exceptionReason?: string | null
  }
}

/** Pasek w kafelku podsumowania — jedyne miejsce, gdzie pokazujemy postęp
 * (w kolumnie ważenia zabierałby wysokość klawiaturze).
 *
 * `partial`: porcja zapisana, pobranie otwarte → ile jeszcze przed operatorem.
 * `saved`: ważenie OSTATNIE, domykające → gdzie ostatecznie wylądował względem
 * normy, z dokładną sumą (o to prosiła hala: „na końcowym wpisie też pokazane
 * dokładnie"). `taken` (samo pobranie, mięso później) nie ma czego pokazywać. */
function summaryProgress(s: SaveSummary): TakeProgress | null {
  if (s.meatKg == null || s.kind === 'taken' || s.settlement) return null
  return takeProgress(s.meatKg, 0, s.takenKg, s.meatType ?? 'zs')
}

// ─── Kafelek podsumowania zapisu ─────────────────────────────────────
const SaveSummaryCard = memo(function SaveSummaryCard({ s, onClose }: { s: SaveSummary; onClose: () => void }) {
  const pct = s.meatKg != null && s.takenKg > 0 ? (s.meatKg / s.takenKg) * 100 : null
  const prog = summaryProgress(s)
  const st = s.settlement
  const title = st ? (st.exceptionReason ? 'Rozliczono z wyjątkiem (kod kierownika)' : 'Rozliczono pobranie')
    : s.kind === 'taken' ? 'Pobrano — czeka na zważenie'
    : s.kind === 'partial' ? 'Zapisano porcję — pobranie otwarte'
    : 'Zapisano'
  const balanceInk = st ? (st.withinTolerance ? 'var(--success)' : 'var(--amb)') : undefined
  return (
    <div className="fixed top-[100px] left-1/2 -translate-x-1/2 z-40 flex items-stretch gap-0 whitespace-nowrap transition-all"
      style={{ borderRadius: 14, background: 'var(--panel)', border: '1.5px solid var(--accent)', boxShadow: '0 14px 36px -12px rgba(79,70,229,.35)', overflow: 'hidden' }}>
      <div className="flex items-center justify-center flex-shrink-0 px-5" style={{ background: 'var(--accent)', color: '#fff' }}>
        <Check size={30} strokeWidth={3} />
      </div>
      <div className="flex flex-col gap-2.5 px-6 py-3.5">
      <div className="flex items-center gap-6">
        <div>
          <div className="text-[10px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.1em' }}>{title}</div>
          <div className="flex items-baseline gap-2 mt-0.5">
            <span className="hmi-v10-mono font-extrabold text-xl" style={{ color: 'var(--accent)' }}>{s.batchNo}</span>
            <span className="font-bold text-lg" style={{ color: 'var(--ink)' }}>{s.workerName}</span>
          </div>
        </div>
        <div className="flex items-center gap-5" style={{ borderLeft: '1px solid var(--lineSoft)', paddingLeft: 24 }}>
          <div className="text-center">
            <div className="hmi-v10-mono font-bold text-2xl leading-none" style={{ color: 'var(--ink)' }}>{fmtKg(s.takenKg, 1)}</div>
            <div className="text-[9px] font-bold uppercase mt-1" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>Pobrano kg</div>
          </div>
          <div className="text-center">
            <div className="hmi-v10-mono font-bold text-2xl leading-none" style={{ color: s.meatKg != null ? 'var(--ink)' : 'var(--mut)' }}>
              {s.meatKg != null ? fmtKg(s.meatKg, 1) : '—'}
            </div>
            <div className="text-[9px] font-bold uppercase mt-1" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>Mięso kg</div>
          </div>
          <div className="text-center">
            <div className="hmi-v10-mono font-extrabold text-2xl leading-none" style={{ color: pct != null ? yieldInk(pct) : 'var(--mut)' }}>
              {pct != null ? fmtPct(pct, 1) : '—'}
            </div>
            <div className="text-[9px] font-bold uppercase mt-1" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>Procent</div>
          </div>
          {st && (<>
            <div className="text-center">
              <div className="hmi-v10-mono font-bold text-2xl leading-none" style={{ color: 'var(--ink)' }}>{fmtKg(st.backsKg, 1)}</div>
              <div className="text-[9px] font-bold uppercase mt-1" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>Grzbiety kg</div>
            </div>
            <div className="text-center">
              <div className="hmi-v10-mono font-bold text-2xl leading-none" style={{ color: 'var(--ink)' }}>{fmtKg(st.bonesKg, 1)}</div>
              <div className="text-[9px] font-bold uppercase mt-1" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>Kości kg</div>
            </div>
            <div className="text-center pl-5" style={{ borderLeft: '1px solid var(--lineSoft)' }}>
              <div className="hmi-v10-mono font-extrabold text-2xl leading-none" style={{ color: balanceInk }}>
                {st.differenceKg === 0 ? '0,0' : `${st.differenceKg > 0 ? '+' : '−'}${fmtKg(Math.abs(st.differenceKg), 1)}`}
              </div>
              <div className="text-[9px] font-bold uppercase mt-1" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>Bilans kg · {fmtPct(st.balancePct, 1)}</div>
            </div>
          </>)}
        </div>
        {/* Zostaje na ekranie aż operator sam potwierdzi — kolejny zapis i tak
            nadpisze treść na bieżąco, więc nic nie ginie, gdy zapomni kliknąć. */}
        <button type="button" onClick={onClose}
          className="flex-shrink-0 flex items-center gap-1.5 h-10 px-4 text-sm font-bold active:scale-95 transition-transform"
          style={{ borderRadius: 9, background: 'var(--accent)', color: '#fff', marginLeft: 8 }}>
          <Check size={16} strokeWidth={3} /> OK
        </button>
      </div>
      {/* Porcja zapisana, pobranie otwarte — pokaż od razu, ile jeszcze przed
          operatorem, zanim odejdzie od wagi. */}
      {prog && <div style={{ minWidth: 560 }}><TakeProgressBarV10 p={prog} compact /></div>}
      {st?.exceptionReason && (
        <div className="text-[13px] font-bold px-3 py-1.5" style={{ borderRadius: 8, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)' }}>
          Poza tolerancją — powód: {st.exceptionReason}. Widoczne w raporcie rozbioru.
        </div>
      )}
      </div>
    </div>
  )
})

export function DeboningHmiV10Page({ allowOperatorSwitch = false, guided = false, buildLabel = `HMI v10 · ${__ROZBIOR_V10_VERSION__}` }: { allowOperatorSwitch?: boolean; guided?: boolean; buildLabel?: string }) {
  // useAuth() zwraca `null`, gdy komponent renderuje się bez <AuthProvider> w drzewie —
  // nie destrukturyzować bezpośrednio. `allowOperatorSwitch` włącza przycisk zmiany
  // operatora (wylogowanie do ekranu PIN) — ustawia go tylko kiosk (rozbior-v10.tsx),
  // żeby w biurowej aplikacji ten sam przycisk nie wylogowywał z całego MES.
  const auth = useAuth()
  const online = useServerOnline()
  const loggedInUser = auth?.user
  // limit 500: domyślne 25 (rosnąco po numerze!) ucinałoby NAJNOWSZE partie
  const batchData  = useApi(() => rawBatchesApi.list({ limit: 500 }))
  const workerData = useApi(() => usersApi.list())
  // Partie oczekujące na ważenie ubocznych (grzbiety/kości) — szare kafle,
  // przechodzą między dniami. Odświeżane co 5 s razem z partiami (useEffect niżej).
  const byproductsData = useApi(() => byproductsApi.pending())
  // Zbiorczo zważone grzbiety/kości z dzisiaj — pasek dolny (kreator zapisuje
  // je NA PARTIĘ, nie per wpis, więc suma wpisów ich nie widzi).
  const byprodToday = useApi(() => byproductsApi.today())
  const { session, timeWindow, loading: sessionLoading, startDay, startLoading, closeDay, closeLoading } = useProductionSession()
  const { entries, addEntry, addTake, completeTake, weighPart, editTake, editEntry, removeEntry, hallRemoveEntry, lastCreated, lastTakeRef, addLoading, addTakeLoading, completeTakeLoading, weighPartLoading, removeLoading, refetch: refetchEntries } = useDeboningEntries(session?.id ?? null)
  const [settlement, setSettlement] = useState<{ state: TakeSettlement; initial?: SettlementInitial } | null>(null)
  const [settlementOpening, setSettlementOpening] = useState(false)
  // Rozliczenie pobrania W KAFELKU ważenia (decyzja z hali 2026-11-05): mięso →
  // DALEJ → grzbiety → DALEJ → kości na głównym ekranie, bez osobnego okna.
  // Mięso zważone razem z pobraniem zapisuje się samo po otwarciu kafelka — ten sam ciąg dalszy co po
  // ZAPISZ: zjedź z wagi, etykieta przy równych 200 kg, błąd na ekranie (hala 2026-11-06, KATERYNA 11:47).
  const tile = useTileSettlement({ onInitialResult: (err, m) => initialMeatResultRef.current?.(err, m) })
  const initialMeatResultRef = useRef<((err: string | null, m: SettlementMeasurement) => void) | null>(null)
  const tileSt = tile.state
  const tileKind = tileStage(tileSt)
  const [mustUnload, setMustUnload] = useState(false)
  const [manualReason, setManualReason] = useState('')
  // Poprawka W KAFELKU: którą frakcję, który wózek (albo doważenie), powód i
  // etap, do którego wracamy po zapisie (bez starego okna kreatora).
  const [fix, setFix] = useState<{ kind: SettlementKind; returnTo: SettlementStage; target: string | null; reason: string } | null>(null)
  const [exceptionOpen, setExceptionOpen] = useState(false)
  const [exceptionError, setExceptionError] = useState('')
  const settlementLaunchRef = useRef(false)

  // Rozdział: pobrania czekające na mięso (pending) vs domknięte wpisy (complete).
  // Agregaty, statystyki i lista „ostatnie” liczą tylko complete; pending mają
  // osobną sekcję kafelków „Czeka na zważenie”.
  const { pending: pendingTakes, complete: completeEntries } = useMemo(
    () => splitEntriesByStatus(entries),
    [entries],
  )

  const [selBatch,  setSelBatch]  = useState<RawBatch | null>(null)
  const [selWorker, setSelWorker] = useState<User | null>(null)
  const [kgTaken,   setKgTaken]   = useState('')
  const [kgMeat,    setKgMeat]    = useState('')
  const [active,    setActive]    = useState<ActiveField>('taken')
  const [takenMode, setTakenMode] = useState<'kg' | 'poj'>('kg')
  const scale = useScale()
  // Mięso przyjeżdża na 1–3 wózkach, czasem RÓŻNYCH (np. 5,5 + 6,5):
  // każdy kafel ma własny licznik (klik: 1→2→3→odznaczony), tara = suma.
  const [cartCounts, setCartCounts] = useState<Record<string, number>>({})
  const [noCart, setNoCart] = useState(false)
  const cartTareTotal = useMemo(() => {
    if (noCart) return 0
    const entries = Object.entries(cartCounts)
    if (entries.length === 0) return null
    return entries.reduce((a, [w, c]) => a + Number(w) * c, 0)
  }, [cartCounts, noCart])
  const pickCartTare = useCallback((w: number) => {
    if (w === 0) { setNoCart(true); setCartCounts({}); return }
    setNoCart(false)
    // Wózek = zwykle 5 pojemników E2: start od 5, operator koryguje ± (hala 2026-11-06).
    setE2Count(n => (n > 0 ? n : 5))
    setCartCounts(prev => {
      const key = String(w)
      const next = ((prev[key] ?? 0) + 1) % 4
      const copy = { ...prev }
      if (next === 0) delete copy[key]
      else copy[key] = next
      return copy
    })
  }, [])
  // v11: domyślnie 5 pojemników (typowo tyle), operator koryguje +/-. v10: 0 (jak było).
  const [e2Count,  setE2Count]  = useState(guided ? GUIDED_DEFAULT_E2 : 0)
  // false = mięso z wagi (auto); true = operator przejął ręcznie (awaryjnie)
  const [meatManual, setMeatManual] = useState(false)
  // Rodzaj mięsa robionego z ćwiartki. b/s (bez skóry) to rzadkość — ~30 kg
  // tygodniowo, uzysk ~50–55% zamiast 64–68 — więc przełącznik startuje
  // ZAWSZE od z/s i wraca do z/s po każdym zapisie, żeby nikt nie zostawił
  // go włączonego na kolejną zmianę.
  const [meatType, setMeatType] = useState<MeatType>('zs')
  // Szczegóły/edycja pracownika (przytrzymanie kafla).
  const [workerDetail, setWorkerDetail] = useState<User | null>(null)
  const [editEntryId, setEditEntryId] = useState<string | null>(null)
  // Potwierdzenie usunięcia wpisu z rozpiski. Operator myli się pod presją,
  // a usunięcie rusza akord i bilans partii — jedno dotknięcie to za mało.
  const [delEntry, setDelEntry] = useState<DeboningEntry | null>(null)
  const [delBusy, setDelBusy] = useState(false)
  const [editTaken, setEditTaken] = useState('')
  const [editMeat,  setEditMeat]  = useState('')
  // Domykane pobranie (kliknięty kafelek „czeka na zważenie”). Gdy != null,
  // ćwiartka/partia/pracownik są zablokowane, aktywne jest tylko pole mięsa.
  const [resumeId, setResumeId] = useState<string | null>(null)
  // Dialog „część czy całość?" — łączny % poniżej normy (63) po ZAPISZ.
  const [partialPrompt, setPartialPrompt] = useState<{ portionKg: number; weighedKg: number; takenKg: number } | null>(null)
  // Zapis zatrzymany przez pasmo wydajności. `decide` wraca do guardYield —
  // dzięki temu ścieżki zapisu zostają liniowe: czekają na decyzję operatora
  // i dopiero potem robią swoje (toast, czyszczenie pól, odświeżenie partii).
  const [yieldBlock, setYieldBlock] = useState<{ message: string; decide: (override: boolean) => void } | null>(null)
  // Zjazd z wagi bez ZAPISZ — zamrożony odczyt czeka na decyzję operatora.
  const [meatDriveOff, setMeatDriveOff] = useState<DriveOffTracker<MeatSnapshot>>(DRIVE_OFF_IDLE)

  // Tary wózków: lista z biura (edytowalna w Ustawieniach firmy); cache w
  // localStorage na wypadek braku sieci przy starcie, fallback = stała lista.
  const cartTaresData = useApi(() => settingsApi.getCartTares())

  // ── Własna kolejność partii (wspólna dla hali) ──────────────────────────
  const batchOrderData = useApi(() => settingsApi.getBatchOrder())
  // Kopia lokalna: po przestawieniu kafel ma się ruszyć NATYCHMIAST, bez
  // czekania na odpowiedź serwera — hala nie może patrzeć na zamrożony pasek.
  const [orderOverride, setOrderOverride] = useState<string[] | null>(null)
  const batchOrder = orderOverride ?? (batchOrderData.data ?? [])
  const [arranging, setArranging] = useState(false)
  const cartTares = useMemo(() => {
    const fromApi = sanitizeCartTares(cartTaresData.data)
    if (fromApi.length) {
      try { localStorage.setItem('kebab.rozbior.cartTares', JSON.stringify(fromApi)) } catch { /* pełny storage nie może psuć HMI */ }
      return fromApi
    }
    try {
      const cached = sanitizeCartTares(JSON.parse(localStorage.getItem('kebab.rozbior.cartTares') ?? 'null'))
      if (cached.length) return cached
    } catch { /* uszkodzony cache → fallback */ }
    return [...CART_TARES_KG]
  }, [cartTaresData.data])
  const [saveFlash, setSaveFlash] = useState(false)
  const [saveSummary, setSaveSummary] = useState<SaveSummary | null>(null)
  const [finishModal, setFinishModal] = useState(false)
  const [shiftModal,  setShiftModal]  = useState(false)
  const [statsModal,  setStatsModal]  = useState(false)
  const [operatorModal, setOperatorModal] = useState(false)
  // Ważenie zbiorcze mięsa: kompletowanie równych palet dla masowni.
  const [slupekOpen, setSlupekOpen] = useState(false)
  // Paleta grzbietów/kości z wielu pobrań — ważenie informacyjne, stan bez zmian.
  const [palletCheckOpen, setPalletCheckOpen] = useState(false)
  const [palletBatchId, setPalletBatchId] = useState<string | null>(null)
  // Szybka etykieta słupka (100 kg) wprost z panelu ważenia.
  const [quickBusy, setQuickBusy] = useState(false)
  // Kafel zakończonej partii prowadził WYŁĄCZNIE do ubocznych — nie dało się
  // sprawdzić mięsa ani dokończyć końcówki (503 zostawiła 24.08.2026 422 kg).
  // Teraz klik pyta, o co chodzi: uboczne czy mięso.
  const [wyborKafla, setWyborKafla] = useState<{ batchId: string; batchNo: string } | null>(null)
  const [panelMiesa, setPanelMiesa] = useState<string | null>(null)
  // Partia, z której waży kreator palet. Domyślnie ta zaznaczona na ekranie,
  // ale z panelu mięsa wskazujemy końcówkę partii już zamkniętej.
  const [slupekPartia, setSlupekPartia] = useState<string | null>(null)
  // Loty mięsa — dla licznika „ile z tej partii zostało do rozważenia".
  // Do 1.0.88 ta wiedza żyła TYLKO w kreatorze palet, więc szybka etykieta
  // z panelu głównego drukowała się w ciemno.
  //
  // MUSI iść przez useApi i wisieć na tym samym odświeżaniu co reszta ekranu:
  // `kg_initial` lotu ROŚNIE w trakcie dnia, bo rozbiór dokłada mięso. Przy
  // pobraniu raz-na-wejście licznik zamarzał na wartości sprzed godziny
  // (1.0.89: panel pokazywał 195 kg, gdy z partii było już ponad 400).
  // useApi porównuje dane głęboko, więc odświeżanie co 5 s nie miga ekranem.
  const meatStockData = useApi(() => meatStockApi.list(true))
  // Palety ważenia zbiorczego — panel mięsa partii pokazuje, które z niej
  // poszły. Ten sam interwał co reszta ekranu (patrz niżej).
  const palletData = useApi(() => meatPalletsApi.list())
  const meatLots = useMemo(
    () => ((meatStockData.data as any)?.data ?? []) as MeatStock[],
    [meatStockData.data],
  )

  // Ważenie ubocznych: prompt po zakończeniu partii + otwarty kreator.
  const [finishPrompt, setFinishPrompt] = useState<{ batch: RawBatch; record: BatchByproducts; worker?: boolean } | null>(null)
  // Modal listy dzisiejszych ważeń frakcji (klik w kafelek dolnego paska).
  const [byprodModal, setByprodModal] = useState<'backs' | 'bones' | null>(null)
  const [wizard, setWizard] = useState<{ batch: RawBatch; record: BatchByproducts } | null>(null)
  const byproductsByBatch = useMemo(() => {
    const m = new Map<string, BatchByproducts>()
    for (const p of byproductsData.data ?? []) m.set(p.rawBatchId, p)
    return m
  }, [byproductsData.data])
  const [statsSort,   setStatsSort]   = useState<StatsSort>('meat')
  const [statsDir,    setStatsDir]    = useState<'asc' | 'desc'>('desc')
  const [inputBacks, setInputBacks] = useState('')
  const [inputBones, setInputBones] = useState('')
  const [toastMsg,  setToastMsg]  = useState('')
  const [toastType, setToastType] = useState<'ok' | 'err'>('ok')
  const [toastVis,  setToastVis]  = useState(false)
  // Okno „Cofnij ostatni wpis": 60 s od zapisu; countdown tyka co sekundę.
  const [undoUntil, setUndoUntil] = useState(0)
  const [undoNow,   setUndoNow]   = useState(() => Date.now())
  useEffect(() => {
    if (undoUntil <= Date.now()) return
    const t = setInterval(() => setUndoNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [undoUntil])
  const undoSecondsLeft = Math.max(0, Math.ceil((undoUntil - undoNow) / 1000))
  const canUndo = undoSecondsLeft > 0 && !!lastCreated

  const toastRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveFlashRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // ── Menu serwisowe ── przytrzymanie "." (lub tytułu ekranów bez numpada)
  const [serviceModal, setServiceModal] = useState(false)
  const openServiceModal = useCallback(() => setServiceModal(true), [])
  const { holdProps: serviceHoldProps, onHoldStart: handleServiceStart, onHoldEnd: handleServiceEnd, firedAtRef: serviceFiredAtRef } = useServiceHold(openServiceModal)

  const showToast = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    setToastMsg(msg); setToastType(type); setToastVis(true)
    if (toastRef.current) clearTimeout(toastRef.current)
    toastRef.current = setTimeout(() => setToastVis(false), 3000)
  }, [])

  // Kafelek podsumowania zapisu — zostaje na ekranie BEZ limitu czasu, aż
  // operator sam kliknie „OK" (poprzednio znikał po 6 s — za krótko, część
  // operatorów nie zdążyła przeczytać). Kolejny zapis i tak podmienia treść
  // na bieżąco, więc nic się nie gubi, gdy ktoś zapomni kliknąć.
  const flashSaveSummary = useCallback((s: SaveSummary) => {
    setSaveSummary(s)
  }, [])
  const dismissSaveSummary = useCallback(() => {
    setSaveSummary(null)
  }, [])

  useEffect(() => () => {
    if (toastRef.current) clearTimeout(toastRef.current)
    if (longPressRef.current) clearTimeout(longPressRef.current)
    if (saveFlashRef.current) clearTimeout(saveFlashRef.current)
  }, [])

  // Auto-odświeżanie partii i pracowników co 5s — żeby nowa partia dodana
  // z biura pojawiła się na hali bez ręcznego odświeżania. Ciche: useApi ma
  // wbudowane porównanie głębokie (shallowEqualByJson), więc gdy dane się nie
  // zmieniły, nie ma re-renderu — zero migania. batchData.refetch/workerData.
  // refetch mają stabilną referencję (useCallback z pustymi deps w useApi).
  // JEDEN rejestr żywych danych. Wcześniej była tu ręcznie pisana lista
  // `refetch()` plus tablica zależności — dołożenie źródła wymagało pamiętania
  // o DWÓCH miejscach i 24.08.2026 licznik partii przez to zamarzł. Teraz
  // dopisanie źródła tutaj wystarcza; useLiveRefresh odświeża cały obiekt.
  const zywe = { batchData, workerData, byproductsData, byprodToday, meatStockData, palletData }
  useLiveRefresh(zywe)
  // Na żywo (etap 3): ważenie z drugiej wagi / korekta biura → od razu; useLiveRefresh zostaje jako zapas.
  const zyweRef = useRef(zywe); zyweRef.current = zywe
  useNaZywo(['rozbior', 'przyjecia'], () => Object.values(zyweRef.current).forEach(r => r.refetch()), { aktywny: true, zapasMs: 0 })

  // Suma kg otwartych pobrań per partia — partia z pobraniami czekającymi na
  // wagę MUSI zostać aktywnym kaflem, nawet gdy kg_available spadło do zera
  // (prod 2026-07-10: wszyscy pobrali z 408, system „przeskoczył" na 409).
  const pendingKgByBatch = useMemo(() => {
    const m = new Map<string, number>()
    for (const e of pendingTakes) {
      const bid = (e as any).rawBatchId
      if (!bid) continue
      // Minus zważone porcje — kafel „czeka na mięso" pokazuje to, co
      // FAKTYCZNIE jeszcze wróci na wagę (część mogła już zjechać).
      m.set(bid, (m.get(bid) ?? 0) + Number((e as any).kgTaken || 0) - Number((e as any).kgMeatWeighed || 0))
    }
    return m
  }, [pendingTakes])

  // Domykane pobranie + suma już zważonych porcji (kgMeatWeighed z listy).
  const resumeEntry = useMemo(
    () => (resumeId ? (pendingTakes.find(p => p.id === resumeId) as DeboningEntry | undefined) ?? null : null),
    [resumeId, pendingTakes],
  )
  const resumeWeighedKg = Number(resumeEntry?.kgMeatWeighed ?? 0)

  // Wybrana partia jest w CAŁOŚCI rozdana (ćwiartka = 0) i żyje na liście
  // tylko dzięki otwartym pobraniom (patrz filtr allActiveBatches niżej) —
  // czeka WYŁĄCZNIE na mięso. Pracownicy bez otwartego pobrania dla TEJ
  // partii nie mają tu nic do zrobienia (brak ćwiartki do wzięcia, nic do
  // zważenia) — ich kafle idą na szaro i przestają być klikalne.
  const batchWaitingOnlyForMeat = !!selBatch && Number(selBatch.kgAvailable) <= 0.5

  // Kolejność paska: domyślnie FEFO, ale hala może ułożyć go po swojemu
  // (przycisk „Ułóż"). Powód: gdy 466 zaczynamy dopiero jutro, a pracujemy na
  // 467 i 468, FEFO stawia 466 skrajnie z lewej i operator klika w nią przez
  // pomyłkę. mergeBatchOrder dokleja partie spoza konfiguracji na koniec, więc
  // nowa dostawa nie rozbija ustawienia. Terminy i blokady HACCP bez zmian.
  const allActiveBatches = useMemo(() =>
    mergeBatchOrder(
      (batchData.data?.data ?? [])
        .filter(b => (Number(b.kgAvailable) > 0 || pendingKgByBatch.has(b.id))
          && b.status !== 'used' && b.status !== 'expired' && b.status !== 'cancelled'),
      batchOrder,
    ),
    [batchData.data, pendingKgByBatch, batchOrder])
  // Pasek partii przewija się w poziomie — limit tylko awaryjny (12, nie 6):
  // przy 7+ aktywnych partiach siódma „znikała" mimo miejsca na scroll.
  const batches = useMemo(() => allActiveBatches.slice(0, 12), [allActiveBatches])

  // ── Przeciąganie kafli palcem (tryb układania) ─────────────────────────
  const stripRef = useRef<HTMLDivElement | null>(null)
  const [dragNo, setDragNo] = useState<string | null>(null)
  /** Kolejność z chwili chwycenia kafla — do porównania przy puszczeniu. */
  const dragStartOrderRef = useRef<string[] | null>(null)

  const handleDragStart = useCallback((batchNo: string) => {
    dragStartOrderRef.current = allActiveBatches.map(b => b.internalBatchNo)
    setDragNo(batchNo)
  }, [allActiveBatches])

  /** Pod którym kaflem jest teraz palec. Liczymy z ŻYWEGO układu DOM, a nie
   *  z arytmetyki na szerokościach — kafle przestawiają się w trakcie
   *  przeciągania, a rect zawsze mówi prawdę o tym, co widzi operator. */
  const indexAtX = useCallback((clientX: number): number | null => {
    const nodes = stripRef.current?.querySelectorAll('[data-batch-idx]')
    if (!nodes || nodes.length === 0) return null
    let best: number | null = null
    let bestDist = Infinity
    nodes.forEach(n => {
      const r = (n as HTMLElement).getBoundingClientRect()
      const środek = r.left + r.width / 2
      const d = Math.abs(clientX - środek)
      if (d < bestDist) { bestDist = d; best = Number((n as HTMLElement).dataset.batchIdx) }
    })
    return best
  }, [])

  const handleDragMove = useCallback((batchNo: string, clientX: number) => {
    const to = indexAtX(clientX)
    if (to == null) return
    const current = allActiveBatches.map(b => b.internalBatchNo)
    const from = current.indexOf(batchNo)
    if (from < 0 || from === to) return
    setOrderOverride(moveBatch(current, from, to))
  }, [allActiveBatches, indexAtX])

  // Zapisujemy CAŁĄ widoczną kolejność, nie samą zmianę — konfiguracja na
  // serwerze ma odpowiadać temu, co hala widzi na pasku, także gdy część
  // partii dołączyła później i szła dotąd po FEFO.
  const handleDragEnd = useCallback(() => {
    if (!dragNo) return
    setDragNo(null)
    const next = allActiveBatches.map(b => b.internalBatchNo)
    // Samo dotknięcie kafla bez przesunięcia nie może generować zapisu —
    // pasek jest dotykany często, a każdy PUT to ruch po sieci na hali.
    if (dragStartOrderRef.current?.join('|') === next.join('|')) return
    settingsApi.saveBatchOrder(next)
      .then(() => { setOrderOverride(null); batchOrderData.refetch?.() })
      .catch(() => {
        // Zapis padł (np. chwilowy brak sieci) — cofamy podgląd do stanu
        // z serwera, żeby pasek nie kłamał o zapisanej kolejności.
        setOrderOverride(null)
        showToast('Nie udało się zapisać kolejności')
      })
  }, [dragNo, allActiveBatches, batchOrderData, showToast])

  // Wejście w tryb układania: gest jest niewidoczny, więc komunikat mówi
  // wprost, co się stało i jak wyjść — inaczej operator nie wie, czemu kafle
  // nagle wyglądają inaczej.
  const enterArrange = useCallback(() => {
    setArranging(true)
    showToast('Układanie kolejności — przeciągnij kafle palcem')
  }, [showToast])

  const resetBatchOrder = useCallback(() => {
    setOrderOverride([])
    settingsApi.saveBatchOrder([])
      .then(() => { setOrderOverride(null); batchOrderData.refetch?.() })
      .catch(() => { setOrderOverride(null); showToast('Nie udało się przywrócić FEFO') })
  }, [batchOrderData, showToast])

  // Świeży stan WYBRANEJ partii po każdym odświeżeniu listy. Bez tego
  // selBatch był snapshotem z momentu kliknięcia kafla — przy kilku wpisach
  // pod rząd „pozostało" liczyło się ze starych kg i auto-zakończenie partii
  // nie odpalało (partia znikała bez kafla ubocznych — klasa błędu 407).
  useEffect(() => {
    const list = (batchData.data?.data ?? []) as RawBatch[]
    setSelBatch(prev => {
      if (!prev) return prev
      const fresh = list.find(b => b.id === prev.id)
      return fresh && Number(fresh.kgAvailable) !== Number(prev.kgAvailable) ? fresh : prev
    })
  }, [batchData.data])
  const totalKgMagazyn = useMemo(() => allActiveBatches.reduce((s, b) => s + Number(b.kgAvailable), 0), [allActiveBatches])

  const workers = useMemo(() =>
    (workerData.data ?? []).filter(u => u.role === 'WORKER_DEBONING'),
    [workerData.data])

  // Liczniki zmiany i kafelki pracowników liczą kg POBRANIA, więc biorą tylko
  // wpisy z DZISIEJSZEGO dnia produkcyjnego. Pobrania przeniesione przez noc
  // siedzą w dzisiejszej sesji (żeby dało się je zważyć), ale ich kilogramy
  // należą do wczoraj — inaczej Ryszard pokazywał 390 zamiast 150 kg.
  const takenToday = useMemo(() => takenOnProductionDay(completeEntries), [completeEntries])

  const perWorker = useMemo(() => {
    const m = new Map<string, { name: string; taken: number; meat: number; count: number; lastAt: number }>()
    for (const e of takenToday) {
      const cur = m.get(e.workerId) ?? { name: e.workerName, taken: 0, meat: 0, count: 0, lastAt: 0 }
      cur.taken += e.kgTaken; cur.meat += e.kgMeat; cur.count += 1
      cur.lastAt = Math.max(cur.lastAt, new Date(entryTime(e)).getTime())
      m.set(e.workerId, cur)
    }
    return m
  }, [takenToday])

  const shift = useMemo(() => {
    const totTaken = takenToday.reduce((s, e) => s + e.kgTaken, 0)
    const totMeat  = takenToday.reduce((s, e) => s + e.kgMeat, 0)
    const totBacks = takenToday.reduce((s, e) => s + (e.kgBacks ?? 0), 0)
    const totBones = takenToday.reduce((s, e) => s + (e.kgBones ?? 0), 0)
    const yieldPct = totTaken > 0 ? (totMeat / totTaken) * 100 : 0
    const hours = session ? Math.max(0.25, (Date.now() - new Date(session.startedAt).getTime()) / 3_600_000) : 0
    const tempo = hours > 0 ? totTaken / hours : 0
    const now = Date.now()
    const activeWorkers = Array.from(perWorker.values()).filter(w => now - w.lastAt < 3_600_000).length
    const prognoza = timeWindow.minutesToClose != null && timeWindow.minutesToClose > 0
      ? totTaken + tempo * (timeWindow.minutesToClose / 60)
      : null
    return { totTaken, totMeat, totBacks, totBones, yieldPct, tempo, activeWorkers, prognoza }
  }, [takenToday, session, perWorker, timeWindow.minutesToClose])

  const alarms = useMemo<HmiAlarm[]>(() => {
    const out: HmiAlarm[] = []
    for (const b of allActiveBatches) {
      const { daysLeft } = getExpiryStatus(b.expiryDate)
      if (daysLeft < 0) out.push({ id: `exp-${b.id}`, level: 'red', text: `Partia ${b.internalBatchNo} przeterminowana — blokada HACCP` })
      else if (daysLeft === 0) out.push({ id: `fefo0-${b.id}`, level: 'red', text: `Partia ${b.internalBatchNo} — termin upływa DZIŚ` })
      else if (daysLeft <= 3) out.push({ id: `fefo-${b.id}`, level: 'amb', text: `Partia ${b.internalBatchNo} — termin za ${daysLeft} dni` })
    }
    const last3 = completeEntries.slice(-3)
    if (last3.length === 3) {
      const avg = last3.reduce((s, e) => s + e.yieldPct, 0) / 3
      if (avg < 60) out.push({ id: 'low-yield', level: 'amb', text: `Niska wydajność ostatnich wpisów (śr. ${fmtPct(avg, 1)})` })
    }
    if (timeWindow.minutesToClose != null && timeWindow.minutesToClose > 0 && timeWindow.minutesToClose <= 30)
      out.push({ id: 'window', level: 'amb', text: `Okno zapisu zamyka się za ${timeWindow.minutesToClose} min` })
    return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'red' ? -1 : 1))
  }, [allActiveBatches, completeEntries, timeWindow.minutesToClose])

  const workerStats = useMemo(() => {
    const rows = Array.from(perWorker.values())
      .map(s => ({ ...s, yieldPct: s.taken > 0 ? (s.meat / s.taken) * 100 : 0 }))
    const key = statsSort === 'taken' ? 'taken' : statsSort === 'meat' ? 'meat' : statsSort === 'count' ? 'count' : 'yieldPct'
    return rows.sort((a, b) => statsDir === 'asc' ? (a as any)[key] - (b as any)[key] : (b as any)[key] - (a as any)[key])
  }, [perWorker, statsSort, statsDir])

  const toggleStatsSort = useCallback((key: StatsSort) => {
    setStatsSort(prev => {
      if (prev === key) { setStatsDir(d => d === 'asc' ? 'desc' : 'asc'); return prev }
      setStatsDir('desc'); return key
    })
  }, [])

  const pendingFinalize = completeEntries.filter(e => (e.kgBacks ?? 0) === 0 && (e.kgBones ?? 0) === 0)
  const finalizeTotalTaken = pendingFinalize.reduce((s, e) => s + e.kgTaken, 0)

  const takenRaw = parseFloat(kgTaken) || 0
  const taken = takenMode === 'poj' ? takenRaw * KG_PER_CONTAINER : takenRaw

  const weighing = useMemo(
    () => computeWeighing({ gross: scale.gross, cartTareKg: cartTareTotal, e2Count }),
    [scale.gross, cartTareTotal, e2Count],
  )
  // Po zapisie frakcji z wagi ten sam wózek nie może pójść drugi raz.
  useEffect(() => { if (mustUnload && scale.gross < 1) setMustUnload(false) }, [mustUnload, scale.gross])
  /** Mięso zważone na rozbiorze, które nie ma jeszcze etykiety słupka. */
  const bezEtykietyLoty = useMemo(() => bezEtykiety(meatLots), [meatLots])
  // Reszta partii już rozebranej musi wejść do najbliższego słupka (właściciel
  // 25.12.2026: odkładana na bok wchodziła po trochu w nową partię). Wyjątek
  // z kodem serwisowym dotyczy konkretnej partii i dnia.
  const [zwolnione, setZwolnione] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(`rozbior_bez_reszty_${getProductionDate()}`) || '[]') } catch { return [] }
  })
  const reszty = useMemo(
    () => batchData.data ? resztyStarych(bezEtykietyLoty, allActiveBatches.map(b => b.internalBatchNo), zwolnione) : [],
    [batchData.data, bezEtykietyLoty, allActiveBatches, zwolnione])
  const [koniecZmiany, setKoniecZmiany] = useState(false)
  /** Ile ćwiartki partii jest jeszcze w systemie: dopóki jest, końcówka czeka. */
  const cwiartka = useMemo(() => Object.fromEntries(allActiveBatches.map(b =>
    [b.internalBatchNo, Number(b.kgAvailable) + (pendingKgByBatch.get(b.id) ?? 0)])), [allActiveBatches, pendingKgByBatch])
  const partiaLaczenia = partiaLaczonego(bezEtykietyLoty, reszty, selBatch?.internalBatchNo)
  const najpierwLaczony = !!partiaLaczenia
  const partiaSwieza = partiaLaczenia || selBatch?.internalBatchNo
    || ([...bezEtykietyLoty].filter(l => !reszty.some(r => r.lotNo === l.lotNo)).sort((a, b) => b.kg - a.kg)[0]?.lotNo ?? '')
  const [slupekStoi, setSlupekStoi] = useState(false)
  useEffect(() => { if (slupekStoi && scale.gross < 1) setSlupekStoi(false) }, [slupekStoi, scale.gross])


  /** Zapisz słupek mięsa (paleta z lotu partii) i wydrukuj jego etykietę. Zwraca true po wydruku. */
  async function printMeatPalletLabel(o: { batch: RawBatch; lotNo?: string; netKg: number; containers: number; cartTare: number | null; targetKg?: number; tareLabel?: string; lots?: LotPick[] }) {
    let zapisany = ''
    try {
      // Termin z lotu mięsa tej partii; gdy lotu nie ma (świeże pobranie
      // jeszcze niezapisane) — termin ćwiartki, żeby etykieta nie wyszła pusta.
      let expiry = o.batch.expiryDate ?? ''
      const partie = o.lots?.length ? o.lots.map(l => l.lotNo) : [o.lotNo || o.batch.internalBatchNo]
      try {
        const lots = await meatStockApi.list(true)
        // Kilka partii w słupku: na etykiecie najkrótszy termin.
        const terminy = lots.data.filter(m => partie.includes(m.lotNo)).map(m => m.expiryDate).filter(Boolean).sort()
        if (terminy[0]) expiry = terminy[0]
      } catch { /* brak sieci nie może blokować etykiety */ }

      const draft = quickPalletDraft({
        netKg: o.netKg,
        containers: o.containers,
        batchNo: o.batch.internalBatchNo,
        lotNo: o.lotNo,
        targetKg: o.targetKg,
        carrierLabel: o.tareLabel ?? (o.cartTare ? `wózek ${fmtKg(o.cartTare, 1)}` : 'bez wózka'),
        carrierKg: o.cartTare ?? 0,
        operator: loggedInUser?.name ?? '',
        productionDate: getProductionDate(),
        expiryDate: expiry,
      })
      if (!draft) { showToast('Brak partii albo wagi — etykieta nie powstała', 'err'); return false }

      if (o.lots?.length) draft.lots = o.lots
      const jedna = draft.lots.length === 1

      const zapisana = await meatPalletsApi.create(draft)
      zapisany = zapisana.palletNo
      if (o.lots?.length) { setSlupekStoi(true); setKoniecZmiany(false) }
      meatStockData.refetch(); palletData.refetch()
      const { default: def, list } = await getDevices()
      const dev = def ?? list[0]
      if (!dev) throw new Error(`Słupek ${zapisana.palletNo} zapisany, ale nie znaleziono drukarki etykiet`)
      await sendZpl(dev, meatPalletLabelZpl({
        palletNo: zapisana.palletNo,
        netKg: draft.kgNet,
        containers: draft.containers,
        productionDate: draft.productionDate,
        expiryDate: draft.expiryDate,
        // Daty uboju i przyjęcia tylko przy JEDNEJ partii — przy dwóch byłyby nieprawdą.
        slaughterDate: jedna ? o.batch.slaughterDate : undefined,
        receivedDate:  jedna ? o.batch.receivedDate : undefined,
        lots: draft.lots,
      }))
      showToast(`Etykieta ${zapisana.palletNo} — ${draft.lots.map(l => `${l.lotNo}: ${fmtKg(l.kg, 1)} kg`).join(' + ')}`)
      return true
    } catch (e: any) {
      const probe = await probeBrowserPrint()
      if (zapisany) {
        // Słupek JEST w programie — ponowne „Etykieta” zapisałoby go drugi raz.
        showToast(`Słupek ${zapisany} zapisany, ale etykieta się nie wydrukowała. Wydrukuj ją: Zważ słupek, Dzisiejsze słupki.`, 'err')
        return false
      }
      showToast(probe.ok ? (e?.message || 'Nie udało się wydrukować etykiety')
        : (probe.reason ?? 'Brak połączenia z drukarką'), 'err')
      return false
    }
  }

  async function drukujSlupek(o: SlupekDoDruku) {
    if (quickBusy || slupekStoi) return
    // Partia zakończona nie jest już na liście: do etykiety wystarczy jej numer.
    // Słupek z jednej partii drukuje JEJ daty, także gdy zaznaczona jest inna.
    const lotNo = o.sklad.lots.length === 1 ? o.sklad.lots[0].lotNo : o.partia
    const nr = lotNo.replace(/-BS$/, '')
    const batch = ((batchData.data?.data ?? []) as RawBatch[]).find(b => b.internalBatchNo === nr)
      ?? ({ internalBatchNo: nr, expiryDate: '' } as RawBatch)
    setQuickBusy(true)
    try {
      await printMeatPalletLabel({ batch, lotNo, netKg: o.sklad.kg, containers: o.containers, cartTare: o.tareKg, tareLabel: o.tareLabel, targetKg: CEL_SLUPKA_KG, lots: o.sklad.lots })
    } finally { setQuickBusy(false) }
  }

  /** Dodruk z ZAPISU słupka, nie z ekranu: etykieta musi być taka sama. */
  async function dodrukujSlupek(p: MeatPallet) {
    setQuickBusy(true)
    try {
      const { default: def, list } = await getDevices()
      const dev = def ?? list[0]
      if (!dev) throw new Error('Nie znaleziono drukarki etykiet')
      await sendZpl(dev, meatPalletLabelZpl({ palletNo: p.palletNo, netKg: p.kgNet, containers: p.containers, productionDate: p.productionDate, expiryDate: p.expiryDate, lots: p.lots }))
      showToast(`Etykieta ${p.palletNo} wydrukowana ponownie`)
    } catch (e: any) { showToast(e?.message || 'Nie udało się wydrukować etykiety', 'err') } finally { setQuickBusy(false) }
  }

  /** Pracownik przywiózł równo 200 kg nowej partii, a reszta starej jeszcze czeka. */
  function resztaNajpierw(bs: boolean): boolean {
    const r = reszty.filter(l => /-BS$/.test(l.lotNo) === bs)
    if (!r.length) return false
    showToast(`Najpierw słupek łączony z resztą: ${r.map(l => `${l.lotNo}, ${fmtKg(l.kg, 1)} kg`).join('; ')}`, 'err')
    return true
  }

  function zglosBrakReszty() {
    const lotNos = reszty.map(l => l.lotNo)
    setCodeAsk({ title: 'Nie ma tej reszty', detail: reszty.map(l => `Partia ${l.lotNo}: ${fmtKg(l.kg, 1)} kg`).join(', '), confirmLabel: 'Pracuj dalej bez reszty',
      run: async code => {
        try { await meatPalletsApi.brakReszty(code, lotNos) } catch (e: any) { return e?.message || 'Nie udało się zapisać' }
        const nowe = [...new Set([...zwolnione, ...lotNos])]
        localStorage.setItem(`rozbior_bez_reszty_${getProductionDate()}`, JSON.stringify(nowe))
        setZwolnione(nowe); setCodeAsk(null)
        return null
      } })
  }

  const autoMode = scale.available && !meatManual
  const autoNet  = autoMode && scale.connected && scale.stable ? weighing.netKg : 0

  const meat = autoMode ? autoNet : (parseFloat(kgMeat) || 0)
  // Suma z już zważonymi porcjami — w trybie zwykłym resumeWeighedKg = 0.
  const meatTooBig = taken > 0 && resumeWeighedKg + meat > taken
  const yieldPct = taken > 0 && meat > 0 && !meatTooBig ? (meat / taken) * 100 : 0
  const canSave = !!selBatch && !!selWorker && taken > 0 && meat > 0 && !meatTooBig
    && (!autoMode || (scale.stable && weighing.ready))
  // Pobranie (mięso później): wystarczy partia + pracownik + ćwiartka; waga nieistotna.
  const canSaveTake = !resumeId && !!selBatch && !!selWorker && taken > 0

  // ── Rozliczenie w kafelku: bieżąca frakcja tymi samymi wózkami, E2 i wagą ──
  const tileTaken = tileSt ? Number(tileSt.kgTaken) : 0
  // Frakcja NA WADZE: etap rozliczenia albo frakcja w poprawce (także z bilansu).
  const weighKind: SettlementKind | null = tileSt ? (fix?.kind ?? tileKind) : null
  const tileNet = !weighKind ? 0
    : autoMode
      ? (scale.connected && scale.stable && !scale.error && weighing.ready && !mustUnload
          ? Math.round((scale.gross - (cartTareTotal ?? 0) - weighing.tareE2Kg) * 100) / 100 : 0)
      : (parseFloat(kgMeat) || 0)
  const kgOfKind = (k: SettlementKind | null) => !tileSt || !k ? 0 : k === 'meat' ? tileSt.meatKg : k === 'backs' ? tileSt.backsKg : tileSt.bonesKg
  const tileSavedKg = kgOfKind(weighKind)
  const fixWeighings = tileSt && fix ? tileSt.weighings.filter(w => w.kind === fix.kind) : []
  const fixReplaced = fix && fix.target && fix.target !== 'add' ? fixWeighings.find(w => w.id === fix.target) ?? null : null
  const tileMeatTooBig = weighKind === 'meat' && tileSt != null
    && tileSt.meatKg - (fixReplaced ? Number(fixReplaced.kgNet) : 0) + tileNet > tileTaken + 0.001
  const fixReady = !fix || (fix.target === 'add' || (!!fixReplaced && fix.reason.length >= 3))
  const canSaveTile = !!weighKind && tileNet > 0 && !tileMeatTooBig && !tile.busy && !tile.pending
    && (autoMode || manualReason.length >= 3) && fixReady
  const tileLabel = weighKind ? SETTLEMENT_LABEL[weighKind] : 'Bilans'
  const tileNext = tileKind === 'meat' ? 'GRZBIETY' : tileKind === 'backs' ? 'KOŚCI' : 'BILANS'
  const tileHint = !weighKind ? ''
    : tile.pending ? 'PONÓW ZAPIS'
    : fix && !fix.target ? 'WYBIERZ WÓZEK DO POPRAWY'
    : fix && fix.target !== 'add' && fix.reason.length < 3 ? 'WYBIERZ POWÓD POPRAWKI'
    : canSaveTile ? (fix ? `ZAPISZ POPRAWKĘ — ${fmtKg(tileNet, 1)} KG` : `ZAPISZ ${tileLabel.toUpperCase()} — ${fmtKg(tileNet, 1)} KG`)
    : mustUnload ? 'ZJEDŹ Z WAGI'
    : tileMeatTooBig ? 'MIĘSO > POBRANE!'
    : !autoMode ? (manualReason.length < 3 ? 'WYBIERZ POWÓD WPISU' : `WPISZ ${tileLabel.toUpperCase()}`)
    : cartTareTotal == null ? 'WYBIERZ WÓZEK'
    : e2Count <= 0 ? 'DODAJ POJEMNIKI E2'
    : !scale.connected ? 'WAGA NIEPODŁĄCZONA'
    : scale.gross <= 0 || weighing.netKg <= 0 ? `WJEDŹ NA WAGĘ — ${tileLabel.toUpperCase()}`
    : !scale.stable ? 'CZEKAM NA STABILNĄ WAGĘ…'
    : `ZWAŻ ${tileLabel.toUpperCase()}`
  // Wózek zapisany, nic nowego na wadze → główny przycisk to samo DALEJ.
  const tileOnlyAdvance = !!tileKind && !fix && !tile.pending && !canSaveTile && tileSavedKg > 0 && tileNet <= 0

  function resetTileInputs() {
    setKgMeat(''); setCartCounts({}); setNoCart(false); setE2Count(guided ? GUIDED_DEFAULT_E2 : 0)
  }

  function tileMeasurement(kind: SettlementKind, reason: string) {
    return autoMode
      ? { kind, kgNet: tileNet, kgGross: scale.gross, tareCartKg: cartTareTotal ?? 0, tareE2Kg: weighing.tareE2Kg, e2Count, weighMode: 'auto' as const, reason }
      : { kind, kgNet: tileNet, weighMode: 'manual' as const, reason: reason ? `${reason} · ręcznie: ${manualReason}` : manualReason }
  }

  /** Po zapisie wózek stoi jeszcze na wadze: następny odczyt dopiero po zjeździe. */
  function afterTileWrite() {
    setMustUnload(autoMode && scale.gross > 1)
    resetTileInputs()
  }

  /** Zapis bieżącego wózka. Zwraca true, gdy serwer potwierdził zapis. */
  async function saveTileWeighing(): Promise<boolean> {
    if (tile.pending) {
      const e = await tile.retryPending()
      if (e) { showToast(e, 'err'); return false }
      afterTileWrite(); return true
    }
    if (!tileKind || !canSaveTile || fix) return false
    const kind = tileKind, kg = tileNet
    const label = { containers: e2Count, cartTare: cartTareTotal, s: tileSt }
    const err = await tile.weigh(tileMeasurement(kind, ''))
    if (err) { showToast(err, 'err'); return false }
    showToast(`Zapisano ${SETTLEMENT_LABEL[kind].toLowerCase()}: ${fmtKg(kg, 1)} kg`)
    afterTileWrite()
    // Mięso równe 200 kg = gotowy słupek: etykieta od razu (mięso jest już na locie partii),
    // operator nie wjeżdża drugi raz po zważeniu grzbietów i kości. Druk w tle — nie blokuje dalej.
    const batch = label.s ? ((batchData.data?.data ?? []) as RawBatch[]).find(b => b.id === label.s!.rawBatchId) : undefined
    if (kind === 'meat' && autoMode && batch && isSettlementAutoLabel(kg) && !resztaNajpierw(label.s!.meatType === 'bs')) {
      void printMeatPalletLabel({ batch, netKg: kg, containers: label.containers, cartTare: label.cartTare,
        lotNo: label.s!.meatType === 'bs' ? `${batch.internalBatchNo}-BS` : undefined, targetKg: SETTLEMENT_AUTO_LABEL_KG })
    }
    return true
  }

  initialMeatResultRef.current = (err, m) => {
    if (err) { showToast(`Mięso nie zapisane: ${err}`, 'err'); return }
    showToast(`Zapisano mięso: ${fmtKg(m.kgNet, 1)} kg — zjedź z wagi, potem grzbiety`)
    const s = tile.latest()
    const batch = s ? ((batchData.data?.data ?? []) as RawBatch[]).find(b => b.id === s.rawBatchId) : undefined
    if (s && batch && m.weighMode === 'auto' && isSettlementAutoLabel(m.kgNet) && !resztaNajpierw(s.meatType === 'bs')) {
      void printMeatPalletLabel({ batch, netKg: m.kgNet, containers: m.e2Count ?? 0, cartTare: m.tareCartKg ?? null,
        lotNo: s.meatType === 'bs' ? `${batch.internalBatchNo}-BS` : undefined, targetKg: SETTLEMENT_AUTO_LABEL_KG })
    }
  }

  /** DALEJ z bieżącego etapu serwera (po zapisie stan z tile.latest(), nie z renderu). */
  async function advanceTile(): Promise<boolean> {
    const s = tile.latest()
    const kind = tileStage(s)
    if (!s || !kind) return false
    const saved = kind === 'meat' ? s.meatKg : kind === 'backs' ? s.backsKg : s.bonesKg
    if (saved <= 0) return false
    if (kind === 'meat') {
      const { cancelled, error } = await guardYield(Number(s.kgTaken), s.meatKg, (s.meatType as MeatType | undefined) ?? 'zs',
        override => tile.advance('meat', override))
      if (cancelled) return false
      if (error) { showToast(error, 'err'); return false }
    } else {
      const err = await tile.advance(kind)
      if (err) { showToast(err, 'err'); return false }
    }
    resetTileInputs(); setManualReason('')
    return true
  }

  /** Jeden przycisk: zapisz ten wózek i przejdź do następnej frakcji. */
  async function saveAndAdvanceTile() {
    if (await saveTileWeighing()) await advanceTile()
  }

  /** Po poprawce wróć tam, gdzie operator był (serwer cofa etap do poprawionej frakcji). */
  async function climbTileTo(target: SettlementStage) {
    const goal = SETTLEMENT_STAGES.indexOf(target)
    for (let guard = 0; guard < 3; guard++) {
      const s = tile.latest()
      if (!s || SETTLEMENT_STAGES.indexOf(s.stage) >= goal) return
      if (!await advanceTile()) return
    }
  }

  function startFix(kind: SettlementKind) {
    if (!tileSt || tile.busy || tile.pending) return
    const ws = tileSt.weighings.filter(w => w.kind === kind)
    setFix({ kind, returnTo: fix?.returnTo ?? tileSt.stage, target: ws.length === 1 ? ws[0].id : ws.length === 0 ? 'add' : null, reason: '' })
    resetTileInputs(); setManualReason('')
    setMustUnload(autoMode && scale.gross > 1)
  }

  async function cancelFix() {
    const f = fix
    setFix(null); resetTileInputs(); setManualReason('')
    if (f) await climbTileTo(f.returnTo)
  }

  async function saveFix() {
    const f = fix
    if (!f) return
    let err: string | null
    if (tile.pending) err = await tile.retryPending()
    else {
      if (!canSaveTile) return
      if (f.target === 'add') {
        const s = tile.latest()
        err = s && s.stage !== f.kind ? await tile.reopen(f.kind) : null
        if (!err) err = await tile.weigh(tileMeasurement(f.kind, 'Doważone przy poprawce'))
      } else if (f.target) {
        err = await tile.correct(f.target, tileMeasurement(f.kind, f.reason))
      } else return
    }
    if (err) { showToast(err, 'err'); return }
    showToast(`Poprawiono ${SETTLEMENT_LABEL[f.kind].toLowerCase()} — zapisane z powodem`)
    afterTileWrite(); setFix(null); setManualReason('')
    await climbTileTo(f.returnTo)
  }

  function leaveTile() {
    tile.close(); setMustUnload(false); setManualReason(''); setFix(null); setExceptionOpen(false); setExceptionError('')
    setSelWorker(null); setKgTaken(''); setKgMeat(''); setActive('taken'); setMeatManual(false); setMeatType('zs')
    setCartCounts({}); setNoCart(false); setE2Count(guided ? GUIDED_DEFAULT_E2 : 0)
    refetchEntries(); batchData.refetch(); byprodToday.refetch(); byproductsData.refetch()
  }

  async function finishTile(exception?: { code: string; reason: string }) {
    const s0 = tile.latest()
    if (!s0) return
    const err = await tile.finish(exception)
    if (err) {
      if (exception) setExceptionError(err); else showToast(err, 'err')
      return
    }
    const s1 = tile.latest() ?? s0
    const taken0 = Number(s0.kgTaken)
    showToast(`Pobranie ${s0.workerName} rozliczone — ${fmtKg(s1.totalKg, 1)} z ${fmtKg(taken0, 1)} kg`)
    flashSaveSummary({ batchNo: s0.rawBatchNo, workerName: s0.workerName, takenKg: taken0, meatKg: s1.meatKg, kind: 'saved',
      meatType: (s0.meatType as MeatType | undefined) ?? 'zs',
      settlement: { backsKg: s1.backsKg, bonesKg: s1.bonesKg, totalKg: s1.totalKg, differenceKg: s1.differenceKg,
        balancePct: s1.balancePct, withinTolerance: s1.withinTolerance,
        exceptionReason: s1.settlementException?.reason ?? exception?.reason ?? null } })
    leaveTile()
    maybeFinishAfterComplete(s0.rawBatchId, s0.id)
  }

  // Strażnik zjazdu z wagi: zapamiętaj ostatni kompletny stabilny odczyt mięsa,
  // a gdy wózek zjedzie bez ZAPISZ — pokaż okno z zamrożonymi kilogramami.
  useEffect(() => {
    const snap = buildMeatSnapshot({
      autoMode,
      connected: scale.connected,
      ready: weighing.ready,
      blocked: wizard != null || finishPrompt != null || settlement != null || settlementOpening || tileSt != null,
      netKg: weighing.netKg,
      gross: scale.gross,
      cartTareKg: cartTareTotal,
      e2Count,
      worker: selWorker,
      batch: selBatch,
      takenKg: taken,
      weighedSoFarKg: resumeWeighedKg,
      resumeId,
    })
    setMeatDriveOff(s => driveOffStep(
      s,
      { connected: scale.connected, stable: scale.stable, gross: scale.gross },
      snap,
    ))
  }, [autoMode, scale.connected, scale.stable, scale.gross, weighing.ready, weighing.netKg,
      cartTareTotal, e2Count, selWorker, selBatch, taken, resumeWeighedKg, resumeId,
       wizard, finishPrompt, settlement, settlementOpening, tileSt])

  const saveHint = !selBatch ? 'WYBIERZ PARTIĘ'
    : !selWorker ? 'WYBIERZ PRACOWNIKA'
    : autoMode && cartTareTotal == null ? 'WYBIERZ WÓZEK'
    : autoMode && e2Count <= 0 ? 'DODAJ POJEMNIKI E2'
    : autoMode && !scale.connected ? 'WAGA NIEPODŁĄCZONA'
    : autoMode && weighing.netKg <= 0 ? 'WJEDŹ NA WAGĘ'
    : autoMode && !scale.stable ? 'CZEKAM NA STABILNĄ WAGĘ…'
    : taken <= 0 ? 'PODAJ WAGĘ ZABRANĄ'
    : meat <= 0 ? 'PODAJ WAGĘ MIĘSA'
    : meatTooBig ? 'MIĘSO > ZABRANE!'
    // Nazwisko NA PRZYCISKU. Po zapisie pracownik zostaje zaznaczony (kolejna
    // sztuka zwykle tego samego), więc nietrafione dotknięcie kafelka wysyłało
    // ważenie na poprzednika — i wyglądało to na zniknięcie wpisu (prod
    // 2026-08-14: wózek DAWIDA zapisany na DENYSA, potem zważony drugi raz).
    // Zero dodatkowych dotknięć, a pomyłkę widać, ZANIM się wydarzy.
    : `ZAPISZ — ${selWorker.name.toUpperCase()}${autoMode ? ` · ${fmtKg(meat, 1)} KG` : ''}`

  // ── Tryb prowadzony (wariant „wzmocnione prowadzenie") ──
  // Który krok cyklu jest teraz aktywny — steruje wielkim banerem u góry
  // kolumny wpisu. Dane pozostają widoczne; zmienia się tylko prowadzenie.
  const totalSteps = 5
  const stepNo = !selBatch ? 1 : !selWorker ? 2 : taken <= 0 ? 3 : !canSave ? 4 : 5
  const guideTitle = !selBatch ? 'Wybierz partię'
    : !selWorker ? 'Wybierz pracownika'
    : taken <= 0 ? 'Podaj ilość pobranej ćwiartki'
    : canSave ? (autoMode ? `Gotowe — zapisz ${fmtKg(meat, 1)} kg mięsa` : 'Gotowe — zapisz wpis')
    : meatTooBig ? 'Mięso większe niż zabrane — popraw!'
    : autoMode && cartTareTotal == null ? 'Wybierz wózek'
    : autoMode && e2Count <= 0 ? 'Dodaj pojemniki E2'
    : autoMode && !scale.connected ? 'Waga niepodłączona'
    : autoMode && weighing.netKg <= 0 ? 'Wjedź wózkiem na wagę'
    : autoMode && !scale.stable ? 'Czekaj na stabilną wagę…'
    : 'Podaj wagę mięsa'
  const guideHref = !selBatch ? 'wybór na górnym pasku'
    : !selWorker ? 'kafle po lewej'
    : taken <= 0 ? 'klawiatura poniżej'
    : canSave ? 'duży przycisk na dole'
    : meatTooBig ? 'popraw wagę'
    : autoMode ? 'panel wagi po prawej'
    : 'klawiatura poniżej'
  const guideReady = canSave
  // Prowadzenie w trakcie rozliczenia pobrania w kafelku.
  const bnStep = tileSt ? (weighKind === 'meat' ? 1 : weighKind === 'backs' ? 2 : weighKind === 'bones' ? 3 : 4) : stepNo
  const bnTotal = tileSt ? 4 : totalSteps
  const laczenieTeraz = najpierwLaczony && !tileSt && !resumeId && !selWorker && !!selBatch
  const bnReady = tileSt ? (weighKind ? canSaveTile || tileOnlyAdvance : tileSt.withinTolerance) : guideReady
  const bnError = tileSt ? (tileMeatTooBig || (!weighKind && !tileSt.withinTolerance)) : meatTooBig
  const bnTitle = !tileSt ? guideTitle
    : fix ? `Poprawa: ${tileLabel.toLowerCase()} — ${fix.target === 'add' ? 'doważ wózek' : fixReplaced ? 'zważ ten wózek jeszcze raz' : 'wybierz wózek'}`
    : !tileKind ? (tileSt.withinTolerance ? 'Bilans w tolerancji — zatwierdź' : 'Bilans poza tolerancją — popraw ważenie albo wyjątek')
    : tileOnlyAdvance ? `${tileLabel}: ${fmtKg(tileSavedKg, 1)} kg zapisane — DALEJ`
    : `Zważ ${tileLabel.toLowerCase()} — ${tileSt.workerName}`
  const bnHref = !tileSt ? guideHref
    : fix ? `po zapisie wracasz do: ${fix.returnTo === 'balance' ? 'bilansu' : SETTLEMENT_LABEL[fix.returnTo as SettlementKind].toLowerCase()}`
    : tileKind ? `pobranie ${fmtKg(tileTaken, 1)} kg · mięso → grzbiety → kości` : 'bilans na środku ekranu'

  const pressKey = useCallback((k: string) => {
    // Zwolnienie "." po długim przytrzymaniu (menu serwisowe) generuje jeszcze
    // click — nie może dopisać kropki do pola wagi.
    if (k === '.' && Date.now() - serviceFiredAtRef.current < 500) return
    // W trybie auto numpad pisze do mięsa tylko po świadomym przejęciu ręcznym.
    if (active === 'meat' && scale.available && !meatManual) setMeatManual(true)
    const apply = (prev: string): string => {
      if (k === '⌫') return prev.slice(0, -1)
      if (k === '.') return prev.includes('.') ? prev : (prev === '' ? '0.' : prev + '.')
      const next = prev + k
      if (next.replace('.', '').length > 6) return prev
      const dot = next.indexOf('.')
      if (dot >= 0 && next.length - dot - 1 > 2) return prev
      return next
    }
    if (active === 'taken') setKgTaken(apply)
    else setKgMeat(apply)
  }, [active, scale.available, meatManual])

  const clearActiveField = useCallback(() => {
    if (active === 'taken') setKgTaken(''); else setKgMeat('')
  }, [active])
  const handleBackStart = useCallback(() => { longPressRef.current = setTimeout(clearActiveField, 600) }, [clearActiveField])
  const handleBackEnd = useCallback(() => {
    if (longPressRef.current) { clearTimeout(longPressRef.current); longPressRef.current = null }
  }, [])

  const switchTakenMode = useCallback((mode: 'kg' | 'poj') => {
    setTakenMode(mode); setKgTaken(''); setActive('taken')
  }, [])
  const pickBatch = useCallback((b: RawBatch) => {
    // W trybie domykania pobrania klik w partię = wyjście z trybu (pomyłka
    // operatora nie może blokować ekranu — pobranie zostaje na kafelku).
    if (resumeId) {
      setResumeId(null)
      setMeatManual(false)
    }
    // Ponowne dotknięcie TEJ SAMEJ partii nie może kasować wpisanych kg —
    // operator traciłby wagę przy każdym omyłkowym dotknięciu kafla, a od
    // 1.0.73 trzykrotne dotknięcie jest gestem włączającym układanie paska.
    if (selBatch?.id === b.id) { setSelBatch(b); return }
    setSelBatch(b); setKgTaken(''); setKgMeat(''); setActive('taken')
  }, [resumeId, selBatch?.id])
  // Kolejka pobrań widziana przez pryzmat suwaka Z/S↔B/S: przy B/S kafelek
  // pokazuje pobranie b/s (np. 15 kg), a otwarte 150 kg z/s tego samego
  // pracownika NIE blokuje dołożenia b/s (zgłoszenie z hali 28.07).
  const queuedTakes = useMemo<QueuedTake[]>(
    () => pendingTakes.map(p => ({
      id: p.id,
      workerId: String((p as any).workerId ?? ''),
      rawBatchId: String((p as any).rawBatchId ?? ''),
      rawBatchNo: String((p as any).rawBatchNo ?? ''),
      kgTaken: Number((p as any).kgTaken || 0),
      kgMeatWeighed: Number((p as any).kgMeatWeighed || 0),
      meatType: (p as any).meatType ?? 'zs',
    })),
    [pendingTakes])

  const takeStateByWorker = useMemo(() => {
    const m = new Map<string, WorkerTakeState>()
    for (const w of workers) m.set(w.id, workerTakeState(queuedTakes, w.id, meatType, selBatch?.id ?? null))
    return m
  }, [queuedTakes, workers, meatType, selBatch])

  // Edycja otwartego pobrania — przytrzymanie kafelka pracownika z „⏳ czeka".
  const [takeEdit, setTakeEdit] = useState<{ entry: DeboningEntry; value: string } | null>(null)
  // Kod serwisowy przed zmianą/usunięciem pobrania lub wpisu (prośba z hali 2026-11-06).
  const [codeAsk, setCodeAsk] = useState<{ title: string; detail: string; confirmLabel: string; danger?: boolean; run: (code: string) => Promise<string | null> } | null>(null)
  // Pobranie z rozliczeniem pracownika: kod sprawdza serwer; wpisy starego typu — panel.
  const localCode = (e: DeboningEntry, code: string) => (e.settlementStage || code === SERVICE_CODE ? null : 'Błędny kod serwisowy — nic nie zmieniono')
  const operatorName = loggedInUser?.name ?? ''

  /** Pobranie per pracownik wchodzi do TEGO SAMEGO kafelka ważenia: zablokowana
   *  ćwiartka u góry, poniżej frakcja (mięso → grzbiety → kości), z prawej bilans. */
  const openTile = useCallback((state: TakeSettlement, initial?: SettlementInitial) => {
    const all = (batchData.data?.data ?? []) as RawBatch[]
    const b = all.find(x => x.id === state.rawBatchId)
      ?? ({ id: state.rawBatchId, internalBatchNo: state.rawBatchNo, kgAvailable: 0, expiryDate: '' } as unknown as RawBatch)
    setSelBatch(b)
    const w = workers.find(x => x.id === state.workerId) ?? null
    if (w) setSelWorker(w)
    setResumeId(null); setMeatDriveOff(DRIVE_OFF_IDLE); setMustUnload(false); setManualReason(''); setFix(null)
    setTakenMode('kg'); setKgTaken(String(state.kgTaken)); setKgMeat(''); setMeatManual(false)
    setCartCounts({}); setNoCart(false); setE2Count(guided ? GUIDED_DEFAULT_E2 : 0)
    setMeatType((state.meatType as MeatType | undefined) ?? 'zs'); setActive('meat')
    dismissSaveSummary()
    tile.open(state, initial)
  }, [batchData.data, workers, guided, tile.open, dismissSaveSummary])

  // Klik w kafelek pracownika z otwartym pobraniem: wraca do formularza z
  // wpisaną, zablokowaną ćwiartką; operator tylko wjeżdża na wagę i zapisuje.
  const resumeTake = useCallback(async (e: DeboningEntry) => {
    if (settlementLaunchRef.current) return
    settlementLaunchRef.current = true; setSettlementOpening(true)
    try {
      const state = await takeSettlementApi.start(e.id)
      if (state.mode === 'worker') { openTile(state); return }
      showToast('Partia rozpoczęta w starym trybie — uboczne nadal zbiorczo')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Nie udało się otworzyć rozliczenia', 'err')
      return
    } finally { settlementLaunchRef.current = false; setSettlementOpening(false) }
    // Partia pobrania mogła się już WYCZERPAĆ (0 kg = poza listą aktywnych) —
    // domknięcie mięsem musi działać mimo to (prod 2026-07-09, Anatoli/407):
    // szukamy w PEŁNEJ liście partii, nie tylko aktywnych.
    const all = (batchData.data?.data ?? []) as RawBatch[]
    // Fallback: partii może już nie być na liście (np. usunięta w biurze) —
    // pseudo-partia z danych pobrania, żeby dało się DOMKNĄĆ ważenie
    // (bez tego numpad zostawał zablokowany: „WYBIERZ PARTIĘ").
    const b = all.find(x => x.id === e.rawBatchId)
      ?? ({ id: e.rawBatchId, internalBatchNo: e.rawBatchNo, kgAvailable: 0, expiryDate: '' } as unknown as RawBatch)
    setSelBatch(b)
    const w = workers.find(x => x.id === e.workerId) ?? null
    if (w) setSelWorker(w)
    setResumeId(e.id)
    setTakenMode('kg')
    setKgTaken(String(e.kgTaken))
    setKgMeat('')
    setMeatManual(false)
    // Przełącznik pokazuje rodzaj TEGO pobrania — operator domyka b/s jako b/s,
    // nawet jeśli w międzyczasie ekran wrócił do Z/S.
    setMeatType((e.meatType as MeatType | undefined) ?? 'zs')
    setActive('meat')
  }, [batchData.data, workers, showToast, openTile])

  const cancelResume = useCallback(() => {
    setResumeId(null)
    setMeatDriveOff(DRIVE_OFF_IDLE)
    setKgTaken(''); setKgMeat(''); setActive('taken'); setMeatManual(false); setMeatType('zs')
  }, [])

  const pickWorker = useCallback((w: User) => {
    // Pomyłka nie może blokować ekranu: klik w innego pracownika wychodzi
    // z trybu domykania (pobranie zostaje na kafelku) i wybiera normalnie;
    // pracownik z otwartym pobraniem wchodzi w domknięcie mięsem.
    // O tym, KTÓRE pobranie widzi operator, decyduje suwak Z/S↔B/S — patrz
    // utils/workerTakeQueue (ta sama funkcja maluje kafelek).
    if (tileSt) { tile.close(); setMustUnload(false); setManualReason(''); setFix(null); setExceptionOpen(false) }
    const st = takeStateByWorker.get(w.id)
    if (st?.action === 'wrong-batch') {
      showToast(`${w.name} czeka z mięsem z partii ${(st.wrongBatchNos ?? []).join(', ')} — wybierz partię ${(st.wrongBatchNos ?? [])[0]}, żeby zważyć`, 'err')
      return
    }
    if (st?.action === 'resume' && st.resumeEntryId) {
      const e = pendingTakes.find(p => p.id === st.resumeEntryId) as DeboningEntry | undefined
      if (e) { resumeTake(e); return }
    }
    // Nowe pobranie. Na WYCZERPANEJ partii nie ma z czego pobrać — bez tego
    // komunikatu operator w trybie B/S klikałby w szary kafel bez reakcji.
    if (batchWaitingOnlyForMeat && selBatch) {
      showToast(`Partia ${selBatch.internalBatchNo} jest już cała rozdana — wybierz inną partię, żeby pobrać ${meatType === 'bs' ? 'b/s' : 'ćwiartkę'}`, 'err')
      return
    }
    if (resumeId) { setResumeId(null); setMeatManual(false) }
    setSelWorker(w); setKgTaken(''); setKgMeat(''); setActive('taken')
  }, [tileSt, tile.close, resumeId, takeStateByWorker, resumeTake, selBatch, pendingTakes, meatType,
      batchWaitingOnlyForMeat, showToast])

  async function handleStartDay() {
    const err = await startDay()
    if (err) showToast(err, 'err'); else showToast('Dzień produkcyjny rozpoczęty')
  }

  // ── Strażnik wydajności: pasmo z/s 60–71%, b/s 45–60% ────────────────────
  //
  // Poza pasmem najczęściej oznacza tarę wózka wliczoną w mięso (431, 442,
  // 443, 444 — różnice 87–110 kg). Zapis czeka na decyzję operatora: poprawia
  // wpis albo wpisuje kod serwisowy. Źródłem prawdy zostaje backend — lustro
  // tylko oszczędza rundę po sieci, a jego 400 też otwiera to okno (kiosk może
  // być starszej wersji niż API).
  //
  // Ważenie CZĘŚCIOWE (weighPart) celowo NIE przechodzi przez strażnika:
  // 50 kg z pobrania 300 kg to 16,7%, a pasmo dotyczy dopiero SUMY porcji
  // w chwili domknięcia.

  function askYieldOverride(message: string): Promise<boolean> {
    return new Promise(resolve => setYieldBlock({
      message,
      decide: (override: boolean) => { setYieldBlock(null); resolve(override) },
    }))
  }

  /** `cancelled` = operator wybrał „Popraw wpis" — nic nie zapisano i nie ma
   *  o czym krzyczeć toastem; wywołujący ma po prostu wrócić do edycji. */
  async function guardYield(
    kgTaken: number, kgMeat: number, kind: MeatType,
    run: (override: boolean) => Promise<string | null>,
  ): Promise<{ cancelled: boolean; error: string | null }> {
    const local = yieldBandError(kgTaken, kgMeat, kind)
    if (local) {
      if (!await askYieldOverride(local)) return { cancelled: true, error: null }
      return { cancelled: false, error: await run(true) }
    }
    const err = await run(false)
    if (err && err.includes('kodu serwisowego')) {
      if (!await askYieldOverride(err)) return { cancelled: true, error: null }
      return { cancelled: false, error: await run(true) }
    }
    return { cancelled: false, error: err }
  }

  /** For fresh batches, even the old "take + meat at once" button must enter
   * the full settlement. Existing bulk batches stay legacy without rewriting history. */
  async function launchFreshSettlement(b: RawBatch, workerId: string, kg: number, initial: SettlementInitial): Promise<boolean> {
    if (settlementLaunchRef.current || !session) return true
    settlementLaunchRef.current = true; setSettlementOpening(true)
    try {
      if ((await takeSettlementApi.mode(b.id)).mode === 'legacy') return false
      const err = await addTake({ sessionId: session.id, rawBatchId: b.id, workerId, kgTaken: kg, meatType, perWorker: true }, session, Number(b.kgAvailable), b.expiryDate)
      if (err) { showToast(err, 'err'); return true }
      const created = lastTakeRef.current
      // Input has already been taken from stock. Never repeat createTake after
      // a failed second request (it would merge and double the nominal input).
      setKgTaken(''); setKgMeat(''); setSelWorker(null); setResumeId(null)
      setMeatDriveOff(DRIVE_OFF_IDLE); batchData.refetch()
      if (!created) { showToast('Pobranie zapisane — otwórz rozliczenie z kafelka pracownika', 'err'); return true }
      const state = await takeSettlementApi.start(created.id)
      openTile(state, initial)
      // Wózek z mięsem stoi jeszcze na wadze: grzbiety dopiero po zjeździe (jak po ZAPISZ w kafelku).
      if (initial.kgNet > 0 && initial.weighMode === 'auto') setMustUnload(true)
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Nie udało się otworzyć rozliczenia', 'err')
      return true
    } finally { settlementLaunchRef.current = false; setSettlementOpening(false) }
  }

  async function handleSave() {
    if (addLoading || !canSave || !selBatch || !selWorker || !session) return
    if (await launchFreshSettlement(selBatch, selWorker.id, taken, {
      kgNet: meat, weighMode: autoMode ? 'auto' : 'manual',
      ...(autoMode ? { kgGross: scale.gross, tareCartKg: cartTareTotal ?? 0, tareE2Kg: weighing.tareE2Kg, e2Count } : {}),
    })) return
    const { cancelled, error: err } = await guardYield(taken, meat, meatType, override => addEntry(
      {
        sessionId: session.id, rawBatchId: selBatch.id, workerId: selWorker.id,
        kgTaken: taken, kgMeat: meat, meatType,
        ...(override ? { overrideYield: true } : {}),
        ...(scale.available ? {
          weighMode: autoMode ? 'auto' as const : 'manual' as const,
          ...(autoMode ? {
            kgGross: scale.gross,
            tareCartKg: cartTareTotal ?? undefined,
            tareE2Kg: weighing.tareE2Kg,
            e2Count,
          } : {}),
        } : {}),
      },
      session, Number(selBatch.kgAvailable), selBatch.expiryDate,
    ))
    if (cancelled) return
    if (err) { showToast(err, 'err'); return }
    batchData.refetch()
    setSaveFlash(true)
    if (saveFlashRef.current) clearTimeout(saveFlashRef.current)
    saveFlashRef.current = setTimeout(() => setSaveFlash(false), 350)
    setKgTaken(''); setKgMeat(''); setActive('taken'); setMeatManual(false); setMeatType('zs')
    setMeatDriveOff(DRIVE_OFF_IDLE)
    // Po zapisie zostaje TYLKO partia — reszta startuje od nowa (decyzja hali,
    // 2026-08-14). Wcześniej v10 trzymało pracownika, wózek i pojemniki „bo
    // kolejna sztuka zwykle taka sama"; kosztowało to wpis zapisany na
    // poprzedniego pracownika, gdy dotknięcie kafelka nie złapało — wózek
    // DAWIDA wylądował na DENYSIE i wyglądało to na zniknięcie wpisu.
    // Kilka dotknięć więcej jest tańsze niż korekta akordu i fantomowe kg
    // na partii.
    setSelWorker(null)
    setCartCounts({})
    setNoCart(false)
    // v11 podpowiada typowe 5 pojemników, v10 każe je wskazać świadomie.
    setE2Count(guided ? GUIDED_DEFAULT_E2 : 0)
    setUndoUntil(Date.now() + 60_000); setUndoNow(Date.now())
    showToast(`Zapisano: ${fmtKg(meat)} kg mięsa`)
    flashSaveSummary({ batchNo: selBatch.internalBatchNo, workerName: selWorker.name, takenKg: taken, meatKg: meat, kind: 'saved', meatType })

    maybeFinishBatch(selBatch, taken)
  }

  // Automatyczne zakończenie partii: gdy sztuka wyczerpała ćwiartkę (zostało
  // mniej niż na kolejną), sam pokazuj komunikat o ważeniu ubocznych — bez
  // klikania „Zakończ partię". Wołane z ZAPISZ i z okna zjazdu z wagi.
  function maybeFinishBatch(b: RawBatch, takenKg: number) {
    const remaining = Number(b.kgAvailable) - takenKg
    if (remaining > 0.5) return
    if (byproductsByBatch.has(b.id)) return
    if (pendingTakes.some(p => (p as any).rawBatchId === b.id)) return
    setSelBatch(prev => (prev?.id === b.id ? null : prev)) // wyczerpana — operator wybierze następną
    byproductsApi.finish(b.id, loggedInUser?.name)
      .then(async rec => {
        byproductsData.refetch()
        const worker = await takeSettlementApi.mode(b.id).then(m => m.mode === 'worker').catch(() => false)
        setFinishPrompt({ batch: b, record: rec, worker })
      })
      // Backend i tak sam zakańcza wyczerpaną partię (gwarancja serwerowa) —
      // tu tylko informacja, że prompt ważenia nie wyskoczył.
      .catch(() => showToast(`Partia ${b.internalBatchNo} wyczerpana — zważ uboczne z szarego kafla`, 'err'))
  }

  // Zapis samego pobrania ćwiartki (mięso zważy się później).
  async function handleSaveTake() {
    if (addTakeLoading || !selBatch || !selWorker || taken <= 0 || !session) return
    const err = await addTake(
      { sessionId: session.id, rawBatchId: selBatch.id, workerId: selWorker.id, kgTaken: taken, meatType, perWorker: true },
      session, Number(selBatch.kgAvailable), selBatch.expiryDate,
    )
    if (err) { showToast(err, 'err'); return }
    batchData.refetch()
    const takenBy = selWorker
    setKgTaken(''); setKgMeat(''); setActive('taken'); setMeatManual(false); setMeatType('zs')
    setMeatDriveOff(DRIVE_OFF_IDLE)
    // Pobranie zapisane — następny krok to wybór pracownika od zera, bez podświetlonego poprzedniego.
    setSelWorker(null)
    showToast(`Pobrano ${fmtKg(taken, 1)} kg — czeka na zważenie`)
    flashSaveSummary({ batchNo: selBatch.internalBatchNo, workerName: takenBy.name, takenKg: taken, meatKg: null, kind: 'taken' })
    // Pobranie NIE zakańcza partii, nawet gdy wyczerpało kg — mięso dopiero
    // przyjdzie na wagę. Zakończenie odpala się przy domknięciu OSTATNIEGO
    // pobrania (handleCompleteTake + gwarancja serwerowa).
  }

  // ZAPISZ w trybie domykania: jeden przycisk — o „część czy całość" decyduje
  // łączny % (wariant wybrany 2026-07-18; szczegóły w utils/partialWeighing).
  async function handleCompleteTake() {
    if (completeTakeLoading || weighPartLoading || !resumeId || meat <= 0 || meatTooBig || !session) return
    if (decideTakeSave(resumeWeighedKg, meat, taken, meatType) === 'ask') {
      setPartialPrompt({ portionKg: meat, weighedKg: resumeWeighedKg, takenKg: taken })
      return
    }
    await doCompleteTake()
  }

  // Porcja zapisana, pobranie zostaje otwarte — mięso od razu na magazynie.
  async function handleWeighPart() {
    if (weighPartLoading || !resumeId || meat <= 0 || !session) return
    const portion = meat
    const takenNow = taken
    const err = await weighPart(resumeId, {
      kgMeat: portion, meatType,
      ...(scale.available ? {
        weighMode: autoMode ? 'auto' as const : 'manual' as const,
        ...(autoMode ? {
          kgGross: scale.gross,
          tareCartKg: cartTareTotal ?? undefined,
          tareE2Kg: weighing.tareE2Kg,
          e2Count,
        } : {}),
      } : {}),
    }, session)
    if (err) { showToast(err, 'err'); return }
    setPartialPrompt(null)
    setResumeId(null)
    setMeatDriveOff(DRIVE_OFF_IDLE)
    // Pobranie ZOSTAJE otwarte — suwak musi zostać na jego rodzaju, inaczej
    // powrót do Z/S zdejmuje to pobranie z kafelka i wygląda, jakby zniknęło.
    setKgTaken(''); setKgMeat(''); setActive('taken'); setMeatManual(false)
    showToast(`Zapisano ${fmtKg(portion, 1)} kg — razem ${fmtKg(resumeWeighedKg + portion, 1)}/${fmtKg(takenNow, 1)} kg, pobranie otwarte`)
    flashSaveSummary({
      batchNo: selBatch?.internalBatchNo ?? '', workerName: selWorker?.name ?? '',
      takenKg: takenNow, meatKg: resumeWeighedKg + portion, kind: 'partial', meatType,
    })
  }

  // ── Zjazd z wagi bez ZAPISZ: zapis z ZAMROŻONEGO odczytu ──────────────────
  // Pola ważenia buduje meatSaveDto (utils/meatDriveOff) — tam też mieszka test
  // niezmiennika, którego pilnuje backend: brutto − tary = kgMeat ±0,5 kg.

  // Partia ze snapshotu (operator mógł w międzyczasie nic nie zmienić — modal
  // przykrywa ekran — ale partia bywa już poza listą aktywnych, gdy zeszła do 0).
  function driveOffBatch(s: MeatSnapshot): RawBatch | null {
    const all = (batchData.data?.data ?? []) as RawBatch[]
    return all.find(x => x.id === s.batchId) ?? (selBatch?.id === s.batchId ? selBatch : null)
  }

  /** keepKind: pobranie zostaje OTWARTE (porcja) — suwak zostaje na jego
   *  rodzaju, żeby pobranie nie zniknęło z kafelka po powrocie do Z/S. */
  function clearAfterDriveOff(keepKind = false) {
    setMeatDriveOff(DRIVE_OFF_IDLE)
    setResumeId(null)
    setKgTaken(''); setKgMeat(''); setActive('taken'); setMeatManual(false)
    if (!keepKind) setMeatType('zs')
    setSaveFlash(true)
    if (saveFlashRef.current) clearTimeout(saveFlashRef.current)
    saveFlashRef.current = setTimeout(() => setSaveFlash(false), 350)
  }

  // Porcja — pobranie zostaje otwarte, mięso od razu na magazyn.
  async function driveOffSavePart(s: MeatSnapshot) {
    if (!session || !s.resumeId) return
    const err = await weighPart(s.resumeId, meatSaveDto(s), session)
    if (err) { showToast(err, 'err'); return } // okno zostaje — operator ponawia
    clearAfterDriveOff(true)
    showToast(`Zapisano ${fmtKg(s.netKg, 1)} kg — razem ${fmtKg(s.weighedSoFarKg + s.netKg, 1)}/${fmtKg(s.takenKg, 1)} kg, pobranie otwarte`)
    flashSaveSummary({ batchNo: s.batchNo, workerName: s.workerName, takenKg: s.takenKg, meatKg: s.weighedSoFarKg + s.netKg, kind: 'partial', meatType })
  }

  // Całość — domknięcie otwartego pobrania.
  async function driveOffComplete(s: MeatSnapshot) {
    if (!session || !s.resumeId) return
    const { cancelled, error: err } = await guardYield(
      s.takenKg, s.weighedSoFarKg + s.netKg, meatType,
      override => completeTake(s.resumeId!, { ...meatSaveDto(s), ...(override ? { overrideYield: true } : {}) }, session),
    )
    if (cancelled) return   // okno zostaje zamknięte, operator poprawia wpis
    if (err) { showToast(err, 'err'); return }
    clearAfterDriveOff()
    batchData.refetch()
    showToast(`Zważono ${fmtKg(s.netKg, 1)} kg mięsa`)
    flashSaveSummary({ batchNo: s.batchNo, workerName: s.workerName, takenKg: s.takenKg, meatKg: s.weighedSoFarKg + s.netKg, kind: 'saved', meatType })
    maybeFinishAfterComplete(s.batchId, s.resumeId)
  }

  // Zwykły wpis: ćwiartka + mięso w jednym rekordzie (jak ZAPISZ).
  async function driveOffSaveEntry(s: MeatSnapshot) {
    if (!session) return
    const b = driveOffBatch(s)
    if (!b) { showToast('Partia zniknęła z listy — zapisz wpis ręcznie', 'err'); return }
    const { cancelled, error: err } = await guardYield(s.takenKg, s.netKg, meatType, override => addEntry(
      {
        sessionId: session.id, rawBatchId: s.batchId, workerId: s.workerId, kgTaken: s.takenKg,
        ...meatSaveDto(s), ...(override ? { overrideYield: true } : {}),
      },
      session, Number(b.kgAvailable), b.expiryDate,
    ))
    if (cancelled) return
    if (err) { showToast(err, 'err'); return }
    clearAfterDriveOff()
    batchData.refetch()
    setUndoUntil(Date.now() + 60_000); setUndoNow(Date.now())
    showToast(`Zapisano: ${fmtKg(s.netKg)} kg mięsa`)
    flashSaveSummary({ batchNo: s.batchNo, workerName: s.workerName, takenKg: s.takenKg, meatKg: s.netKg, kind: 'saved', meatType })
    maybeFinishBatch(b, s.takenKg)
  }

  // „To dopiero część" w trybie zwykłym: zamiast wpisu z fałszywym uzyskiem
  // zakładamy POBRANIE na całą ćwiartkę i dopinamy zważoną porcję.
  async function driveOffSaveEntryPart(s: MeatSnapshot) {
    if (!session) return
    const b = driveOffBatch(s)
    if (!b) { showToast('Partia zniknęła z listy — zapisz wpis ręcznie', 'err'); return }
    const takeErr = await addTake(
      { sessionId: session.id, rawBatchId: s.batchId, workerId: s.workerId, kgTaken: s.takenKg, meatType },
      session, Number(b.kgAvailable), b.expiryDate,
    )
    if (takeErr) { showToast(takeErr, 'err'); return }
    const created = lastTakeRef.current
    if (!created) { showToast('Pobranie zapisane — zważ porcję z kafelka pracownika', 'err'); setMeatDriveOff(DRIVE_OFF_IDLE); return }
    const err = await weighPart(created.id, meatSaveDto(s), session)
    if (err) { showToast(err, 'err'); setMeatDriveOff(DRIVE_OFF_IDLE); return }
    clearAfterDriveOff(true)
    batchData.refetch()
    showToast(`Zapisano ${fmtKg(s.netKg, 1)} kg z ${fmtKg(s.takenKg, 1)} kg — pobranie zostaje otwarte`)
    flashSaveSummary({ batchNo: s.batchNo, workerName: s.workerName, takenKg: s.takenKg, meatKg: s.netKg, kind: 'partial', meatType })
  }

  async function runDriveOffAction(action: MeatPromptAction, s: MeatSnapshot) {
    const dto = meatSaveDto(s)
    const initial: SettlementInitial = { kgNet: dto.kgMeat, weighMode: dto.weighMode ?? 'manual', kgGross: dto.kgGross, tareCartKg: dto.tareCartKg, tareE2Kg: dto.tareE2Kg, e2Count: dto.e2Count }
    if (!s.resumeId) {
      const b = driveOffBatch(s)
      if (b && await launchFreshSettlement(b, s.workerId, s.takenKg, initial)) return
    } else {
      try {
        const state = await takeSettlementApi.start(s.resumeId)
        if (state.mode === 'worker') { openTile(state, initial); return }
      } catch (error) { showToast(error instanceof Error ? error.message : 'Nie udało się otworzyć rozliczenia', 'err'); return }
    }
    if (action === 'part') { void driveOffSavePart(s); return }
    if (action === 'complete') { void driveOffComplete(s); return }
    if (action === 'entry') { void driveOffSaveEntry(s); return }
    void driveOffSaveEntryPart(s)
  }

  // Domknięcie pobrania zważonym mięsem (całość — po decyzji z handleCompleteTake).
  async function doCompleteTake() {
    if (!resumeId || !session) return
    const summaryBatchNo = selBatch?.internalBatchNo ?? resumeEntry?.rawBatchNo ?? ''
    const summaryWorkerName = selWorker?.name ?? resumeEntry?.workerName ?? ''
    const summaryTaken = taken
    const summaryMeat = resumeWeighedKg + meat
    setPartialPrompt(null)
    // Pasmo liczy się od SUMY porcji (tak jak backend), nie od tej jednej.
    const { cancelled, error: err } = await guardYield(taken, summaryMeat, meatType, override =>
      completeTake(resumeId, {
        kgMeat: meat, meatType,
        ...(override ? { overrideYield: true } : {}),
        ...(scale.available ? {
          weighMode: autoMode ? 'auto' as const : 'manual' as const,
          ...(autoMode ? {
            kgGross: scale.gross,
            tareCartKg: cartTareTotal ?? undefined,
            tareE2Kg: weighing.tareE2Kg,
            e2Count,
          } : {}),
        } : {}),
      }, session))
    if (cancelled) return
    if (err) { showToast(err, 'err'); return }
    batchData.refetch()
    setSaveFlash(true)
    if (saveFlashRef.current) clearTimeout(saveFlashRef.current)
    saveFlashRef.current = setTimeout(() => setSaveFlash(false), 350)
    const completedId = resumeId
    setResumeId(null)
    setMeatDriveOff(DRIVE_OFF_IDLE)
    setKgTaken(''); setKgMeat(''); setActive('taken'); setMeatManual(false); setMeatType('zs')
    showToast(`Zważono ${fmtKg(meat, 1)} kg mięsa`)
    flashSaveSummary({ batchNo: summaryBatchNo, workerName: summaryWorkerName, takenKg: summaryTaken, meatKg: summaryMeat, kind: 'saved', meatType })

    maybeFinishAfterComplete(selBatch?.id ?? '', completedId)
  }

  // Domknięcie OSTATNIEGO pobrania wyczerpanej partii = koniec rozbioru →
  // prompt ważenia ubocznych. Backend i tak sam zakańcza (gwarancja serwerowa).
  function maybeFinishAfterComplete(batchId: string, completedId: string) {
    if (!batchId) return
    const all = (batchData.data?.data ?? []) as RawBatch[]
    const b = all.find(x => x.id === batchId) ?? (selBatch?.id === batchId ? selBatch : null)
    if (!b) return
    const others = pendingTakes.filter(p => (p as any).rawBatchId === batchId && p.id !== completedId)
    if (others.length > 0) return
    if (Number(b.kgAvailable) > 0.5 || byproductsByBatch.has(b.id)) return
    setSelBatch(prev => (prev?.id === b.id ? null : prev))
    byproductsApi.finish(b.id, loggedInUser?.name)
      .then(async rec => {
        byproductsData.refetch()
        const worker = await takeSettlementApi.mode(b.id).then(m => m.mode === 'worker').catch(() => false)
        setFinishPrompt({ batch: b, record: rec, worker })
      })
      .catch(() => {})
  }

  async function handleUndo() {
    if (!canUndo || removeLoading || !lastCreated) return
    const err = await removeEntry(lastCreated.id, session)
    if (err) { showToast(err, 'err'); return }
    setUndoUntil(0)
    batchData.refetch()
    showToast(`Cofnięto wpis — ${fmtKg(lastCreated.kgMeat, 1)} kg wróciło do partii`)
  }

  // Zakończenie partii → utworzenie rekordu ubocznych + prompt (teraz/później).
  async function handleFinishBatch() {
    if (!selBatch) { showToast('Najpierw wybierz partię do zakończenia', 'err'); return }
    try {
      const rec = await byproductsApi.finish(selBatch.id, loggedInUser?.name)
      byproductsData.refetch()
      if ((await takeSettlementApi.mode(selBatch.id)).mode === 'worker') {
        showToast('Partia zakończona — grzbiety i kości rozliczono przy pracownikach')
        return
      }
      setFinishPrompt({ batch: selBatch, record: rec })
    } catch (e: any) {
      showToast(e?.message || 'Nie udało się zakończyć partii', 'err')
    }
  }

  // Otwórz kreator ważenia dla partii (z promptu albo z szarego kafla).
  //
  // Partię UZUPEŁNIAMY z pełnej listy: szary kafel podaje tu sklejkę z dwóch
  // pól (id + numer), a etykieta ubocznych przepisuje datę ważności z ćwiartki
  // — bez uzupełnienia wychodziła z pustym terminem (502, 24.08.2026).
  async function openWizard(batch: RawBatch) {
    if (await usesWorkerByproducts(batch.id)) return
    const rec = byproductsByBatch.get(batch.id) ?? await byproductsApi.finish(batch.id, loggedInUser?.name).catch(() => null)
    if (!rec) { showToast('Nie udało się otworzyć ważenia', 'err'); return }
    setFinishPrompt(null)
    const pelna = batchForLabel(batch, (batchData.data?.data ?? []) as RawBatch[])
    setWizard({ batch: pelna, record: rec })
  }

  // Ważenie kości/grzbietów W TRAKCIE rozbioru — przytrzymanie kafelka partii.
  // ensure NIE oznacza partii jako zakończonej; kolejne ważenia doładowują
  // palety do sumy, a % przelicza się przy zakończeniu partii.
  async function openWizardInProgress(batch: RawBatch) {
    if (await usesWorkerByproducts(batch.id)) return
    const rec = await byproductsApi.ensure(batch.id, loggedInUser?.name).catch(() => null)
    if (!rec) { showToast('Nie udało się otworzyć ważenia', 'err'); return }
    setWizard({ batch: batchForLabel(batch, (batchData.data?.data ?? []) as RawBatch[]), record: rec })
  }

  async function usesWorkerByproducts(batchId: string) {
    try {
      if ((await takeSettlementApi.mode(batchId)).mode === 'legacy') return false
      showToast('Grzbiety i kości ważymy przy pobraniu — wybierz kafelek pracownika')
    } catch { showToast('Nie można sprawdzić trybu rozliczenia partii — spróbuj ponownie', 'err') }
    return true
  }

  function startEditEntry(e: DeboningEntry) {
    setEditEntryId(e.id)
    setEditTaken(String(e.kgTaken))
    setEditMeat(String(e.kgMeat))
  }
  async function saveEditEntry() {
    if (!editEntryId || !session) return
    const kt = parseFloat(editTaken.replace(',', '.')) || 0
    const km = parseFloat(editMeat.replace(',', '.')) || 0
    if (kt <= 0 || km <= 0) { showToast('Ćwiartka i mięso muszą być > 0', 'err'); return }
    if (km > kt) { showToast('Mięso nie może przekraczać ćwiartki', 'err'); return }
    const id = editEntryId, sess = session
    setCodeAsk({ title: 'Edycja wpisu', detail: `Ćwiartka ${fmtKg(kt, 1)} kg · mięso ${fmtKg(km, 1)} kg`, confirmLabel: 'Zapisz wpis',
      run: async code => {
        if (code !== SERVICE_CODE) return 'Błędny kod serwisowy — nic nie zmieniono'
        const err = await editEntry(id, { kgTaken: kt, kgMeat: km }, sess)
        if (err) return err // backend blokuje np. gdy mięso poszło dalej
        setCodeAsk(null); setEditEntryId(null); batchData.refetch()
        showToast('Wpis zaktualizowany')
        return null
      } })
  }

  async function confirmDeleteEntry() {
    if (!delEntry || !session) return
    const e = delEntry, sess = session
    setCodeAsk({ title: 'Usunięcie wpisu', detail: `${e.workerName} · partia ${e.rawBatchNo} · ${fmtKg(e.kgTaken, 1)} kg`, confirmLabel: 'Usuń wpis', danger: true,
      run: async code => {
        const bad = localCode(e, code); if (bad) return bad
        setDelBusy(true)
        const err = await hallRemoveEntry(e.id, operatorName, sess, code)
        setDelBusy(false)
        // Backend blokuje, gdy mięso poszło dalej albo uboczne są rozliczone —
        // komunikat idzie wprost na ekran, bez tłumaczenia go na własne słowa.
        if (err) return err
        setCodeAsk(null); setDelEntry(null)
        batchData.refetch(); byprodToday.refetch()
        showToast('Wpis usunięty — wprowadź poprawny')
        return null
      } })
  }

  /** Po zmianie/usunięciu pobrania otwartego w kafelku: odśwież albo zamknij kafelek. */
  function afterTakeChanged(id: string, removed: boolean) {
    if (!tileSt || tileSt.id !== id) return
    if (removed) { leaveTile(); return }
    takeSettlementApi.get(id).then(tile.setState).catch(() => showToast('Odśwież rozliczenie z kafelka pracownika', 'err'))
  }

  async function handleWizardWeigh(kind: 'backs' | 'bones', kg: number, pallets: any[]) {
    if (!wizard) return
    try {
      const rec = await byproductsApi.weigh(wizard.batch.id, kind, kg, pallets)
      setWizard(w => (w ? { ...w, record: rec } : null))
      byproductsData.refetch()
      byprodToday.refetch()
      showToast(`Zapisano ${kind === 'backs' ? 'grzbiety' : 'kości'}: ${fmtKg(kg, 1)} kg`)
    } catch (e: any) {
      // Bez tego wizard wisiał na „saving" bez żadnego komunikatu.
      showToast(e?.message || `Nie udało się zapisać (${kind === 'backs' ? 'grzbiety' : 'kości'})`, 'err')
      throw e // wizard cofa fazę, paleta/suma zostaje — operator ponawia
    }
  }

  async function handleFinishBatchConfirm() {
    if (!session) return
    if (pendingFinalize.length === 0) { showToast('Brak wpisów do zakończenia', 'err'); return }
    const kbTotal = parseFloat(inputBacks) || 0
    const knTotal = parseFloat(inputBones) || 0
    if (kbTotal <= 0 && knTotal <= 0) { showToast('Wpisz kości lub grzbiety > 0', 'err'); return }
    const sumTaken = finalizeTotalTaken || 1
    // Rozdziel łączne grzbiety/kości na wpisy wg udziału ćwiartki (per-wpis =
    // raport kosztów + pasek zmiany) ORAZ zsumuj per partia surowca, bo żywy
    // magazyn ubocznych (kafle, pasek „dziś", strona ubocznych, loty, WZ)
    // czyta batch_byproducts — bez tego ręcznie wpisane grzbiety „nie wchodzą
    // do systemu" i nie da się z nich zrobić WZ.
    const perBatch = new Map<string, { kb: number; kn: number }>()
    let rb = 0, rn = 0
    for (let i = 0; i < pendingFinalize.length; i++) {
      const e = pendingFinalize[i]
      const isLast = i === pendingFinalize.length - 1
      const share = e.kgTaken / sumTaken
      const kb = isLast ? Math.round((kbTotal - rb) * 100) / 100 : Math.round(kbTotal * share * 100) / 100
      const kn = isLast ? Math.round((knTotal - rn) * 100) / 100 : Math.round(knTotal * share * 100) / 100
      rb += kb; rn += kn
      await editEntry(e.id, { kgBacks: kb, kgBones: kn }, session)
      const acc = perBatch.get(e.rawBatchId) ?? { kb: 0, kn: 0 }
      acc.kb += kb; acc.kn += kn
      perBatch.set(e.rawBatchId, acc)
    }
    // Zaksięguj zbiorczo do batch_byproducts per partia (ensure NIE finalizuje
    // partii — finished_at zostaje NULL, więc auto-zakończenie działa dalej).
    // weigh NADPISUJE frakcję w całości, więc doliczamy wpisane kg do palet
    // już zważonych (ensure zwraca rekord) — inaczej ręczne zakończenie
    // kasowało wcześniejsze ważenia partii razem z ich podziałem na dni.
    // Błąd tu nie blokuje finalizacji wpisów — tylko ostrzega.
    const r2 = (n: number) => Math.round(n * 100) / 100
    const mk = (kg: number) => ({ tareLabel: 'ręcznie', tareKg: 0, containers: 0, gross: kg, net: kg })
    const sumNet = (ps?: { net: number }[]) => (ps ?? []).reduce((s, p) => s + (p.net || 0), 0)
    let byprodErr = false
    for (const [rawBatchId, { kb, kn }] of perBatch) {
      if (kb <= 0 && kn <= 0) continue
      try {
        const rec = await byproductsApi.ensure(rawBatchId, loggedInUser?.name)
        if (kb > 0) {
          const prev = rec?.backsPallets ?? []
          await byproductsApi.weigh(rawBatchId, 'backs', r2(sumNet(prev) + kb), [...prev, mk(r2(kb))])
        }
        if (kn > 0) {
          const prev = rec?.bonesPallets ?? []
          await byproductsApi.weigh(rawBatchId, 'bones', r2(sumNet(prev) + kn), [...prev, mk(r2(kn))])
        }
      } catch { byprodErr = true }
    }
    byproductsData.refetch()
    byprodToday.refetch()
    setFinishModal(false)
    setInputBacks(''); setInputBones('')
    showToast(byprodErr
      ? `Zakończono ${pendingFinalize.length} wpisów — uboczne zapisano częściowo (sprawdź magazyn)`
      : `Zakończono ${pendingFinalize.length} wpisów`, byprodErr ? 'err' : undefined)
  }

  async function handleCloseShift() {
    const err = await closeDay()
    if (err) showToast(err, 'err')
    else { setShiftModal(false); showToast('Zmiana zakończona') }
  }

  const wrap = (children: React.ReactNode) => (
    <div className="h-full w-full overflow-hidden flex flex-col" style={{ ...VARS, background: 'var(--bg)', color: 'var(--ink)', fontFamily: '-apple-system, "Segoe UI", system-ui, sans-serif' }}>
      {children}
      <ServiceMenuModal open={serviceModal} onClose={() => setServiceModal(false)} buildLabel={buildLabel} />

      {/* Słupek mięsa: osobny ekran, bez wybierania pracownika. */}
      {slupekOpen && (
        <SlupekEkran scale={scale} cartTares={cartTares} wolne={bezEtykietyLoty} reszty={reszty}
          wRozbiorze={allActiveBatches.map(b => b.internalBatchNo)} cwiartka={cwiartka} partiaStart={slupekPartia ?? (partiaLaczenia || selBatch?.internalBatchNo || '')}
          koniec={koniecZmiany} busy={quickBusy} zjedz={slupekStoi}
          slupki={((palletData.data ?? []) as MeatPallet[]).filter(p => p.productionDate === getProductionDate())}
          onDrukuj={o => void drukujSlupek(o)} onDodruk={p => void dodrukujSlupek(p)}
          onZamknij={() => { setSlupekOpen(false); setSlupekPartia(null); setKoniecZmiany(false) }} />
      )}

      {/* Klik w zakończoną partię: uboczne czy mięso. */}
      {wyborKafla && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
          onClick={() => setWyborKafla(null)}>
          <div className="w-[460px] p-7 flex flex-col gap-5" onClick={e => e.stopPropagation()}
            style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
            <div className="flex items-baseline gap-3">
              <span className="text-[13px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>Partia</span>
              <span className="hmi-v10-mono text-3xl font-extrabold" style={{ color: 'var(--accent)' }}>{wyborKafla.batchNo}</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <button type="button" data-testid="wybor-uboczne"
                onClick={() => {
                  const b = wyborKafla
                  setWyborKafla(null)
                  openWizard({ id: b.batchId, internalBatchNo: b.batchNo } as RawBatch)
                }}
                className="h-24 font-extrabold text-lg"
                style={{ borderRadius: 12, background: 'var(--panel)', border: '2px solid var(--accent)', color: 'var(--accent)' }}>
                Uboczne
              </button>
              <button type="button" data-testid="wybor-mieso"
                onClick={() => { setPanelMiesa(wyborKafla.batchNo); setWyborKafla(null) }}
                className="h-24 font-extrabold text-lg"
                style={{ borderRadius: 12, background: 'var(--accent)', border: '2px solid var(--accent)', color: '#fff' }}>
                Mięso
              </button>
            </div>
            <button type="button" onClick={() => setWyborKafla(null)}
              className="h-12 font-bold" style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>
              Zamknij
            </button>
          </div>
        </div>
      )}

      {/* Mięso zakończonej partii: co poszło na palety i ile zostało. */}
      {panelMiesa && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
          onClick={() => setPanelMiesa(null)}>
          <div className="w-[560px] max-h-[86vh] overflow-y-auto p-7 flex flex-col gap-5"
            onClick={e => e.stopPropagation()}
            style={{ borderRadius: 14, background: 'var(--bg)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
            <div className="flex items-baseline gap-3">
              <span className="text-[13px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>Mięso partii</span>
              <span className="hmi-v10-mono text-3xl font-extrabold" style={{ color: 'var(--accent)' }}>{panelMiesa}</span>
            </div>
            <BatchMeatPanel
              summary={buildBatchMeatSummary(
                meatLots.find(m => m.lotNo === panelMiesa) ?? null,
                (palletData.data ?? []) as any[],
              )}
              onWeighRest={() => { setSlupekPartia(panelMiesa); setPanelMiesa(null); setSlupekOpen(true) }}
            />
            <button type="button" onClick={() => setPanelMiesa(null)}
              className="h-12 font-bold" style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>
              Zamknij
            </button>
          </div>
        </div>
      )}

      {/* Prompt po zakończeniu partii — zważyć uboczne teraz czy później. */}
      {finishPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="w-[440px] p-8 flex flex-col gap-6" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 flex items-center justify-center flex-shrink-0" style={{ borderRadius: 12, background: 'var(--successSoft)', border: '1px solid var(--successLine)', color: 'var(--success)' }}><Check size={26} /></div>
              <div>
                <h3 className="font-extrabold text-xl">Partia {finishPrompt.batch.internalBatchNo} {finishPrompt.worker ? 'rozebrana ✓' : 'zakończona'}</h3>
                <p className="text-sm" style={{ color: 'var(--mut)' }}>{finishPrompt.worker
                  ? 'Grzbiety i kości zważone przy pobraniach pracowników. Kafel partii zostaje zielony do końca dnia.'
                  : 'Zważyć teraz grzbiety i kości, czy później?'}</p>
              </div>
            </div>
            {(() => {
              const zostalo = bezEtykietyLoty.find(l => l.lotNo === finishPrompt.batch.internalBatchNo)
              return zostalo && (
                <p role="alert" className="px-4 py-3 text-base font-bold" style={{ borderRadius: 10, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)' }}>
                  Zostało {fmtKg(zostalo.kg, 1)} kg mięsa bez etykiety. Muszą wejść do pierwszego słupka z następnej partii.
                </p>
              )
            })()}
            {finishPrompt.worker ? (
            <div className="flex flex-col gap-3">
              <button type="button" onClick={() => { setFinishPrompt(null); byproductsData.refetch() }}
                className="h-14 text-base font-bold flex items-center justify-center gap-3" style={{ borderRadius: 10, background: 'var(--accent)', color: '#fff' }}>
                <Check size={20} /> OK
              </button>
              <button type="button" onClick={() => { const id = finishPrompt.batch.id; setFinishPrompt(null); setPalletBatchId(id); setPalletCheckOpen(true) }}
                className="h-12 text-base font-bold" style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--ink)' }}>
                Zważ paletę grzbietów / kości
              </button>
            </div>
            ) : (
            <div className="flex flex-col gap-3">
              <button type="button" onClick={() => openWizard(finishPrompt.batch)}
                className="h-14 text-base font-bold flex items-center justify-center gap-3" style={{ borderRadius: 10, background: 'var(--accent)', color: '#fff' }}>
                <Scale size={20} /> Zważ teraz
              </button>
              <button type="button" onClick={() => { setFinishPrompt(null); byproductsData.refetch() }}
                className="h-12 text-base font-bold" style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--ink)' }}>
                Później (kafel zostanie szary)
              </button>
              <button type="button" onClick={() => { setFinishPrompt(null); setFinishModal(true) }}
                className="h-10 text-sm font-bold" style={{ borderRadius: 10, color: 'var(--mut)' }}>
                Wpisz ręcznie (awaryjnie)
              </button>
            </div>
            )}
          </div>
        </div>
      )}

      {/* Zjazd z wagi bez ZAPISZ — zamrożony odczyt czeka na decyzję. */}
      {meatDriveOff.prompt && (() => {
        const s = meatDriveOff.prompt
        const v = meatPromptVariant(s)
        const busy = addLoading || addTakeLoading || weighPartLoading || completeTakeLoading
        return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50" style={VARS}>
            <div className="w-[520px] p-8 flex flex-col gap-6" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
              <div className="flex items-center gap-4">
                <div className="w-14 h-14 flex items-center justify-center flex-shrink-0" style={{ borderRadius: 12, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)' }}><Scale size={26} /></div>
                <div className="min-w-0">
                  <h3 className="font-extrabold text-xl leading-tight">Zważone — nie zapisano</h3>
                  <p className="text-sm" style={{ color: 'var(--mut)' }}>
                    {s.workerName} · partia {s.batchNo}
                  </p>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <div className="hmi-v10-mono font-extrabold text-5xl text-center" style={{ color: 'var(--accent)' }}>
                  {fmtKg(s.netKg, 1)} kg
                </div>
                <div className="text-sm font-bold text-center" style={{ color: 'var(--mut)' }}>
                  pobrano {fmtKg(s.takenKg, 1)} kg · zważono {fmtKg(v.totalWeighedKg, 1)} kg
                </div>
                <div className="w-full h-3 overflow-hidden" style={{ borderRadius: 999, background: 'var(--bg)', border: '1px solid var(--line)' }}>
                  <div style={{ width: `${Math.min(100, Math.max(0, v.pct))}%`, height: '100%', background: 'var(--accent)' }} />
                </div>
                <div className="text-sm font-bold text-center">{fmtPct(v.pct, 0)} pobrania</div>
              </div>

              <div className="flex flex-col gap-3">
                <button type="button" disabled={busy} onClick={() => runDriveOffAction(v.primary, s)}
                  className="h-14 text-base font-bold flex items-center justify-center gap-3"
                  style={{ borderRadius: 10, background: 'var(--accent)', color: '#fff' }}>
                  {busy ? <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : <Save size={20} />}
                  {DRIVE_OFF_LABEL[v.primary]}
                </button>
                {v.secondary && (
                  <button type="button" disabled={busy} onClick={() => runDriveOffAction(v.secondary as MeatPromptAction, s)}
                    className="h-14 text-base font-bold"
                    style={{ borderRadius: 10, border: '1.5px solid var(--line)', color: 'var(--ink)' }}>
                    {DRIVE_OFF_LABEL[v.secondary]}
                  </button>
                )}
                {/* Anuluj: nisko, szaro, pod kreską — palec nie może go pomylić z zapisem. */}
                <div style={{ height: 1, background: 'var(--line)', marginTop: 4 }} />
                <button type="button" disabled={busy} onClick={() => setMeatDriveOff(DRIVE_OFF_IDLE)}
                  className="h-10 text-sm font-bold self-center px-8"
                  style={{ borderRadius: 10, color: 'var(--mut)', background: 'transparent' }}>
                  anuluj
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Częściowe ważenie: łączny % poniżej normy — część czy całość? */}
      {partialPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="w-[480px] p-8 flex flex-col gap-6" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 flex items-center justify-center flex-shrink-0" style={{ borderRadius: 12, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)' }}><Scale size={26} /></div>
              <div>
                <h3 className="font-extrabold text-xl">
                  Zważono łącznie {fmtKg(partialPrompt.weighedKg + partialPrompt.portionKg, 1)} z {fmtKg(partialPrompt.takenKg, 1)} kg
                </h3>
                <p className="text-sm" style={{ color: 'var(--mut)' }}>
                  To {fmtPct((partialPrompt.weighedKg + partialPrompt.portionKg) / partialPrompt.takenKg * 100, 0)} pobrania — czy to już całość?
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-3">
              <button type="button" onClick={handleWeighPart} disabled={weighPartLoading}
                className="h-14 text-base font-bold flex items-center justify-center gap-3" style={{ borderRadius: 10, background: 'var(--accent)', color: '#fff' }}>
                {weighPartLoading ? <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : <Clock size={20} />}
                DOWIOZĄ RESZTĘ — zapisz część
              </button>
              <button type="button" onClick={() => { void doCompleteTake() }} disabled={completeTakeLoading}
                className="h-12 text-base font-bold" style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--ink)' }}>
                TO CAŁOŚĆ — zamknij pobranie
              </button>
              <button type="button" onClick={() => setPartialPrompt(null)}
                className="h-10 text-sm font-bold" style={{ borderRadius: 10, color: 'var(--mut)' }}>
                Wróć
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bilans poza tolerancją — świadoma decyzja kierownika: kod + powód, ślad w raporcie. */}
      {exceptionOpen && tileSt && (
        <SettlementExceptionModal s={tileSt} vars={VARS} busy={tile.busy} error={exceptionError}
          onCancel={() => { setExceptionOpen(false); setExceptionError('') }}
          onConfirm={(code, reason) => { void finishTile({ code, reason }) }} />
      )}

      {/* Wydajność poza pasmem — popraw wpis albo kod serwisowy (ze śladem). */}
      {yieldBlock && (
        <YieldGuardModal message={yieldBlock.message} vars={VARS}
          onFix={() => yieldBlock.decide(false)}
          onOverride={() => yieldBlock.decide(true)} />
      )}

      {/* Kreator ważenia zbiorczego grzbietów i kości. */}
      {settlementOpening && <div role="status" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40"><div className="rounded-xl bg-white p-8 text-xl font-bold">Otwieram rozliczenie pobrania…</div></div>}
      {settlement && <TakeSettlementWizard key={settlement.state.id} initialState={settlement.state}
        initialMeasurement={settlement.initial} scale={scale} cartTares={cartTares}
        onChange={() => { refetchEntries(); batchData.refetch(); byprodToday.refetch(); byproductsData.refetch() }}
        onClose={completed => {
          if (tileSt && !completed) {
            const id = tileSt.id
            setSettlement(null); refetchEntries()
            takeSettlementApi.get(id).then(tile.setState).catch(() => showToast('Odśwież rozliczenie z kafelka pracownika', 'err'))
            return
          }
          if (tileSt) tile.close()
          setSettlement(null); refetchEntries(); batchData.refetch(); byprodToday.refetch(); byproductsData.refetch()
          setResumeId(null); setSelWorker(null); setKgTaken(''); setKgMeat(''); setActive('taken')
          setMeatManual(false); setCartCounts({}); setNoCart(false); setE2Count(0); setMeatDriveOff(DRIVE_OFF_IDLE)
          showToast(completed ? 'Pobranie rozliczone — mięso, grzbiety i kości' : 'Zapisane ważenia zachowane — dokończ z kafelka pracownika')
        }} />}
      {wizard && (
        <ByproductsWizard batch={wizard.batch} record={wizard.record} scale={scale}
          cartTares={cartTares}
          onWeigh={handleWizardWeigh}
          onClose={() => { setWizard(null); byproductsData.refetch() }} />
      )}

      {/* Szczegóły pracownika (przytrzymanie kafla): wpisy dnia + statystyki + edycja. */}
      {/* ── Edycja otwartego pobrania (przytrzymanie kafelka pracownika) ── */}
      {takeEdit && (
        <div className="fixed inset-0 z-[55] flex items-center justify-center bg-black/40" style={VARS}>
          <div className="w-[400px] p-6 flex flex-col gap-4" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
            <div>
              <div className="font-extrabold text-xl leading-tight">Pobranie — {takeEdit.entry.workerName}</div>
              <div className="text-sm font-semibold mt-0.5" style={{ color: 'var(--mut)' }}>
                Partia {takeEdit.entry.rawBatchNo} · {takeEdit.entry.settlementStage === 'done' ? 'rozliczone — ważenia zostają' : takeEdit.entry.settlementStage ? 'rozliczenie w toku' : 'czeka na zważenie mięsa'} · zmiana kodem serwisowym
              </div>
            </div>
            <div className="flex items-baseline gap-2 justify-center py-1">
              <span className="hmi-v10-mono font-extrabold" style={{ fontSize: 52 }}>{takeEdit.value || '0'}</span>
              <span className="text-2xl font-bold" style={{ color: 'var(--mut)' }}>kg</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {['7','8','9','4','5','6','1','2','3','.','0','⌫'].map(k => (
                <button key={k} type="button"
                  onClick={() => setTakeEdit(te => te && ({ ...te, value:
                    k === '⌫' ? te.value.slice(0, -1)
                    : k === '.' ? (te.value.includes('.') ? te.value : (te.value === '' ? '0.' : te.value + '.'))
                    : (te.value + k).replace(/^0+(?=\d)/, '').slice(0, 6) }))}
                  className="hmi-v10-mono h-14 flex items-center justify-center text-2xl font-bold"
                  style={{ borderRadius: 10, background: 'var(--bg)', border: '1px solid var(--line)' }}>
                  {k === '⌫' ? <Delete size={22} /> : k}
                </button>
              ))}
            </div>
            <button type="button"
              disabled={!(parseFloat((takeEdit.value || '0').replace(',', '.')) > 0)}
              onClick={() => {
                const kg = parseFloat((takeEdit.value || '0').replace(',', '.')) || 0
                const e = takeEdit.entry
                setCodeAsk({ title: 'Zmiana pobrania', detail: `${e.workerName} · ${fmtKg(e.kgTaken, 1)} → ${fmtKg(kg, 1)} kg`, confirmLabel: 'Zapisz pobranie',
                  run: async code => {
                    const bad = localCode(e, code); if (bad) return bad
                    const err = await editTake(e.id, kg, session, code)
                    if (err) return err
                    setCodeAsk(null); setTakeEdit(null); batchData.refetch()
                    afterTakeChanged(e.id, false)
                    showToast(`Pobranie poprawione: ${fmtKg(kg, 1)} kg`)
                    return null
                  } })
              }}
              className="h-14 text-lg font-extrabold flex items-center justify-center gap-2"
              style={{ borderRadius: 12, background: 'var(--accent)', color: '#fff' }}>
              <Check size={22} /> Zapisz pobranie
            </button>
            <div className="flex gap-2">
              <button type="button"
                onClick={() => {
                  const e = takeEdit.entry
                  setCodeAsk({ title: 'Usunięcie pobrania', danger: true, confirmLabel: 'Usuń pobranie',
                    detail: `${e.workerName} · partia ${e.rawBatchNo} · ${fmtKg(e.kgTaken, 1)} kg wróci do partii${e.settlementStage ? ', zważone mięso zejdzie ze stanu' : ''}`,
                    run: async code => {
                      const bad = localCode(e, code); if (bad) return bad
                      const err = await hallRemoveEntry(e.id, operatorName, session, code)
                      if (err) return err
                      setCodeAsk(null); setTakeEdit(null); batchData.refetch()
                      afterTakeChanged(e.id, true)
                      showToast(`Pobranie usunięte — ${fmtKg(e.kgTaken, 1)} kg wróciło do partii`)
                      return null
                    } })
                }}
                className="h-12 flex-1 text-sm font-bold uppercase"
                style={{ borderRadius: 10, background: 'var(--redSoft)', color: 'var(--red)', border: '1px solid var(--redLine)' }}>
                Usuń pobranie
              </button>
              <button type="button" onClick={() => setTakeEdit(null)}
                className="h-12 flex-1 text-sm font-bold uppercase"
                style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>
                Anuluj
              </button>
            </div>
          </div>
        </div>
      )}

      {workerDetail && (() => {
        const wEntries = completeEntries.filter(e => e.workerId === workerDetail.id).slice().reverse()
        const wt = wEntries.reduce((s, e) => s + e.kgTaken, 0)
        const wm = wEntries.reduce((s, e) => s + e.kgMeat, 0)
        const wb = wEntries.reduce((s, e) => s + (Number(e.kgBacks) || 0), 0)
        const wk = wEntries.reduce((s, e) => s + (Number(e.kgBones) || 0), 0)
        const wy = wt > 0 ? (wm / wt) * 100 : 0
        // Kolumny pobrania: godz · partia · pobrano · mięso · grzbiety · kości · % · zmiana · usuń.
        const cols = 'grid-cols-[48px_46px_1fr_1fr_1fr_1fr_56px_74px_60px]'
        const kg = (v: number | undefined) => (Number(v) > 0 ? fmtKg(Number(v), 1) : '—')
        // Otwarte pobrania pracownika — statystyki i zmiana pobrania w JEDNYM modalu
        // (wcześniej long-press przy pending otwierał od razu edycję i statystyk nie było).
        // KAŻDE osobno, bo pracownik może mieć naraz z/s i b/s — jedna zbiorcza
        // linia pokazywałaby sumę i edytowała nie to pobranie, co trzeba.
        const wPending = pendingTakes.filter(p => (p as any).workerId === workerDetail.id) as DeboningEntry[]
        return (
          <div className="fixed inset-0 z-[56] flex items-center justify-center bg-black/45" style={VARS}>
            <div className="w-[960px] max-w-[96vw] flex flex-col" style={{ maxHeight: '92vh', borderRadius: 16, background: 'var(--bg)', color: 'var(--ink)', border: '1px solid var(--line)', boxShadow: '0 30px 80px -30px rgba(0,0,0,.5)' }}>
              <div className="flex items-center gap-4 px-6 py-4 flex-shrink-0" style={{ borderBottom: '1px solid var(--line)', background: 'var(--panel)', borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
                <span className="w-12 h-12 rounded-full flex items-center justify-center font-extrabold" style={{ background: 'var(--accent)', color: '#fff' }}>
                  {workerTileLabel(workerDetail.name).no ?? workerDetail.name.trim().charAt(0).toUpperCase()}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="font-extrabold text-xl leading-tight truncate">{workerDetail.name}</div>
                  <div className="hmi-v10-mono text-[12px] font-bold" style={{ color: 'var(--mut)' }}>
                    {wEntries.length} szt · pobrano {fmtKg(wt, 0)} kg · mięso {fmtKg(wm, 0)} kg{wb > 0 ? ` · grzbiety ${fmtKg(wb, 0)} kg` : ''}{wk > 0 ? ` · kości ${fmtKg(wk, 0)} kg` : ''} · <span style={{ color: yieldInk(wy) }}>{fmtPct(wy, 1)}</span>
                  </div>
                </div>
                <button type="button" onClick={() => { setWorkerDetail(null); setEditEntryId(null) }} className="w-9 h-9 flex items-center justify-center" style={{ borderRadius: 8, border: '1px solid var(--line)', color: 'var(--mut)' }}><X size={18} /></button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-2">
                {wPending.map(p => (
                  <div key={p.id} className="flex items-center gap-3 px-4 py-3" style={{ borderRadius: 12, background: 'var(--ambSoft)', border: '1.5px solid var(--ambLine)' }}>
                    <span className="text-2xl">⏳</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-extrabold" style={{ color: 'var(--amb)' }}>
                        Otwarte pobranie {((p as any).meatType ?? 'zs') === 'bs' ? 'B/S' : 'Z/S'} — czeka na zważenie mięsa
                      </div>
                      <div className="hmi-v10-mono text-[12px] font-bold" style={{ color: 'var(--mut)' }}>
                        {fmtKg(p.kgTaken, 1)} kg ćwiartki · partia {p.rawBatchNo}
                        {Number((p as any).kgMeatWeighed || 0) > 0 && ` · zważono ${fmtKg(Number((p as any).kgMeatWeighed), 1)} kg`}
                      </div>
                    </div>
                    <button type="button"
                      onClick={() => { setTakeEdit({ entry: p, value: String(p.kgTaken) }); setWorkerDetail(null); setEditEntryId(null) }}
                      className="h-11 px-5 text-sm font-bold flex-shrink-0"
                      style={{ borderRadius: 10, background: 'var(--amb)', color: '#fff' }}>
                      Zmień pobranie
                    </button>
                  </div>
                ))}
                {wEntries.length === 0 && wPending.length === 0 && <div className="text-center py-8 text-sm font-semibold" style={{ color: 'var(--mut)' }}>Brak wpisów dziś</div>}
                {wEntries.map(e => editEntryId === e.id ? (
                  <div key={e.id} className="flex items-center gap-3 px-4 py-3" style={{ borderRadius: 12, background: 'var(--accentSoft)', border: '1.5px solid var(--accent)' }}>
                    <span className="hmi-v10-mono text-xs" style={{ color: 'var(--mut)' }}>{new Date(entryTime(e)).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</span>
                    <label className="flex flex-col"><span className="text-[9px] font-bold uppercase" style={{ color: 'var(--mut)' }}>Ćwiartka</span>
                      <input type="number" inputMode="decimal" value={editTaken} onChange={ev => setEditTaken(ev.target.value)} className="hmi-v10-mono w-24 h-10 px-2 text-base font-bold" style={{ borderRadius: 8, border: '1px solid var(--line)', background: 'var(--panel)' }} /></label>
                    <label className="flex flex-col"><span className="text-[9px] font-bold uppercase" style={{ color: 'var(--mut)' }}>Mięso</span>
                      <input type="number" inputMode="decimal" value={editMeat} onChange={ev => setEditMeat(ev.target.value)} className="hmi-v10-mono w-24 h-10 px-2 text-base font-bold" style={{ borderRadius: 8, border: '1px solid var(--line)', background: 'var(--panel)' }} /></label>
                    <div className="flex gap-2 ml-auto">
                      <button type="button" onClick={() => setEditEntryId(null)} className="h-10 px-4 text-sm font-bold" style={{ borderRadius: 8, border: '1px solid var(--line)', color: 'var(--mut)' }}>Anuluj</button>
                      <button type="button" onClick={saveEditEntry} className="h-10 px-5 text-sm font-bold" style={{ borderRadius: 8, background: 'var(--accent)', color: '#fff' }}>Zapisz</button>
                    </div>
                  </div>
                ) : (
                  <div key={e.id} className={`grid ${cols} items-center gap-2 px-4 py-3`} style={{ borderRadius: 12, background: 'var(--panel)', border: '1px solid var(--line)' }}>
                    <span className="hmi-v10-mono text-sm font-bold">{new Date(entryTime(e)).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</span>
                    <span className="hmi-v10-mono text-xs font-bold" style={{ color: 'var(--accent)' }}>{e.rawBatchNo}</span>
                    <span className="hmi-v10-mono text-sm text-right"><span className="text-[9px] uppercase mr-1" style={{ color: 'var(--mut)' }}>pobr.</span>{fmtKg(e.kgTaken, 1)}</span>
                    <span className="hmi-v10-mono text-sm text-right"><span className="text-[9px] uppercase mr-1" style={{ color: 'var(--mut)' }}>mięso</span>{fmtKg(e.kgMeat, 1)}</span>
                    <span className="hmi-v10-mono text-sm text-right"><span className="text-[9px] uppercase mr-1" style={{ color: 'var(--mut)' }}>grzb.</span>{kg(e.kgBacks)}</span>
                    <span className="hmi-v10-mono text-sm text-right"><span className="text-[9px] uppercase mr-1" style={{ color: 'var(--mut)' }}>kości</span>{kg(e.kgBones)}</span>
                    <span className="hmi-v10-mono text-sm font-bold text-right" style={{ color: yieldInk(e.yieldPct) }}>{fmtPct(e.yieldPct, 1)}</span>
                    {e.settlementStage ? <button type="button" onClick={() => { setTakeEdit({ entry: e, value: String(e.kgTaken) }); setWorkerDetail(null); setEditEntryId(null) }}
                        className="h-9 text-xs font-bold" style={{ borderRadius: 8, border: '1px solid var(--line)', color: 'var(--accent)' }}>Pobranie</button>
                      : <button type="button" onClick={() => startEditEntry(e)} className="h-9 text-xs font-bold" style={{ borderRadius: 8, border: '1px solid var(--line)', color: 'var(--accent)' }}>Edytuj</button>}
                    {/* Usunięcie działa na KAŻDYM wpisie otwartej zmiany, nie
                        tylko w oknie „Cofnij" — operator prostuje pomyłkę
                        sprzed godziny bez dzwonienia do biura. */}
                    <button type="button" onClick={() => setDelEntry(e)} className="h-9 text-xs font-bold" style={{ borderRadius: 8, border: '1px solid var(--redLine)', background: 'var(--redSoft)', color: 'var(--red)' }}>Usuń</button>
                  </div>
                ))}
                {wEntries.length > 0 && (
                  <div className={`grid ${cols} items-center gap-2 px-4 py-3`} style={{ borderRadius: 12, background: 'var(--accentSoft)', border: '1.5px solid var(--accent)' }}>
                    <span className="text-[11px] font-extrabold uppercase col-span-2" style={{ color: 'var(--accent)', letterSpacing: '.08em' }}>Razem</span>
                    <span className="hmi-v10-mono text-sm font-extrabold text-right"><span className="text-[9px] uppercase mr-1 font-bold" style={{ color: 'var(--mut)' }}>pobr.</span>{fmtKg(wt, 1)}</span>
                    <span className="hmi-v10-mono text-sm font-extrabold text-right"><span className="text-[9px] uppercase mr-1 font-bold" style={{ color: 'var(--mut)' }}>mięso</span>{fmtKg(wm, 1)}</span>
                    <span className="hmi-v10-mono text-sm font-extrabold text-right">{kg(wb)}</span>
                    <span className="hmi-v10-mono text-sm font-extrabold text-right">{kg(wk)}</span>
                    <span className="hmi-v10-mono text-sm font-extrabold text-right" style={{ color: yieldInk(wy) }}>{fmtPct(wy, 1)}</span>
                    <span className="hmi-v10-mono text-[11px] font-bold text-right" style={{ color: 'var(--mut)' }}>{wEntries.length} szt</span>
                    <span />
                  </div>
                )}
              </div>
              <div className="px-4 py-3 flex-shrink-0 text-[11px] font-semibold" style={{ borderTop: '1px solid var(--line)', color: 'var(--mut)' }}>
                Edycja i usunięcie możliwe, dopóki mięso nie poszło dalej (np. na masowanie) i uboczne nie są rozliczone. Jeśli poszło — system zablokuje.
              </div>
            </div>
          </div>
        )
      })()}

      {palletCheckOpen && (
        <ByproductPalletCheckModal scale={scale} cartTares={cartTares} vars={VARS}
          productionDate={getProductionDate()} defaultBatchId={palletBatchId ?? selBatch?.id}
          batches={(() => {
            // Aktywne partie + partie, z których dziś rozliczano pobrania (grzbiety leżą jeszcze na hali).
            const all = (batchData.data?.data ?? []) as RawBatch[]
            const ids = new Set([...allActiveBatches.map(b => b.id),
              ...completeEntries.filter(e => e.settlementStage === 'done').map(e => e.rawBatchId)])
            return all.filter(b => ids.has(b.id))
          })()}
          onClose={() => { setPalletCheckOpen(false); setPalletBatchId(null) }} />
      )}

      {codeAsk && (
        <ServiceCodeModal title={codeAsk.title} detail={codeAsk.detail} confirmLabel={codeAsk.confirmLabel}
          danger={codeAsk.danger} vars={VARS} onCancel={() => setCodeAsk(null)} run={codeAsk.run} />
      )}

      {/* Potwierdzenie usunięcia wpisu — usunięcie rusza akord pracownika
          i bilans partii, więc operator musi zobaczyć CO kasuje. */}
      {delEntry && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50">
          <div className="w-[520px] p-8 flex flex-col gap-6" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
            <div className="font-extrabold text-2xl">Usunąć wpis?</div>
            <div className="flex flex-col gap-2 px-5 py-4" style={{ borderRadius: 12, background: 'var(--bg)', border: '1px solid var(--line)' }}>
              <div className="flex items-baseline gap-3">
                <span className="hmi-v10-mono text-sm" style={{ color: 'var(--mut)' }}>
                  {new Date(entryTime(delEntry)).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}
                </span>
                <span className="hmi-v10-mono text-lg font-extrabold" style={{ color: 'var(--accent)' }}>partia {delEntry.rawBatchNo}</span>
              </div>
              <div className="font-bold text-lg">{delEntry.workerName}</div>
              <div className="hmi-v10-mono text-xl font-extrabold">
                {fmtKg(delEntry.kgTaken, 1)} kg ćwiartki → {fmtKg(delEntry.kgMeat, 1)} kg mięsa
                <span className="text-base font-bold ml-3" style={{ color: yieldInk(delEntry.yieldPct) }}>{fmtPct(delEntry.yieldPct, 1)}</span>
              </div>
            </div>
            <div className="text-sm font-semibold" style={{ color: 'var(--mut)' }}>
              Kilogramy wrócą do partii, a wpis zniknie z akordu pracownika.
              Po usunięciu wprowadź poprawny wpis od nowa.
            </div>
            <div className="grid grid-cols-2 gap-3">
              <button type="button" onClick={() => setDelEntry(null)} disabled={delBusy}
                className="h-16 font-bold text-lg" style={{ borderRadius: 12, border: '1px solid var(--line)', color: 'var(--mut)' }}>
                Anuluj
              </button>
              <button type="button" onClick={confirmDeleteEntry} disabled={delBusy}
                className="h-16 font-extrabold text-lg" style={{ borderRadius: 12, background: 'var(--red)', color: '#fff' }}>
                {delBusy ? 'Usuwam…' : 'Tak, usuń'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )

  if (sessionLoading) return wrap(<div className="flex items-center justify-center flex-1"><Spinner size={48} /></div>)

  // Brak łączności bez potwierdzonej sesji = NIE pokazuj „Rozpocznij dzień"
  // (sesja może trwać, tylko serwer jest niedostępny) — czekaj na sieć.
  if (!online && !session) return wrap(
    <div className="flex flex-col items-center justify-center flex-1 gap-6">
      <div className="w-28 h-28 flex items-center justify-center select-none" {...serviceHoldProps}
        style={{ borderRadius: 16, background: 'var(--redSoft)', border: '1px solid var(--redLine)', color: 'var(--red)' }}>
        <WifiOff size={56} />
      </div>
      <h2 className="font-extrabold text-4xl">Brak połączenia</h2>
      <p className="text-xl max-w-lg text-center" style={{ color: 'var(--mut)' }}>
        Czekam na połączenie z serwerem… HMI wróci samo, gdy sieć wróci.
      </p>
      <Spinner size={32} />
    </div>
  )

  if (!session) return wrap(
    <div className="flex flex-col items-center justify-center flex-1 gap-8">
      <div className="text-center select-none" {...serviceHoldProps}>
        <div className="hmi-v10-mono text-[13px] font-bold uppercase mb-3" style={{ color: 'var(--mut)', letterSpacing: '.3em' }}>
          Rozbiór · {timeWindow.productionDate}
        </div>
        <h2 className="font-extrabold text-5xl" style={{ letterSpacing: '-.01em' }}>Rozpocznij dzień</h2>
      </div>
      <button type="button" onClick={handleStartDay} disabled={startLoading}
        className="h-20 px-16 text-2xl font-bold flex items-center gap-4"
        style={{ borderRadius: 12, background: 'var(--accent)', color: '#fff', boxShadow: '0 10px 24px -10px rgba(79,70,229,.5)' }}>
        {startLoading ? <span className="w-8 h-8 border-4 border-white/30 border-t-white rounded-full animate-spin" /> : <Play size={32} />}
        Rozpocznij dzień
      </button>
    </div>
  )

  if (session.status === 'closed' || session.status === 'approved') return wrap(
    <div className="flex flex-col items-center justify-center flex-1 gap-6">
      <div className="w-28 h-28 flex items-center justify-center select-none" {...serviceHoldProps}
        style={{ borderRadius: 16, background: 'var(--ambSoft)', border: `1px solid ${'var(--ambLine)'}`, color: 'var(--amb)' }}>
        <Lock size={56} />
      </div>
      <h2 className="font-extrabold text-4xl">{session.status === 'approved' ? 'Dzień zatwierdzony' : 'Sesja zamknięta'}</h2>
      <p className="text-xl max-w-lg text-center" style={{ color: 'var(--mut)' }}>
        {session.status === 'approved' ? `Dane z dnia ${session.sessionDate} są zablokowane.` : 'Sesja zamknięta. Oczekuje na zatwierdzenie biura.'}
      </p>
    </div>
  )

  const redCount = alarms.filter(a => a.level === 'red').length
  const recent = completeEntries.slice(-8).reverse()

  return wrap(
    <>
      <div className={cn('fixed top-4 left-1/2 -translate-x-1/2 z-50 px-6 py-3.5 text-base font-bold flex items-center gap-3 transition-opacity duration-150',
        toastVis ? 'opacity-100' : 'opacity-0 pointer-events-none')}
        style={{ borderRadius: 10, background: 'var(--panel)', border: `1px solid ${toastType === 'ok' ? '#BBF0D3' : 'var(--redLine)'}`, color: toastType === 'ok' ? 'var(--success)' : 'var(--red)', boxShadow: '0 8px 24px -8px rgba(0,0,0,.15)' }}>
        {toastMsg}
      </div>

      {saveSummary && <SaveSummaryCard s={saveSummary} onClose={dismissSaveSummary} />}

      <header className="flex-shrink-0 h-[76px] flex items-center gap-5 px-6" style={{ background: 'var(--barBg)', borderBottom: '1px solid var(--line)' }}>
        <div>
          <div className="font-extrabold text-xl leading-none uppercase" style={{ letterSpacing: '-.01em' }}>Rozbiór</div>
          <div className="hmi-v10-mono text-[10px] font-bold uppercase whitespace-nowrap" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>
            {session.sessionDate} · {buildLabel}
          </div>
        </div>
        {([
          { label: 'Magazyn',  val: `${fmtKg(totalKgMagazyn, 0)} kg` },
          { label: 'Partie',   val: String(allActiveBatches.length) },
          { label: 'Pracownik', val: selWorker?.name.split(' ')[0] ?? '—', color: selWorker ? 'var(--accent)' : 'var(--mut)' },
        ] as const).map(c => (
          <div key={c.label} className="flex flex-col justify-center pl-5 flex-shrink-0" style={{ borderLeft: '1px solid var(--lineSoft)' }}>
            <span className="text-[9px] font-bold uppercase leading-none mb-1" style={{ color: 'var(--mut)', letterSpacing: '.14em' }}>{c.label}</span>
            <span className="hmi-v10-mono text-sm font-bold truncate max-w-[140px] block" style={{ color: (c as any).color ?? 'var(--ink)', lineHeight: 1.3 }}>{c.val}</span>
          </div>
        ))}
        <span className="flex items-center gap-1.5 px-2.5 h-8 flex-shrink-0 text-[10px] font-bold uppercase"
          style={{ borderRadius: 8, letterSpacing: '.06em',
            background: online ? 'transparent' : 'var(--redSoft)',
            border: `1px solid ${online ? 'var(--lineSoft)' : 'var(--redLine)'}`,
            color: online ? 'var(--mut)' : 'var(--red)' }}
          title={online ? 'Połączono z serwerem' : 'Brak połączenia z serwerem'}>
          {online ? <Wifi size={14} /> : <WifiOff size={14} />}
          {online ? 'online' : 'BRAK SIECI'}
        </span>
        <div className="flex-1" />
        <span className="flex items-center gap-2 px-3 h-9 text-sm font-bold flex-shrink-0"
          style={alarms.length === 0
            ? { color: 'var(--mut)', border: '1px solid var(--line)', borderRadius: 8 }
            : { color: redCount > 0 ? 'var(--red)' : 'var(--amb)', background: redCount > 0 ? 'var(--redSoft)' : 'var(--ambSoft)', border: `1px solid ${redCount > 0 ? 'var(--redLine)' : 'var(--ambLine)'}`, borderRadius: 8 }}>
          {alarms.length === 0 ? <BellOff size={16} /> : <Bell size={16} />}
          {alarms.length === 0 ? 'BRAK ALARMÓW' : `${alarms.length} ALARM${alarms.length === 1 ? '' : alarms.length < 5 ? 'Y' : 'ÓW'}`}
        </span>
        <TopClock />
        <button type="button" onClick={() => setShiftModal(true)}
          className="h-9 px-4 text-[13px] font-bold flex items-center gap-2 flex-shrink-0"
          style={{ border: '1px solid var(--line)', color: 'var(--mut)', borderRadius: 8, background: 'var(--panel)' }}>
          <LogOut size={15} /> Zakończ zmianę
        </button>
        <button type="button" onClick={() => { setPalletBatchId(null); setPalletCheckOpen(true) }}
          className="h-9 px-3 text-[13px] font-bold flex items-center gap-1.5 flex-shrink-0"
          style={{ border: '1px solid var(--line)', color: 'var(--ink)', borderRadius: 8, background: 'var(--panel)' }}>
          <Printer size={15} /> Paleta grzbiety/kości
        </button>
        <button type="button" onClick={handleFinishBatch}
          className="h-9 px-4 text-[13px] font-bold flex items-center gap-2 flex-shrink-0"
          style={{ border: '1px solid var(--ambLine)', color: 'var(--amb)', borderRadius: 8, background: 'var(--ambSoft)' }}>
          <Flag size={15} /> Zakończ partię
        </button>
        {allowOperatorSwitch && auth ? (
          <button type="button" onClick={() => setOperatorModal(true)}
            className="flex items-center gap-3 pl-5 flex-shrink-0 h-12" style={{ borderLeft: '1px solid var(--lineSoft)' }}>
            <div className="flex flex-col justify-center items-end">
              <span className="text-[9px] font-bold uppercase leading-none mb-1" style={{ color: 'var(--mut)', letterSpacing: '.14em' }}>Operator</span>
              <span className="text-sm font-bold leading-none truncate max-w-[140px]">{loggedInUser?.name ?? '—'}</span>
            </div>
            <span className="w-8 h-8 flex items-center justify-center flex-shrink-0" style={{ borderRadius: 8, border: '1px solid var(--line)', color: 'var(--mut)' }}>
              <LogOut size={14} />
            </span>
          </button>
        ) : (
          <div className="flex flex-col justify-center items-end pl-5 flex-shrink-0" style={{ borderLeft: '1px solid var(--lineSoft)' }}>
            <span className="text-[9px] font-bold uppercase leading-none mb-1" style={{ color: 'var(--mut)', letterSpacing: '.14em' }}>Operator</span>
            <span className="text-sm font-bold leading-none truncate max-w-[140px]">{loggedInUser?.name ?? '—'}</span>
          </div>
        )}
      </header>

      <div ref={stripRef} className="flex-shrink-0 h-[144px] px-4 py-3 flex items-center gap-3 overflow-x-auto">
        {/* Układanie kolejności paska. Osobny tryb, bo przytrzymanie kafla jest
            już zajęte przez ważenie ubocznych, a operator pracuje w rękawicach —
            jawny przycisk jest pewniejszy od ukrytego gestu. */}
        {arranging && (
          <div className="flex flex-col gap-2 flex-shrink-0" style={{ width: 92 }}>
            <button type="button" onClick={() => setArranging(false)}
              className="text-[12px] font-bold uppercase flex items-center justify-center gap-1"
              style={{ height: 44, borderRadius: 8, background: 'var(--accent)', color: '#fff', letterSpacing: '.06em' }}>
              <Check size={14} /> Gotowe
            </button>
            <button type="button" onClick={resetBatchOrder}
              className="text-[12px] font-bold uppercase"
              style={{ height: 40, borderRadius: 8, border: '1px solid var(--line)', color: 'var(--mut)', letterSpacing: '.06em' }}>
              FEFO
            </button>
          </div>
        )}
        {batchData.loading
          ? <div className="flex items-center justify-center w-full"><Spinner size={24} /></div>
          : batches.length === 0
            ? <div className="flex items-center justify-center w-full text-sm font-bold" style={{ color: 'var(--mut)' }}>Brak aktywnych partii</div>
            : batches.map((b, i) => (
                <BatchTileV10 key={b.id} batch={b} selected={selBatch?.id === b.id} onSelect={pickBatch}
                  onLongPress={openWizardInProgress} pendingMeatKg={pendingKgByBatch.get(b.id)}
                  arranging={arranging} index={i} dragging={dragNo === b.internalBatchNo}
                  onDragStart={handleDragStart} onDragMove={handleDragMove} onDragEnd={handleDragEnd}
                  onTripleTap={batches.length > 1 ? enterArrange : undefined} />
              ))
        }
        {/* Szare kafle: partie zakończone, oczekujące na ważenie ubocznych
            (przechodzą między dniami). Pomijamy AKTYWNE (pełna lista, nie
            ucięta — inaczej 13. partia miałaby i kafel aktywny „poza ekranem",
            i szary). */}
        {(byproductsData.data ?? [])
          .filter(p => !allActiveBatches.some(b => b.id === p.rawBatchId))
          .map(p => (
            <PendingBatchTile key={p.rawBatchId} rec={p}
              onOpen={() => p.mode === 'worker'
                ? (setPalletBatchId(p.rawBatchId), setPalletCheckOpen(true))
                : setWyborKafla({ batchId: p.rawBatchId, batchNo: p.rawBatchNo })} />
          ))}
      </div>

      <div className="flex-1 flex min-h-0 px-4 pb-4 gap-0">
        <div className="flex-shrink-0 min-h-0 flex flex-col" style={{ width: '34%', paddingRight: 16, borderRight: '1px solid var(--lineSoft)' }}>
          {/* Kolejność wymuszona (guided): pracownicy dostępni dopiero po wyborze partii. */}
          {guided && !selBatch && (
            <div className="flex-shrink-0 mb-2 px-3 py-2 text-[12px] font-bold uppercase text-center" style={{ borderRadius: 8, background: 'var(--accentSoft)', color: 'var(--accent)', letterSpacing: '.06em' }}>
              Najpierw wybierz partię ↑
            </div>
          )}
          {/* Suwak na B/S zmienia, CO pokazują kafelki (pobrania b/s zamiast
              z/s) — bez tego paska operator widzi „zniknięte" pobrania. */}
          {meatType === 'bs' && (
            <div className="flex-shrink-0 mb-2 px-3 py-2 text-[12px] font-bold uppercase text-center" style={{ borderRadius: 8, background: 'var(--ambSoft)', color: 'var(--amb)', border: '1px solid var(--ambLine)', letterSpacing: '.04em' }}>
              Tryb B/S — kafelki pokazują pobrania bez skóry
            </div>
          )}
          {najpierwLaczony && !tileSt && !resumeId && !selWorker
            ? <NajpierwLaczony partia={partiaSwieza} onZwaz={() => setSlupekOpen(true)} wolne={bezEtykietyLoty} reszty={reszty} onBrakReszty={zglosBrakReszty} />
            : workerData.loading
            ? <div className="flex items-center justify-center h-full"><Spinner size={32} /></div>
            : (
              <div className={cn('flex-1 min-h-0 overflow-y-auto', guided && !selBatch && 'opacity-40 pointer-events-none')}
                style={{ display: 'grid', gridTemplateColumns: `repeat(${KAFLE_W_RZEDZIE}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${Math.max(1, Math.ceil(workers.length / KAFLE_W_RZEDZIE))}, minmax(78px, 150px))`, gap: 8, alignContent: 'start' }}>
                {workers.map(w => {
                  const ws = perWorker.get(w.id)
                  // Kafelek pokazuje pobranie RODZAJU z suwaka; drugi rodzaj
                  // zostaje jako mały znacznik, żeby operator o nim pamiętał.
                  const st = takeStateByWorker.get(w.id)
                  return (
                    <WorkerTileV10 key={w.id} worker={w} selected={selWorker?.id === w.id}
                      entryCount={ws?.count ?? 0} kgToday={ws?.taken ?? 0}
                      pendingKg={st?.pendingKg}
                      pendingWeighedKg={st?.pendingWeighedKg}
                      settlementStage={pendingTakes.find(p => p.id === st?.resumeEntryId)?.settlementStage}
                      pendingBatchNo={(st?.pendingBatchNos ?? []).join(', ')}
                      pendingKind={st?.pendingKg != null ? meatType : undefined}
                      otherKindKg={st?.otherKindKg}
                      otherKind={meatType === 'bs' ? 'zs' : 'bs'}
                      blocked={st?.blocked}
                      // W trakcie ważenia pracownika pozostali są zablokowani (hala 2026-11-06) —
                      // wyjście: ZATWIERDŹ albo PÓŹNIEJ / Anuluj; potem wybór od zera.
                      disabled={(batchWaitingOnlyForMeat && st?.action === 'new')
                        || (!!tileSt && tileSt.workerId !== w.id) || (!!resumeId && selWorker?.id !== w.id)}
                      onSelect={pickWorker}
                      onLongPress={(wk) => { setWorkerDetail(wk); setEditEntryId(null) }} />
                  )
                })}
                {workers.length === 0 && (
                  <span className="text-sm font-bold" style={{ color: 'var(--mut)' }}>Brak pracowników rozbioru</span>
                )}
              </div>
            )
          }
          {/* Pod pracownikami, bo tam hala patrzy: w górnym pasku nikt go nie używał. */}
          {!(najpierwLaczony && !tileSt && !resumeId && !selWorker) && (
            <div className="flex-shrink-0 mt-2.5 p-3 flex flex-col gap-2" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <BezEtykiety wolne={bezEtykietyLoty} cwiartka={cwiartka} partia={selBatch?.internalBatchNo} />
              <button type="button" onClick={() => setSlupekOpen(true)} className="font-extrabold text-2xl flex items-center justify-center gap-3"
                style={{ height: 64, borderRadius: 12, background: 'var(--accent)', color: '#fff' }}><Layers size={26} /> Zważ słupek</button>
            </div>
          )}
        </div>

        <div className="flex-shrink-0 flex flex-col gap-3 min-h-0" style={{ width: '34%', padding: '0 16px', borderRight: '1px solid var(--lineSoft)' }}>
          {guided ? (
            <div className="flex-shrink-0 flex items-center gap-4 px-4 py-3"
              style={{
                borderRadius: 14,
                background: bnReady ? '#F0FDF4' : bnError ? 'var(--redSoft)' : 'var(--accentSoft)',
                border: `1.5px solid ${bnReady ? '#BBF0D3' : bnError ? 'var(--redLine)' : 'var(--accent)'}`,
              }}>
              <div className="flex flex-col items-center justify-center flex-shrink-0"
                style={{ minWidth: 54 }}>
                {bnReady ? (
                  <span className="w-11 h-11 rounded-full flex items-center justify-center" style={{ background: 'var(--success)', color: '#fff' }}>
                    <Check size={26} strokeWidth={3} />
                  </span>
                ) : (
                  <>
                    <span className="hmi-v10-mono font-extrabold leading-none" style={{ fontSize: 34, color: bnError ? 'var(--red)' : 'var(--accent)' }}>{laczenieTeraz ? CEL_SLUPKA_KG : bnStep}</span>
                    <span className="text-[10px] font-bold uppercase mt-0.5" style={{ color: 'var(--mut)', letterSpacing: '.1em' }}>{laczenieTeraz ? 'kg' : `z ${bnTotal}`}</span>
                  </>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-extrabold leading-tight" style={{ fontSize: 'clamp(18px,1.7vw,24px)', color: bnReady ? 'var(--success)' : bnError ? 'var(--red)' : 'var(--ink)' }}>
                  {laczenieTeraz ? 'Najpierw zważ słupek' : bnTitle}
                </div>
                <div className="text-[12px] font-semibold uppercase truncate mt-0.5" style={{ color: 'var(--mut)', letterSpacing: '.04em' }}>
                  {laczenieTeraz ? 'przycisk po lewej' : bnHref}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3 flex-shrink-0 pt-1">
              <SectionStep no={1} done={!!selBatch}>Partia{selBatch ? ` — ${selBatch.internalBatchNo}` : ''}</SectionStep>
              <SectionStep no={2} done={!!selWorker}>Pracownik{selWorker ? ` — ${selWorker.name}` : ''}</SectionStep>
              {scale.available && (
                <SectionStep no={3} done={cartTareTotal != null && e2Count > 0}>Tara</SectionStep>
              )}
              <SectionStep no={scale.available ? 4 : 3}
                done={taken > 0 && meat > 0 && !meatTooBig && (!autoMode || scale.stable)}>
                Waga
              </SectionStep>
            </div>
          )}

          {tileSt && !weighKind ? null : tileSt ? (
            <div className="flex gap-2 flex-shrink-0">
              <ReadoutV10 label="Pobrano (z pobrania)" unit="kg" value={fmtKg(tileTaken, 1)} active={false}
                onActivate={() => { if (!tile.busy && !fix) setTakeEdit({ entry: tileSt, value: String(tileTaken) }) }}
                sub={`${tileSt.workerName} · partia ${tileSt.rawBatchNo} · dotknij: popraw / usuń`} />
              <ReadoutV10
                label={`${fix ? 'Poprawa — ' : ''}${tileLabel}${autoMode ? ' — z wagi' : ''}`}
                unit="kg"
                value={autoMode ? (tileNet > 0 ? fmtKg(tileNet, 1) : '') : kgMeat}
                active={!autoMode && active === 'meat'}
                error={tileMeatTooBig}
                onActivate={() => { if (scale.available) setMeatManual(true); setActive('meat') }}
                sub={tileMeatTooBig ? `Mięso nie może przekraczać ${fmtKg(tileTaken, 0)} kg!`
                  : `${fixReplaced ? `było ${fmtKg(Number(fixReplaced.kgNet), 1)} kg · ` : !fix && tileSavedKg > 0 ? `zapisano ${fmtKg(tileSavedKg, 1)} kg · ` : ''}${mustUnload ? 'zjedź z wagi'
                    : autoMode ? (tileNet > 0 ? `= ${fmtKg(scale.gross, 1)} − ${fmtKg(weighing.tareTotalKg, 1)} tara`
                      : weighing.ready ? 'czekam na stabilną wagę…' : 'wybierz wózek i pojemniki')
                    : 'wpisz z klawiatury'}`}
                extraHeader={scale.available ? (
                  <span role="button" onClick={e => { e.stopPropagation(); setMeatManual(m => !m) }}
                    className="flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold uppercase cursor-pointer"
                    style={{ borderRadius: 6, background: autoMode ? 'var(--accentSoft)' : 'var(--ambSoft)',
                      color: autoMode ? 'var(--accent)' : 'var(--amb)',
                      border: `1px solid ${autoMode ? 'var(--accentSoft)' : 'var(--ambLine)'}` }}>
                    <Scale size={11} /> {autoMode ? 'AUTO' : 'RĘCZNIE'}
                  </span>
                ) : undefined}
              />
            </div>
          ) : (
          <div className="flex gap-2 flex-shrink-0">
              <ReadoutV10
                label={resumeId ? 'Pobrano (z pobrania)' : takenMode === 'poj' ? 'Zabrano · poj.' : 'Zabrano z partii'} unit={takenMode === 'poj' && !resumeId ? 'poj' : 'kg'}
                value={kgTaken} active={active === 'taken' && !resumeId}
                onActivate={() => { if (!resumeId) setActive('taken') }}
                sub={resumeId
                  ? (resumeWeighedKg > 0 ? `zważono już ${fmtKg(resumeWeighedKg, 1)} kg — waż resztę` : 'zablokowane — zważ mięso')
                  : takenMode === 'poj' && takenRaw > 0 ? `= ${fmtKg(taken, 0)} kg` : ''}
                extraHeader={resumeId ? undefined : (
                  <span className="flex overflow-hidden" style={{ border: '1px solid var(--line)', borderRadius: 6 }}>
                    {(['kg', 'poj'] as const).map(m => (
                      <span key={m} role="button" onClick={e => { e.stopPropagation(); switchTakenMode(m) }}
                        className="px-2 py-0.5 text-[11px] font-bold uppercase cursor-pointer"
                        style={takenMode === m ? { background: 'var(--ink)', color: '#fff' } : { color: 'var(--mut)' }}>
                        {m}
                      </span>
                    ))}
                  </span>
                )}
              />
              <ReadoutV10
                label={`${meatType === 'bs' ? 'Mięso B/S' : 'Mięso Z/S'}${autoMode ? ' — z wagi' : ''}`}
                unit="kg"
                value={autoMode ? (autoNet > 0 ? fmtKg(autoNet, 1) : '') : kgMeat}
                active={!autoMode && active === 'meat'}
                error={meatTooBig}
                onActivate={() => {
                  // tap w pole przy dostępnej wadze = świadome przejęcie ręczne
                  if (scale.available) setMeatManual(true)
                  setActive('meat')
                }}
                sub={meatTooBig ? `Mięso nie może przekraczać ${fmtKg(taken, 0)} kg!`
                  : autoMode ? (autoNet > 0
                      ? `= ${fmtKg(scale.gross, 1)} − ${fmtKg(weighing.tareTotalKg, 1)} tara`
                      : weighing.ready ? 'czekam na stabilną wagę…' : 'wybierz wózek i pojemniki')
                  : yieldPct > 0 ? `${fmtPct(yieldPct, 1)} wydajność` : ''}
                extraHeader={(
                  <span className="flex items-center gap-1.5">
                    {/* Z/S ↔ B/S — b/s robi się rzadko (~30 kg/tyg.), więc to
                        mały przełącznik przy odczycie, a nie osobny tryb ekranu.
                        Wraca do Z/S po każdym zapisie.
                        W trybie domykania NIEklikalny: rodzaj należy do POBRANIA,
                        a przełączenie go tutaj wysłałoby mięso na zły lot (DTO
                        wygrywa z rodzajem pobrania — meat_type_of w backendzie). */}
                    <span className="flex overflow-hidden" style={{ border: '1px solid var(--line)', borderRadius: 6, opacity: resumeId ? 0.75 : 1 }}>
                      {(['zs', 'bs'] as MeatType[]).map(t => (
                        <span key={t} role="button"
                          onClick={e => { e.stopPropagation(); if (!resumeId) setMeatType(t) }}
                          className={cn('px-2 py-0.5 text-[11px] font-bold uppercase', resumeId ? 'cursor-default' : 'cursor-pointer')}
                          style={meatType === t
                            ? { background: t === 'bs' ? 'var(--amb)' : 'var(--ink)', color: '#fff' }
                            : { color: 'var(--mut)' }}>
                          {t === 'zs' ? 'Z/S' : 'B/S'}
                        </span>
                      ))}
                    </span>
                    {scale.available && (
                      <span role="button"
                        onClick={e => { e.stopPropagation(); setMeatManual(m => !m) }}
                        className="flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold uppercase cursor-pointer"
                        style={{ borderRadius: 6, background: autoMode ? 'var(--accentSoft)' : 'var(--ambSoft)',
                          color: autoMode ? 'var(--accent)' : 'var(--amb)',
                          border: `1px solid ${autoMode ? 'var(--accentSoft)' : 'var(--ambLine)'}` }}>
                        <Scale size={11} /> {autoMode ? 'AUTO' : 'RĘCZNIE'}
                      </span>
                    )}
                  </span>
                )}
              />
            </div>
          )}

          {/* Postęp ważenia dzielonego NIE wchodzi tutaj: numpad niżej jest
              flex-1, więc każdy blok w tej kolumnie obniża klawisze i operator
              traci na nie miejsce (decyzja z hali 2026-07-27). Pasek żyje
              wyłącznie w kafelku po zapisie — patrz SaveSummaryCard. */}

          {fix && tileSt && (
            <div className="flex-shrink-0 p-3 flex flex-col gap-2" aria-label="Poprawa ważenia"
              style={{ borderRadius: 12, background: 'var(--ambSoft)', border: '1.5px solid var(--ambLine)' }}>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold uppercase" style={{ color: 'var(--amb)', letterSpacing: '.08em' }}>
                  Poprawa: {SETTLEMENT_LABEL[fix.kind].toLowerCase()} — który wózek?
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {fixWeighings.map((w, i) => (
                  <button key={w.id} type="button" onClick={() => setFix(f => f && { ...f, target: w.id })} aria-pressed={fix.target === w.id}
                    className="h-12 px-3 text-[14px] font-bold flex items-center gap-2"
                    style={{ borderRadius: 9, background: fix.target === w.id ? 'var(--amb)' : 'var(--panel)',
                      color: fix.target === w.id ? '#fff' : 'var(--ink)', border: '1.5px solid var(--ambLine)' }}>
                    {i + 1}. wózek <span className="hmi-v10-mono">{fmtKg(Number(w.kgNet), 1)} kg</span>
                    <span className="text-[11px] font-semibold opacity-80">{w.weighedAt ? new Date(w.weighedAt).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) : ''}</span>
                  </button>
                ))}
                <button type="button" onClick={() => setFix(f => f && { ...f, target: 'add', reason: '' })} aria-pressed={fix.target === 'add'}
                  className="h-12 px-3 text-[14px] font-bold flex items-center gap-1.5"
                  style={{ borderRadius: 9, background: fix.target === 'add' ? 'var(--amb)' : 'var(--panel)',
                    color: fix.target === 'add' ? '#fff' : 'var(--ink)', border: '1.5px dashed var(--ambLine)' }}>
                  <Plus size={16} strokeWidth={3} /> Doważ wózek
                </button>
              </div>
              {fix.target && fix.target !== 'add' && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-bold uppercase" style={{ color: 'var(--amb)', letterSpacing: '.06em' }}>Powód:</span>
                  {['Zła tara / wózek', 'Zła liczba pojemników', 'Zważone jeszcze raz'].map(r => (
                    <button key={r} type="button" onClick={() => setFix(f => f && { ...f, reason: r })} aria-pressed={fix.reason === r}
                      className="h-10 px-3 text-[13px] font-bold"
                      style={{ borderRadius: 8, background: fix.reason === r ? 'var(--amb)' : 'var(--panel)',
                        color: fix.reason === r ? '#fff' : 'var(--ink)', border: '1px solid var(--ambLine)' }}>{r}</button>
                  ))}
                </div>
              )}
            </div>
          )}

          {scale.available && !(tileSt && !weighKind) && !(fix && !autoMode) && (
            <div className={cn('flex-shrink-0 p-3 flex flex-col gap-2.5', guided && taken <= 0 && !tileSt && 'opacity-40 pointer-events-none')}
              style={{ borderRadius: 12, background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <span className="text-[10px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.1em' }}>
                {guided && taken <= 0 && !tileSt ? 'Wózek i pojemniki po podaniu ćwiartki' : 'Wózek'}
              </span>
              <div className="flex flex-wrap gap-2">
                {/* Tara 0 = ważenie bez wózka (same pojemniki E2 na wadze) */}
                <button type="button" onClick={() => pickCartTare(0)}
                  className="flex flex-col items-center justify-center gap-0.5 py-2 transition-all active:scale-[0.97]"
                  style={{
                    flex: '1 1 0', minWidth: 92,
                    borderRadius: 10,
                    background: noCart ? 'var(--accent)' : 'var(--panel)',
                    border: `1.5px solid ${noCart ? 'var(--accent)' : 'var(--line)'}`,
                    color: noCart ? '#fff' : 'var(--ink)',
                  }}>
                  <span className="font-extrabold text-lg leading-none uppercase">Bez</span>
                  <span className="text-[10px] font-bold uppercase"
                    style={{ color: noCart ? 'rgba(255,255,255,.8)' : 'var(--mut)' }}>wózka · 0,0</span>
                </button>
                {cartTares.map(w => {
                  const cnt = cartCounts[String(w)] ?? 0
                  const sel = cnt > 0
                  return (
                  <button key={w} type="button" onClick={() => pickCartTare(w)}
                    className="relative flex flex-col items-center gap-0.5 py-2 transition-all active:scale-[0.97]"
                    style={{
                      flex: '1 1 0', minWidth: 92,
                      borderRadius: 10,
                      background: sel ? 'var(--accent)' : 'var(--panel)',
                      border: `1.5px solid ${sel ? 'var(--accent)' : 'var(--line)'}`,
                      color: sel ? '#fff' : 'var(--ink)',
                    }}>
                    {cnt > 1 && (
                      <span className="hmi-v10-mono absolute -top-2 -right-2 w-7 h-7 rounded-full flex items-center justify-center text-sm font-extrabold"
                        style={{ background: 'var(--ink)', color: '#fff', border: '2px solid var(--panel)' }}>
                        {cnt}
                      </span>
                    )}
                    <span className="hmi-v10-mono font-bold text-2xl leading-none">{fmtKg(w, 1)}</span>
                    <span className="text-[10px] font-bold uppercase"
                      style={{ color: sel ? 'rgba(255,255,255,.8)' : 'var(--mut)' }}>
                      {cnt > 1 ? `${cnt} wózki = ${fmtKg(w * cnt, 1)} kg` : 'kg · wózek'}
                    </span>
                  </button>
                  )
                })}
              </div>
              {/* Pojemniki E2 — osobny, wyraźny kafel (nie zlewa się z wózkami). */}
              <div className="flex items-center gap-2 p-2" style={{ borderRadius: 10, background: 'var(--accentSoft)', border: '1.5px solid var(--accent)' }}>
                <button type="button" onClick={() => setE2Count(n => Math.max(0, n - 1))}
                  className="w-14 h-12 flex items-center justify-center flex-shrink-0 active:scale-95 transition-transform"
                  style={{ borderRadius: 10, background: 'var(--accent)', color: '#fff' }}>
                  <Minus size={24} strokeWidth={3} />
                </button>
                <div className="flex-1 text-center leading-none">
                  <div className="text-[9px] font-bold uppercase" style={{ color: 'var(--accent)', letterSpacing: '.1em' }}>Pojemniki E2</div>
                  <div className="hmi-v10-mono font-extrabold leading-none" style={{ fontSize: 32, color: 'var(--ink)' }}>{e2Count}</div>
                  <div className="text-[10px] font-bold" style={{ color: 'var(--mut)' }}>× {fmtKg(E2_TARE_KG, 1)} kg{e2Count > 0 ? ` = ${fmtKg(weighing.tareE2Kg, 1)} kg` : ''}</div>
                </div>
                <button type="button" onClick={() => setE2Count(n => Math.min(20, n + 1))}
                  className="w-14 h-12 flex items-center justify-center flex-shrink-0 active:scale-95 transition-transform"
                  style={{ borderRadius: 10, background: 'var(--accent)', color: '#fff' }}>
                  <Plus size={24} strokeWidth={3} />
                </button>
              </div>
            </div>
          )}

          {weighKind && !autoMode && (
            <div className="flex-shrink-0 flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>Powód wpisu ręcznego:</span>
              {['Waga niedostępna', 'Pomiar z innej wagi'].map(r => (
                <button key={r} type="button" onClick={() => setManualReason(r)} aria-pressed={manualReason === r}
                  className="h-10 px-3 text-[13px] font-bold"
                  style={{ borderRadius: 8, background: manualReason === r ? 'var(--amb)' : 'var(--panel)',
                    color: manualReason === r ? '#fff' : 'var(--ink)', border: '1px solid var(--ambLine)' }}>{r}</button>
              ))}
            </div>
          )}

          {tileSt && !weighKind ? (
            <SettlementBalancePanel s={tileSt} onFix={startFix} busy={tile.busy} />
          ) : fix && autoMode ? (
            // Poprawa z wagi: panel wyboru wózka zajmuje miejsce klawiatury (niepotrzebnej w AUTO).
            <div className="flex-1 min-h-0" />
          ) : (
          <NumpadV10 onKey={pressKey} onBackStart={handleBackStart} onBackEnd={handleBackEnd}
            onServiceStart={handleServiceStart} onServiceEnd={handleServiceEnd} disabled={!selBatch || !selWorker} />
          )}

          {tileSt ? (
            // ── Rozliczenie w kafelku: ZAPISZ I DALEJ · PÓŹNIEJ ──
            // Bez „kolejnego wózka" (decyzja z hali 2026-11-05): frakcja na dwóch
            // wózkach = zaznacz oba na kafelkach tary i zważ razem.
            <div className="flex-shrink-0 flex gap-2 w-full mt-1">
              {fix ? (<>
                <button type="button" onClick={() => { void saveFix() }} disabled={!(canSaveTile || tile.pending) || tile.busy}
                  className="h-[72px] flex-1 min-w-0 text-lg font-bold flex items-center justify-center gap-3 transition-all active:scale-[0.98]"
                  style={{
                    borderRadius: 12,
                    background: canSaveTile || tile.pending ? 'var(--amb)' : tileMeatTooBig ? 'var(--redSoft)' : 'var(--bg)',
                    color: canSaveTile || tile.pending ? '#fff' : tileMeatTooBig ? 'var(--red)' : 'var(--mut)',
                    border: `1.5px solid ${canSaveTile || tile.pending ? 'var(--amb)' : tileMeatTooBig ? 'var(--redLine)' : 'var(--line)'}`,
                  }}>
                  {tile.busy ? <span className="w-7 h-7 border-4 border-white/30 border-t-white rounded-full animate-spin" /> : canSaveTile ? <Save size={24} /> : null}
                  {tileHint}
                </button>
                <button type="button" onClick={() => { void cancelFix() }} disabled={tile.busy}
                  className="h-[72px] px-5 flex-shrink-0 text-sm font-bold uppercase"
                  style={{ borderRadius: 12, background: 'var(--bg)', color: 'var(--ink)', border: '1.5px solid var(--line)' }}>
                  Anuluj poprawkę
                </button>
              </>) : tileKind ? (<>
                <button type="button"
                  onClick={() => { void (tileOnlyAdvance ? advanceTile() : tile.pending ? saveTileWeighing() : saveAndAdvanceTile()) }}
                  disabled={!(canSaveTile || tile.pending || tileOnlyAdvance) || tile.busy}
                  className="h-[72px] flex-1 min-w-0 flex flex-col items-center justify-center gap-1 whitespace-nowrap overflow-hidden transition-all active:scale-[0.98]"
                  style={{
                    borderRadius: 12,
                    background: tileOnlyAdvance ? 'var(--success)' : canSaveTile || tile.pending ? 'var(--accent)' : tileMeatTooBig ? 'var(--redSoft)' : 'var(--bg)',
                    color: canSaveTile || tile.pending || tileOnlyAdvance ? '#fff' : tileMeatTooBig ? 'var(--red)' : 'var(--mut)',
                    border: `1.5px solid ${tileOnlyAdvance ? 'var(--success)' : canSaveTile || tile.pending ? 'var(--accent)' : tileMeatTooBig ? 'var(--redLine)' : 'var(--line)'}`,
                    boxShadow: canSaveTile ? '0 10px 24px -10px rgba(79,70,229,.5)' : undefined,
                  }}>
                  <span className="flex items-center gap-3 text-lg font-extrabold leading-none">
                    {tile.busy ? <span className="w-6 h-6 border-4 border-white/30 border-t-white rounded-full animate-spin" /> : canSaveTile ? <Save size={22} /> : null}
                    {tileOnlyAdvance ? `DALEJ ▸ ${tileNext}` : canSaveTile ? `ZAPISZ I DALEJ ▸ ${tileNext}` : tileHint}
                  </span>
                  {(canSaveTile || tileOnlyAdvance) && (
                    <span className="text-[12px] font-bold uppercase leading-none" style={{ color: 'rgba(255,255,255,.85)' }}>
                      {canSaveTile ? `${tileLabel} ${fmtKg(tileNet, 1)} kg`
                        : `${tileLabel} zapisane: ${fmtKg(tileSavedKg, 1)} kg${mustUnload ? ' · zjedź z wagi' : ''}`}
                    </span>
                  )}
                </button>
              </>) : tileSt.withinTolerance ? (
                <button type="button" onClick={() => { void finishTile() }} disabled={tile.busy}
                  className="h-[72px] flex-1 min-w-0 text-lg font-bold flex items-center justify-center gap-3 transition-all active:scale-[0.98]"
                  style={{ borderRadius: 12, background: 'var(--success)', color: '#fff', border: '1.5px solid var(--success)' }}>
                  {tile.busy ? <span className="w-7 h-7 border-4 border-white/30 border-t-white rounded-full animate-spin" /> : <Check size={26} strokeWidth={3} />}
                  {`ZATWIERDŹ — ${tileSt.workerName.toUpperCase()}`}
                </button>
              ) : (
                <button type="button" onClick={() => { setExceptionError(''); setExceptionOpen(true) }} disabled={tile.busy}
                  className="h-[72px] flex-1 min-w-0 flex flex-col items-center justify-center gap-1 transition-all active:scale-[0.98]"
                  style={{ borderRadius: 12, background: 'var(--panel)', color: 'var(--amb)', border: '1.5px solid var(--amb)' }}>
                  <span className="text-lg font-extrabold leading-none">ZATWIERDŹ Z WYJĄTKIEM</span>
                  <span className="text-[12px] font-bold uppercase leading-none" style={{ color: 'var(--mut)' }}>
                    {tileSt.differenceKg < 0 ? 'brakuje' : 'nadmiar'} {fmtKg(Math.abs(tileSt.differenceKg), 1)} kg · kod kierownika i powód
                  </span>
                </button>
              )}
              {!fix && (
              <button type="button" onClick={() => { leaveTile(); showToast('Zapisane ważenia zostają — dokończ z kafelka pracownika') }} disabled={tile.busy}
                className="h-[72px] px-4 flex-shrink-0 text-sm font-bold uppercase"
                style={{ borderRadius: 12, background: 'var(--bg)', color: 'var(--mut)', border: '1.5px solid var(--line)' }}>
                Później
              </button>
              )}
            </div>
          ) : resumeId ? (
            // ── Tryb domykania pobrania: „Zapisz mięso” + anuluj ──
            <div className="flex-shrink-0 flex gap-2 w-full mt-1">
              <button type="button" onClick={handleCompleteTake} disabled={!canSave || completeTakeLoading}
                className={cn('h-[72px] flex-1 text-lg font-bold flex items-center justify-center gap-3 transition-all active:scale-[0.98]', saveFlash && 'scale-[1.01]')}
                style={{
                  borderRadius: 12,
                  background: canSave ? 'var(--accent)' : meatTooBig ? 'var(--redSoft)' : 'var(--bg)',
                  color: canSave ? '#fff' : meatTooBig ? 'var(--red)' : 'var(--mut)',
                  border: `1.5px solid ${canSave ? 'var(--accent)' : meatTooBig ? 'var(--redLine)' : 'var(--line)'}`,
                  boxShadow: canSave ? '0 10px 24px -10px rgba(79,70,229,.5)' : undefined,
                }}>
                {completeTakeLoading ? <span className="w-7 h-7 border-4 border-white/30 border-t-white rounded-full animate-spin" /> : canSave ? <Save size={24} /> : null}
                {canSave ? `ZAPISZ MIĘSO — ${fmtKg(meat, 1)} KG` : meatTooBig ? 'MIĘSO > POBRANE!' : 'ZWAŻ MIĘSO'}
              </button>
              <button type="button" onClick={cancelResume}
                className="h-[72px] px-5 text-sm font-bold uppercase"
                style={{ borderRadius: 12, background: 'var(--bg)', color: 'var(--mut)', border: '1.5px solid var(--line)' }}>
                Anuluj
              </button>
            </div>
          ) : (
            // ── Tryb normalny: „Zapisz wpis” (od razu) + kompaktowe „Pobranie” ──
            // JEDEN rząd 72 px (jak przed dwufazowym) — drugi rząd przycisków
            // spychał numpad i przycisk nachodził na klawisz „0”.
            <div className="flex-shrink-0 flex gap-2 w-full mt-1">
              <button type="button" onClick={handleSave} disabled={!canSave || addLoading}
                className={cn('h-[72px] flex-1 min-w-0 text-lg font-bold flex items-center justify-center gap-3 transition-all active:scale-[0.98]', saveFlash && 'scale-[1.01]')}
                style={{
                  borderRadius: 12,
                  background: canSave ? 'var(--accent)' : meatTooBig ? 'var(--redSoft)' : 'var(--bg)',
                  color: canSave ? '#fff' : meatTooBig ? 'var(--red)' : 'var(--mut)',
                  border: `1.5px solid ${canSave ? 'var(--accent)' : meatTooBig ? 'var(--redLine)' : 'var(--line)'}`,
                  boxShadow: canSave ? '0 10px 24px -10px rgba(79,70,229,.5)' : undefined,
                }}>
                {addLoading ? <span className="w-7 h-7 border-4 border-white/30 border-t-white rounded-full animate-spin" /> : canSave ? <Save size={24} /> : null}
                {saveHint}
              </button>
              <button type="button" onClick={handleSaveTake} disabled={!canSaveTake || addTakeLoading}
                className="h-[72px] px-4 flex-shrink-0 flex flex-col items-center justify-center gap-0.5 transition-all active:scale-[0.98]"
                style={{
                  borderRadius: 12,
                  background: 'var(--bg)',
                  color: canSaveTake ? 'var(--accent)' : 'var(--mut)',
                  border: `1.5px solid ${canSaveTake ? 'var(--accent)' : 'var(--line)'}`,
                }}>
                <span className="flex items-center gap-1.5 text-sm font-bold uppercase leading-none">
                  {addTakeLoading ? <span className="w-4 h-4 border-2 border-current/30 border-t-current rounded-full animate-spin" /> : <Clock size={16} />}
                  Pobranie
                </span>
                <span className="hmi-v10-mono text-[13px] font-bold leading-none">
                  {canSaveTake ? `${fmtKg(taken, 1)} kg` : '—'}
                </span>
                <span className="text-[9px] font-bold uppercase leading-none" style={{ color: 'var(--mut)' }}>mięso później</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex-1 flex flex-col gap-3 min-h-0" style={{ paddingLeft: 16 }}>
          {scale.available && (
            <div className="flex-shrink-0 p-3.5" style={{ borderRadius: 12, background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <div className="flex items-center gap-2">
                <span className="w-[7px] h-[7px] rounded-full flex-shrink-0"
                  style={{ background: scale.connected ? 'var(--success)' : 'var(--red)',
                    boxShadow: scale.connected ? '0 0 0 3px rgba(22,163,74,.18)' : '0 0 0 3px rgba(220,38,38,.15)' }} />
                <span className="text-[10px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.1em' }}>Waga najazdowa</span>
                <button type="button" onClick={() => { scale.tare(); showToast('Wysłano tarę do wagi') }}
                  disabled={!scale.connected}
                  className="ml-auto h-8 px-5 text-[12px] font-bold uppercase active:scale-95 transition-transform"
                  style={{ borderRadius: 8, letterSpacing: '.06em',
                    background: scale.connected ? 'var(--accent)' : 'var(--panel)',
                    color: scale.connected ? '#fff' : 'var(--mut)',
                    border: `1px solid ${scale.connected ? 'var(--accent)' : 'var(--line)'}` }}>
                  Tara
                </button>
                <span className="hmi-v10-mono text-[11px] font-bold" style={{ color: 'var(--mut)' }}>
                  {scale.connected ? 'RS232' : 'BRAK'}
                </span>
              </div>
              <div className="flex items-baseline gap-2 mt-1.5">
                <span className="hmi-v10-mono font-bold leading-none" style={{ fontSize: 'clamp(44px, 3.6vw, 64px)' }}>
                  {fmtKg(scale.gross, 1)}
                </span>
                <span className="text-lg font-bold" style={{ color: 'var(--mut)' }}>kg</span>
                <span className="ml-auto flex items-center gap-2 px-3 h-8 text-[13px] font-bold self-center"
                  style={scale.connected && scale.error
                    ? { borderRadius: 8, background: 'var(--redSoft)', border: '1px solid var(--redLine)', color: 'var(--red)' }
                    : scale.connected && scale.gross > 0
                    ? scale.stable
                      ? { borderRadius: 8, background: '#F0FDF4', border: '1px solid #BBF0D3', color: 'var(--success)' }
                      : { borderRadius: 8, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)' }
                    : { borderRadius: 8, border: '1px solid var(--line)', color: 'var(--mut)' }}>
                  {scale.connected && scale.error ? 'POZA ZAKRESEM (maks 1 t)' : scale.connected && scale.gross > 0 ? (scale.stable ? 'STABILNA' : 'WAŻENIE…') : 'PUSTA'}
                </span>
              </div>
              <div className="mt-2 pt-2 flex flex-col gap-1" style={{ borderTop: '1px solid var(--lineSoft)' }}>
                <div className="flex justify-between text-[13px] font-semibold" style={{ color: 'var(--mut)' }}>
                  <span>− tara {(() => {
                    const parts = Object.entries(cartCounts).map(([w, c]) => c > 1 ? `${c}×${fmtKg(Number(w), 1)}` : fmtKg(Number(w), 1))
                    return parts.length > 1 || Object.values(cartCounts).some(c => c > 1)
                      ? `wózków (${parts.join(' + ')})` : 'wózka'
                  })()}</span>
                  <span className="hmi-v10-mono" style={{ color: 'var(--ink)' }}>{cartTareTotal != null ? `−${fmtKg(cartTareTotal, 1)} kg` : '—'}</span>
                </div>
                <div className="flex justify-between text-[13px] font-semibold" style={{ color: 'var(--mut)' }}>
                  <span>− pojemniki E2 ({e2Count} × {fmtKg(E2_TARE_KG, 1)})</span>
                  <span className="hmi-v10-mono" style={{ color: 'var(--ink)' }}>{e2Count > 0 ? `−${fmtKg(weighing.tareE2Kg, 1)} kg` : '—'}</span>
                </div>
                <div className="flex items-baseline justify-between px-3 py-2 mt-1" style={{ borderRadius: 8, background: 'var(--accentSoft)' }}>
                  <span className="text-[11px] font-bold uppercase" style={{ color: 'var(--accent)', letterSpacing: '.08em' }}>Netto {tileSt ? (weighKind ? tileLabel.toLowerCase() : 'na wadze') : 'mięso'}</span>
                  <span className="hmi-v10-mono font-bold text-2xl" style={{ color: 'var(--accent)' }}>
                    {weighing.netKg > 0 ? `${fmtKg(weighing.netKg, 1)} kg` : '—'}
                  </span>
                </div>
                {!tileSt && (<>
                {/* Procent rozbioru TEJ ćwiartki (mięso z pobranej ćwiartki), nie dnia. */}
                <div className="flex items-baseline justify-between px-3 py-2" style={{ borderRadius: 8, border: '1px solid var(--line)' }}>
                  <span className="text-[11px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.08em' }}>Procent rozbioru</span>
                  <span className="hmi-v10-mono font-extrabold text-3xl leading-none" style={{ color: yieldInk(yieldPct) }}>
                    {yieldPct > 0 ? fmtPct(yieldPct, 1) : '—'}
                  </span>
                </div>
                {weighing.netKg > 0 && (
                  <div className="px-3 py-1.5 text-[12px] font-bold" style={weighing.plausible
                    ? { borderRadius: 8, background: '#F0FDF4', border: '1px solid #BBF0D3', color: 'var(--success)' }
                    : { borderRadius: 8, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)' }}>
                    {weighing.plausible
                      ? `✓ ${fmtKg(weighing.kgPerContainer, 1)} kg / pojemnik — w normie (${KG_PER_E2_MIN}–${KG_PER_E2_MAX} kg)`
                      : `⚠ ${fmtKg(weighing.kgPerContainer, 1)} kg / pojemnik — poza normą ${KG_PER_E2_MIN}–${KG_PER_E2_MAX} kg. Sprawdź liczbę E2 i wózek!`}
                  </div>
                )}

                </>)}
              </div>
            </div>
          )}

          {tileSt ? (
            <SettlementSummaryCard s={tileSt} liveKg={fix ? 0 : tileNet} fixing={fix?.kind ?? null}
              onFix={weighKind ? startFix : undefined} />
          ) : (<>
          {!scale.available && (
          <div className="flex-shrink-0 p-3.5" style={{ borderRadius: 12, background: 'var(--panel)', border: '1px solid var(--line)' }}>
            <div className="text-[10px] font-bold uppercase mb-2.5" style={{ color: 'var(--mut)', letterSpacing: '.1em' }}>Wydajność i tempo</div>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-3">
                <CircleGauge value={shift.yieldPct} min={0} max={100} color="var(--accent)" />
                <div>
                  <div className="hmi-v10-mono font-extrabold text-2xl leading-none">{shift.totMeat > 0 ? fmtPct(shift.yieldPct, 1) : '—'}</div>
                  <div className="text-[10px] font-bold mt-0.5" style={{ color: 'var(--mut)' }}>Wydajność</div>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <CircleGauge value={shift.tempo} min={0} max={TEMPO_TARGET * 1.25} color="var(--success)" />
                <div>
                  <div className="hmi-v10-mono font-extrabold text-2xl leading-none">{fmtKg(shift.tempo, 0)}</div>
                  <div className="text-[10px] font-bold mt-0.5" style={{ color: 'var(--mut)' }}>kg/h</div>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 mt-3">
              <div className="px-3 py-2 flex items-baseline justify-between" style={{ borderRadius: 8, background: 'var(--bg)' }}>
                <span className="text-[10px] font-bold uppercase" style={{ color: 'var(--mut)' }}>Prognoza dnia</span>
                <span className="hmi-v10-mono text-sm font-bold">{shift.prognoza != null ? `${fmtKg(shift.prognoza, 0)} kg` : '—'}</span>
              </div>
              <div className="px-3 py-2 flex items-baseline justify-between" style={{ borderRadius: 8, background: 'var(--bg)' }}>
                <span className="text-[10px] font-bold uppercase" style={{ color: 'var(--mut)' }}>Aktywni (60 min)</span>
                <span className="hmi-v10-mono text-sm font-bold">{shift.activeWorkers}<span style={{ color: 'var(--mut)' }}> / {perWorker.size}</span></span>
              </div>
            </div>
          </div>
          )}

          <div className="flex-shrink-0 p-3.5" style={{ borderRadius: 12, background: 'var(--panel)', border: '1px solid var(--line)' }}>
            <div className="text-[10px] font-bold uppercase mb-2" style={{ color: 'var(--mut)', letterSpacing: '.1em' }}>Alarmy</div>
            {alarms.length === 0 ? (
              <div className="px-3 py-2 text-sm font-semibold" style={{ borderRadius: 8, background: 'var(--bg)', color: 'var(--mut)' }}>
                Brak aktywnych alarmów — stan normalny
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 max-h-[100px] overflow-y-auto">
                {alarms.map(a => (
                  <div key={a.id} className="px-3 py-2 text-[13px] font-semibold" style={{
                    borderRadius: 8,
                    background: a.level === 'red' ? 'var(--redSoft)' : 'var(--ambSoft)',
                    border: `1px solid ${a.level === 'red' ? 'var(--redLine)' : 'var(--ambLine)'}`,
                    color: a.level === 'red' ? 'var(--red)' : 'var(--amb)',
                  }}>
                    {a.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Otwarte pobrania pokazują się na kafelkach pracowników
              („⏳ czeka X kg") — klik w kafelek wraca do domknięcia mięsem. */}

          <div className="flex-1 min-h-0 p-3.5 flex flex-col" style={{ borderRadius: 12, background: 'var(--panel)', border: '1px solid var(--line)' }}>
            <div className="flex items-center gap-2 mb-2.5 flex-shrink-0">
              <span className="w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ background: 'var(--success)', boxShadow: '0 0 0 3px rgba(22,163,74,.18)' }} />
              <span className="text-[10px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.1em' }}>Ostatnie wpisy</span>
              {canUndo && (
                <button type="button" onClick={handleUndo} disabled={removeLoading}
                  className="flex items-center gap-1.5 px-3 h-8 text-[12px] font-bold uppercase active:scale-[0.97]"
                  style={{ borderRadius: 8, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)', marginLeft: 8 }}>
                  {removeLoading
                    ? <span className="w-3.5 h-3.5 border-2 border-current/30 border-t-current rounded-full animate-spin" />
                    : <Undo2 size={14} />}
                  Cofnij ({undoSecondsLeft}s)
                </button>
              )}
              <ListOrdered size={13} style={{ color: 'var(--mut)', marginLeft: 'auto' }} />
              <span className="hmi-v10-mono text-xs font-bold" style={{ color: 'var(--mut)' }}>{completeEntries.length} dziś</span>
            </div>
            {/* Nagłówek kolumn — wszystko w jednej linii, osobne kolumny liczb. */}
            <div className="grid grid-cols-[44px_1fr_46px_78px_78px_48px] items-center gap-2 px-2 pb-1.5 flex-shrink-0"
              style={{ borderBottom: '1px solid var(--line)' }}>
              <span className="text-[9px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>Godz.</span>
              <span className="text-[9px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>Pracownik</span>
              <span className="text-[9px] font-bold uppercase" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>Part.</span>
              <span className="text-[9px] font-bold uppercase text-right" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>Ćwiartka</span>
              <span className="text-[9px] font-bold uppercase text-right" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>Mięso Z/S</span>
              <span className="text-[9px] font-bold uppercase text-right" style={{ color: 'var(--mut)', letterSpacing: '.06em' }}>%</span>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto">
              {recent.length === 0 ? (
                <div className="px-2 py-8 text-center text-sm font-semibold" style={{ color: 'var(--mut)' }}>Brak wpisów z dziś</div>
              ) : recent.map((e: DeboningEntry, i) => (
                <div key={e.id} className={cn('grid grid-cols-[44px_1fr_46px_78px_78px_48px] items-center gap-2 px-2 py-2', i > 0 && 'border-t')}
                  style={{ borderColor: 'var(--lineSoft)' }}>
                  <span className="hmi-v10-mono text-xs" style={{ color: 'var(--mut)' }}>
                    {new Date(entryTime(e)).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  <span className="text-[13px] font-semibold truncate">{e.workerName}</span>
                  <span className="hmi-v10-mono text-xs font-bold" style={{ color: 'var(--accent)' }}>{e.rawBatchNo}</span>
                  <span className="hmi-v10-mono text-[13px] text-right">{fmtKg(e.kgTaken, 1)}</span>
                  <span className="hmi-v10-mono text-[13px] text-right">{fmtKg(e.kgMeat, 1)}</span>
                  <span className="hmi-v10-mono text-[13px] font-bold text-right" style={{ color: yieldInk(e.yieldPct) }}>{fmtPct(e.yieldPct, 1)}</span>
                </div>
              ))}
            </div>
          </div>
          </>)}
        </div>
      </div>

      <div className="flex-shrink-0 h-[76px] grid grid-cols-7" style={{ background: 'var(--barBg)', borderTop: '1px solid var(--line)' }}>
        {/* Grzbiety/Kości: JEDNO źródło = batch_byproducts (byprodToday) — ręczne
            zakończenie partii zapisuje te same kg jako paletę „ręcznie", więc
            dodawanie shift.totBacks/totBones liczyłoby je podwójnie. Klik = modal
            z listą dzisiejszych ważeń. */}
        {([
          { label: 'Ćwiartka pobrana dzisiaj', val: `${fmtKg(shift.totTaken, 0)} kg` },
          { label: 'Mięso',         val: `${fmtKg(shift.totMeat, 0)} kg` },
          { label: 'Wydajność dnia', val: shift.totMeat > 0 ? fmtPct(shift.yieldPct, 1) : '—', color: yieldInk(shift.yieldPct) },
          { label: 'Grzbiety',      val: `${fmtKg(byprodToday.data?.backsKg ?? 0, 0)} kg`, onTap: () => setByprodModal('backs') },
          { label: 'Kości',         val: `${fmtKg(byprodToday.data?.bonesKg ?? 0, 0)} kg`, onTap: () => setByprodModal('bones') },
          { label: 'Wpisy',         val: String(completeEntries.length) },
        ] as { label: string; val: string; color?: string; onTap?: () => void }[]).map(c => c.onTap ? (
          <button key={c.label} type="button" onClick={c.onTap}
            className="flex flex-col items-center justify-center px-1 text-center active:scale-95 transition-transform"
            style={{ borderRight: '1px solid var(--lineSoft)' }}>
            <span className="hmi-v10-mono text-xl font-bold leading-none" style={{ color: c.color ?? 'var(--ink)' }}>{c.val}</span>
            <span className="text-[10px] font-bold uppercase mt-1.5 leading-tight" style={{ color: 'var(--accent)' }}>{c.label} ▸</span>
          </button>
        ) : (
          <div key={c.label} className="flex flex-col items-center justify-center px-1 text-center" style={{ borderRight: '1px solid var(--lineSoft)' }}>
            <span className="hmi-v10-mono text-xl font-bold leading-none" style={{ color: c.color ?? 'var(--ink)' }}>{c.val}</span>
            <span className="text-[10px] font-bold uppercase mt-1.5 leading-tight" style={{ color: 'var(--mut)' }}>{c.label}</span>
          </div>
        ))}
        <button type="button" onClick={() => setStatsModal(true)}
          className="flex flex-col items-center justify-center gap-1.5 active:scale-95 transition-transform" style={{ color: 'var(--accent)' }}>
          <BarChart3 size={20} />
          <span className="text-[10px] font-bold uppercase">Statystyki</span>
        </button>
      </div>

      {/* Lista dzisiejszych ważeń frakcji — wiersz = paleta z kreatora,
          suma stopki = liczba na kafelku paska (to samo źródło). */}
      {byprodModal && (() => {
        const rows = (byprodToday.data?.weighings ?? []).filter(w => w.kind === byprodModal)
        const sumKg = rows.reduce((s, w) => s + w.netKg, 0)
        const sumCont = rows.reduce((s, w) => s + (w.containers || 0), 0)
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" style={VARS}>
            <div className="w-[720px] max-h-[80vh] flex flex-col" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
              <div className="flex items-center gap-4 px-6 py-4 flex-shrink-0" style={{ borderBottom: '1px solid var(--lineSoft)' }}>
                <Scale size={22} style={{ color: 'var(--accent)' }} />
                <h3 className="font-extrabold text-xl flex-1">{byprodModal === 'backs' ? 'Grzbiety' : 'Kości'} — ważenia dzisiaj</h3>
                <button type="button" onClick={() => setByprodModal(null)} className="w-9 h-9 flex items-center justify-center" style={{ borderRadius: 8, border: '1px solid var(--line)', color: 'var(--mut)' }}><X size={18} /></button>
              </div>
              <div className="overflow-y-auto flex-1">
                {rows.length === 0 ? (
                  <div className="px-6 py-10 text-center text-sm" style={{ color: 'var(--mut)' }}>Brak ważeń dzisiaj</div>
                ) : rows.map((w, i) => (
                  <div key={`${w.weighedAt}-${i}`} className="grid grid-cols-[100px_64px_1fr_110px_90px_110px] items-center px-6 py-3.5" style={{ borderTop: i > 0 ? '1px solid var(--lineSoft)' : undefined }}>
                    <span className="text-sm font-bold" style={{ color: 'var(--mut)' }}>Ważenie {i + 1}</span>
                    <span className="hmi-v10-mono text-sm">{new Date(w.weighedAt).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</span>
                    <span className="hmi-v10-mono text-sm font-bold" style={{ color: 'var(--accent)' }}>{w.rawBatchNo}</span>
                    <span className="text-sm font-semibold truncate">{w.tareLabel || '—'}</span>
                    <span className="hmi-v10-mono text-sm text-right">{w.containers > 0 ? `${w.containers} poj.` : '—'}</span>
                    <span className="hmi-v10-mono text-base font-bold text-right">{fmtKg(w.netKg, 1)} kg</span>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between px-6 py-4 flex-shrink-0" style={{ borderTop: '1px solid var(--line)', background: 'var(--bg)' }}>
                <span className="text-sm font-bold uppercase" style={{ color: 'var(--mut)' }}>
                  Suma dnia · {rows.length} ważeń{sumCont > 0 ? ` · ${sumCont} poj.` : ''}
                </span>
                <span className="hmi-v10-mono text-2xl font-extrabold">{fmtKg(sumKg, 1)} kg</span>
              </div>
            </div>
          </div>
        )
      })()}

      {statsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" style={VARS}>
          <div className="w-[720px] max-h-[80vh] flex flex-col" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
            <div className="flex items-center gap-4 px-6 py-4 flex-shrink-0" style={{ borderBottom: '1px solid var(--lineSoft)' }}>
              <BarChart3 size={22} style={{ color: 'var(--accent)' }} />
              <h3 className="font-extrabold text-xl flex-1">Statystyki zmiany</h3>
              <button type="button" onClick={() => setStatsModal(false)} className="w-9 h-9 flex items-center justify-center" style={{ borderRadius: 8, border: '1px solid var(--line)', color: 'var(--mut)' }}><X size={18} /></button>
            </div>
            <div className="overflow-y-auto flex-1">
              <div className="grid grid-cols-4 sticky top-0" style={{ background: 'var(--bg)' }}>
                <div className="px-4 py-3 text-[11px] font-bold uppercase" style={{ color: 'var(--mut)' }}>Pracownik</div>
                {([['taken', 'Ćwiartka'], ['meat', 'Mięso'], ['yield', 'Procent'], ['count', 'Wpisy']] as const).map(([key, label]) => (
                  <button key={key} type="button" onClick={() => toggleStatsSort(key)}
                    className="px-4 py-3 text-right text-[11px] font-bold uppercase flex items-center justify-end gap-1"
                    style={{ color: statsSort === key ? 'var(--accent)' : 'var(--mut)' }}>
                    {label}<span className="text-[10px]">{statsSort === key ? (statsDir === 'asc' ? '▲' : '▼') : ''}</span>
                  </button>
                ))}
              </div>
              {workerStats.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm" style={{ color: 'var(--mut)' }}>Brak wpisów z dziś</div>
              ) : workerStats.map(s => (
                <div key={s.name} className="grid grid-cols-4 px-4 py-4 items-center" style={{ borderTop: '1px solid var(--lineSoft)' }}>
                  <span className="font-semibold text-base">{s.name}</span>
                  <span className="hmi-v10-mono text-right font-bold text-base">{fmtKg(s.taken, 1)} kg</span>
                  <span className="hmi-v10-mono text-right font-bold text-base">{fmtKg(s.meat, 1)} kg</span>
                  <span className="hmi-v10-mono text-right font-bold text-xl" style={{ color: yieldInk(s.yieldPct) }}>{fmtPct(s.yieldPct, 1)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {finishModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" style={VARS}>
          <div className="w-[480px] p-8 flex flex-col gap-6" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 flex items-center justify-center" style={{ borderRadius: 12, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)' }}><Flag size={26} /></div>
              <div>
                <h3 className="font-extrabold text-xl">Zakończenie partii</h3>
                <p className="text-sm" style={{ color: 'var(--mut)' }}>{pendingFinalize.length} wpisów · {fmtKg(finalizeTotalTaken, 1)} kg ćwiartki</p>
              </div>
            </div>
            <div className="flex flex-col gap-3">
              {([['Grzbiety (kg)', inputBacks, setInputBacks], ['Kości (kg)', inputBones, setInputBones]] as const).map(([label, val, set]) => (
                <label key={label} className="flex flex-col gap-1">
                  <span className="text-xs font-bold uppercase" style={{ color: 'var(--mut)' }}>{label}</span>
                  <input type="number" min="0" step="0.01" value={val} onChange={e => set(e.target.value)}
                    className="hmi-v10-mono h-13 px-4 text-xl font-bold bg-transparent outline-none"
                    style={{ height: 52, borderRadius: 8, border: '1px solid var(--line)', color: 'var(--ink)', background: 'var(--bg)' }} />
                </label>
              ))}
            </div>
            <div className="flex gap-3">
              <button type="button" onClick={() => setFinishModal(false)} className="flex-1 h-12 text-base font-bold" style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>Anuluj</button>
              <button type="button" onClick={handleFinishBatchConfirm} className="flex-[2] h-12 text-base font-bold" style={{ borderRadius: 10, background: 'var(--amb)', color: '#fff' }}>Zatwierdź zakończenie</button>
            </div>
          </div>
        </div>
      )}

      {shiftModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" style={VARS}>
          <div className="w-[400px] p-8 flex flex-col gap-6" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 flex items-center justify-center" style={{ borderRadius: 12, background: 'var(--redSoft)', border: '1px solid var(--redLine)', color: 'var(--red)' }}><LogOut size={26} /></div>
              <div>
                <h3 className="font-extrabold text-xl">Zakończyć zmianę?</h3>
                <p className="text-sm" style={{ color: 'var(--mut)' }}>Sesja zostanie zamknięta.</p>
              </div>
            </div>
            {bezEtykietyLoty.length > 0 && (
              <div role="alert" className="flex flex-col gap-3 px-4 py-4" style={{ borderRadius: 10, border: '1.5px solid var(--red)' }}>
                <p className="text-base font-bold" style={{ color: 'var(--red)' }}>To mięso nie ma etykiety. Zważ je i wydrukuj etykietę przed końcem zmiany.</p>
                <BezEtykiety wolne={bezEtykietyLoty} />
                <button type="button" onClick={() => { setKoniecZmiany(true); setShiftModal(false); setSlupekOpen(true) }}
                  className="h-14 text-base font-bold" style={{ borderRadius: 10, background: 'var(--accent)', color: '#fff' }}>Zważ i wydrukuj etykietę</button>
              </div>
            )}
            <div className="flex gap-3">
              <button type="button" onClick={() => setShiftModal(false)} className="flex-1 h-12 text-base font-bold" style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>Anuluj</button>
              <button type="button" onClick={handleCloseShift} disabled={closeLoading}
                className="flex-[2] h-12 text-base font-bold flex items-center justify-center gap-3" style={{ borderRadius: 10, background: 'var(--red)', color: '#fff' }}>
                {closeLoading ? <span className="w-5 h-5 border-4 border-white/30 border-t-white rounded-full animate-spin" /> : <LogOut size={18} />}
                {bezEtykietyLoty.length > 0 ? 'Zakończ mimo to' : 'Zakończ zmianę'}
              </button>
            </div>
          </div>
        </div>
      )}

      {operatorModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" style={VARS}>
          <div className="w-[400px] p-8 flex flex-col gap-6" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)' }}>
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 flex items-center justify-center" style={{ borderRadius: 12, background: 'var(--accentSoft)', border: '1px solid var(--line)', color: 'var(--accent)' }}><LogOut size={26} /></div>
              <div>
                <h3 className="font-extrabold text-xl">Zmienić operatora?</h3>
                <p className="text-sm" style={{ color: 'var(--mut)' }}>Wrócisz do ekranu logowania PIN. Sesja i wpisy zostają — zmiana nie jest kończona.</p>
              </div>
            </div>
            <div className="flex gap-3">
              <button type="button" onClick={() => setOperatorModal(false)} className="flex-1 h-12 text-base font-bold" style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>Anuluj</button>
              <button type="button" onClick={() => { setOperatorModal(false); void auth?.logout() }}
                className="flex-[2] h-12 text-base font-bold flex items-center justify-center gap-3" style={{ borderRadius: 10, background: 'var(--accent)', color: '#fff' }}>
                <LogOut size={18} /> Zmień operatora
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
