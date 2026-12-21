/**
 * Plan dnia — stała lista po lewej stronie ekranu produkcji.
 *
 * Od 01.10.2026 lista NIE znika po wybraniu pozycji: stoi cały czas, a liczenie
 * sztuk dzieje się w panelu obok. Wiersz niesie tylko to, czego operator
 * potrzebuje z dwóch metrów: numer, „15 × 50 kg", rodzaj, klient/tuleja (jeśli
 * się zmieszczą), zrobione/plan i — osobno — skan. Partie, alokacje i sumy
 * kilogramów są w szczegółach pozycji (przytrzymanie wiersza albo przycisk
 * „Szczegóły" w panelu), bo na liście zabierały miejsce 30 pozycjom.
 *
 * Kolejność jest kolejnością planu i nie zmienia się po zapisie — zaznaczenie
 * nie przeskakuje samo na następną pozycję.
 *
 * Stan POTWIERDZONE (27.08.2026): policzona pozycja to jeszcze deklaracja
 * operatora, dopiero zeskanowana sztuka leży na magazynie wyrobu gotowego.
 */
import { useEffect, useState } from 'react'
import type { WorkerEntry } from '../planProgress'
import { lineScanState, scanOf, type LineScanState, type ScanMap } from '../scanProgress'
import { planLayout, ROW_GAP, type Density } from '../planLayout'
import { kgPl, recepturyDnia } from '../tulejeDnia'
import { useLongPress } from '../useLongPress'
import { batchParts } from '../batchLabel'

export interface PlanLineView {
  id: string
  qty: number
  kgPerUnit: number
  totalKg: number
  recipeName: string
  /** Rodzaj wyrobu, np. „KEBAB UDO 100%”. */
  productTypeName?: string
  packagingName: string
  clientName: string
  qtyDone: number
  workerEntries?: WorkerEntry[]
  /** Wsad, z którego robi się pozycję — w szczegółach pozycji. */
  seasonedBatchNos?: string[]
  batchAllocation?: Record<string, any>
  /** Kartoteka tulei pozycji — potrzebna przy zmianie rodzaju z hali. */
  packagingId?: string
  /** Ile tulei zeszło już ze stanu na tej pozycji. */
  packagingUsed?: number
  /** PILNE — wyjazd dzień po produkcji; serwer stawia takie pozycje na górze. */
  priorytet?: boolean
  /** Dzień, z którego pozycja przeszła jako niezrobiona reszta (ISO). */
  przeniesionoZ?: string | null
}

const zDnia = (iso?: string | null) => (iso ? `z ${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '')

export const ETYKIETA_STANU: Record<LineScanState, { text: string; stripe: string; bg: string; fg: string }> = {
  PLANNED:     { text: 'Zaplanowane', stripe: 'var(--line)',    bg: 'var(--panel)',       fg: 'var(--mut)' },
  IN_PROGRESS: { text: 'W trakcie',   stripe: 'var(--accent)',  bg: 'var(--panel)',       fg: 'var(--accent)' },
  DONE:        { text: 'Gotowe',      stripe: 'var(--amb)',     bg: 'var(--ambSoft)',     fg: 'var(--amb)' },
  CONFIRMED:   { text: 'Potwierdzone', stripe: 'var(--success)', bg: 'var(--successSoft)', fg: 'var(--success)' },
}

/** Od tylu pozycji nad listą stoi pasek zawężania (przyprawa, ukryj zrobione). */
export const FILTR_OD = 8

/** „KARTON 60CM” → „Karton 60 cm”. */
export const tulejaTxt = (n?: string) => {
  const t = (n ?? '').trim().replace(/(\d)\s*cm$/i, '$1 cm')
  return t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : ''
}
export const kgTxt = (n: number) => `${Math.round(n * 100) / 100} kg`
/** „15 × 50 kg" — tak hala mówi o pozycji. */
export const sztukiRazyWaga = (l: { qty: number; kgPerUnit: number }) => `${l.qty} × ${kgTxt(l.kgPerUnit)}`

/** Wysokość listy mierzona na żywo — od niej zależy gęstość wierszy.
 *  Ref zwrotny, bo element pojawia się dopiero, gdy plan ma pozycje. */
function useWysokosc<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null)
  const [h, setH] = useState<number | null>(null)
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return
    const zmierz = () => setH(el.clientHeight || null)
    zmierz()
    const ro = new ResizeObserver(zmierz)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, h] as const
}

export function PlanList({ lines, selectedId, onPick, onDetails, scans, lastScannedId }: {
  lines: PlanLineView[]
  selectedId?: string | null
  onPick: (lineId: string) => void
  /** Przytrzymanie wiersza — szczegóły pozycji (partie, tuleja, rozliczenie). */
  onDetails?: (lineId: string) => void
  /** Postęp skanowania per pozycja — źródło stanu POTWIERDZONE. */
  scans?: ScanMap
  /** Pozycja ostatnio zeskanowanej sztuki (z odpowiedzi serwera) — osobny
   *  znacznik na liczniku skanu. NIE rusza zaznaczenia (`selectedId`). */
  lastScannedId?: string | null
}) {
  const [ref, wysokosc] = useWysokosc<HTMLDivElement>()
  // Zawężanie dużego planu (19.12.2026): przyprawa i „ukryj zrobione”.
  // Numer pozycji zostaje numerem z planu; wybrana pozycja zawsze widoczna.
  const [przyprawa, setPrzyprawa] = useState<string | null>(null)
  const [ukryjZrobione, setUkryjZrobione] = useState(false)

  if (!lines.length) {
    return (
      <div className="flex-1 min-w-0 flex items-center justify-center"
        style={{ background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 12 }}>
        <div className="text-center px-6">
          <div className="text-xl font-extrabold">Biuro nie zaplanowało dziś produkcji</div>
          <div className="text-base mt-2" style={{ color: 'var(--mut)' }}>
            Plan pojawi się tu sam, gdy tylko biuro go zapisze.
          </div>
        </div>
      </div>
    )
  }

  const ponumerowane = lines.map((l, i) => ({ l, lp: i + 1 }))
  const receptury = recepturyDnia(lines, scans)
  const wybrana = receptury.find(r => r.nazwa === przyprawa) ?? null
  const pokazPasek = lines.length >= FILTR_OD
  const zrobionaLinia = (l: PlanLineView) => l.qty > 0 && l.qtyDone >= l.qty
  const widoczne = pokazPasek ? ponumerowane.filter(({ l }) =>
    l.id === selectedId || ((!przyprawa || (l.recipeName || '—') === przyprawa) && !(ukryjZrobione && zrobionaLinia(l))),
  ) : ponumerowane
  const ileZrobionych = lines.filter(zrobionaLinia).length
  const uklad = planLayout(Math.max(1, widoczne.length), wysokosc)
  const chip = (aktywny: boolean) => ({
    height: 44, padding: '0 14px', borderRadius: 10, whiteSpace: 'nowrap' as const,
    border: `1.5px solid ${aktywny ? 'var(--accent)' : 'var(--line)'}`,
    background: aktywny ? 'var(--accent)' : 'var(--panel)', color: aktywny ? '#fff' : 'var(--ink)',
  })

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col" data-testid="plan-lista"
      data-cols={uklad.cols} data-density={uklad.density} data-scroll={uklad.scroll ? '1' : '0'}>
      {pokazPasek && (
        <div data-testid="plan-filtr" role="group" aria-label="Zawęź plan"
          className="flex-shrink-0 flex items-center gap-1.5 mb-1.5 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
          <button type="button" data-testid="filtr-wszystkie" aria-pressed={!przyprawa}
            onClick={() => setPrzyprawa(null)} className="phmi-touch text-[15px] font-bold" style={chip(!przyprawa)}>
            Wszystkie <span className="hmi-v10-mono text-[12px]" style={{ opacity: .8 }}>
              {kgPl(receptury.reduce((a, x) => a + x.zostaloKg, 0))}
            </span>
          </button>
          {receptury.map(r => (
            <button key={r.nazwa} type="button" data-testid={`filtr-${r.nazwa}`} aria-pressed={przyprawa === r.nazwa}
              aria-label={`${r.nazwa}: ${r.pozycji} pozycji, zostało ${kgPl(r.zostaloKg)}`}
              onClick={() => setPrzyprawa(p => (p === r.nazwa ? null : r.nazwa))}
              className="phmi-touch flex items-baseline gap-2" style={{ ...chip(przyprawa === r.nazwa), alignItems: 'center' }}>
              <span className="text-[15px] font-bold">{r.nazwa}</span>
              <span className="hmi-v10-mono text-[12px] font-bold" style={{ opacity: .8 }}>
                {r.zostaloKg > 0 ? kgPl(r.zostaloKg) : '✓'}
              </span>
            </button>
          ))}
          <span className="flex-1" />
          <button type="button" data-testid="filtr-ukryj-zrobione" aria-pressed={ukryjZrobione}
            onClick={() => setUkryjZrobione(u => !u)} className="phmi-touch text-[15px] font-bold flex-shrink-0"
            style={{ ...chip(ukryjZrobione), ...(ukryjZrobione ? { background: 'var(--success)', borderColor: 'var(--success)' } : {}) }}>
            {ukryjZrobione ? `Pokaż zrobione (${ileZrobionych})` : `Ukryj zrobione ✓ ${ileZrobionych}`}
          </button>
        </div>
      )}
      {wybrana && (
        <div data-testid="receptura-kg" className="flex-shrink-0 flex items-baseline gap-6 mb-1.5 px-4 py-2.5 hmi-v10-mono whitespace-nowrap"
          style={{ borderRadius: 10, background: 'var(--accentSoft)', border: '1px solid var(--accentLine)' }}>
          <b className="text-[18px] font-extrabold" style={{ fontFamily: 'inherit' }}>{wybrana.nazwa}</b>
          <span className="text-[15px] font-bold">plan <b className="text-[20px]">{kgPl(wybrana.planKg)}</b></span>
          <span className="text-[15px] font-bold" style={{ color: 'var(--accent)' }}>zrobione <b className="text-[20px]">{kgPl(wybrana.zrobioneKg)}</b></span>
          <span className="text-[15px] font-bold" style={{ color: 'var(--success)' }}>zeskanowane <b className="text-[20px]">{kgPl(wybrana.zeskanowaneKg)}</b></span>
          <span className="ml-auto text-[15px] font-bold" style={{ color: wybrana.zostaloKg ? 'var(--amb)' : 'var(--success)' }}>
            zostało <b data-testid="receptura-zostalo" className="text-[22px]">{kgPl(wybrana.zostaloKg)}</b>
          </span>
        </div>
      )}
      <span id="plan-wskazowka" className="sr-only">
        Dotknij, aby wybrać pozycję. Przytrzymaj, aby zobaczyć szczegóły: partie, tuleję i rozliczenie.
      </span>
      {uklad.scroll && (
        <div role="status" className="flex-shrink-0 text-[13px] font-bold mb-1.5 px-3 py-1.5"
          style={{ background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)', borderRadius: 8 }}>
          Na liście {widoczne.length} pozycji — nie mieści się na tym ekranie, przewiń listę ↓
        </div>
      )}
      <div aria-hidden="true" className="flex-shrink-0 grid mb-1" style={{ gridTemplateColumns: `repeat(${uklad.cols}, minmax(0, 1fr))`, columnGap: 10 }}>
        {Array.from({ length: uklad.cols }, (_, i) => (
          <div key={i} className="phmi-cell min-w-0"><span className="phmi-w phmi-w--glowka"><i /><i>Sztuki × kg</i><i>Receptura<span>, rodzaj, tuleja</span></i><i>Partia</i><i>Zrobione</i></span></div>
        ))}
      </div>
      <div ref={ref} className="flex-1 min-h-0" data-testid="plan-przewijanie"
        style={{ overflowY: uklad.scroll ? 'auto' : 'hidden', overflowX: 'hidden' }}>
        <ol aria-label="Plan dnia" className="m-0 p-0 list-none grid" style={{
          gridTemplateColumns: `repeat(${uklad.cols}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${uklad.rows}, ${uklad.rowH}px)`,
          gridAutoFlow: 'column',
          rowGap: ROW_GAP, columnGap: 10, alignContent: 'start',
        }}>
          {widoczne.length === 0 && (
            <li data-testid="plan-pusty-filtr" className="text-[17px] font-bold px-2 py-6" style={{ color: 'var(--mut)' }}>
              Nic tu nie zostało do zrobienia — dotknij „Wszystkie” albo „Pokaż zrobione”.
            </li>
          )}
          {widoczne.map(({ l, lp }) => (
            <li key={l.id} className="phmi-cell min-w-0">
              <PlanRow line={l} lp={lp} density={uklad.density} selected={l.id === selectedId}
                scans={scans} onPick={onPick} onDetails={onDetails} lastScanned={l.id === lastScannedId} />
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}

/** Pasek postępu: zeskanowane (zielony) → zrobione (niebieski) → reszta planu (tło). */
function PasekPozycji({ plan, skan, zrobione }: { plan: number; skan: number; zrobione: number }) {
  const m = Math.max(plan, zrobione, 1)
  return (
    <span aria-hidden="true" className="absolute left-0 right-0 bottom-0 flex overflow-hidden" style={{ height: 5, background: 'var(--lineSoft)' }}>
      {skan > 0 && <span style={{ width: `${(Math.min(skan, m) / m) * 100}%`, background: 'var(--success)' }} />}
      {zrobione > skan && <span style={{ width: `${((zrobione - skan) / m) * 100}%`, background: 'var(--accent)' }} />}
    </span>
  )
}

function PlanRow({ line: l, lp, density, selected, scans, onPick, onDetails, lastScanned = false }: {
  line: PlanLineView; lp: number; density: Density; selected: boolean; scans?: ScanMap
  onPick: (id: string) => void; onDetails?: (id: string) => void; lastScanned?: boolean
}) {
  const { pressing, handlers } = useLongPress(() => onDetails?.(l.id), () => onPick(l.id))
  const stan = lineScanState(l, scans)
  const skan = scanOf(scans, l.id)
  const zostalo = Math.max(0, l.qty - l.qtyDone)
  const zrobiona = zostalo === 0 && l.qty > 0
  const partie = batchParts(l)
  const ilePartii = density === 'S' ? 1 : 2   // w niskim wierszu druga partia → „+1”
  return (
    <button type="button" data-testid={`pozycja-planu-${l.id}`} data-state={stan} data-gestosc={density}
      aria-pressed={selected} aria-describedby="plan-wskazowka"
      {...(onDetails ? handlers : { onClick: () => onPick(l.id) })}
      className={`phmi-w phmi-w--wiersz phmi-touch ${zrobiona ? 'phmi-w--zrobiona' : ''} ${selected ? 'phmi-w--wybrana' : ''} ${pressing ? 'phmi-row--pressing' : ''}`}>
      <span aria-hidden="true" className="phmi-row__hold" />
      <span className="phmi-w__lp">{lp}</span>
      <span className="phmi-w__pole">
        <b className="phmi-w__glowny">{l.qty} × {kgTxt(l.kgPerUnit)}</b>
        <span className="phmi-w__pod">
          {l.priorytet && <b data-testid={`pilne-${l.id}`} className="phmi-w__pilne">PILNE</b>}
          {l.przeniesionoZ && <b style={{ color: 'var(--amb)' }}>{zDnia(l.przeniesionoZ)} </b>}
          {l.clientName || 'na magazyn'}
        </span>
      </span>
      <span className="phmi-w__pole phmi-w__pole--rec">
        <b className="phmi-w__rec" title={l.recipeName}>{l.recipeName}</b>
        <span className="phmi-w__pod phmi-w__rodzaj" title={l.productTypeName}>{(l.productTypeName ?? '').replace(/^KEBAB\s+/i, '')}</span>
        {l.packagingName && <span className="phmi-w__pod phmi-w__tuleja" data-testid={`tuleja-${l.id}`}>{tulejaTxt(l.packagingName)}</span>}
      </span>
      <span className={`phmi-w__partia ${partie.length ? '' : 'phmi-w__partia--brak'}`} data-testid={`partia-${l.id}`}>
        {partie.length ? partie.slice(0, ilePartii).map(p => <b key={p.batchNo}>{p.batchNo}</b>) : <b>brak</b>}
        {partie.length > ilePartii && <i>+{partie.length - ilePartii}</i>}
      </span>
      <span className="phmi-w__stan" data-ostatni-skan={lastScanned ? 'true' : undefined}>
        <b className="phmi-w__glowny" data-testid={`postep-${l.id}`}>{l.qtyDone}<i>/{l.qty}</i></b>
        <span className="phmi-w__pod" data-testid={`stan-${l.id}`}>
          {!zrobiona ? <b style={{ color: 'var(--amb)' }}>zostało {zostalo}</b>
            : stan === 'CONFIRMED' ? <b style={{ color: 'var(--success)' }}>✓ gotowe</b>
            : skan.total ? <b style={{ color: 'var(--accent)' }}>skan {skan.scanned}</b> : 'bez etykiet'}
        </span>
        {/* Czytnik: skan osobno; „—”, gdy biuro nie wydrukowało etykiet. */}
        <span className="sr-only">zeskanowane <span data-testid={`skan-${l.id}`} data-ostatni-skan={lastScanned ? 'true' : undefined}>{skan.total === 0 ? '—' : `${skan.scanned}/${l.qty}`}</span>, {ETYKIETA_STANU[stan].text}</span>
      </span>
      <PasekPozycji plan={l.qty} skan={skan.scanned} zrobione={l.qtyDone} />
    </button>
  )
}
