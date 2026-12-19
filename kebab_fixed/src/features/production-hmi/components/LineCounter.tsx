/**
 * Panel liczenia sztuk wybranej pozycji — stoi OBOK planu, nie zamiast niego.
 *
 * WYDAWANIE TULEI (19.12.2026, właściciel): kierownik rozdaje tuleje — ile
 * tulei pod który kebab dostał który pracownik. Szybsi dostają więcej,
 * wolniejsi mniej; to, co wpisuje, idzie do rozliczenia. Zapis to nadal
 * `workerEntries` / `qtyDone` pozycji (sztuka = tuleja), zmienia się sens
 * na ekranie: „Komu tuleje?” i „Wydaj N tulei · IMIĘ”.
 *
 * Ten sam pracownik wraca po kolejne tuleje: dotknięcie go wpisuje jego
 * OSTATNIĄ ilość na tej pozycji — „Wydaj” to drugie dotknięcie. Panel nie zamyka się po zapisie ani po zrobieniu
 * planu — tę samą pozycję trzeba jeszcze zeskanować albo poprawić.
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
 * dotknięciem z listy „Ostatnie wpisy”.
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
import { sztukiRazyWaga, type PlanLineView } from './PlanList'

/** Jeden zapis = jedna pozycja i jedna osoba, zamrożone w chwili dotknięcia. */
export interface SaveRequest { lineId: string; workerId: string; pieces: number }

export interface SaveFeedback {
  /** Rośnie z każdym wynikiem — restartuje błysk potwierdzenia. */
  seq: number
  lineId: string
  ok: boolean
  text: string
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

/** „1 tuleję”, „3 tuleje”, „5 tulei”. */
export function tulei(n: number): string {
  const a = Math.abs(n)
  if (a === 1) return `${n} tuleję`
  const d = a % 10, s = a % 100
  return `${n} ${d >= 2 && d <= 4 && (s < 12 || s > 14) ? 'tuleje' : 'tulei'}`
}

/** Ostatnie wydanie tulei osobie — na czym ona teraz pracuje. */
export interface BiezacaPraca { lineId: string; lp: number; pieces: number }

export interface LineCounterProps {
  /** Kilogramy osoby DZIŚ (tuleje × waga), ze wszystkich pozycji planu. */
  dzisiaj?: Map<string, number>
  /** Na czym osoba teraz pracuje (ostatnie wydanie). */
  biezace?: Map<string, BiezacaPraca>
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
  /** PRZESTARZAŁE (03.10.2026): skan sztuk idzie prosto z głównego ekranu
   *  (pasek skanera), bez wyboru pozycji — ekran produkcji tego NIE podaje.
   *  Zostaje dla zgodności; bez niego przycisku „Skanuj pozycję" nie ma. */
  onScanLine?: (lineId: string) => void
  onDetails?: (lineId: string) => void
  /** Szczegóły chwilowo niedostępne (np. kody skanów w kolejce). */
  detailsDisabled?: boolean
  feedback?: SaveFeedback | null
}


export function LineCounter({
  line, lp, workers, selectedWorkerId, onSelectWorker, onSave, canSave, busy = false, syncing = false,
  onMoveFrom, scan, onScanLine, onDetails, detailsDisabled = false, feedback,
  dzisiaj, biezace, ostatnie = [], onCofnij,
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
  const skan = scanOf(scan ? { [line.id]: scan } : {}, line.id)

  const moje = wybrany ? (dorobek.get(wybrany.id) ?? 0) : 0
  const doOdjecia = Math.min(ile, moje, removablePieces(line, { [line.id]: skan }))

  const blokada = !canSave ? 'Przerwa — zapis wstrzymany'
    : busy ? 'Zapisuję…'
    : syncing ? 'Odświeżam stan pozycji…'
    : null
  const dodanie = blokada ?? (!workers.length ? 'Brak pracowników na liście'
    : zostalo === 0 ? 'Wszystkie tuleje wydane'
    : !wybrany ? 'Wybierz osobę ↑'
    : ile === 0 ? 'Ile tulei? Dotknij + albo +2 / +5 / +10'
    : ile > zostalo ? `Do wydania zostało ${zostalo} — zmniejsz`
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
  const widoczneWpisy = ostatnie.slice(0, 3)

  return (
    <div data-testid="panel-pozycji" className="phmi-panel h-full flex flex-col overflow-hidden"
      style={{ background: 'var(--panel)', border: '2px solid var(--accent)', borderRadius: 12 }}>

      {/* Nagłówek — ta sama „15 × 50 kg", co na liście, żeby oko złapało parę. */}
      <div className="flex-shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {lp != null && (
            <span className="hmi-v10-mono text-[15px] font-extrabold flex-shrink-0"
              style={{ background: 'var(--accent)', color: '#fff', borderRadius: 7, padding: '2px 8px' }}>
              {lp}
            </span>
          )}
          <span data-testid="pozycja-naglowek" className="phmi-panel__big hmi-v10-mono font-extrabold whitespace-nowrap" style={{ letterSpacing: '-.02em' }}>
            {sztukiRazyWaga(line)}
          </span>
          <span className="phmi-panel__big ml-auto hmi-v10-mono font-extrabold whitespace-nowrap" data-testid="wykonano"
            aria-label={`Wykonano ${line.qtyDone} z ${line.qty}`}>
            {line.qtyDone}<span style={{ color: 'var(--mut)' }}>/{line.qty}</span>
          </span>
        </div>
        <div className="flex items-center gap-2 min-w-0 mt-1">
          <span className="text-[15px] font-bold truncate min-w-0">
            {line.recipeName}
            <span style={{ color: 'var(--mut)', fontWeight: 600 }}> · {line.clientName || 'na magazyn'}</span>
          </span>
          <span data-testid="skan-pozycji" className="ml-auto flex-shrink-0 hmi-v10-mono text-[13px] font-bold whitespace-nowrap"
            style={{
              padding: '3px 8px', borderRadius: 7,
              background: skan.scanned >= line.qty && line.qty > 0 ? 'var(--successSoft)' : 'var(--bg)',
              border: `1px solid ${skan.scanned >= line.qty && line.qty > 0 ? 'var(--successLine)' : 'var(--line)'}`,
              color: skan.scanned >= line.qty && line.qty > 0 ? 'var(--success)' : 'var(--mut)',
            }}>
            ▥ skan {skan.scanned} / {line.qty}
          </span>
        </div>
      </div>

      <div className="flex items-baseline justify-between flex-shrink-0">
        <span className="text-[11px] font-bold uppercase" style={{ letterSpacing: '.1em', color: 'var(--mut)' }}>
          {korekta ? 'Korekta — komu zdjąć tuleje?' : 'Komu tuleje?'}
          {dzisiaj && !korekta && <span style={{ textTransform: 'none', letterSpacing: 0 }}> · na kafelku kg dziś</span>}
        </span>
        <span className="text-[12px] font-semibold" style={{ color: 'var(--mut)' }}>
          do wydania <b className="hmi-v10-mono" style={{ color: zostalo ? 'var(--amb)' : 'var(--success)' }}>{zostalo}</b>
        </span>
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
                   gridTemplateRows: `repeat(${Math.ceil(workers.length / kafleKolumny)}, minmax(44px, 76px))`,
                   alignContent: 'start' }}>
          {workers.map(w => {
            const aktywny = w.id === selectedWorkerId
            const ma = dorobek.get(w.id) ?? 0
            const dzis = dzisiaj?.get(w.id) ?? 0
            const teraz = biezace?.get(w.id)
            const et = etykiety.get(w.id)
            return (
              <button key={w.id} type="button" data-testid={`pracownik-${w.id}`} aria-pressed={aktywny}
                aria-label={`${w.name}${ma ? `, ${ma} tulei na tej pozycji` : ''}${dzisiaj ? `, dziś ${dzis} kg` : ''}`}
                onClick={() => wybierzOsobe(w.id)}
                className="phmi-touch phmi-btn flex flex-col justify-center min-w-0 px-2.5 active:scale-[.98] transition-transform"
                style={{
                  borderRadius: 9, textAlign: 'left',
                  background: aktywny ? (korekta ? 'var(--red)' : 'var(--accent)') : 'var(--panel)',
                  border: `${aktywny ? 2 : 1.5}px solid ${aktywny ? (korekta ? 'var(--red)' : 'var(--accent)') : 'var(--line)'}`,
                  color: aktywny ? '#fff' : 'var(--ink)',
                }}>
                <span className="text-[19px] font-extrabold leading-tight truncate w-full">{et?.first ?? w.name}</span>
                <span className="flex items-baseline gap-1.5 w-full min-w-0 leading-tight overflow-hidden">
                  {dzisiaj && (
                    <>
                      <span data-testid={`dzis-${w.id}`} className="hmi-v10-mono text-[16px] font-extrabold whitespace-nowrap"
                        style={{ color: aktywny ? '#fff' : dzis ? 'var(--ink)' : 'var(--mut)' }}>
                        {Math.round(dzis)} kg
                      </span>
                    </>
                  )}
                  <span className="text-[12px] font-semibold truncate flex-1 min-w-0"
                    style={{ color: aktywny ? 'rgba(255,255,255,.85)' : 'var(--mut)' }}>{et?.rest}</span>
                  {ma > 0 ? (
                    <span className="hmi-v10-mono text-[12px] font-extrabold flex-shrink-0 whitespace-nowrap"
                      style={{ color: aktywny ? '#fff' : 'var(--accent)' }}>ta poz. {ma}</span>
                  ) : teraz && teraz.lineId !== line.id ? (
                    <span data-testid={`teraz-${w.id}`} className="hmi-v10-mono text-[12px] font-bold flex-shrink-0 whitespace-nowrap"
                      style={{ color: aktywny ? 'rgba(255,255,255,.85)' : 'var(--mut)' }}>na poz. {teraz.lp}</span>
                  ) : null}
                </span>
              </button>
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
              className="phmi-touch phmi-btn hmi-v10-mono text-[24px] font-extrabold"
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
          <b data-testid="licznik" className="hmi-v10-mono text-[38px] font-extrabold leading-none"
            style={{ color: ile ? 'var(--ink)' : 'var(--mut)' }}>{ile}</b>
          <span className="hmi-v10-mono text-[12px] font-bold" style={{ color: 'var(--mut)' }}>tulei = {kgSuma(ile, line.kgPerUnit)} kg</span>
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

      {/* Potwierdzenie zapisu na miejscu — bez modala sukcesu. Stała wysokość:
          komunikat nie może przesuwać przycisku pod kciukiem. */}
      <div key={fb?.seq ?? 0} role="status" aria-live="polite" data-testid="wynik-zapisu"
        className={`phmi-panel__wynik flex-shrink-0 flex items-center px-3 text-[14px] font-bold truncate ${fb?.ok ? 'phmi-flash' : ''}`}
        style={{
          borderRadius: 8,
          background: fb ? (fb.ok ? 'var(--successSoft)' : 'var(--redSoft)') : 'transparent',
          border: `1px solid ${fb ? (fb.ok ? 'var(--successLine)' : 'var(--redLine)') : 'transparent'}`,
          color: fb ? (fb.ok ? 'var(--success)' : 'var(--red)') : 'var(--mut)',
        }}>
        {fb ? `${fb.ok ? '✓' : '✕'} ${fb.text}` : (wybrany ? `Tuleje dla: ${wybrany.name}` : 'Osoba → ile tulei → Wydaj')}
      </div>

      {korekta ? (
        <div className="phmi-panel__glowny flex gap-2 flex-shrink-0">
          <button type="button" data-testid="odejmij" onClick={odejmij} disabled={!!odjecie}
            className="phmi-touch phmi-btn flex-1 min-w-0 text-[18px] font-extrabold truncate px-2"
            style={{ borderRadius: 10, background: 'var(--redSoft)', border: '2px solid var(--red)', color: 'var(--red)',
                     opacity: odjecie ? .45 : 1 }}>
            {odjecie ?? `Zdejmij ${tulei(doOdjecia)} · ${imie}`}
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
          {dodanie ?? `Wydaj ${tulei(ile)} · ${imie}`}
        </button>
      )}

      {/* Ostatnie wpisy z tego stanowiska — pomyłkę cofa się jednym dotknięciem. */}
      {onCofnij && widoczneWpisy.length > 0 && (
        <div data-testid="ostatnie-wpisy" className="flex-shrink-0 flex flex-col gap-1">
          <span className="text-[12px] font-bold" style={{ color: 'var(--mut)' }}>Ostatnie wpisy</span>
          {widoczneWpisy.map(w => (
            <div key={w.id} data-testid={`wpis-${w.id}`} className="flex items-center gap-2 px-2.5"
              style={{ minHeight: 40, borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--line)',
                       opacity: w.cofniety ? .55 : 1 }}>
              <span className="hmi-v10-mono text-[13px] font-bold" style={{ color: 'var(--mut)' }}>{w.godzina}</span>
              <span className="text-[16px] font-extrabold truncate" style={{ textDecoration: w.cofniety ? 'line-through' : undefined }}>
                {w.imie} {tulei(w.pieces)}
              </span>
              <span className="text-[13px] font-semibold truncate flex-1 min-w-0" style={{ color: 'var(--mut)' }}>{w.pozycja}</span>
              {w.cofniety ? (
                <span className="text-[13px] font-bold flex-shrink-0" style={{ color: 'var(--mut)' }}>cofnięte</span>
              ) : (
                <button type="button" data-testid={`cofnij-${w.id}`} disabled={!!blokada} onClick={() => onCofnij(w)}
                  className="phmi-touch phmi-btn text-[14px] font-bold px-3 flex-shrink-0"
                  style={{ minHeight: 34, borderRadius: 8, border: '1.5px solid var(--red)', color: 'var(--red)',
                           background: 'var(--panel)', opacity: blokada ? .45 : 1 }}>
                  Cofnij
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="phmi-panel__akcje flex gap-2 flex-shrink-0">
        {onScanLine && (
          // Stara droga (sprzed 03.10.2026) — widoczna tylko, gdy ktoś poda
          // `onScanLine`. Czeka na koniec zapisu sztuk, jak dawniej.
          <button type="button" data-testid="skanuj-pozycje" disabled={busy || syncing}
            aria-label="Skanuj tę pozycję"
            onClick={() => { if (!busy && !syncing) onScanLine(line.id) }}
            className="phmi-touch phmi-btn flex-1 min-w-0 text-[15px] font-bold whitespace-nowrap px-2"
            style={{ borderRadius: 9, border: '1.5px solid var(--accent)', color: 'var(--accent)', background: 'var(--accentSoft)',
                     opacity: busy || syncing ? .45 : 1 }}>
            <span aria-hidden="true">▥</span> Skanuj pozycję
          </button>
        )}
        <button type="button" data-testid="korekta" aria-pressed={korekta} onClick={() => { setKorekta(k => !k); setIle(0) }}
          className={`phmi-touch phmi-btn text-[14px] font-bold px-3 ${onScanLine ? '' : 'flex-1'}`}
          style={{ borderRadius: 9, border: `1.5px solid ${korekta ? 'var(--red)' : 'var(--line)'}`,
                   background: korekta ? 'var(--red)' : 'var(--panel)', color: korekta ? '#fff' : 'var(--ink)' }}>
          {/* Oba napisy tej samej długości — przełączenie nie zwęża skanu. */}
          {korekta ? '← Dodaj' : 'Korekta'}
        </button>
        {onDetails && (
          <button type="button" data-testid="szczegoly" onClick={() => onDetails(line.id)} disabled={detailsDisabled}
            className={`phmi-touch phmi-btn text-[14px] font-bold px-3 ${onScanLine ? '' : 'flex-1'}`}
            style={{ borderRadius: 9, border: '1.5px solid var(--line)', background: 'var(--panel)', color: 'var(--ink)',
                     opacity: detailsDisabled ? .4 : 1 }}>
            Szczegóły
          </button>
        )}
      </div>
    </div>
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
            <li>2. osoba, która bierze tuleje</li>
            <li>3. ile tulei i „Wydaj”</li>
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
