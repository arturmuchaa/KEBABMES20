import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Plus, Search, Trash2 } from 'lucide-react'
import { useApp, Dialog } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { useApi } from '@/hooks/useApi'
import { rozliczeniaApi, type DokNowyRok, type KlientNowyRok, type KsiegaRozliczen, type StanNowyRok } from '@/lib/api'
import { dataPl, kwota } from '@/features/rozliczenia/druk'
import { dni, dodajDni, doGroszy, kwotaBezWaluty, liczba, normNumeru } from './model'
import { OdmowaSerwera, PoleKwoty, tekstBledu, useZapis } from './wspolne'

export const NOWY_START = '2027-01-01'
const KSIEGI: ReadonlyArray<readonly [KsiegaRozliczen, string, string, string]> = [
  ['fv', 'Faktury', 'przelew', 'Dodaj starszą fakturę'], ['wz', 'WZ', 'gotówka', 'Dodaj starsze WZ']]

/** Wiersz w trakcie wpisywania; `tekst` — pole „zostało do zapłaty”. */
type Wiersz = Omit<DokNowyRok, 'zostalo'> & { tekst: string; zaplacone: boolean }
type Szkic = { wiersze: Wiersz[]; nadplata: Record<KsiegaRozliczen, string>; nadplataOn: boolean; zmieniony: boolean }

const zKlienta = (k: KlientNowyRok): Szkic => ({
  wiersze: k.dokumenty.map(({ zostalo, ...d }) => ({ ...d, tekst: zostalo ? kwotaBezWaluty(zostalo) : '', zaplacone: zostalo === 0 })),
  nadplata: { wz: k.nadplata.wz ? kwotaBezWaluty(k.nadplata.wz) : '', fv: k.nadplata.fv ? kwotaBezWaluty(k.nadplata.fv) : '' },
  nadplataOn: k.nadplata.wz > 0 || k.nadplata.fv > 0, zmieniony: false,
})
const zostalo = (w: Wiersz) => (w.zaplacone ? 0 : w.tekst.trim() ? doGroszy(liczba(w.tekst)) : NaN)
const nadplata = (t: string) => (t.trim() ? doGroszy(liczba(t)) : 0)

function bladWiersza(w: Wiersz, wszystkie: Wiersz[]): string | null {
  if (w.reczny) {
    if (!w.numer.trim()) return 'Wpisz numer'
    if (wszystkie.some(x => x !== w && x.ksiega === w.ksiega && normNumeru(x.numer) === normNumeru(w.numer))) return 'Ten numer już jest na liście'
    if (!w.data) return 'Wpisz datę'
    if (w.data >= NOWY_START) return 'Data musi być z 2026 roku albo wcześniejsza'
  }
  if (w.termin && w.data && w.termin < w.data) return 'Termin jest przed datą dokumentu'
  const x = zostalo(w)
  if (Number.isNaN(x)) return w.tekst.trim() ? 'Wpisz kwotę cyframi' : 'Wpisz, ile zostało'
  return x < 0 ? 'Kwota bez minusa' : x === 0 && w.reczny ? 'Kwota większa od zera' : null
}
const suma = (ws: Wiersz[], ks?: KsiegaRozliczen) => doGroszy(ws.reduce((a, w) => a + ((!ks || w.ksiega === ks) ? zostalo(w) || 0 : 0), 0))

let licznik = 0

/**
 * Stan wszystkich klientów na 1 stycznia: lista po lewej, dokumenty klienta po prawej.
 * Program podstawia to, co już zna; do „Zacznij od 1 stycznia” zapisy są robocze.
 */
export function NowyRok({ onWroc }: { onWroc: () => void }) {
  const app = useApp()
  const res = useApi(() => rozliczeniaApi.nowyRok())
  const [dane, setDane] = useState<StanNowyRok | null>(null)
  const [wybrany, setWybrany] = useState<string | null>(null)
  const [szkice, setSzkice] = useState<Record<string, Szkic>>({})
  const [szukaj, setSzukaj] = useState('')
  const [pytaj, setPytaj] = useState<'zacznij' | 'wyjdz' | null>(null)
  useEffect(() => {
    if (!res.data) return
    const swieze = res.data
    setDane(swieze)
    // Szkic liczony z nieaktualnych dokumentów byłby odrzucony przez serwer — zostają tylko pasujące.
    setSzkice(s => Object.fromEntries(Object.entries(s).filter(([id]) =>
      swieze.klienci.find(k => k.id === id)?.odcisk === dane?.klienci.find(k => k.id === id)?.odcisk)))
    setWybrany(w => w ?? (swieze.klienci.find(k => k.stan !== 'wpisany') ?? swieze.klienci[0])?.id ?? null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res.data])

  const klienci = useMemo(() => dane?.klienci ?? [], [dane])
  const zostalo_ = klienci.filter(k => k.stan !== 'wpisany').length
  const widoczni = klienci.filter(k => k.nazwa.toLowerCase().includes(szukaj.trim().toLowerCase()))
  const klient = klienci.find(k => k.id === wybrany)
  const niezapisane = Object.values(szkice).some(s => s.zmieniony)
  const zapisano = useCallback((k: KlientNowyRok) => {
    setDane(d => d && { ...d, klienci: d.klienci.map(x => (x.id === k.id ? k : x)) })
    setSzkice(s => { const { [k.id]: _, ...r } = s; return r })
    const i = klienci.findIndex(x => x.id === k.id)
    const nast = [...klienci.slice(i + 1), ...klienci.slice(0, i)].find(x => x.stan !== 'wpisany')
    if (nast) setWybrany(nast.id)
    else app.toast({ kind: 'ok', title: 'Wszyscy klienci są wpisani', detail: 'Nowy rok zaczniesz przyciskiem u góry, od 1 stycznia' })
  }, [klienci, app])

  const dlaczegoNie = zostalo_ > 0 ? 'Najpierw wpisz wszystkich klientów' : niezapisane ? 'Zapisz zmiany u klienta'
    : dane && !dane.mozna_zaczac ? 'Od 1 stycznia' : undefined
  return (
    <div className="nr">
      <header className="nr-g">
        <button type="button" className="btn icon" aria-label="Wróć do rozrachunków" onClick={() => (niezapisane ? setPytaj('wyjdz') : onWroc())}><ArrowLeft size={18} /></button>
        <div><h1>Stan na 1 stycznia 2027</h1>
          <p>Wpisz, ile każdy klient ma do zapłaty. Obecne rozrachunki nie zmienią się, dopóki nie zaczniesz nowego roku.</p></div>
        {dane && !dane.rozpoczety && <>
          <span className="nr-ile">{zostalo_ ? `Zostało klientów: ${zostalo_}` : dane.mozna_zaczac ? 'Wszystko wpisane' : 'Wszystko wpisane, start od 1 stycznia'}</span>
          <button type="button" className="btn primary" disabled={!!dlaczegoNie} data-tip={dlaczegoNie} onClick={() => setPytaj('zacznij')}>Zacznij od 1 stycznia</button>
        </>}
      </header>
      {res.error && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie udało się wczytać klientów:</b> {res.error}{' '}
        <button type="button" className="btn sm" onClick={() => void res.refetch()}>Spróbuj ponownie</button></div></div>}
      {!!dane?.bez_kontrahenta.length && (
        <div className="note warn"><FlagIcon level="warn" size={15} /><div><b>WZ bez wskazanego klienta: {dane.bez_kontrahenta.join(', ')}.</b> Wróć
          do rozrachunków i przypisz je, inaczej nie wejdą do niczyjego długu.</div></div>
      )}
      {dane?.rozpoczety && <div className="note"><FlagIcon level="info" size={15} /><div>Nowy rok już się zaczął. Zmiany wpisuj na karcie klienta.</div></div>}
      {!dane && res.loading && <p className="muted">Wczytuję klientów…</p>}
      {dane && !dane.rozpoczety && (
        <div className="nr-c">
          <nav className="nr-b nr-l" aria-label="Klienci">
            <div className="nr-lh">
              <b>Wpisane {klienci.length - zostalo_} z {klienci.length}</b>
              <div className="nr-pasek" aria-hidden="true"><i style={{ width: `${klienci.length ? 100 * (klienci.length - zostalo_) / klienci.length : 0}%` }} /></div>
              <div className="field-wrap"><Search size={15} /><input className="field" value={szukaj} onChange={e => setSzukaj(e.target.value)} aria-label="Szukaj klienta" /></div>
            </div>
            <div className="nr-lista">
              {widoczni.map(k => <PozycjaListy key={k.id} k={k} szkic={szkice[k.id]} on={k.id === wybrany} onClick={() => setWybrany(k.id)} />)}
              {!widoczni.length && <p className="muted nr-pusto">{klienci.length ? 'Nie ma takiego klienta' : 'Nie ma klientów do wpisania'}</p>}
            </div>
          </nav>
          {klient && <Klient key={`${klient.id}:${klient.odcisk}`} k={klient} s={szkice[klient.id] ?? zKlienta(klient)}
            zmien={s => setSzkice(x => ({ ...x, [klient.id]: { ...s, zmieniony: true } }))} onZapisano={zapisano} onOdswiez={() => void res.refetch()} />}
        </div>
      )}
      {pytaj === 'zacznij' && <Zacznij ile={klienci.length} onClose={() => setPytaj(null)} onGotowe={onWroc} />}
      {pytaj === 'wyjdz' && (
        <Dialog title="Wyjść bez zapisania?" onClose={() => setPytaj(null)} footer={<>
          <button type="button" className="btn" onClick={() => setPytaj(null)}>Zostań</button>
          <button type="button" className="btn primary" onClick={onWroc}>Wyjdź bez zapisania</button></>}>
          <p>Niezapisane zmiany: {klienci.filter(k => szkice[k.id]?.zmieniony).map(k => k.nazwa).join(', ')}. Zapisani klienci zostają.</p>
        </Dialog>
      )}
    </div>
  )
}

function PozycjaListy({ k, szkic, on, onClick }: { k: KlientNowyRok; szkic?: Szkic; on: boolean; onClick: () => void }) {
  const dlug = doGroszy(k.dokumenty.reduce((a, d) => a + (d.zostalo ?? 0), 0)), nad = doGroszy(k.nadplata.wz + k.nadplata.fv)
  const [tekst, klasa] = szkic?.zmieniony ? ['niezapisane', 'warn-ink']
    : k.stan === 'sprawdz' ? ['sprawdź zmiany', 'warn-ink']
    : k.stan === 'czeka' ? ['do wpisania', 'faint']
    : dlug > 0 ? [kwota(dlug, k.waluta), ''] : nad > 0 ? [`nadpłata ${kwota(nad, k.waluta)}`, ''] : ['nic nie jest winien', '']
  return (
    <button type="button" className={`nr-k${on ? ' on' : ''}`} aria-current={on || undefined} onClick={onClick}>
      <span className="nr-n" title={k.nazwa}>{k.nazwa}</span><span className={`tnum ${klasa}`}>{tekst}</span>
    </button>
  )
}

function Klient({ k, s, zmien, onZapisano, onOdswiez }: {
  k: KlientNowyRok; s: Szkic; zmien: (s: Szkic) => void; onZapisano: (k: KlientNowyRok) => void; onOdswiez: () => void
}) {
  const zapis = useZapis('Nie udało się zapisać klienta')
  // Zapłacone już wcześniej — na dole; kliknięcie „Zapłacone” nie przestawia wierszy pod ręką.
  const dawnoZaplacone = useMemo(() => new Set(k.dokumenty.filter(d => d.zostalo === 0).map(d => d.id)), [k])
  const doNadplaty = useRef(false)
  const pole = useRef<HTMLDivElement>(null)
  const [fokus, setFokus] = useState<string | null>(null)
  useEffect(() => {
    if (!fokus) return
    pole.current?.querySelector<HTMLInputElement>(`tr[data-id="${fokus}"] input`)?.focus()
    setFokus(null)
  }, [fokus, s])
  const zmienWiersz = (id: string, z: Partial<Wiersz>) => zmien({ ...s, wiersze: s.wiersze.map(w => {
    if (w.id !== id) return w
    const n = { ...w, ...z }
    if (w.reczny && 'data' in z) n.termin = n.data ? dodajDni(n.data, k[`termin_${w.ksiega}`]) : ''
    return n
  }) })
  const dodaj = (ksiega: KsiegaRozliczen) => {
    const id = `nowy-${++licznik}`
    zmien({ ...s, wiersze: [...s.wiersze, { id, ksiega, numer: '', data: '', termin: '', kwota: null, reczny: true, nowy: false, tekst: '', zaplacone: false }] })
    setFokus(id)
  }
  const bledy = s.wiersze.map(w => bladWiersza(w, s.wiersze))
  const nad = { wz: nadplata(s.nadplata.wz), fv: nadplata(s.nadplata.fv) }
  const zlaNadplata = s.nadplataOn && [nad.wz, nad.fv].some(x => !(x >= 0))
  const brakuje = bledy.filter(Boolean).length
  const ok = !brakuje && !zlaNadplata
  const wyslij = (wiersze: Wiersz[], np: Record<KsiegaRozliczen, number>) => zapis.zapisz(async () => {
    onZapisano(await rozliczeniaApi.zapiszNowyRok(k.id, {
      odcisk: k.odcisk, nadplata: np,
      dokumenty: wiersze.map(w => ({ ...(w.reczny ? {} : { id: w.id }), ksiega: w.ksiega, numer: w.numer.trim(), data: w.data, termin: w.termin, zostalo: zostalo(w) })),
    }))
  })
  const zapisz = () => { if (ok) void wyslij(s.wiersze, s.nadplataOn ? nad : { wz: 0, fv: 0 }) }
  /** Enter w kwocie: następne puste pole, a gdy wszystko wpisane — zapis i następny klient. */
  const dalej = (id: string) => {
    const i = s.wiersze.findIndex(w => w.id === id)
    const nast = [...s.wiersze.slice(i + 1), ...s.wiersze.slice(0, i)].find(w => bladWiersza(w, s.wiersze))
    if (nast) setFokus(nast.id); else zapisz()
  }
  const razem = suma(s.wiersze)
  return (
    <section className="nr-b" aria-label={k.nazwa}>
      <div className="nr-ph"><h2>{k.nazwa}</h2><span>rozlicza się w {k.waluta === 'EUR' ? 'euro' : 'złotówkach'}</span></div>
      <div className="nr-in" ref={pole}>
        {k.stan === 'sprawdz' && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Po zapisaniu doszły dokumenty albo wpłaty. Sprawdź
          wiersze z napisem „nowe” i zapisz jeszcze raz.</div></div>}
        {k.inna_waluta.length > 0 && <div className="note warn"><FlagIcon level="warn" size={15} /><div>W innej walucie: {k.inna_waluta.join(', ')}. Program
          ich tu nie policzył. Jeśli są niezapłacone, dopisz je w {k.waluta === 'EUR' ? 'euro' : 'złotówkach'}.</div></div>}
        {KSIEGI.map(([ks, nazwa, forma, dopisz]) => {
          const wiersze = s.wiersze.map((w, i) => ({ w, blad: bledy[i] })).filter(x => x.w.ksiega === ks)
            .sort((a, b) => Number(dawnoZaplacone.has(a.w.id)) - Number(dawnoZaplacone.has(b.w.id)))
          return (
            <div key={ks} className="nr-ks">
              <h3>{nazwa}<em>{forma}</em></h3>
              {wiersze.length > 0 && (
                <table aria-label={nazwa}>
                  <colgroup><col style={{ width: '23%' }} /><col style={{ width: '15%' }} /><col style={{ width: '17%' }} /><col style={{ width: '13%' }} /><col style={{ width: '19%' }} /><col style={{ width: '13%' }} /></colgroup>
                  <thead><tr><th>Dokument</th><th>Data</th><th>Termin</th><th className="num">Kwota</th><th className="num">Zostało do zapłaty</th><th /></tr></thead>
                  <tbody>{wiersze.map(({ w, blad }) => (
                    <WierszDok key={w.id} w={w} blad={blad} waluta={k.waluta} onZmien={z => zmienWiersz(w.id, z)} onEnter={() => dalej(w.id)}
                      onUsun={() => zmien({ ...s, wiersze: s.wiersze.filter(x => x.id !== w.id) })} />
                  ))}</tbody>
                </table>
              )}
              <button type="button" className="btn sm" onClick={() => dodaj(ks)}><Plus size={14} />{dopisz}</button>
            </div>
          )
        })}
        {s.nadplataOn && (
          <div className="nr-ks nr-nad"><h3>Nadpłata<em>klient zapłacił za dużo albo z góry</em></h3>
            {KSIEGI.map(([ks, nazwa]) => (
              <label key={ks}><span>{nazwa}</span><PoleKwoty label={`Nadpłata ${nazwa}`} value={s.nadplata[ks]} waluta={k.waluta}
                inputRef={ks === 'fv' ? el => { if (el && doNadplaty.current) { doNadplaty.current = false; el.focus() } } : undefined}
                onChange={t => zmien({ ...s, nadplata: { ...s.nadplata, [ks]: t } })} onEnter={zapisz} blad={nad[ks] >= 0 ? null : 'Kwota bez minusa'} /></label>
            ))}
          </div>
        )}
      </div>
      <OdmowaSerwera blad={zapis.blad} />
      {zapis.blad?.includes('odśwież') && <button type="button" className="btn sm nr-odsw" onClick={onOdswiez}>Odśwież</button>}
      <footer className="nr-f">
        <div className="nr-sum"><b className="tnum">{kwota(razem, k.waluta)}</b>
          <span className="tnum">faktury {kwota(suma(s.wiersze, 'fv'), k.waluta)}</span><span className="tnum">WZ {kwota(suma(s.wiersze, 'wz'), k.waluta)}</span>
          {brakuje > 0 && <span className="warn-ink">do uzupełnienia: {brakuje}</span>}</div>
        {!s.nadplataOn && <button type="button" className="btn" onClick={() => { doNadplaty.current = true; zmien({ ...s, nadplataOn: true }) }}>Ma nadpłatę</button>}
        <button type="button" className="btn" disabled={zapis.busy || zlaNadplata} data-tip={s.wiersze.length ? 'Oznacza wszystkie dokumenty jako zapłacone i zapisuje' : undefined}
          onClick={() => void wyslij(s.wiersze.filter(w => !w.reczny).map(w => ({ ...w, zaplacone: true })), s.nadplataOn ? nad : { wz: 0, fv: 0 })}>Nic nie jest winien</button>
        <button type="button" className="btn primary" disabled={!ok || zapis.busy} data-tip={ok ? undefined : 'Uzupełnij zaznaczone pola'} onClick={zapisz}>
          {zapis.busy ? 'Zapisuję…' : 'Zapisz i następny'}</button>
      </footer>
    </section>
  )
}

function WierszDok({ w, blad, waluta, onZmien, onEnter, onUsun }: {
  w: Wiersz; blad: string | null; waluta: string; onZmien: (z: Partial<Wiersz>) => void; onEnter: () => void; onUsun: () => void
}) {
  const poTerminie = !w.zaplacone && w.termin && w.termin < NOWY_START
    ? Math.round((Date.parse('2026-12-31') - Date.parse(w.termin)) / 864e5) : 0
  // Puste pole to jeszcze nie błąd — wystarczy, że się wyróżnia; komunikat dopiero przy złym wpisie.
  const pokaz = blad && (w.tekst.trim() !== '' || (w.reczny && w.numer.trim() !== '' && !!w.data)) ? blad : null
  return (
    <tr data-id={w.id} className={w.zaplacone ? 'zap' : ''}>
      <td className="nr-nr">{w.reczny
        ? <input className="field" value={w.numer} aria-label="Numer dokumentu" onChange={e => onZmien({ numer: e.target.value })} />
        : <>{w.numer}{w.nowy && <span className="tag warn">nowe</span>}</>}</td>
      <td>{w.reczny ? <input type="date" className="field" value={w.data} max="2026-12-31" aria-label="Data dokumentu" onChange={e => onZmien({ data: e.target.value })} /> : dataPl(w.data)}</td>
      <td className={poTerminie > 0 ? 'crit-ink' : ''}>
        {w.reczny ? <input type="date" className="field" value={w.termin} min={w.data || undefined} aria-label="Termin zapłaty" onChange={e => onZmien({ termin: e.target.value })} /> : dataPl(w.termin)}
        {poTerminie > 0 && <small>{dni(poTerminie)} po terminie</small>}</td>
      <td className="num">{w.kwota != null ? kwota(w.kwota, waluta) : w.reczny ? '' : <span className="faint">brak kwoty</span>}</td>
      <td className="num">{w.zaplacone ? 'zapłacone' : (
        <span className={!w.tekst.trim() ? 'nr-brak' : ''}><PoleKwoty label={`Zostało do zapłaty: ${w.numer || 'nowy dokument'}`} value={w.tekst} waluta={waluta}
          onChange={t => onZmien({ tekst: t })} onEnter={onEnter} blad={pokaz} /></span>)}</td>
      <td className="r">{w.reczny
        ? <button type="button" className="btn sm icon" aria-label={`Usuń ${w.numer || 'wiersz'}`} onClick={onUsun}><Trash2 size={15} /></button>
        : <button type="button" className="btn sm" aria-label={`${w.zaplacone ? 'Cofnij zapłacone' : 'Zapłacone'}: ${w.numer}`}
            onClick={() => onZmien({ zaplacone: !w.zaplacone, tekst: w.zaplacone && !w.tekst && w.kwota ? kwotaBezWaluty(w.kwota) : w.tekst })}>
            {w.zaplacone ? 'Cofnij' : 'Zapłacone'}</button>}</td>
    </tr>
  )
}

function Zacznij({ ile, onClose, onGotowe }: { ile: number; onClose: () => void; onGotowe: () => void }) {
  const app = useApp()
  const zapis = useZapis('Nie udało się zacząć nowego roku')
  const start = () => zapis.zapisz(async () => {
    try { await rozliczeniaApi.zacznijNowyRok() } catch (e) { throw new Error(tekstBledu(e, 'Nie udało się zacząć nowego roku')) }
    app.toast({ kind: 'ok', title: 'Rozrachunki liczą się od 1 stycznia', detail: `Klientów z wpisanym stanem: ${ile}` })
    onGotowe()
  })
  return (
    <Dialog title="Zacząć rozrachunki od 1 stycznia?" icon={<Check size={20} />} onClose={onClose} footer={<>
      <button type="button" className="btn" onClick={onClose}>Jeszcze nie</button>
      <button type="button" className="btn primary" disabled={zapis.busy} onClick={() => void start()}>{zapis.busy ? 'Przenoszę…' : 'Zacznij od 1 stycznia'}</button></>}>
      <p>Wpisane kwoty staną się długiem klientów na 1 stycznia 2027. Dokumenty i wpłaty ze stycznia policzą się dalej same.</p>
      <p>Tego nie cofniesz przyciskiem. Pojedyncze kwoty poprawisz potem na karcie klienta.</p>
      <OdmowaSerwera blad={zapis.blad} />
    </Dialog>
  )
}
