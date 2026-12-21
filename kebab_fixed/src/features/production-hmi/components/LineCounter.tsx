/**
 * Panel liczenia sztuk wybranej pozycji — stoi OBOK planu, nie zamiast niego.
 *
 * KTO ILE ZROBIŁ (21.12.2026, właściciel): kierownik wpisuje kebaby, które
 * pracownik WYKONAŁ — „20 × 40 kg: A 5 szt., B 10 szt., C 5 szt.”. Idzie to do
 * rozliczenia (`workerEntries` / `qtyDone`). Zastępuje „wydawanie tulei” z 19.12.
 *
 * Kafelek osoby: w górnym rogu kg z całego dnia, na dole sztuki i kg z TEJ
 * pozycji. Przytrzymanie = lista, co osoba dziś zrobiła. Dotknięcie wpisuje
 * jej ostatnią ilość na tej pozycji. Panel nie zamyka się po zapisie ani po
 * zrobieniu planu — tę samą pozycję trzeba jeszcze zeskanować albo poprawić.
 *
 * BEZ KLAWIATURY — w rękawicy trafia się w duży przycisk, nie w cyfry
 * (decyzja właściciela 24.08.2026).
 *
 * Ilość SUMUJE się z przycisków +1 / +2 / +5 (19.12.2026, właściciel: „od 1
 * do 10 — wystarczy 5 i dwa razy zaznaczyć”): 5 + 5 = 10 to dwa dotknięcia.
 * Licznik startuje od zera.
 *
 * Po udanym zapisie strona ODZNACZA osobę, a licznik wraca do zera — następny
 * wpis zawsze zaczyna się od wskazania człowieka. Dawniej osoba zostawała
 * i w pośpiechu sztuki szły na konto poprzedniej. Pomyłkę cofa się jednym
 * dotknięciem „Cofnij”; po cofnięciu pasek pokazuje poprzedni wpis.
 *
 * Sztuki idą w OBIE strony, ale odejmowanie jest KOREKTĄ: schowane za
 * przełącznikiem, zawsze schodzi wybranej osobie i tylko z niezeskanowanych
 * (zeskanowana sztuka leży na magazynie wyrobu gotowego). Zostaje też
 * przepisanie pracy na inną osobę (`onMoveFrom`).
 */
import { useEffect, useMemo, useState } from 'react'
import { byWorker } from '../planProgress'
import { removablePieces, scanOf, type LineScan } from '../scanProgress'
import { crewLabels } from '../crew'
import { batchParts } from '../batchLabel'
import { useLongPress } from '../useLongPress'
import { sztukiRazyWaga, tulejaTxt, type PlanLineView } from './PlanList'

/** Jeden zapis = jedna pozycja i jedna osoba, zamrożone w chwili dotknięcia. */
export interface SaveRequest { lineId: string; workerId: string; pieces: number }

export interface SaveFeedback {
  /** Rośnie z każdym wynikiem — restartuje błysk potwierdzenia. */
  seq: number
  lineId: string
  ok: boolean
  text: string
  /** Wpis, o którym mówi komunikat — wtedy samo „Cofnij” jest jednoznaczne. */
  wpisId?: number
}

/** Udany wpis z tego stanowiska — do listy „Ostatnie wpisy” z „Cofnij”. */
export interface OstatniWpis {
  id: number
  lineId: string
  workerId: string
  imie: string
  pieces: number
  /** „12:24” */
  godzina: string
  /** Numer pozycji na liście i „25 × 35 kg”. */
  pozycja: string
  cofniety?: boolean
}

/** „5 szt.” */
export const szt = (n: number): string => `${n} szt.`

export interface LineCounterProps {
  /** Kilogramy osoby DZIŚ (sztuki × waga), ze wszystkich pozycji planu. */
  dzisiaj?: Map<string, number>
  ostatnie?: OstatniWpis[]
  onCofnij?: (wpis: OstatniWpis) => void
  line: PlanLineView
  /** Numer pozycji na liście planu. */
  lp?: number
  workers: { id: string; name: string }[]
  selectedWorkerId: string
  onSelectWorker: (id: string) => void
  /** Dodatnio — dopisz sztuki, ujemnie — zdejmij je wybranej osobie. */
  onSave: (req: SaveRequest) => void
  /** `false` w trakcie przerwy — zapis jest wtedy odmawiany. */
  canSave: boolean
  /** Zapis w locie (dowolnej pozycji) — kolejny czeka. */
  busy?: boolean
  /** Serwer jeszcze nie oddał stanu po ostatnim zapisie tej pozycji. */
  syncing?: boolean
  /** Przepisanie sztuk wybranej osoby na kogoś innego. */
  onMoveFrom?: (workerId: string) => void
  /** Ile sztuk pozycji wygenerowano i zeskanowano — próg odejmowania. */
  scan?: LineScan
  onDetails?: (lineId: string) => void
  /** Szczegóły chwilowo niedostępne (np. kody skanów w kolejce). */
  detailsDisabled?: boolean
  /** Przytrzymanie osoby — lista, co dziś zrobiła. */
  onWorkerDay?: (workerId: string) => void
  feedback?: SaveFeedback | null
}


export function LineCounter({
  line, lp, workers, selectedWorkerId, onSelectWorker, onSave, canSave, busy = false, syncing = false,
  onMoveFrom, scan, onDetails, detailsDisabled = false, onWorkerDay, feedback,
  dzisiaj, ostatnie = [], onCofnij,
}: LineCounterProps) {
  const zostalo = Math.max(0, line.qty - line.qtyDone)
  const [ile, setIle] = useState(0)
  const [korekta, setKorekta] = useState(false)

  // Udany zapis zeruje licznik, a korekta wraca do dodawania — odejmowanie
  // nie może zostać „trybem".
  useEffect(() => { if (feedback?.ok) { setKorekta(false); setIle(0) } }, [feedback?.seq, feedback?.ok])

  const etykiety = useMemo(() => crewLabels(workers), [workers])
  const wybrany = workers.find(w => w.id === selectedWorkerId) ?? null
  const imie = wybrany ? (etykiety.get(wybrany.id)?.short ?? wybrany.name) : ''
  const dorobek = new Map(byWorker(line).map(w => [w.workerId, w.pieces]))
  const partie = batchParts(line)
  const skan = scanOf(scan ? { [line.id]: scan } : {}, line.id)

  const moje = wybrany ? (dorobek.get(wybrany.id) ?? 0) : 0
  const doOdjecia = Math.min(ile, moje, removablePieces(line, { [line.id]: skan }))

  const blokada = !canSave ? 'Przerwa — zapis wstrzymany'
    : busy ? 'Zapisuję…'
    : syncing ? 'Odświeżam stan pozycji…'
    : null
  const dodanie = blokada ?? (!workers.length ? 'Brak pracowników na liście'
    : zostalo === 0 ? 'Wszystko zrobione'
    : !wybrany ? 'Wybierz osobę ↑'
    : ile === 0 ? 'Ile sztuk?'
    : ile > zostalo ? `Zostało tylko ${zostalo} — zmniejsz`
    : null)
  const odjecie = blokada ?? (!wybrany ? 'Wybierz osobę ↑'
    : moje > 0 && removablePieces(line, { [line.id]: skan }) > 0 && ile === 0 ? 'Ile odjąć? Dotknij +'
    : doOdjecia <= 0 ? 'Nie ma czego odjąć' : null)

  // Zmiana osoby kasuje też korektę: tryb odejmowania zostawiony po
  // poprzedniej osobie zdjąłby sztuki następnej, która nic nie poprawiała.
  // Ostatnie wydanie osoby NA TEJ pozycji — podpowiedź ilości.
  const ostatnioTu = (id: string) => {
    const e = [...(line.workerEntries ?? [])].reverse().find(x => x.workerId === id && x.pieces > 0)
    return e?.pieces ?? 0
  }
  const wybierzOsobe = (id: string) => {
    if (id !== selectedWorkerId) {
      setKorekta(false)
      const podp = Math.min(ostatnioTu(id), zostalo)
      if (!korekta && ile === 0 && podp > 0) setIle(podp)
    }
    onSelectWorker(id)
  }
  const przepisanie = blokada ?? (!wybrany || moje <= 0 || !onMoveFrom ? 'brak' : null)
  const dodaj = () => { if (!dodanie && wybrany) onSave({ lineId: line.id, workerId: wybrany.id, pieces: ile }) }
  const odejmij = () => { if (!odjecie && wybrany) onSave({ lineId: line.id, workerId: wybrany.id, pieces: -doOdjecia }) }

  // Górna granica ilości: przy dodawaniu reszta planu, przy korekcie dorobek osoby.
  const limit = korekta ? moje : zostalo
  const fb = feedback && feedback.lineId === line.id ? feedback : null
  const kafleKolumny = workers.length <= 4 ? 2 : 3
  const ostatni = ostatnie.find(w => !w.cofniety) ?? null

  return (
    <div data-testid="panel-pozycji" className="phmi-panel h-full flex flex-col overflow-hidden"
      style={{ background: 'var(--panel)', border: '2px solid var(--accent)', borderRadius: 12 }}>

      <div className="phmi-k flex-shrink-0">
        <div className="min-w-0">
          <div className="phmi-k__co" data-testid="pozycja-naglowek">{sztukiRazyWaga(line)}</div>
          <div className="phmi-k__rec truncate">{line.recipeName}<span>{line.productTypeName}</span></div>
          <div className="phmi-k__pod truncate">{line.clientName || 'na magazyn'}{line.packagingName && <span>{tulejaTxt(line.packagingName)}</span>}</div>
        </div>
        <div className="phmi-k__partia" data-testid="panel-partia">
          <span>Partia mięsa</span>
          {partie.length ? partie.slice(0, 3).map(p => <b key={p.batchNo}>{p.batchNo}{p.pieces != null && <small> {p.pieces} szt.</small>}</b>) : <b style={{ color: 'var(--red)' }}>brak</b>}
          {partie.length > 3 && <small>+{partie.length - 3}</small>}
        </div>
        <div className="phmi-k__liczby">
          <div data-testid="wykonano" aria-label={`Zrobione ${line.qtyDone} z ${line.qty}`}><b>{line.qtyDone}</b>zrobione</div>
          <div><b style={{ color: zostalo ? 'var(--amb)' : 'var(--success)' }}>{zostalo}</b>zostało</div>
          <div data-testid="skan-pozycji"><b style={{ color: 'var(--success)' }}>{skan.scanned}</b>skan</div>
        </div>
      </div>

      <div className="phmi-tyt flex-shrink-0">
        <span><b>{korekta ? 'Komu odjąć sztuki?' : 'Kto ile zrobił?'}</b><small>W rogu kg z całego dnia, przytrzymaj: lista</small></span>
        <button type="button" data-testid="korekta" aria-pressed={korekta} onClick={() => { setKorekta(k => !k); setIle(0) }}
          className="phmi-touch phmi-btn" style={korekta ? { background: 'var(--red)', borderColor: 'var(--red)', color: '#fff' } : undefined}>
          {korekta ? 'Wróć' : 'Korekta'}
        </button>
        {onDetails && <button type="button" data-testid="szczegoly" onClick={() => onDetails(line.id)} disabled={detailsDisabled} className="phmi-touch phmi-btn">Szczegóły</button>}
      </div>

      {/* Kafelki załogi — 10–15 osób, dorobek osoby NA TEJ pozycji. Gdy załoga
          nie mieści się w panelu (wyjątkowo duża zmiana), siatka przewija się
          jawnie, zamiast ucinać ludzi. Rzędy rosną do 68 px, gdy jest miejsce,
          i kurczą się do 40 px — na 1280×720 mieści się 15 osób, także z paskiem
          zmian (niski panel dostaje kompaktowe odstępy, production-hmi.css). */}
      {workers.length === 0 ? (
        <div data-testid="brak-pracownikow" className="flex-1 min-h-0 flex items-center justify-center text-center px-4"
          style={{ background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', borderRadius: 10, color: 'var(--amb)' }}>
          <div>
            <div className="text-[17px] font-extrabold">Brak pracowników produkcji</div>
            <div className="text-[14px] font-semibold mt-1">Biuro musi dodać ludzi z rolą „pracownik produkcji". Do tego czasu zapis jest wyłączony.</div>
          </div>
        </div>
      ) : (
        <div role="group" aria-label="Kto teraz liczy" className="phmi-panel__zaloga flex-1 min-h-0 grid overflow-y-auto"
          style={{ gridTemplateColumns: `repeat(${kafleKolumny}, minmax(0, 1fr))`,
                   gridTemplateRows: `repeat(${Math.ceil(workers.length / kafleKolumny)}, minmax(38px, 124px))`,
                   alignContent: 'stretch' }}>
          {workers.map(w => {
            const aktywny = w.id === selectedWorkerId
            const ma = dorobek.get(w.id) ?? 0
            const dzis = dzisiaj?.get(w.id) ?? 0
            const et = etykiety.get(w.id)
            return (
              <KafelekOsoby key={w.id} id={w.id} name={w.name} imie={et?.short ?? w.name} aktywny={aktywny} korekta={korekta}
                ma={ma} dopisz={aktywny ? ile : 0} dzis={dzis} kgSzt={line.kgPerUnit}
                onWybierz={() => wybierzOsobe(w.id)} onDzien={onWorkerDay ? () => onWorkerDay(w.id) : undefined} />
            )
          })}
        </div>
      )}

      {/* Ilość: szybkie +2 / +5 z lewej, klasyczne − liczba + w środku.
          Wszystko SUMUJE się od zera (5 + 5 = 10). „Zeruj” czyści. */}
      <div className="phmi-panel__ile flex items-stretch gap-1.5 flex-shrink-0">
        {([10, 5, 2] as const).map(n => {
          const off = ile + n > limit
          return (
            <button key={n} type="button" data-testid={`dodaj-${n}`} disabled={off}
              onClick={() => setIle(x => Math.min(x + n, limit))} aria-label={`plus ${n}`}
              className="phmi-touch phmi-btn tabular-nums text-[24px] font-extrabold"
              style={{ width: 62, borderRadius: 10, background: 'var(--accentSoft)', color: 'var(--accent)',
                       border: '1.5px solid var(--accentLine)', opacity: off ? .35 : 1 }}>
              +{n}
            </button>
          )
        })}
        <span className="flex-1" />
        <button type="button" aria-label="mniej" disabled={ile <= 0} onClick={() => setIle(n => Math.max(0, n - 1))}
          className="phmi-touch phmi-btn text-[34px] font-extrabold leading-none"
          style={{ width: 70, borderRadius: 10, background: 'var(--bg)', border: '1.5px solid var(--line)', opacity: ile <= 0 ? .35 : 1 }}>
          −
        </button>
        <div className="flex flex-col items-center justify-center" style={{ minWidth: 84 }}>
          <b data-testid="licznik" className="tabular-nums text-[38px] font-extrabold leading-none"
            style={{ color: ile ? 'var(--ink)' : 'var(--mut)' }}>{ile}</b>
          <span className="tabular-nums text-[12px] font-bold" style={{ color: 'var(--mut)', whiteSpace: 'nowrap' }} data-testid="licznik-kg"><i>szt. = </i>{kgSuma(ile, line.kgPerUnit)} kg</span>
        </div>
        <button type="button" data-testid="dodaj-1" aria-label="więcej" disabled={ile + 1 > limit}
          onClick={() => setIle(x => Math.min(x + 1, limit))}
          className="phmi-touch phmi-btn text-[34px] font-extrabold leading-none"
          style={{ width: 70, borderRadius: 10, background: 'var(--accent)', color: '#fff', border: 0,
                   opacity: ile + 1 > limit ? .35 : 1 }}>
          +
        </button>
        <button type="button" data-testid="zeruj" disabled={ile <= 0} onClick={() => setIle(0)}
          className="phmi-touch phmi-btn text-[15px] font-bold"
          style={{ width: 64, borderRadius: 10, background: 'var(--bg)', border: '1.5px solid var(--line)', opacity: ile <= 0 ? .35 : 1 }}>
          Zeruj
        </button>
      </div>

      {/* Wynik zapisu i „Cofnij” ostatniego wpisu w jednym pasku o stałej wysokości. */}
      <div key={fb?.seq ?? 0} className={`phmi-pas flex-shrink-0 ${fb?.ok ? 'phmi-flash' : ''}`} data-testid="ostatnie-wpisy"
        style={fb ? { background: fb.ok ? 'var(--successSoft)' : 'var(--redSoft)', color: fb.ok ? 'var(--success)' : 'var(--red)' } : undefined}>
        <span role="status" aria-live="polite" data-testid="wynik-zapisu" className="truncate">
          {fb ? fb.text : ostatni ? `Ostatnio: ${ostatni.imie} ${szt(ostatni.pieces)}, ${ostatni.pozycja}` : 'Wybierz osobę, podaj sztuki i zapisz'}
        </span>
        {onCofnij && ostatni && (
          <button type="button" data-testid={`cofnij-${ostatni.id}`} disabled={!!blokada} onClick={() => onCofnij(ostatni)} className="phmi-touch phmi-btn">
            {!fb || fb.wpisId === ostatni.id ? 'Cofnij' : `Cofnij: ${ostatni.imie} ${szt(ostatni.pieces)}`}
          </button>
        )}
      </div>

      {korekta ? (
        <div className="phmi-panel__glowny flex gap-2 flex-shrink-0">
          <button type="button" data-testid="odejmij" onClick={odejmij} disabled={!!odjecie}
            className="phmi-touch phmi-btn flex-1 min-w-0 text-[18px] font-extrabold truncate px-2"
            style={{ borderRadius: 10, background: 'var(--redSoft)', border: '2px solid var(--red)', color: 'var(--red)',
                     opacity: odjecie ? .45 : 1 }}>
            {odjecie ?? `Odejmij ${szt(doOdjecia)} ${imie}`}
          </button>
          <button type="button" data-testid="przepisz" disabled={!!przepisanie}
            onClick={() => { if (!przepisanie && wybrany) onMoveFrom?.(wybrany.id) }}
            className="phmi-touch phmi-btn text-[15px] font-bold px-3"
            style={{ borderRadius: 10, background: 'var(--panel)', border: '1.5px solid var(--line)', color: 'var(--ink)',
                     opacity: przepisanie ? .45 : 1 }}>
            Przepisz na…
          </button>
        </div>
      ) : (
        <button type="button" data-testid="zapisz" onClick={dodaj} disabled={!!dodanie}
          className="phmi-panel__glowny phmi-touch phmi-btn flex-shrink-0 text-[21px] font-extrabold truncate px-3"
          style={{ borderRadius: 10, border: 0, background: dodanie ? 'var(--barBg)' : 'var(--accent)',
                   color: dodanie ? 'var(--ink)' : '#fff', opacity: dodanie ? .75 : 1 }}>
          {dodanie ?? `Zapisz: ${imie} ${szt(ile)}`}
        </button>
      )}

    </div>
  )
}

/** Kafelek osoby: w rogu kg z całego dnia, na dole sztuki i kg z TEJ pozycji. */
function KafelekOsoby({ id, name, imie, aktywny, korekta, ma, dopisz, dzis, kgSzt, onWybierz, onDzien }: {
  id: string; name: string; imie: string; aktywny: boolean; korekta: boolean; ma: number; dopisz: number
  dzis: number; kgSzt: number; onWybierz: () => void; onDzien?: () => void
}) {
  const { pressing, handlers } = useLongPress(() => onDzien?.(), onWybierz)
  // Wąski panel: imię i suma dnia razem ponad 8 znaków nie staną w jednej linii
  // — suma schodzi do dolnego rogu, imię zostaje całe.
  const dlugie = imie.length + String(Math.round(dzis)).length > 8
  return (
    <button type="button" data-testid={`pracownik-${id}`} aria-pressed={aktywny}
      aria-label={`${name}${ma ? `, ${ma} szt. na tej pozycji` : ''}, dziś ${dzis} kg`}
      {...(onDzien ? handlers : { onClick: onWybierz })}
      className={`phmi-o phmi-touch phmi-btn ${dlugie ? 'phmi-o--dlugie' : ''} ${dopisz > 0 ? 'phmi-o--dop' : ''} ${ma ? 'phmi-o--ma' : ''} ${aktywny ? (korekta ? 'phmi-o--minus' : 'phmi-o--akt') : ''} ${pressing ? 'phmi-row--pressing' : ''}`}>
      <span aria-hidden="true" className="phmi-row__hold" />
      <span className="phmi-o__gora"><b>{imie}</b><small data-testid={`dzis-${id}`}>{Math.round(dzis)}<u> kg</u></small></span>
      <span className="phmi-o__dol">
        <strong>{ma}{dopisz > 0 && <i>{korekta ? '−' : '+'}{dopisz}</i>}<em>szt.</em></strong>
        {ma > 0 && <small>{kgSuma(ma, kgSzt)} kg</small>}
      </span>
    </button>
  )
}

const kgSuma = (n: number, kg: number) => Math.round(n * kg * 100) / 100

/** Panel przed wybraniem pozycji — mówi, co zrobić, zamiast stać pusty. */
export function LineCounterEmpty({ hasLines }: { hasLines: boolean }) {
  return (
    <div data-testid="panel-pusty" className="h-full flex flex-col items-center justify-center text-center px-6"
      style={{ background: 'var(--panel)', border: '1.5px dashed var(--line)', borderRadius: 12 }}>
      {hasLines ? (
        <>
          <div className="text-[44px] leading-none" aria-hidden="true" style={{ color: 'var(--accent)' }}>←</div>
          <div className="text-[21px] font-extrabold mt-3">Dotknij pozycję planu</div>
          <ol className="text-[15px] font-semibold mt-3 text-left" style={{ color: 'var(--mut)', lineHeight: 1.7 }}>
            <li>1. pozycja z listy</li>
            <li>2. osoba, która robiła</li>
            <li>3. ile sztuk i „Zapisz”</li>
          </ol>
          <div className="text-[13px] font-semibold mt-4" style={{ color: 'var(--mut)' }}>
            Przytrzymaj pozycję — partie, tuleja i rozliczenie.
          </div>
        </>
      ) : (
        <div className="text-[17px] font-bold" style={{ color: 'var(--mut)' }}>Nie ma czego liczyć — czekamy na plan z biura.</div>
      )}
    </div>
  )
}
