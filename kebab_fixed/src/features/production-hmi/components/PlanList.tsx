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

export interface PlanLineView {
  id: string
  qty: number
  kgPerUnit: number
  totalKg: number
  recipeName: string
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

/** Od tylu pozycji nad listą stoi pasek zawężania (przyprawa, ukryj wydane). */
export const FILTR_OD = 8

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
  // Zawężanie dużego planu (19.12.2026): przyprawa i „ukryj wydane”.
  // Numer pozycji zostaje numerem z planu; wybrana pozycja zawsze widoczna.
  const [przyprawa, setPrzyprawa] = useState<string | null>(null)
  const [ukryjWydane, setUkryjWydane] = useState(false)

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
  const wydana = (l: PlanLineView) => l.qty > 0 && l.qtyDone >= l.qty
  const widoczne = pokazPasek ? ponumerowane.filter(({ l }) =>
    l.id === selectedId || ((!przyprawa || (l.recipeName || '—') === przyprawa) && !(ukryjWydane && wydana(l))),
  ) : ponumerowane
  const ileWydanych = lines.filter(wydana).length
  const uklad = planLayout(Math.max(1, widoczne.length), wysokosc)
  const chip = (aktywny: boolean) => ({
    height: 44, padding: '0 14px', borderRadius: 10, whiteSpace: 'nowrap' as const,
    border: `1.5px solid ${aktywny ? 'var(--accent)' : 'var(--line)'}`,
    background: aktywny ? 'var(--accent)' : 'var(--panel)', color: aktywny ? '#fff' : 'var(--ink)',
  })

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col" data-testid="plan-lista"
      data-cols={uklad.cols} data-density={uklad.density} data-scroll={uklad.scroll ? '1' : '0'}>
      {/* Widoczna CAŁY czas, także po zaznaczeniu pozycji — przytrzymanie nie
          jest gestem, który ktoś odgadnie sam. Czytnik dostaje pełne zdanie. */}
      <div data-testid="plan-wskazowka-widoczna" aria-hidden="true"
        className="phmi-plan-hint flex-shrink-0 px-1 font-semibold truncate" style={{ color: 'var(--mut)' }}>
        Dotknij — wybierz · <b style={{ color: 'var(--ink)' }}>Przytrzymaj → szczegóły</b> (partie, tuleja, klient)
      </div>
      {pokazPasek && (
        <div data-testid="plan-filtr" role="group" aria-label="Zawęź plan"
          className="flex-shrink-0 flex items-center gap-1.5 mb-1.5 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
          <button type="button" data-testid="filtr-wszystkie" aria-pressed={!przyprawa}
            onClick={() => setPrzyprawa(null)} className="phmi-touch text-[15px] font-bold" style={chip(!przyprawa)}>
            Wszystkie <span className="hmi-v10-mono text-[12px]" style={{ opacity: .8 }}>
              {kgPl(receptury.reduce((a, x) => a + x.doWyprodukowaniaKg, 0))}
            </span>
          </button>
          {receptury.map(r => (
            <button key={r.nazwa} type="button" data-testid={`filtr-${r.nazwa}`} aria-pressed={przyprawa === r.nazwa}
              aria-label={`${r.nazwa}: ${r.pozycji} pozycji, do wyprodukowania ${kgPl(r.doWyprodukowaniaKg)}`}
              onClick={() => setPrzyprawa(p => (p === r.nazwa ? null : r.nazwa))}
              className="phmi-touch flex items-baseline gap-2" style={{ ...chip(przyprawa === r.nazwa), alignItems: 'center' }}>
              <span className="text-[15px] font-bold">{r.nazwa}</span>
              <span className="hmi-v10-mono text-[12px] font-bold" style={{ opacity: .8 }}>
                {r.doWyprodukowaniaKg > 0 ? kgPl(r.doWyprodukowaniaKg) : '✓'}
              </span>
            </button>
          ))}
          <span className="flex-1" />
          <button type="button" data-testid="filtr-ukryj-wydane" aria-pressed={ukryjWydane}
            onClick={() => setUkryjWydane(u => !u)} className="phmi-touch text-[15px] font-bold flex-shrink-0"
            style={{ ...chip(ukryjWydane), ...(ukryjWydane ? { background: 'var(--success)', borderColor: 'var(--success)' } : {}) }}>
            {ukryjWydane ? `Pokaż wydane (${ileWydanych})` : `Ukryj wydane ✓ ${ileWydanych}`}
          </button>
        </div>
      )}
      {wybrana && (
        <div data-testid="receptura-kg" className="flex-shrink-0 flex items-baseline gap-6 mb-1.5 px-4 py-2.5 hmi-v10-mono whitespace-nowrap"
          style={{ borderRadius: 10, background: 'var(--accentSoft)', border: '1px solid var(--accentLine)' }}>
          <b className="text-[18px] font-extrabold" style={{ fontFamily: 'inherit' }}>{wybrana.nazwa}</b>
          <span className="text-[15px] font-bold">plan <b className="text-[20px]">{kgPl(wybrana.planKg)}</b></span>
          <span className="text-[15px] font-bold" style={{ color: 'var(--accent)' }}>wydane <b className="text-[20px]">{kgPl(wybrana.wydaneKg)}</b></span>
          <span className="text-[15px] font-bold" style={{ color: 'var(--success)' }}>wyprodukowane <b className="text-[20px]">{kgPl(wybrana.wyprodukowaneKg)}</b></span>
          <span className="ml-auto text-[15px] font-bold" style={{ color: wybrana.doWyprodukowaniaKg ? 'var(--amb)' : 'var(--success)' }}>
            do wyprodukowania <b data-testid="receptura-zostalo" className="text-[22px]">{kgPl(wybrana.doWyprodukowaniaKg)}</b>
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
              Nic tu nie zostało do wydania — dotknij „Wszystkie” albo „Pokaż wydane”.
            </li>
          )}
          {widoczne.map(({ l, lp }) => (
            <li key={l.id} className="phmi-cell min-w-0">
              <PlanRow line={l} lp={lp} density={uklad.density} szeroki={uklad.cols === 1} selected={l.id === selectedId}
                scans={scans} onPick={onPick} onDetails={onDetails} lastScanned={l.id === lastScannedId} />
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}

/** Pasek drogi kebaba: wyprodukowane (zielony, zeskanowane) → w toku (niebieski, wydane tuleje) → do wydania (tło). */
function PasekPozycji({ plan, skan, robota, h }: { plan: number; skan: number; robota: number; h: number }) {
  const m = Math.max(plan, skan + robota, 1)
  return (
    <span aria-hidden="true" className="flex w-full overflow-hidden" style={{ height: h, borderRadius: h / 2, background: 'var(--barBg)' }}>
      {skan > 0 && <span style={{ width: `${(skan / m) * 100}%`, background: 'var(--success)' }} />}
      {robota > 0 && <span style={{ width: `${(robota / m) * 100}%`, background: 'var(--accent)' }} />}
    </span>
  )
}

function PlanRow({ line: l, lp, density, szeroki = false, selected, scans, onPick, onDetails, lastScanned = false }: {
  line: PlanLineView; lp: number; density: Density; szeroki?: boolean; selected: boolean; scans?: ScanMap
  onPick: (id: string) => void; onDetails?: (id: string) => void; lastScanned?: boolean
}) {
  const { pressing, handlers } = useLongPress(
    () => onDetails?.(l.id),
    () => onPick(l.id),
  )
  const stan = lineScanState(l, scans)
  const s = ETYKIETA_STANU[stan]
  const skan = scanOf(scans, l.id)
  const zeskanowane = Math.min(skan.scanned, Math.max(l.qty, l.qtyDone))
  // Duży pasek w środku wiersza tylko w jednej kolumnie — w dwóch kolumnach
  // wiersz jest za wąski, zostaje cienki pasek na dole.
  const pasekWSrodku = szeroki && density !== 'S'
  const duzy = density !== 'S'
  // Tuleje (19.12.2026): qtyDone = WYDANE tuleje; skan = zafoliowane i oklejone.
  const doWydania = Math.max(0, l.qty - l.qtyDone)
  const wRobocie = Math.max(0, l.qtyDone - Math.min(skan.scanned, Math.max(l.qty, l.qtyDone)))
  const wszystkoWydane = doWydania === 0 && l.qty > 0
  const podpis = [l.packagingName ? `tuleja ${l.packagingName}` : '', l.clientName || 'na magazyn'].filter(Boolean).join(' · ')
  const fs = density === 'L' ? { main: 24, sub: 15, lp: 18 } : density === 'M' ? { main: 20, sub: 13, lp: 16 } : { main: 17, sub: 13, lp: 14 }

  return (
    <button type="button" data-testid={`pozycja-planu-${l.id}`} data-state={stan}
      aria-pressed={selected} aria-describedby="plan-wskazowka"
      {...(onDetails ? handlers : { onClick: () => onPick(l.id) })}
      className={`phmi-row phmi-touch w-full h-full text-left flex items-stretch ${duzy ? 'phmi-row--big' : ''} ${pressing ? 'phmi-row--pressing' : ''}`}
      style={{
        borderRadius: 10,
        background: selected ? 'var(--accentSoft)' : s.bg,
        opacity: wszystkoWydane && !selected && stan !== 'CONFIRMED' ? .62 : 1,
        border: selected ? '3px solid var(--accent)' : '1px solid var(--line)',
        boxShadow: selected ? '0 4px 14px -6px rgba(79,70,229,.55)' : undefined,
        color: 'var(--ink)',
      }}>
      <span aria-hidden="true" className="phmi-row__hold" />
      <span aria-hidden="true" className="flex-shrink-0" style={{ width: selected ? 4 : 6, background: s.stripe }} />
      <span className="hmi-v10-mono flex-shrink-0 flex items-center justify-center font-extrabold"
        style={{ width: fs.lp * 2.4, fontSize: fs.lp, color: selected ? 'var(--accent)' : 'var(--mut)' }}>
        <span style={selected ? { background: 'var(--accent)', color: '#fff', borderRadius: 7, padding: '1px 7px' } : undefined}>{lp}</span>
      </span>
      <span className="min-w-0 flex-1 flex flex-col justify-center pr-2">
        {/* Wąska kolumna (< 520 px) i duży wiersz: „15 × 50 kg" w pierwszej
            linii, rodzaj w drugiej, klient/tuleja się chowa — CSS. */}
        <span className="phmi-row__head flex items-baseline gap-2.5 min-w-0">
          <span className="hmi-v10-mono font-extrabold whitespace-nowrap flex-shrink-0" style={{ fontSize: fs.main, lineHeight: 1.1 }}>
            {sztukiRazyWaga(l)}
          </span>
          {/* Rodzaj bierze całą resztę wiersza; klient ustępuje pierwszy
              (flex-shrink 50, a w gęstym wierszu < 520 px znika — CSS). */}
          {l.priorytet && (
            <span data-testid={`pilne-${l.id}`} className="font-extrabold flex-shrink-0 self-center"
              style={{ fontSize: Math.max(11, fs.sub - 1), background: 'var(--red)', color: '#fff', borderRadius: 6, padding: '1px 7px', letterSpacing: '.04em' }}>PILNE</span>
          )}
          {l.przeniesionoZ && (
            <span className="font-bold flex-shrink-0 whitespace-nowrap" style={{ fontSize: fs.sub, color: 'var(--amb)' }}>{zDnia(l.przeniesionoZ)}</span>
          )}
          <span className="font-bold truncate" title={l.recipeName}
            style={{ fontSize: fs.main - 3, lineHeight: 1.15, flex: '1 1 auto', minWidth: 0 }}>{l.recipeName}</span>
          {!duzy && (
            <span className="phmi-row__client truncate font-semibold"
              style={{ fontSize: fs.sub, color: 'var(--mut)', flexShrink: 50, minWidth: 0 }}>{l.clientName || 'na magazyn'}</span>
          )}
        </span>
        {duzy && (
          <span className="phmi-row__sub truncate font-semibold" style={{ fontSize: fs.sub, color: 'var(--mut)', marginTop: 2 }}>{podpis}</span>
        )}
      </span>
      {pasekWSrodku && (
        <span className="flex-shrink-0 flex flex-col justify-center gap-1 pr-4" style={{ width: density === 'L' ? 300 : 220 }}>
          <PasekPozycji plan={l.qty} skan={zeskanowane} robota={wRobocie} h={density === 'L' ? 14 : 10} />
          {density === 'L' && (
            <span className="flex justify-between text-[12px] font-bold" style={{ color: 'var(--mut)' }}>
              <span style={{ color: zeskanowane ? 'var(--success)' : undefined }}>wyprodukowane {zeskanowane}</span>
              {wRobocie > 0 && <span style={{ color: 'var(--accent)' }}>w toku {wRobocie}</span>}
            </span>
          )}
        </span>
      )}
      <span className="flex-shrink-0 flex flex-col items-end justify-center pr-2.5" style={{ minWidth: density === 'S' ? 58 : 76 }}>
        <span data-testid={`postep-${l.id}`} className="hmi-v10-mono font-extrabold whitespace-nowrap"
          style={{ fontSize: fs.main - 2, lineHeight: 1.1, color: stan === 'PLANNED' ? 'var(--mut)' : 'var(--ink)' }}>
          {l.qtyDone}<span style={{ color: 'var(--mut)', fontWeight: 700 }}>/{l.qty}</span>
        </span>
        <span className={duzy ? 'text-[11px] font-bold whitespace-nowrap' : 'sr-only'} style={{ color: 'var(--mut)', marginTop: 2 }}>
          wydane
        </span>
      </span>
      {/* Do wydania — osobna, duża liczba: to kierownik rozdaje. */}
      <span data-testid={`do-wydania-${l.id}`} className="hmi-v10-mono flex-shrink-0 flex flex-col items-end justify-center pr-3"
        style={{ width: density === 'S' ? 52 : 92, borderLeft: '1px solid var(--lineSoft)' }}>
        <b className="font-extrabold whitespace-nowrap" style={{ fontSize: fs.main - 2, lineHeight: 1.1, color: wszystkoWydane ? 'var(--success)' : 'var(--amb)' }}>
          {wszystkoWydane ? '✓' : doWydania}
        </b>
        <span className={duzy ? 'text-[11px] font-bold whitespace-nowrap' : 'sr-only'} style={{ color: 'var(--mut)', marginTop: 2 }}>
          do wydania
        </span>
        <span className="sr-only">{s.text}</span>
      </span>
      {/* Skan osobno: „—", gdy biuro nie wydrukowało etykiet (nie ma czego
          skanować), a nie „0 / 20" — to dwie różne sytuacje. */}
      <span data-testid={`skan-${l.id}`} title="Zeskanowane na magazyn / plan"
        data-ostatni-skan={lastScanned ? 'true' : undefined}
        className="hmi-v10-mono flex-shrink-0 flex items-center justify-center font-bold whitespace-nowrap"
        style={{
          minWidth: density === 'S' ? 62 : 74, fontSize: density === 'S' ? 13 : 15,
          borderLeft: '1px solid var(--lineSoft)', padding: '0 8px',
          // Ostatni skan: samo tło licznika — bez zmiany wymiarów wiersza.
          background: lastScanned ? 'var(--successSoft)' : undefined,
          boxShadow: lastScanned ? 'inset 0 0 0 2px var(--successLine)' : undefined,
          color: stan === 'CONFIRMED' ? 'var(--success)' : skan.total === 0 ? 'var(--mut)' : 'var(--ink)',
        }}>
        <span aria-hidden="true" style={{ marginRight: 4, opacity: .7 }}>▥</span>
        {skan.total === 0 ? '—' : `${skan.scanned}/${l.qty}`}
      </span>
      {!pasekWSrodku && (
        <span aria-hidden="true" className="absolute left-0 right-0 bottom-0">
          <PasekPozycji plan={l.qty} skan={zeskanowane} robota={wRobocie} h={4} />
        </span>
      )}
    </button>
  )
}
