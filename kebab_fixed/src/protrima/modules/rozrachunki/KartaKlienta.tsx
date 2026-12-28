import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, ChevronDown, ChevronRight, FilePlus2, History, Printer, Scale, Settings2, StickyNote, Trash2 } from 'lucide-react'
import { useApp, Dialog, Menu } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { Pusto } from '../../ui/Pusto'
import { SzkieletBloku } from '../../ui/Szkielet'
import { useApi } from '@/hooks/useApi'
import { rozliczeniaApi } from '@/lib/api'
import { dataPl, kwota } from '@/features/rozliczenia/druk'
import {
  FORMA_SLOWEM, KLASA_TONU, bladZakresu, czesciRozliczenia, dni, dzisIso, etykietaStanu, historiaKonta, kilogramy, kwotaBezWaluty, kwotaDlugu,
  mapujHistorieZmian, mapujKarte, najblizszyTermin, numerZSeria, opisOkresu, opisPlatnosci, rozliczyla, symbolWaluty, zakresObrotu,
  znakSalda, type Dok, type Karta, type Ksiega, type Ruch, type Wplata, type WyborOkresuObrotu,
} from './model'
import { Podzial, ZSubiekta } from './Przeglad'
import { Notatki } from './Notatki'
import { SzczegolyDokumentu } from './SzczegolyDokumentu'
import { OdmowaSerwera, WyborOkresu, naEnter, pamiec, tekstBledu, useOkresObrotu, useZapis } from './wspolne'

export type RodzajOkna = 'wplata' | 'faktura' | 'wz' | 'otwarcie' | 'druk' | 'ustawienia'
/** Zakładka okna salda otwarcia (D13). */
export type ZakladkaOtwarcia = 'zalegle' | 'kwota'
/**
 * Okno do otwarcia nad kartą (dostarcza je moduł). `karta` — aktualny stan klienta
 * (domyślne formy, terminy, dokumenty do wskazania); `ksiega`/`dokumentId` —
 * gdy biuro zaczęło od konkretnej księgi lub dokumentu; `zakladka` — okno salda otwarcia.
 */
export type Okno = { rodzaj: RodzajOkna; karta: Karta; ksiega?: Ksiega; dokumentId?: string; zakladka?: ZakladkaOtwarcia }

const KLUCZ_WIDOKU = 'protrima.rozrachunki.karta.widok'
/** Co pokazuje lista dokumentów; na start to, za co klient jeszcze nie zapłacił. */
type Widok = 'doZaplaty' | 'fv' | 'wz' | 'wszystkie'
const WIDOKI: Array<[Widok, string]> = [['doZaplaty', 'Niezapłacone'], ['fv', 'Faktury'], ['wz', 'WZ'], ['wszystkie', 'Wszystkie']]
const czytajWidok = (): Widok => { const v = pamiec.czytaj(KLUCZ_WIDOKU); return WIDOKI.some(([w]) => w === v) ? v as Widok : 'doZaplaty' }
const KLUCZ_NIELICZONE = 'protrima.rozrachunki.karta.pokazNieliczone'

/** Data w wierszu księgi: w bieżącym roku krótko (27.10), inaczej pełna. */
const dataWiersza = (iso: string | null, rok: string) => (!iso ? '—' : iso.slice(0, 4) === rok ? dataPl(iso).slice(0, 5) : dataPl(iso))

/**
 * Karta klienta: ile jest winien i od kiedy, za co (jedna lista faktur i WZ), jak zmieniał się
 * dług (historia konta jak wyciąg z banku) i co z nim ustalono. Salda liczy serwer — zawsze za
 * całość; okres dotyczy tylko sprzedaży (kg i obrót). Rzadkie czynności są pod „Więcej”.
 */
export function KartaKlienta({ clientId, onWroc, onOtworz, nazwa, wersja = 0, okres: okresZListy, onOkres, fokusNaStart }: {
  clientId: string; onWroc: () => void; onOtworz: (d: Okno) => void
  /** Nazwa z listy — w nagłówku, zanim karta się wczyta. */
  nazwa?: string
  /** Zmiana wartości odświeża kartę (np. po zapisie w oknie modułu). */
  wersja?: number
  /** Okres obrotu i kg wspólny z listą (moduł); bez niego karta pamięta własny wybór pod tym samym kluczem. */
  okres?: WyborOkresuObrotu
  onOkres?: (w: WyborOkresuObrotu) => void
  /** Karta otwarta z „+ Kontrahent” — po wczytaniu fokus na „Wprowadź saldo otwarcia” (albo na nazwę). */
  fokusNaStart?: boolean
}) {
  const [okresWlasny, setOkresWlasny] = useOkresObrotu()
  const okres = okresZListy ?? okresWlasny
  const ustawOkres = onOkres ?? setOkresWlasny
  const dzis = dzisIso()
  // Zły własny zakres (brak daty, „do” przed „od”) — liczy dalej ostatni poprawny okres, bez zapytania.
  const [okresOk, setOkresOk] = useState<WyborOkresuObrotu>(() => (bladZakresu(okres) ? { okres: 'miesiac', od: '', do: '' } : okres))
  useEffect(() => { if (!bladZakresu(okres)) setOkresOk(okres) }, [okres])
  const z = zakresObrotu(okresOk, dzis)
  const res = useApi(() => rozliczeniaApi.karta(clientId, '', '', z.od, z.do).then(mapujKarte), [clientId, wersja, z.od, z.do])
  const k = res.data
  const odswiez = () => { void res.refetch() }
  const [widok, setWidokStan] = useState<Widok>(czytajWidok)
  const [wiecej, setWiecej] = useState(false)
  const wiecejRef = useRef<HTMLButtonElement>(null)
  const [nieliczone, setNieliczoneStan] = useState(() => pamiec.czytaj(KLUCZ_NIELICZONE) === '1')
  const [dokument, setDokument] = useState<{ id: string; wpiszKwote?: boolean } | null>(null)
  const [usunWplate, setUsunWplate] = useState<Wplata | null>(null)

  const setWidok = (v: Widok) => { setWidokStan(v); pamiec.zapisz(KLUCZ_WIDOKU, v === 'doZaplaty' ? null : v) }
  const setNieliczone = (v: boolean) => { setNieliczoneStan(v); pamiec.zapisz(KLUCZ_NIELICZONE, v ? '1' : null) }
  const otworz = (rodzaj: RodzajOkna, extra: Partial<Okno> = {}) => { if (k) onOtworz({ rodzaj, karta: k, ...extra }) }
  // Okno z menu oddaje fokus przyciskowi „Więcej” — pozycja menu już wtedy nie istnieje.
  const zMenu = (rodzaj: RodzajOkna) => () => { wiecejRef.current?.focus(); otworz(rodzaj) }
  const liczbaNieliczonych = k ? k.dokumenty.wz.filter(d => d.nieLicz).length : 0

  // Po „+ Kontrahent”: fokus w karcie (nie z powrotem na komendzie) — na saldzie otwarcia, gdy go brak.
  const startRef = useRef<HTMLButtonElement>(null)
  const nazwaRef = useRef<HTMLHeadingElement>(null)
  const fokusZrobiony = useRef(false)
  useEffect(() => {
    if (!fokusNaStart || !k || fokusZrobiony.current) return
    fokusZrobiony.current = true
    ;(startRef.current ?? nazwaRef.current)?.focus()
  }, [fokusNaStart, k])

  const naglowek = k?.klient.nazwa || nazwa || ''
  return (
    <div className="rr rr-karta">
      <div className="rr-karta-h">
        <button type="button" className="btn" onClick={onWroc} data-tip="Esc"><ArrowLeft size={15} />Wróć do listy</button>
        <div className="rr-karta-id">
          <h2 className="rr-karta-nazwa" title={naglowek} ref={nazwaRef} tabIndex={-1}>{naglowek}</h2>
          {k && (
            <div className="rr-karta-meta">
              <span>{k.klient.nip ? `NIP ${k.klient.nip}` : 'bez NIP'}</span>
              <span>Waluta: <b>{k.klient.waluta}</b></span>
              <span>{`Termin FV: ${dni(k.klient.terminFv)}${k.klient.formaFv !== 'przelew' ? `, ${FORMA_SLOWEM[k.klient.formaFv] ?? k.klient.formaFv}` : ''}`}</span>
              <span>{`WZ: ${opisPlatnosci(k.klient.formaWz, k.klient.terminWz)}`}</span>
            </div>
          )}
        </div>
        <div className="rr-karta-akcje">
          <button type="button" className="btn primary" disabled={!k} onClick={() => otworz('wplata')}>Wpisz wpłatę</button>
          <button type="button" className="btn" disabled={!k} onClick={() => otworz('druk')}><Printer size={15} />Drukuj saldo</button>
          <button ref={wiecejRef} type="button" className="btn" disabled={!k} aria-haspopup="menu" aria-expanded={wiecej} onClick={() => setWiecej(v => !v)}>Więcej<ChevronDown size={15} /></button>
          {wiecej && wiecejRef.current && (
            <Menu anchor={wiecejRef.current} align="right" onClose={() => setWiecej(false)} items={[
              { label: 'Dodaj fakturę', icon: <FilePlus2 size={15} />, onSelect: zMenu('faktura') },
              { label: 'Dodaj WZ spoza systemu', icon: <FilePlus2 size={15} />, onSelect: zMenu('wz') },
              { sep: true },
              { label: 'Saldo otwarcia', icon: <Scale size={15} />, onSelect: zMenu('otwarcie') },
              { label: 'Ustawienia klienta', icon: <Settings2 size={15} />, onSelect: zMenu('ustawienia') },
            ]} />
          )}
        </div>
      </div>

      {res.error && (
        <div className="note crit" role="alert"><FlagIcon level="crit" size={15} />
          <div><b>Nie udało się wczytać karty klienta:</b> {res.error} <button type="button" className="btn sm" onClick={odswiez}>Spróbuj ponownie</button></div>
        </div>
      )}
      {!k && res.loading && <SzkieletBloku linie={6} opis="Wczytywanie karty klienta…" />}

      {k && (
        <>
          <Notatka clientId={clientId} notatka={k.klient.notatka} />
          {k.klient.walutaPodpowiedz && (
            <div className="note info"><FlagIcon level="info" size={15} />
              <div>NIP wskazuje na rozliczenia w <b>{k.klient.walutaPodpowiedz}</b>, a ustawiona jest <b>{k.klient.waluta}</b>. Jeśli to pomyłka — zmień walutę w <button type="button" className="rr-link" onClick={() => otworz('ustawienia')}>Ustawieniach</button>.</div>
            </div>
          )}
          {k.klient.wylaczony && <Wylaczony clientId={clientId} nazwa={k.klient.nazwa} onZmiana={odswiez} />}
          {!k.rozliczeniaOtwarte && !k.klient.wylaczony && (
            <div className="note warn rr-nieotwarte"><FlagIcon level="warn" size={15} />
              <div><b>Saldo nie drukuje się jeszcze na WZ ani w papierach kursu — wprowadź saldo otwarcia (może być 0).</b>{' '}
                Wpisz zaległe dokumenty albo jedną kwotę z arkusza; klient, który nic nie jest winien, ma 0.{' '}
                <button ref={startRef} type="button" className="btn sm" onClick={() => otworz('otwarcie')}><Scale size={14} />Wprowadź saldo otwarcia</button></div>
            </div>
          )}
          <Fakty k={k} />
          {k.innaWaluta.length > 0 && (
            <div className="note warn"><FlagIcon level="warn" size={15} />
              <div><b>Pominięte w saldzie — w innej walucie niż {k.klient.waluta} ({k.innaWaluta.length}):</b>{' '}
                {k.innaWaluta.map(d => `${d.numer} z ${dataPl(d.data)} — ${kwota(d.kwota, d.waluta)}`).join('; ')}. Bez przeliczania kursów: popraw walutę dokumentu albo kontrahenta.</div>
            </div>
          )}

          <div className="rr-uklad">
            <div className="rr-kol">
              <Dokumenty k={k} widok={widok} setWidok={setWidok} nieliczone={nieliczone} rok={dzis.slice(0, 4)}
                przelacznik={liczbaNieliczonych > 0 && widok !== 'doZaplaty' && widok !== 'fv' && (
                  <label className="rr-przel" data-tip="WZ oznaczone „nie licz do rozrachunków” — poza długiem, obrotem i kg">
                    <input type="checkbox" className="cbx" checked={nieliczone} onChange={e => setNieliczone(e.target.checked)} />{`Pokaż nieliczone (${liczbaNieliczonych})`}
                  </label>
                )}
                onDokument={(d, ks) => (d.otwarcie ? otworz('otwarcie', { ksiega: ks, zakladka: 'kwota' }) : setDokument({ id: d.id }))}
                onWpiszKwote={d => setDokument({ id: d.id, wpiszKwote: true })} onBezCen={id => setDokument({ id })} onOdswiez={odswiez} />
              <Konto k={k} rok={dzis.slice(0, 4)} onUsun={setUsunWplate} onDokument={id => setDokument({ id })} />
            </div>
            <div className="rr-kol">
              <section className="box rr-panel rr-fvwz" aria-label="Faktury i WZ w okresie">
                <div className="rr-panel-h"><h3>Sprzedaż</h3></div>
                <div className="rr-panel-b">
                  <WyborOkresu wybor={okres} onChange={ustawOkres} dzis={dzis} opis={opisOkresu(okres, dzis, k.start)} />
                  <Podzial fv={k.ksiegi.fv.kg} wz={k.ksiegi.wz.kg} />
                  <div className="rr-obrot"><span>Obrót brutto</span><b className="tnum">{kwota(k.obrot, k.klient.waluta)}</b></div>
                </div>
              </section>
              <Notatki clientId={clientId} wpisy={k.dziennik} onZmiana={odswiez} />
            </div>
          </div>
          <HistoriaZmianKlienta clientId={clientId} karta={k} />
        </>
      )}

      {dokument && k && (
        <SzczegolyDokumentu key={dokument.id} dokId={dokument.id} wpiszKwote={dokument.wpiszKwote} waluta={k.klient.waluta} start={k.start}
          terminFv={k.klient.terminFv} onClose={() => setDokument(null)}
          onZmiana={() => { setDokument(null); odswiez() }}
          onWplata={d => { setDokument(null); otworz('wplata', { ksiega: d.ksiega, dokumentId: d.id }) }} />
      )}
      {usunWplate && k && (
        <UsunWplate w={usunWplate} waluta={k.klient.waluta} onClose={() => setUsunWplate(null)} onUsunieto={() => { setUsunWplate(null); odswiez() }} />
      )}
    </div>
  )
}

/** Stała notatka o kliencie („płaci w piątki”, „limit 20 000 €”) — edycja w miejscu, zapis po wyjściu z pola. */
function Notatka({ clientId, notatka }: { clientId: string; notatka: string }) {
  const app = useApp()
  const [v, setV] = useState(notatka)
  const [zapisana, setZapisana] = useState(notatka)
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const cofnij = useRef(false)
  const pole = useRef<HTMLInputElement>(null)
  // Nowa notatka z serwera (zmiana z innego stanowiska) — pole przejmuje ją, o ile biuro właśnie w nim nie pisze.
  useEffect(() => {
    setZapisana(notatka)
    if (document.activeElement !== pole.current) setV(notatka)
  }, [notatka])

  const zapisz = async () => {
    if (cofnij.current) { cofnij.current = false; return }
    const nowa = v.trim()
    if (nowa === zapisana || busy) return
    setBusy(true); setBlad(null)
    try {
      await rozliczeniaApi.ustawKlienta(clientId, { notatka: nowa })
      setZapisana(nowa); setV(nowa)
      app.toast({ kind: 'ok', title: nowa ? 'Notatka o kliencie zapisana' : 'Notatka o kliencie usunięta', detail: nowa || undefined })
    } catch (e) {
      setBlad(tekstBledu(e, 'Nie udało się zapisać notatki'))
    } finally { setBusy(false) }
  }
  return (
    <div className="rr-notatka-w">
      <label className="rr-notatka" data-tip="Stała notatka o kliencie — zapisuje się po wyjściu z pola (Enter), Esc cofa zmianę">
        <StickyNote size={16} /><span className="rr-notatka-l">Notatka o kliencie</span>
        <input ref={pole} className={`field${blad ? ' invalid' : ''}`} value={v} onChange={e => setV(e.target.value)} onBlur={() => void zapisz()}
          aria-label="Notatka o kliencie"
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
            else if (e.key === 'Escape') { e.stopPropagation(); setV(zapisana); setBlad(null); cofnij.current = true; e.currentTarget.blur(); cofnij.current = false }
          }} />
        {busy && <span className="muted">Zapisuję…</span>}
      </label>
      {blad && <div className="crit-ink rr-pole-blad" role="alert">Nie zapisano notatki: {blad} — popraw i wyjdź z pola, żeby spróbować ponownie.</div>}
    </div>
  )
}

/** Cztery fakty o kliencie: ile winien, ile po terminie, kiedy następny termin, jak zwykle płaci. */
function Fakty({ k }: { k: Karta }) {
  const w = k.klient.waluta, { fv, wz } = k.ksiegi
  const winien = fv.doZaplaty + wz.doZaplaty, nadplata = fv.nadplata + wz.nadplata
  const poTerminie = k.saldo.poTerminieFv + k.saldo.poTerminieWz
  const naj = najblizszyTermin(k)
  const j = k.jakPlaci
  const wiersz = (nazwa: string, x: number, minus = 0) => (
    <span className="rr-rozb"><span>{nazwa}</span><b className="tnum">{znakSalda(x) > 0 ? kwota(x, w) : znakSalda(minus) > 0 ? <span className="ok-ink">{kwotaDlugu(-minus, w)}</span> : 'nic'}</b></span>
  )
  return (
    <div className="box rr-naj" role="group" aria-label="Najważniejsze o kliencie">
      <div className="rr-sum">
        <span className="k">{znakSalda(winien) <= 0 && znakSalda(nadplata) > 0 ? 'Klient ma nadpłatę' : 'Klient jest winien'}</span>
        {znakSalda(winien) > 0 ? <span className="v">{kwota(winien, w)}</span>
          : znakSalda(nadplata) > 0 ? <span className="v ok-ink">{kwota(nadplata, w)}</span> : <span className="v rr-nic">nic</span>}
        <span className="rr-rozb-w">{wiersz('faktury', fv.doZaplaty, fv.nadplata)}{wiersz('WZ', wz.doZaplaty, wz.nadplata)}</span>
        {k.fvBezKwoty > 0 && <span className="s warn-ink">faktury bez kwoty: {k.fvBezKwoty}, dług jest większy</span>}
      </div>
      <div className="rr-sum">
        <span className="k">Z tego po terminie</span>
        {znakSalda(poTerminie) > 0 ? <span className="v crit-ink">{kwota(poTerminie, w)}</span> : <span className="v rr-nic">nic</span>}
        {znakSalda(poTerminie) > 0 && <>
          <span className="rr-rozb-w">{wiersz('faktury', k.saldo.poTerminieFv)}{wiersz('WZ', k.saldo.poTerminieWz)}</span>
          <span className="s">najdłużej {dni(Math.max(k.saldo.najstarszaDniFv, k.saldo.najstarszaDniWz))}</span>
        </>}
      </div>
      <div className="rr-sum">
        <span className="k">Najbliższy termin</span>
        {naj ? <span className="v">{naj.dni === 0 ? 'dziś' : naj.dni === 1 ? 'jutro' : dataPl(naj.data).slice(0, 5)}</span> : <span className="v rr-nic">brak</span>}
        {naj && <span className="s">{kwota(naj.kwota, w)}{naj.dni > 1 ? `, za ${dni(naj.dni)}` : ''}</span>}
      </div>
      <div className="rr-sum">
        <span className="k">Jak zwykle płaci</span>
        {j ? <span className="v">{j.dni === 0 ? 'w terminie' : `${dni(Math.abs(j.dni))} ${j.dni > 0 ? 'po terminie' : 'przed terminem'}`}</span> : <span className="v rr-nic">jeszcze nie wiadomo</span>}
        <span className="s">{j ? `średnio, ostatnie zapłacone: ${j.zIlu}` : 'pokaże się po 3 zapłaconych dokumentach'}</span>
      </div>
    </div>
  )
}

/** Klient wyłączony z rozrachunków (D1) — wyraźnie na karcie, z przywróceniem jednym kliknięciem. */
function Wylaczony({ clientId, nazwa, onZmiana }: { clientId: string; nazwa: string; onZmiana: () => void }) {
  const app = useApp()
  const { busy, blad, zapisz } = useZapis('Nie udało się przywrócić kontrahenta')
  const przywroc = () => void zapisz(async () => {
    await rozliczeniaApi.ustawWylaczenie(clientId, false)
    app.toast({ kind: 'ok', title: `${nazwa} wraca do rozrachunków`, detail: 'jest znów na liście, saldo drukuje się na WZ' })
    onZmiana()
  })
  return (
    <div className="note warn" role="status"><FlagIcon level="warn" size={15} />
      <div><b>Wyłączony z rozrachunków.</b> Nie ma go na liście ani w sumach, saldo nie drukuje się na WZ ani w papierach kursu. Dokumenty dalej się zapisują.{' '}
        <button type="button" className="btn sm" disabled={busy} onClick={przywroc}>{busy ? 'Przywracam…' : 'Przywróć do rozrachunków'}</button>
        <OdmowaSerwera blad={blad} /></div>
    </div>
  )
}

const KOLUMNY_KSIEGI = 9

/** Strzałki, Home i End przesuwają po wierszach tej samej księgi, Enter/spacja otwiera dokument. */
function naWierszu(e: React.KeyboardEvent<HTMLTableRowElement>, otworz: () => void) {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); otworz(); return }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  const wiersze = [...(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('tr[data-numer]') ?? [])]
  const i = wiersze.indexOf(e.currentTarget)
  const cel = e.key === 'Home' ? 0 : e.key === 'End' ? wiersze.length - 1 : e.key === 'ArrowDown' ? Math.min(i + 1, wiersze.length - 1) : Math.max(i - 1, 0)
  wiersze[cel]?.focus()
}

/** Faktury i WZ na jednej liście. Niezapłacone od najstarszych (te trzeba ściągnąć), reszta od najnowszych. */
function Dokumenty({ k, widok, setWidok, nieliczone, rok, przelacznik, onDokument, onWpiszKwote, onBezCen, onOdswiez }: {
  k: Karta; widok: Widok; setWidok: (w: Widok) => void; nieliczone: boolean; rok: string; przelacznik: React.ReactNode
  onDokument: (d: Dok, ks: Ksiega) => void; onWpiszKwote: (d: Dok) => void; onBezCen: (id: string) => void; onOdswiez: () => void
}) {
  const w = k.klient.waluta, sym = symbolWaluty(w)
  const wszystkie = useMemo(() => (['fv', 'wz'] as Ksiega[]).flatMap(ks => k.dokumenty[ks].map(d => ({ d, ks }))), [k])
  const czeka = ({ d }: { d: Dok }) => d.bezKwoty || (!d.nieLicz && !d.korekta && znakSalda(d.zostalo) > 0)
  const docs = useMemo(() => wszystkie
    .filter(x => (widok === 'doZaplaty' ? czeka(x) : (widok === 'wszystkie' || x.ks === widok) && (nieliczone || !x.d.nieLicz)))
    .sort((a, b) => a.d.data.localeCompare(b.d.data) * (widok === 'doZaplaty' ? 1 : -1)), [wszystkie, widok, nieliczone])
  const bezCen = widok === 'fv' ? [] : k.czekaNaCeny
  const ile: Partial<Record<Widok, number>> = { doZaplaty: wszystkie.filter(czeka).length + k.czekaNaCeny.length }
  // Jeden wiersz w kolejności Tab (jak na liście klientów) — Tab nie przechodzi przez całą historię.
  const [kursor, setKursor] = useState<string | null>(null)
  const ids = [...bezCen.map(c => c.id), ...docs.map(x => x.d.id)]
  const aktywny = kursor && ids.includes(kursor) ? kursor : ids[0]
  const tab = (id: string) => (id === aktywny ? 0 : -1)
  return (
    <section className="box rr-panel rr-ksiega" aria-label="Dokumenty klienta">
      <div className="rr-panel-h">
        <h3>Faktury i WZ</h3>
        {przelacznik}
        <div className="seg" role="group" aria-label="Które dokumenty">
          {WIDOKI.map(([v, t]) => <button key={v} type="button" aria-pressed={widok === v} onClick={() => setWidok(v)}>{t}{ile[v] != null && <span className="count">{ile[v]}</span>}</button>)}
        </div>
      </div>
      {k.fvBezKwoty > 0 && <div className="rr-bezkw"><span>Faktury z papierów wyjazdu czekają na kwotę.</span><ZSubiekta onOdswiez={onOdswiez} /></div>}
      <div className="rr-przewin">
        <table className="tbl rr-tbl rr-dok-tbl" aria-label="Faktury i WZ">
          <thead><tr>
            <th>Data</th><th>Rodzaj</th><th>Numer</th><th className="num">Kwota {sym}</th><th className="num">Zapłacił {sym}</th><th className="num">Zostało {sym}</th>
            <th>Termin</th><th>Stan</th><th>Uwagi</th>
          </tr></thead>
          <tbody>
            {bezCen.map(c => (
              <tr key={c.id} className="row click rr-bez-cen" data-numer={c.numer} tabIndex={tab(c.id)} onFocus={() => setKursor(c.id)} onClick={() => onBezCen(c.id)}
                onKeyDown={e => naWierszu(e, () => onBezCen(c.id))} aria-label={`${c.numer}, czeka na ceny`}>
                <td className="tnum" title={dataPl(c.data)}>{dataWiersza(c.data, rok)}</td>
                <td>WZ</td>
                <td className="code id-no">{c.numer}</td>
                <td className="num faint">—</td><td className="num faint">—</td><td className="num faint">—</td>
                <td className="faint">—</td>
                <td><span className="tag warn">czeka na ceny</span></td>
                <td className="rr-uwagi muted" title="WZ wejdzie do długu, gdy dostanie ceny">bez kwoty, dopóki nie ma cen</td>
              </tr>
            ))}
            {docs.map(({ d, ks }) => {
              const p = { d, rok, ks, tabIndex: tab(d.id), onFocus: () => setKursor(d.id) }
              return d.korekta ? <WierszKorekty key={d.id} {...p} waluta={w} onOtworz={() => onDokument(d, ks)} />
                : d.bezKwoty ? <WierszBezKwoty key={d.id} {...p} powod={k.subiekt[d.id]} onWpisz={() => onWpiszKwote(d)} />
                  : <WierszDokumentu key={d.id} {...p} waluta={w} start={k.start} onOtworz={() => onDokument(d, ks)} />
            })}
            {ids.length === 0 && (
              <tr><td colSpan={KOLUMNY_KSIEGI} className="docs-empty">
                {widok !== 'doZaplaty' ? 'Brak dokumentów.'
                  : wszystkie.length > 0 ? <>Wszystko zapłacone. <button type="button" className="btn sm" onClick={() => setWidok('wszystkie')}>Pokaż wszystkie</button></>
                    : <>Brak dokumentów od {dataPl(k.start)}. Wycenione WZ i faktury z wyjazdów pojawią się tu same.</>}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

const rodzajDok = (ks: Ksiega) => (ks === 'wz' ? 'WZ' : 'Faktura')
const BEZ_VAT = 'bez VAT — sprawdź wycenę'

function WierszDokumentu({ d, ks, waluta, start, rok, tabIndex, onFocus, onOtworz }: {
  d: Dok; ks: Ksiega; waluta: string; start: string; rok: string; tabIndex: number; onFocus: () => void; onOtworz: () => void
}) {
  const st = etykietaStanu(d.stan)
  // Pigułka bez dopisku „· częściowo” — ten idzie do drugiej linii, żeby kolumna Stan była wąska.
  const pig = etykietaStanu({ ...d.stan, czesciowo: false })
  const zaplacony = d.stan.kod === 'zaplacony'
  const poTerminie = d.stan.kod === 'po_terminie'
  const tip = d.otwarcie ? 'Saldo otwarcia — stan z arkusza na dzień startu; kliknij, żeby zmienić'
    : d.nieLicz ? `Nie liczona do rozrachunków${d.nieLiczPowod ? ` — ${d.nieLiczPowod}` : ''}; kliknij, żeby cofnąć`
      : d.zalegly ? 'Wpisany jako zaległy dokument — wpłatę można przypiąć do niego' : undefined
  return (
    <tr className={`row click${zaplacony ? ' closed' : ''}${d.otwarcie ? ' rr-otwarcie' : ''}${d.nieLicz ? ' rr-nieliczona' : ''}`} data-numer={d.numer} tabIndex={tabIndex}
      onFocus={onFocus} onClick={onOtworz} onKeyDown={e => naWierszu(e, onOtworz)}
      aria-label={`${d.numer}, ${kwota(d.kwota, waluta)}, ${st.tekst}`} data-tip={tip}>
      <td className="tnum" title={dataPl(d.data)}>{dataWiersza(d.data, rok)}</td>
      <td>{rodzajDok(ks)}</td>
      <td className={d.otwarcie ? 'rr-otwarcie-nr' : 'code id-no'}>{d.numer}
        {/* W komórce numeru, nie w Uwagach — ostrzeżenie nie może wpaść do ucinanej kolumny. */}
        {d.brakVat && <span className="tag warn rr-vat" role="img" aria-label={BEZ_VAT} data-tip={BEZ_VAT}><AlertTriangle size={13} /></span>}
        {d.zalegly && d.data < start && <span className="tag outline rr-znacznik">sprzed startu</span>}
      </td>
      <td className="num">{kwotaBezWaluty(d.kwota)}</td>
      {d.nieLicz
        ? <><td className="num faint">—</td><td className="num faint">—</td></>
        : <>
            <td className="num">{kwotaBezWaluty(d.zaplacono)}</td>
            <td className={`num${poTerminie ? ' crit-ink' : znakSalda(d.zostalo) === 0 ? ' faint' : ''}`}>{kwotaBezWaluty(d.zostalo)}</td>
          </>}
      <td className="tnum" title={d.termin ? dataPl(d.termin) : undefined}>{dataWiersza(d.termin, rok)}</td>
      <td className="rr-stan">
        <span className={`tag ${KLASA_TONU[pig.ton]}`}>{pig.tekst}</span>
        {d.stan.czesciowo && <span className="rr-stan-2">częściowo</span>}
        {d.zamkniety && <span className="rr-stan-2" title="Data zamknięcia (ostatnia wpłata)">zamknięta {dataWiersza(d.zamkniety, rok)}</span>}
      </td>
      <td className="rr-uwagi" title={(d.nieLicz ? d.nieLiczPowod : d.uwagi) || undefined}>{d.nieLicz ? d.nieLiczPowod : d.uwagi}</td>
    </tr>
  )
}

/** FV z papierów kursu czekająca na kwotę (D4): zamiast kwoty — „Wpisz kwotę” (otwiera szczegóły z polem kwoty). */
function WierszBezKwoty({ d, ks, rok, powod, tabIndex, onFocus, onWpisz }: {
  /** Dlaczego kwota nie przyszła z Subiekta. */
  powod?: string
  d: Dok; ks: Ksiega; rok: string; tabIndex: number; onFocus: () => void; onWpisz: () => void
}) {
  const opis = [powod ? `Subiekt: ${powod}` : 'z papierów kursu', d.kg != null ? kilogramy(d.kg) : ''].filter(Boolean).join(' · ')
  return (
    <tr className="row click rr-bez-kwoty" data-numer={d.numer} tabIndex={tabIndex} onFocus={onFocus} onClick={onWpisz}
      onKeyDown={e => naWierszu(e, onWpisz)} aria-label={`${d.numer}, czeka na kwotę`}
      data-tip="Faktura z papierów kursu — wpisz kwotę z Subiekta, wtedy wejdzie do salda">
      <td className="tnum" title={dataPl(d.data)}>{dataWiersza(d.data, rok)}</td>
      <td>{rodzajDok(ks)}</td>
      <td className="code id-no">{d.numer}</td>
      <td className="num"><button type="button" className="btn sm primary rr-wpisz" tabIndex={-1}
        onClick={e => { e.stopPropagation(); onWpisz() }}>Wpisz kwotę</button></td>
      <td className="num faint">—</td><td className="num faint">—</td>
      <td className="faint">—</td>
      <td className="rr-stan"><span className="tag warn">czeka na kwotę</span></td>
      <td className="rr-uwagi muted" title={d.uwagi || opis}>{d.uwagi || opis}</td>
    </tr>
  )
}

/**
 * Faktura korygująca: kwota ujemna, bez „zapłacono/zostało” (sama zmniejsza inne
 * dokumenty księgi), w kolumnie Stan — co zmniejszyła. Klik → szczegóły z usuwaniem.
 */
function WierszKorekty({ d, ks, waluta, rok, tabIndex, onFocus, onOtworz }: {
  d: Dok; ks: Ksiega; waluta: string; rok: string; tabIndex: number; onFocus: () => void; onOtworz: () => void
}) {
  const co = d.rozliczyla.map(r => numerZSeria(r.numer, ks)).join(', ')
  return (
    <tr className="row click rr-korekta" data-numer={d.numer} tabIndex={tabIndex} onFocus={onFocus} onClick={onOtworz}
      onKeyDown={e => naWierszu(e, onOtworz)} aria-label={`${d.numer}, korekta ${kwota(d.kwota, waluta)}`}
      data-tip="Faktura korygująca — zmniejsza dług w księdze; kliknij, żeby zobaczyć szczegóły albo usunąć">
      <td className="tnum" title={dataPl(d.data)}>{dataWiersza(d.data, rok)}</td>
      <td>{rodzajDok(ks)}</td>
      <td className="code id-no">{d.numer}</td>
      <td className="num">{kwotaBezWaluty(d.kwota)}</td>
      <td className="num faint">—</td><td className="num faint">—</td>
      <td className="faint">—</td>
      <td className="rr-stan">
        <span className="tag neutral">korekta</span>
        <span className="rr-stan-2">{co ? `zmniejszyła ${co}` : 'nadpłata w księdze'}</span>
      </td>
      <td className="rr-uwagi" title={d.uwagi || undefined}>{d.uwagi}</td>
    </tr>
  )
}

/** Data i godzina wpisu historii w czasie lokalnym: `10.11.2026 15:05`. */
function czasWpisu(iso: string): string {
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return iso
  const p = (x: number) => String(x).padStart(2, '0')
  return `${p(t.getDate())}.${p(t.getMonth() + 1)}.${t.getFullYear()} ${p(t.getHours())}:${p(t.getMinutes())}`
}

/**
 * Historia zmian klienta (spec 11): każda zmiana kwoty, wpłaty, salda otwarcia
 * i ustawień, także usunięte wpłaty i faktury — z kim, kiedy i powodem.
 * Zwinięta na starcie; wczytuje się dopiero po rozwinięciu i odświeża razem z kartą.
 */
function HistoriaZmianKlienta({ clientId, karta }: { clientId: string; karta: Karta }) {
  const [otwarta, setOtwarta] = useState(false)
  return (
    <section className="box rr-panel rr-historia" aria-label="Historia zmian klienta">
      <div className="rr-panel-h">
        <h3>
          <button type="button" className="rr-rozwin" aria-expanded={otwarta} onClick={() => setOtwarta(o => !o)}>
            <ChevronRight size={16} className="rr-rozwin-ikona" /><History size={16} />Historia zmian
            <small>kwoty, wpłaty, salda otwarcia, ustawienia — także usunięte</small>
          </button>
        </h3>
      </div>
      {otwarta && <ListaHistorii clientId={clientId} karta={karta} />}
    </section>
  )
}

function ListaHistorii({ clientId, karta }: { clientId: string; karta: Karta }) {
  // `karta` w zależnościach: po każdym zapisie karta wczytuje się na nowo — historia też.
  const res = useApi(() => rozliczeniaApi.historiaZmian(clientId).then(mapujHistorieZmian), [clientId, karta])
  const h = res.data
  if (res.error) {
    return (
      <div className="note crit" role="alert"><FlagIcon level="crit" size={15} />
        <div><b>Nie udało się wczytać historii zmian:</b> {res.error} <button type="button" className="btn sm" onClick={() => void res.refetch()}>Spróbuj ponownie</button></div>
      </div>
    )
  }
  if (!h) return <SzkieletBloku linie={3} opis="Wczytywanie historii zmian…" />
  if (!h.wpisy.length) {
    return <Pusto tytul="Brak zmian">Tu pojawi się każda zmiana kwoty, wpłaty, salda otwarcia i ustawień klienta — z tym, kto i dlaczego ją zrobił.</Pusto>
  }
  return (
    <div className="rr-przewin">
      <table className="tbl rr-tbl rr-dok-tbl rr-hist-tbl" aria-label="Historia zmian">
        <thead><tr><th>Kiedy</th><th>Kto</th><th>Czego dotyczy</th><th>Zmiana</th><th>Powód</th></tr></thead>
        <tbody>{h.wpisy.map(w => (
          <tr key={w.id} className={`row${w.usuniete ? ' rr-usuniete' : ''}`} data-id={w.id}>
            <td className="tnum">{czasWpisu(w.kiedy)}</td>
            <td className="muted">{w.kto || '—'}</td>
            <td><span className="rr-hist-czego">{w.czego}</span>
              {w.usuniete && <span className="tag crit rr-hist-tag">{w.akcja === 'anulowano' ? 'anulowana' : 'usunięte'}</span>}</td>
            <td className="rr-hist-opis">{w.opis}</td>
            <td className="rr-hist-powod">{w.powod || <span className="faint">—</span>}</td>
          </tr>
        ))}</tbody>
      </table>
      {h.wiecej && <p className="muted rr-hist-wiecej">Pokazano {h.wpisy.length} najnowszych zmian.</p>}
    </div>
  )
}

/** Tyle ruchów od razu; starsze po kliknięciu. */
const ILE_RUCHOW = 12

/** Historia konta jak wyciąg z banku: co się stało i ile klient był winien po każdej zmianie. */
function Konto({ k, rok, onUsun, onDokument }: { k: Karta; rok: string; onUsun: (w: Wplata) => void; onDokument: (id: string) => void }) {
  const w = k.klient.waluta
  const { ruchy, naPoczatku } = useMemo(() => historiaKonta(k), [k])
  const [calosc, setCalosc] = useState(false)
  const widoczne = calosc ? ruchy : ruchy.slice(0, ILE_RUCHOW)
  return (
    <section className="box rr-panel rr-ruchy" aria-label="Historia konta">
      <div className="rr-panel-h"><h3>Historia konta</h3><span className="muted">najnowsze na górze</span></div>
      {ruchy.length === 0 ? <Pusto tytul="Jeszcze nic się nie wydarzyło">Tu będzie każda faktura, WZ i wpłata, a obok dług po każdej zmianie.</Pusto> : (
        <div className="rr-przewin">
          <table className="tbl rr-tbl rr-dok-tbl" aria-label="Historia konta">
            <thead><tr><th>Data</th><th>Co się stało</th><th>Szczegóły</th><th className="num">Zmiana</th><th className="num">Dług po zmianie</th><th /></tr></thead>
            <tbody>
              {widoczne.map(r => <WierszRuchu key={r.id} r={r} k={k} rok={rok} onUsun={onUsun} onDokument={onDokument} />)}
              {widoczne.length === ruchy.length && znakSalda(naPoczatku) !== 0 && (
                <tr className="row"><td /><td>Stan na początku</td><td /><td /><td className={`num${znakSalda(naPoczatku) < 0 ? ' ok-ink' : ''}`}>{kwotaDlugu(naPoczatku, w)}</td><td /></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {ruchy.length > widoczne.length && <div className="rr-panel-b"><button type="button" className="btn sm" onClick={() => setCalosc(true)}>Pokaż wszystkie ({ruchy.length})</button></div>}
    </section>
  )
}

function WierszRuchu({ r, k, rok, onUsun, onDokument }: { r: Ruch; k: Karta; rok: string; onUsun: (w: Wplata) => void; onDokument: (id: string) => void }) {
  const w = k.klient.waluta, p = r.wplata, d = r.dok
  const czesci = p ? czesciRozliczenia(p, w) : []
  return (
    <tr className="row" data-id={r.id}>
      <td className="tnum" title={dataPl(r.data)}>{dataWiersza(r.data, rok)}</td>
      <td>{p ? `Wpłata, ${FORMA_SLOWEM[p.forma] ?? p.forma}`
        : d!.otwarcie ? 'Saldo otwarcia' : <button type="button" className="rr-link" onClick={() => onDokument(d!.id)}>{d!.korekta ? `Korekta ${d!.numer}` : r.ksiega === 'wz' ? numerZSeria(d!.numer, 'wz') : `Faktura ${d!.numer}`}</button>}</td>
      <td className="rr-rozliczyla">{czesci.map((c, i) => <React.Fragment key={i}>{i > 0 && '; '}<span className="rr-nw">{c}</span></React.Fragment>)}
        {p?.uwagi && <span className="rr-stan-2">{p.uwagi}</span>}
        {p?.utworzyl && <span className="rr-stan-2">wpisał(a): {p.utworzyl}</span>}</td>
      <td className={`num${r.zmiana < 0 ? ' ok-ink' : ''}`}>{r.zmiana > 0 ? '+' : ''}{kwota(r.zmiana, w)}</td>
      <td className={`num rr-saldo${znakSalda(r.dlugPo) < 0 ? ' ok-ink' : ''}`}>{kwotaDlugu(r.dlugPo, w)}</td>
      <td className="r">{p && <button type="button" className="btn sm ghost icon danger" onClick={() => onUsun(p)} aria-label={`Usuń wpłatę ${kwota(p.kwota, w)} z ${dataPl(p.data)}`}
        data-tip="Usuń wpłatę (z powodem) — dług przeliczy się od nowa"><Trash2 size={15} /></button>}</td>
    </tr>
  )
}

function UsunWplate({ w, waluta, onClose, onUsunieto }: { w: Wplata; waluta: string; onClose: () => void; onUsunieto: () => void }) {
  const app = useApp()
  const [powod, setPowod] = useState('')
  const { busy, blad, zapisz } = useZapis('Nie udało się usunąć wpłaty')
  const ok = !!powod.trim()
  const usun = () => {
    if (!ok || busy) return
    void zapisz(async () => {
      await rozliczeniaApi.usunWplate(w.id, powod.trim())
      app.toast({ kind: 'ok', title: `Wpłata ${kwota(w.kwota, waluta)} usunięta`, detail: 'rozliczenie przeliczone od zera — dokumenty, które pokryła, wróciły do zapłaty' })
      onUsunieto()
    })
  }
  const r = rozliczyla(w, waluta)
  return (
    <Dialog title="Usuń wpłatę" icon={<Trash2 size={20} />} onClose={onClose}
      footer={<>
        <button type="button" className="btn" onClick={onClose}>Anuluj</button>
        <button type="button" className="btn primary danger" disabled={!ok || busy} onClick={usun} data-tip={ok ? undefined : 'Wpisz powód usunięcia'}>
          {busy ? 'Usuwam…' : 'Usuń wpłatę'}
        </button>
      </>}>
      <div className="rr-dlg-info"><b>{kwota(w.kwota, waluta)}</b> · {FORMA_SLOWEM[w.forma] ?? w.forma} · {dataPl(w.data)} · księga {w.ksiega === 'wz' ? 'WZ' : 'faktur'}
        {r && <div className="muted">rozliczyła: {r}</div>}</div>
      <label className="fld"><span className="label">Powód (obowiązkowy, trafi do historii)</span>
        <input className="field" value={powod} onChange={e => setPowod(e.target.value)} onKeyDown={naEnter(usun)} aria-label="Powód"
          data-autofocus /></label>
      <div className="note"><FlagIcon level="info" size={15} /><div>Wpłata zniknie z salda, ale zostanie w historii. Dokumenty, które pokryła, wrócą do zapłaty.</div></div>
      <OdmowaSerwera blad={blad} />
    </Dialog>
  )
}

