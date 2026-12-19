/**
 * Tor 1 — przyprawy odważone do ponumerowanego pojemnika.
 *
 * Bramka wagi stoi TUTAJ i puszcza dalej sama: gdy odczyt trafi w okno
 * ±0,1 kg (działka wagi przypraw to 100 g) i ustoi się przez chwilę, pozycja
 * zapisuje się bez dotykania ekranu. Operator ma ręce w przyprawach, nie na
 * szybie.
 *
 * Pojemnik stoi na wadze przez całe ważenie, więc między składnikami wagę się
 * TARUJE — stąd przycisk zerowania. Bramka zapisuje pozycję tylko RAZ na
 * postawienie: po zapisie rozbraja się i wraca do gry dopiero, gdy waga zejdzie
 * do zera. Bez tego odczyt poprzedniej przyprawy trafiałby w okno następnej
 * (dwie po 2 kg!) i zapisywał ją bez dosypania choćby grama.
 *
 * Waga odłączona → ręczne potwierdzenie ze śladem „ręcznie" na pozycji.
 * Przy sprawnej wadze tego przycisku NIE MA: inaczej bramka byłaby ozdobą.
 */
import { useEffect, useRef, useState } from 'react'
import { useScale } from '@/features/deboning/useScale'
import { spiceVerdict, type SpiceItem } from '../spiceCheck'
import { tolerancjaPrzyprawy } from '../machines'
import { NumPad, numpadValue } from './NumPad'
import { WyborDostawy, rozpiszNaDostawy, nazwaDostawy, kgPl, dataPl, type DostawaPrzyprawy } from './WyborDostawy'

/** Dostawy, z których zważono pozycję (ważalnia) — idzie do paczki. */
export interface DostawyPozycji {
  lots: { lotId: string; kg: number }[]
  suggestedLotId: string | undefined
  overrideReason: string | undefined
}

/** Ile odczyt musi ustać w oknie, zanim panel zapisze pozycję sam. */
const DWELL_MS = 800

/** Poniżej tylu kilogramów waga jest „pusta" (wytarowana albo zdjęty pojemnik).
 *  Mniej niż działka miernika (100 g), więc wytarowana waga zawsze się łapie,
 *  a najdrobniejsza realna przyprawa już nie. */
const PROG_PUSTEJ_WAGI = 0.02

const qty = (n: number) => n.toLocaleString('pl-PL', { maximumFractionDigits: 3 })

export function SpiceWeighing({ items, weighed, przyMaszynie, onWeigh, onDone, onBack, dostawy }: {
  items: SpiceItem[]
  /** Co już odważone: seq → kg. Żyje w panelu do czasu zatwierdzenia całości. */
  weighed: Record<number, { weighed: number; manual: boolean; dostawa?: DostawyPozycji }>
  /** Ważenie PRZY MASZYNIE (brak gotowego pojemnika) — przyprawy idą wprost
   *  do masownicy, więc nie ma numeru pojemnika ani „odstaw przy maszynie". */
  przyMaszynie?: boolean
  onWeigh: (item: SpiceItem, kg: number, manual: boolean, dostawa?: DostawyPozycji) => void
  /** Przy odkładaniu paczki dostaje LICZBĘ WORKÓW, w które operator ją zapakował. */
  onDone: (worki: number) => void
  onBack: () => void
  /** Tryb Ważalnia: dostawy na składnik (`ingredientId`). Bez tej listy
   *  (tryb Oba, przy maszynie) waży się jak dotąd, bez dostaw. */
  dostawy?: Record<string, DostawaPrzyprawy[]>
}) {
  const waga = useScale()
  // Wybór INNEJ niż najstarsza dostawy (na pozycję). Brak wpisu = najstarsza:
  // operator waży od razu, a „Zmień dostawę” otwiera listę tylko na żądanie.
  const [wybor, setWybor] = useState<Record<number, { lotId: string; powod?: string }>>({})
  const [zmienia, setZmienia] = useState(false)
  // „Wróć” z odważonymi pozycjami pyta — jedno dotknięcie nie może wyrzucić
  // kwadransa ważenia.
  const [pytaOWyjscie, setPytaOWyjscie] = useState(false)
  const ileOdwazonych = Object.keys(weighed).length
  const wroc = () => (ileOdwazonych > 0 ? setPytaOWyjscie(true) : onBack())
  const [reczne, setReczne] = useState('')
  const dwellRef = useRef<number | null>(null)
  // Bramka uzbrojona = wolno zapisać pozycję. Rozbraja ją każdy zapis, uzbraja
  // powrót wagi do zera (tara albo zdjęcie pojemnika). Startuje ROZBROJONA:
  // pojemnik trafia na wagę przed pierwszą przyprawą, więc pierwsza tara i tak
  // musi paść — inaczej do soli doliczyłaby się waga samego pojemnika.
  const [uzbrojona, setUzbrojona] = useState(false)
  // Tara PROGRAMU: wskazanie wagi zapamiętane przy zapisie składnika (albo
  // przyciskiem). Liczymy tylko to, co dosypano ponad nie — działa na każdej
  // wadze, także gdy miernik nie przyjmuje komendy tarowania po RS232.
  const [baza, setBaza] = useState(0)
  const netto = Math.round((waga.gross - baza) * 1000) / 1000

  const biezacy = items.find(i => weighed[i.seq] === undefined) ?? null
  // Receptura bez przypraw też jest „kompletna" — inaczej ekran nie miałby
  // wyjścia i operator utykał przed wodą.
  const komplet = biezacy === null
  const pusta = Math.abs(netto) <= PROG_PUSTEJ_WAGI
  const werdykt = biezacy ? spiceVerdict(biezacy.qty, netto) : 'low'
  const klucz = biezacy?.ingredientId ?? ''
  // Brak klucza w odpowiedzi = lista jeszcze się wczytuje; składnik bez
  // `ingredientId` nie ma czego szukać w magazynie — traktujemy jak brak.
  const wczytuje = !!(biezacy && dostawy && klucz && dostawy[klucz] === undefined)
  const listaDostaw = biezacy && dostawy && !wczytuje ? (klucz ? dostawy[klucz] : []) : null
  const najstarsza = listaDostaw ? (listaDostaw.find(d => d.podpowiedz) ?? listaDostaw[0]) : undefined
  const wybrana = biezacy
    ? (wybor[biezacy.seq] ?? (najstarsza ? { lotId: najstarsza.lotId } : undefined))
    : undefined
  const brakDostaw = listaDostaw !== null && listaDostaw.length === 0
  const trzebaWybrac = listaDostaw !== null && !brakDostaw && zmienia
  /** Rozpis na dostawy dla odczytu; undefined = tryb bez dostaw, null = za mało na stanie. */
  const dostawaDla = (kg: number): DostawyPozycji | undefined | null => {
    if (listaDostaw === null || !biezacy) return undefined
    if (!wybrana) return null
    const lots = rozpiszNaDostawy(listaDostaw, wybrana.lotId, kg)
    if (!lots) return null
    return { lots, suggestedLotId: najstarsza?.lotId, overrideReason: wybrana.powod }
  }
  const zablokowana = brakDostaw || trzebaWybrac || wczytuje

  // Nowa pozycja zaczyna znów od najstarszej, z zamkniętą listą.
  useEffect(() => { setZmienia(false) }, [biezacy?.seq])

  useEffect(() => {
    if (waga.connected && pusta) setUzbrojona(true)
  }, [waga.connected, pusta])

  // Waga sama zeszła do zera (tara na mierniku albo zdjęty pojemnik) — tara
  // programu traci sens, inaczej odczyt byłby ujemny.
  useEffect(() => {
    if (baza > PROG_PUSTEJ_WAGI && Math.abs(waga.gross) <= PROG_PUSTEJ_WAGI) setBaza(0)
  }, [baza, waga.gross])

  // Auto-zapis: odczyt w oknie i stabilny przez DWELL_MS zamyka pozycję.
  useEffect(() => {
    if (!biezacy || !waga.connected) { dwellRef.current = null; return }
    // Pusta waga nigdy nie jest odważoną przyprawą — nawet gdy pozycja jest tak
    // drobna, że zero mieści się w jej oknie tolerancji.
    if (!uzbrojona || pusta || zablokowana) { dwellRef.current = null; return }
    if (werdykt !== 'ok' || !waga.stable) { dwellRef.current = null; return }
    if (dwellRef.current === null) dwellRef.current = Date.now()
    const t = setTimeout(() => {
      if (dwellRef.current !== null && Date.now() - dwellRef.current >= DWELL_MS) {
        const d = dostawaDla(netto)
        if (d === null) { dwellRef.current = null; return }
        onWeigh(biezacy, netto, false, d)
        dwellRef.current = null
        // Tara programu: następny składnik liczy się od tego wskazania.
        setBaza(waga.gross)
      }
    }, DWELL_MS)
    return () => clearTimeout(t)
  }, [biezacy, werdykt, waga.stable, waga.gross, netto, waga.connected, uzbrojona, pusta, onWeigh, zablokowana, wybrana, listaDostaw])

  // Werdykt pokazywany operatorowi: rozbrojona bramka nie ma prawa świecić na
  // zielono, bo na wadze leży poprzednia przyprawa, a nie bieżąca.
  const pokaz = waga.connected && uzbrojona && !pusta ? werdykt : null

  const zapiszRecznie = () => {
    const kg = numpadValue(reczne)
    if (!biezacy || Number.isNaN(kg) || kg <= 0 || zablokowana) return
    const d = dostawaDla(kg)
    if (d === null) return
    onWeigh(biezacy, kg, true, d)
    setReczne('')
  }

  return (
    <>
      <div className="shrink-0 flex items-center gap-4 p-3 px-4" style={{ borderBottom: '1px solid var(--line)' }}>
        <button type="button" onClick={wroc} className="text-sm font-extrabold" style={{ color: 'var(--accent)' }}>
          ← Wróć
        </button>
<span className="text-[22px] font-extrabold tracking-tight">{przyMaszynie ? 'Przyprawy do masownicy' : 'Przyprawy do worków'}</span>
        <div className="flex-1" />
        <span className="hmi-v10-mono text-[15px] font-bold" style={{ color: 'var(--mut)' }}>
          {Object.keys(weighed).length} / {items.length}
        </span>
      </div>

      <div className="flex-1 min-h-0 flex gap-4 p-4 overflow-hidden">
        <div className="w-[400px] shrink-0 overflow-y-auto flex flex-col gap-1.5">
          {items.map(i => {
            const w = weighed[i.seq]
            const teraz = biezacy?.seq === i.seq
            return (
              <div key={i.seq} data-testid={`odwazona-${i.seq}`} className="flex items-center gap-3 w-full p-2.5 px-3 rounded-[9px]"
                style={{
                  background: w ? 'var(--successSoft)' : teraz ? 'var(--accentSoft)' : 'var(--panel)',
                  border: `${teraz ? 2 : 1.5}px solid ${
                    w ? 'var(--successLine)' : teraz ? 'var(--accent)' : 'var(--line)'}`,
                }}>
                <span className="hmi-v10-mono text-xs font-bold w-4 shrink-0" style={{ color: 'var(--mut)' }}>
                  {i.seq + 1}
                </span>
                <span className="flex-1 min-w-0 flex flex-col">
                  <span className="text-[15px] font-extrabold truncate"
                    style={{ color: w ? 'var(--success)' : teraz ? 'var(--accent)' : undefined }}>
                    {i.name}
                  </span>
                  {w?.dostawa && i.ingredientId && dostawy?.[i.ingredientId] ? (
                    <span className="text-[13px] font-bold truncate" style={{ color: 'var(--mut)' }}>
                      {w.dostawa.lots
                        .map(l => dostawy[i.ingredientId!]!.find(d => d.lotId === l.lotId))
                        .map(d => (d ? nazwaDostawy(d) : '?')).join(' + ')}
                    </span>
                  ) : null}
                </span>
                {w?.manual ? (
                  <span className="text-[12px] font-extrabold uppercase tracking-wider px-1.5 rounded"
                    style={{ color: 'var(--amb)', border: '1px solid var(--ambLine)' }}>ręcznie</span>
                ) : null}
                <span className="hmi-v10-mono text-[17px] font-bold shrink-0"
                  style={{ color: w ? 'var(--success)' : teraz ? 'var(--accent)' : undefined }}>
                  {qty(i.qty)}
                </span>
                <span className="text-[13px] font-bold w-5 shrink-0" style={{ color: 'var(--mut)' }}>{i.unit}</span>
                <span className="w-5 shrink-0 text-center text-base font-extrabold" style={{ color: 'var(--success)' }}>
                  {w ? '✓' : ''}
                </span>
              </div>
            )
          })}
        </div>

        <div className="flex-1 min-w-0 rounded-xl flex flex-col items-center justify-center gap-1.5 p-5 text-center"
          style={{
            background: komplet ? 'var(--successSoft)'
              : pokaz === 'ok' ? 'var(--successSoft)'
              : pokaz === 'over' ? 'var(--redSoft)' : 'var(--bg)',
            border: `1.5px solid ${komplet ? 'var(--success)'
              : pokaz === 'ok' ? 'var(--success)'
              : pokaz === 'over' ? 'var(--red)' : 'var(--line)'}`,
          }}>
          {komplet ? (
            <>
              <span className="text-3xl font-extrabold" style={{ color: 'var(--success)' }}>
                {items.length ? 'Przyprawy odważone' : 'Ta receptura nie ma przypraw'}
              </span>
              {przyMaszynie ? (
                <>
                  <span className="text-[15px]" style={{ color: 'var(--mut)' }}>
                    Wsyp je do masownicy, wymieszaj z wodą i przejdź do mięsa.
                  </span>
                  <button type="button" onClick={() => onDone(1)}
                    className="h-[60px] px-7 rounded-[10px] text-lg font-extrabold mt-3"
                    style={{ background: 'var(--success)', color: '#fff' }}>
                    Dalej — mięso
                  </button>
                </>
              ) : (
                <>
                  {/* Liczba worków to ostatnia rzecz, jaką operator wie NA PEWNO
                      dopiero teraz — po zapakowaniu. Przy maszynie z niej wynika,
                      ile sztuk zabrać; wsypanie jednego z trzech widać dopiero
                      po 50 minutach. */}
                  <span className="text-[15px]" style={{ color: 'var(--mut)' }}>
                    W ilu workach je zostawiasz?
                  </span>
                  <div className="flex gap-2.5 mt-2 flex-wrap justify-center">
                    {[1, 2, 3, 4, 5, 6].map(n => (
                      <button key={n} type="button" onClick={() => onDone(n)}
                        className="w-[74px] h-[74px] rounded-xl text-[26px] font-extrabold"
                        style={{ background: 'var(--panel)', border: '2px solid var(--success)', color: 'var(--success)' }}>
                        {n}
                      </button>
                    ))}
                  </div>
                  <span className="text-[13px] mt-2" style={{ color: 'var(--mut)' }}>
                    Odstaw je przy masownicy — przy maszynie wskażesz tę paczkę.
                  </span>
                </>
              )}
            </>
          ) : wczytuje ? (
            <span className="text-[20px] font-extrabold" style={{ color: 'var(--mut)' }}>Wczytuję dostawy…</span>
          ) : brakDostaw ? (
            <span className="text-[24px] font-extrabold" style={{ color: 'var(--red)' }}>
              Brak przyprawy {biezacy.name} na stanie — przyjmij dostawę w biurze
            </span>
          ) : trzebaWybrac ? (
            <WyborDostawy dostawy={listaDostaw!} potrzeba={biezacy.qty}
              onWybierz={w => {
                setWybor(p => {
                  const n = { ...p }
                  if (w.lotId === najstarsza?.lotId) delete n[biezacy.seq]
                  else n[biezacy.seq] = w
                  return n
                })
                setZmienia(false)
              }}
              onAnuluj={() => setZmienia(false)} />
          ) : (
            <>
              <span className="text-[13px] font-extrabold uppercase tracking-[0.16em]" style={{ color: 'var(--mut)' }}>
                Odważ teraz
              </span>
              <span className="text-[28px] font-extrabold leading-tight">{biezacy.name}</span>
              <span className="hmi-v10-mono text-[15px] font-bold" style={{ color: 'var(--mut)' }}>
                potrzeba {qty(biezacy.qty)} {biezacy.unit} (±{Math.round(tolerancjaPrzyprawy(biezacy.qty) * 1000)} g)
              </span>
              {wybrana && listaDostaw ? <OpisDostawy lista={listaDostaw} lotId={wybrana.lotId} potrzeba={biezacy.qty}
                najstarsza={wybrana.lotId === najstarsza?.lotId}
                onZmien={() => setZmienia(true)} /> : null}

              {waga.connected ? (
                <>
                  <div className="flex items-end justify-center gap-10 my-1">
                    <div className="text-left">
                      <div className="text-[14px] font-extrabold" style={{ color: 'var(--mut)' }}>Cel</div>
                      <div className="hmi-v10-mono text-[52px] font-bold leading-none">
                        {qty(biezacy.qty)}<i className="not-italic text-[22px] ml-1.5" style={{ color: 'var(--mut)' }}>{biezacy.unit}</i>
                      </div>
                    </div>
                    <div className="text-left">
                      <div className="text-[14px] font-extrabold" style={{ color: 'var(--mut)' }}>Na wadze</div>
                      <span className="hmi-v10-mono text-[96px] font-bold leading-none tracking-tighter"
                        style={{ color: pokaz === 'ok' ? 'var(--success)' : pokaz === 'over' ? 'var(--red)' : undefined }}>
                        {qty(Math.max(0, netto))}
                        <i className="not-italic text-[30px] font-bold ml-2" style={{ color: 'var(--mut)' }}>{biezacy.unit}</i>
                      </span>
                    </div>
                  </div>
                  <PasekDosypu cel={biezacy.qty} tol={tolerancjaPrzyprawy(biezacy.qty)} odczyt={uzbrojona ? netto : 0} />
                  <span className="text-[26px] font-extrabold mt-1"
                    style={{
                      color: pokaz === 'ok' ? 'var(--success)' : pokaz === 'over' ? 'var(--red)' : 'var(--amb)',
                    }}>
                    {!uzbrojona ? 'Wyzeruj wagę pod kolejną przyprawę'
                      : pusta ? (baza > 0 ? `Waga wyzerowana — sypiesz ${biezacy.name}` : 'Postaw pojemnik i sypnij')
                      : !waga.stable ? 'Ważenie…'
                      : werdykt === 'ok' ? 'Zgadza się'
                      : werdykt === 'over' ? `Za dużo o ${Math.round((netto - biezacy.qty) * 1000)} g — zdejmij`
                      : `Dosyp jeszcze ${qty(Math.round((biezacy.qty - netto) * 1000) / 1000)} ${biezacy.unit}`}
                  </span>
                  {/* Zeruje w programie i wysyła tarę do miernika (RS232); gdy
                      miernik ją wykona, waga spadnie do zera i tara programu
                      sama się wyzeruje — wynik ten sam. */}
                  <button type="button" onClick={() => { waga.tare(); setBaza(waga.gross); setUzbrojona(true) }}
                    className="h-[60px] px-8 rounded-[10px] text-lg font-extrabold mt-3"
                    style={{
                      background: uzbrojona ? 'var(--panel)' : 'var(--amb)',
                      color: uzbrojona ? 'var(--ink)' : '#fff',
                      border: `2px solid ${uzbrojona ? 'var(--line)' : 'var(--amb)'}`,
                    }}>
                    Wyzeruj wagę
                  </button>
                </>
              ) : (
                <div className="flex items-center gap-6 mt-2">
                  <div className="text-right">
                    <div className="text-[13px] font-extrabold uppercase tracking-[0.14em] text-left"
                      style={{ color: 'var(--mut)' }}>
                      Waga nie odpowiada — wpisz odczyt
                    </div>
                    <div className="rounded-xl p-4 px-5 mt-2" style={{ border: '2px solid var(--ambLine)', background: '#fff' }}>
                      <span className="hmi-v10-mono text-[60px] font-bold leading-tight">
                        {reczne || '0'}
                        <i className="not-italic text-[26px] ml-2" style={{ color: 'var(--mut)' }}>{biezacy.unit}</i>
                      </span>
                    </div>
                    <button type="button" onClick={zapiszRecznie}
                      className="h-[60px] w-full mt-3 rounded-[10px] text-lg font-extrabold"
                      style={{ background: 'var(--amb)', color: '#fff' }}>
                      Zatwierdź ręcznie
                    </button>
                  </div>
                  <NumPad value={reczne} onChange={setReczne} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {pytaOWyjscie ? (
        <div className="absolute inset-0 z-50 flex items-center justify-center p-9" style={{ background: 'rgba(15,23,42,.45)' }}>
          <div className="rounded-2xl p-8 flex flex-col items-center gap-3 text-center max-w-[560px]"
            style={{ background: 'var(--panel)' }}>
            <span className="text-[28px] font-extrabold">Przerwać ważenie?</span>
            <span className="text-[18px]" style={{ color: 'var(--mut)' }}>
              Odważone {ileOdwazonych} z {items.length} przepadną.{przyMaszynie
                ? ' Po powrocie zważysz je od nowa.'
                : ' Nic nie zeszło ze stanu — paczka powstaje dopiero po odważeniu wszystkiego.'}
            </span>
            <div className="flex gap-3 mt-3">
              <button type="button" onClick={() => setPytaOWyjscie(false)}
                className="h-[64px] px-8 rounded-xl text-lg font-extrabold"
                style={{ background: 'var(--accent)', color: '#fff' }}>
                Ważę dalej
              </button>
              <button type="button" onClick={() => { setPytaOWyjscie(false); onBack() }}
                className="h-[64px] px-8 rounded-xl text-lg font-extrabold"
                style={{ background: 'transparent', border: '2px solid var(--red)', color: 'var(--red)' }}>
                Przerwij ważenie
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

/** Belka postępu z zieloną strefą tolerancji — widać z daleka, ile brakuje. */
function PasekDosypu({ cel, tol, odczyt }: { cel: number; tol: number; odczyt: number }) {
  const skala = Math.max(cel * 1.2, cel + tol * 3)
  const proc = (v: number) => `${Math.min(100, Math.max(0, (v / skala) * 100))}%`
  const w = odczyt >= cel - tol && odczyt <= cel + tol
  const za = odczyt > cel + tol
  return (
    <div data-testid="pasek-dosypu" className="relative w-full max-w-[640px] h-[34px] rounded-[9px] mt-3 overflow-hidden"
      style={{ background: 'var(--line)' }}>
      <div className="absolute inset-y-0 left-0" style={{
        width: proc(odczyt),
        background: w ? 'var(--success)' : za ? 'var(--red)' : 'var(--amb)',
      }} />
      <div className="absolute inset-y-0" style={{
        left: proc(cel - tol), width: `calc(${proc(cel + tol)} - ${proc(cel - tol)})`,
        border: '3px solid var(--success)', borderRadius: 6, minWidth: 6,
      }} />
    </div>
  )
}

/** Z której dostawy (i ewentualnie z której jeszcze) pójdzie ta przyprawa.
 *  Stoi z boku jako informacja — zmiana jest na żądanie, nie co pozycję. */
function OpisDostawy({ lista, lotId, potrzeba, najstarsza, onZmien }: {
  lista: DostawaPrzyprawy[]; lotId: string; potrzeba: number; najstarsza: boolean; onZmien: () => void
}) {
  const d = lista.find(x => x.lotId === lotId)
  if (!d) return null
  const rozpis = rozpiszNaDostawy(lista, lotId, potrzeba)
  const druga = rozpis && rozpis.length > 1 ? lista.find(x => x.lotId === rozpis[1].lotId) : undefined
  return (
    <span className="flex items-center gap-3 mt-1 rounded-xl py-2 pl-4 pr-2"
      style={{ background: 'var(--panel)', border: '1.5px solid var(--line)' }}>
      <span className="text-[16px] font-bold">
        {druga
          ? `${kgPl(d.qtyAvailable).replace(/0+$/, '').replace(/,$/, '')} kg z ${nazwaDostawy(d)}, reszta z ${nazwaDostawy(druga)}`
          : rozpis ? (d.dfNo || d.supplierBatchNo
            ? `z dostawy ${nazwaDostawy(d)}`
            : `z dostawy bez numeru, przyjętej ${dataPl(d.receivedDate)}`)
          : <span style={{ color: 'var(--red)' }}>Na stanie za mało tej przyprawy</span>}
      </span>
      {najstarsza ? (
        <span className="text-[13px] font-extrabold px-2 py-0.5 rounded-md"
          style={{ color: 'var(--success)', background: 'var(--successSoft)' }}>najstarsza</span>
      ) : (
        <span className="text-[13px] font-extrabold px-2 py-0.5 rounded-md"
          style={{ color: 'var(--amb)', background: 'var(--ambSoft)' }}>zmieniona</span>
      )}
      <button type="button" onClick={onZmien}
        className="h-[44px] px-4 rounded-[9px] text-[15px] font-extrabold"
        style={{ background: 'var(--accentSoft)', color: 'var(--accent)' }}>
        Zmień dostawę
      </button>
    </span>
  )
}
