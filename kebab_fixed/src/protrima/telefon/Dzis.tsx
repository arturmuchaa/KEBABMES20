import React, { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { biuroApi, deboningApi, opakowaniaApi, planowanieApi, receptionChecksApi, wzApi, zaladunkiApi, type PlanWskazniki, type StanSurowca, type StatusyDnia, type ZaladunekAuta } from '@/lib/api'
import { computeMetrics, isClosed, kg, longDate, num, TODAY } from '../data/model'
import { posKg } from '../data/stock'
import { useOrders } from '../data/store'
import { ile } from '../data/tekst'
import { opisStatusu } from '../modules/dashboard/statusyDnia'
import { kgC, krotkaData, okresKlucz, wierszeBilansu } from '../modules/rozbior/statystyki/historia'
import { Liczby } from '../modules/rozbior/statystyki/Tabele'
import { okres } from '../modules/rozbior/statystyki/model'
import { SprzedazPulpit } from './Sprzedaz'
import { sprawy } from './sprawy'
import { wolna } from './wyrobLista'

const godz = (iso: string | Date) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
const SPRAW = 5

/** Pulpit zakładu: co się teraz dzieje, co wymaga decyzji, co wyjeżdża i co leży w magazynie. Rozrachunki są tylko w menu. */
export function Dzis() {
  const { orders, loading, stamp } = useOrders()
  const statusy = useApi(() => biuroApi.statusyDnia()), wsk = useApi(() => planowanieApi.wskazniki()), auta = useApi(() => biuroApi.zaladunekNaZywo())
  const surowiec = useApi(() => wzApi.stanSurowca()), kursy = useApi(() => zaladunkiApi.doWydruku())
  const opak = useApi(() => opakowaniaApi.stan()), haccp = useApi(() => receptionChecksApi.pending(14))
  const rozbior = useApi(async () => {
    const d = okres('dzis', new Date()).do, h = await deboningApi.historia(d, d), poprz = okresKlucz(h, 'poprzedni')
    // Rano i w dni bez rozbioru: ostatni dzień pracy zamiast pustego miejsca.
    return h.okres.kgQuarter === 0 && poprz && poprz.kgQuarter > 0 ? deboningApi.historia(poprz.do, poprz.do) : h
  })
  useNaZywo(['rozbior', 'przyjecia', 'plan', 'zaladunek', 'wyrob'], () => { for (const r of [statusy, wsk, auta, surowiec, kursy, rozbior]) void r.refetch() }, { aktywny: true, minOdstepMs: 3000 })
  useNaZywo(['opakowania', 'przyjecia'], () => { void opak.refetch(); void haccp.refetch() }, { aktywny: true, minOdstepMs: 5000 })

  const h = rozbior.data, dzis = okres('dzis', new Date()).od
  return <>
    <p className="t-data"><span>{longDate(TODAY)}</span>{stamp && <span>stan na {godz(stamp)}</span>}</p>
    <section className="t-p" aria-label="Zakład teraz"><h2>Zakład teraz</h2>
      {statusy.data ? <Etapy s={statusy.data} w={wsk.data ?? null} /> : <p className="t-czeka">{statusy.error ? 'Nie udało się pobrać.' : 'Wczytuję…'}</p>}</section>
    {(auta.data ?? []).map(a => <Auto key={a.vehicleId} a={a} />)}
    <Uwagi lista={sprawy({ orders, kursy: kursy.data, surowiec: surowiec.data, opakowania: opak.data, haccp: haccp.data?.length })} czeka={loading && !orders.length}
      brak={[kursy, surowiec, opak, haccp].some(r => r.error)} />
    <Terminy />
    <SprzedazPulpit />
    <NaMagazynie s={surowiec.data ?? null} blad={!!surowiec.error} />
    <section className="t-p" aria-label="Rozbiór"><h2>{!h || h.od === dzis ? 'Rozbiór dziś' : `Rozbiór ${krotkaData(h.od)}`}{h && h.okres.kgQuarter > 0 && h.od !== dzis && <small>dziś nic nie zważono</small>}</h2>
      {!h ? <p className="t-czeka">{rozbior.error ? 'Nie udało się pobrać.' : 'Liczę…'}</p> : h.okres.kgQuarter === 0 ? <p className="t-czeka">Dziś jeszcze nic nie zważono</p> : <><Liczby h={h} dzis={new Date()} />
        <dl className="t-uboczne">{wierszeBilansu(h, h.od === dzis).filter(x => !x.cw && x.k !== 'kgMeat').map(x => <div key={x.k}><dt>{x.nazwa}</dt><dd><b>{x.kg ? x.proc : '–'}</b><small>{x.kg ? `${kgC(x.kg)} kg` : 'nie zważono'}</small></dd></div>)}</dl></>}
      <a className="t-w t-wiecej" href={`#/rozbior${h && h.okres.kgQuarter > 0 ? `/${h.od}` : ''}`}><span>Szczegóły rozbioru</span><ChevronRight size={16} aria-hidden="true" /></a></section>
  </>
}

/** Droga mięsa przez zakład: stan działu, godzina i ile zrobiono z planu na dziś. */
function Etapy({ s, w }: { s: StatusyDnia; w: PlanWskazniki | null }) {
  const plan = (k: 'masowanie' | 'produkcja') => { const x = w?.dzis[k]; return x && (x.planKg > 0 || x.wykonaneKg > 0) ? x : null }
  const mas = plan('masowanie'), prod = plan('produkcja')
  const zPlanu = (x: typeof mas) => !x ? {} : { v: kg(x.wykonaneKg), pod: x.planKg > 0 ? `z ${kg(x.planKg)}` : 'bez planu', proc: x.planKg > 0 ? x.wykonaneKg / x.planKg * 100 : undefined, ryzyko: x.tempo === 'zagrożone' }
  const wiersze: Array<{ k: keyof StatusyDnia; n: string; cel: string; v?: string; pod?: string; proc?: number; ryzyko?: boolean }> = [
    { k: 'przyjecia', n: 'Przyjęcie', cel: 'przyjecia', v: s.przyjecia.dostaw ? ile(s.przyjecia.dostaw, 'dostawa', 'dostawy', 'dostaw') : undefined },
    { k: 'rozbior', n: 'Rozbiór', cel: 'rozbior', ...(s.rozbior.miesoKg || s.rozbior.cwiartkaKg ? { v: kg(s.rozbior.miesoKg), pod: `z ${kg(s.rozbior.cwiartkaKg)} ćwiartki` } : {}) },
    { k: 'masowanie', n: 'Masowanie', cel: 'plan', ...zPlanu(mas) },
    { k: 'realizacja', n: 'Produkcja', cel: 'plan', ...zPlanu(prod) },
    { k: 'wysylki', n: 'Załadunek', cel: 'wyjazdy', v: s.wysylki.zaladowaneKg ? kg(s.wysylki.zaladowaneKg) : undefined, pod: s.wysylki.autaDoZaladunku ? `${ile(s.wysylki.autaDoZaladunku, 'auto', 'auta', 'aut')} do załadunku` : undefined },
  ]
  return <ol className="t-linia">{wiersze.map(e => <li key={e.k}><a href={`#/${e.cel}`} className={s[e.k].stan}>
    <i className={`t-k ${s[e.k].stan}`} aria-hidden="true" />
    <span className="n"><b>{e.n}</b><small className={s[e.k].stan}>{opisStatusu(e.k, s[e.k])}</small></span>
    <span className="r">{e.v && <b>{e.v}</b>}{e.pod && <small>{e.pod}</small>}</span>
    {e.proc != null && <span className="t-pasek" role="progressbar" aria-label={`${e.n}, wykonanie planu`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(e.proc))}><i className={e.ryzyko ? 'part' : ''} style={{ width: `${Math.min(100, e.proc)}%` }} /></span>}
    {e.ryzyko && <em>przy tym tempie plan się nie domknie</em>}</a></li>)}</ol>
}

function Auto({ a }: { a: ZaladunekAuta }) {
  const zam = [...a.orders].sort((x, y) => (x.position ?? 0) - (y.position ?? 0)), nazwa = a.plate || a.name
  return <section className="t-p" aria-label={`Załadunek ${nazwa}`}><h2>Ładuje się {nazwa}<small>{a.unitsLoaded} z {a.unitsToLoad} palet, {num(a.kgLoaded)} z {num(a.kgToLoad)} kg</small></h2>
    <div className="t-pasek" role="progressbar" aria-label="Załadowane palety" aria-valuemin={0} aria-valuemax={a.unitsToLoad} aria-valuenow={a.unitsLoaded}><i style={{ width: `${a.unitsToLoad ? Math.min(100, a.unitsLoaded / a.unitsToLoad * 100) : 0}%` }} /></div>
    {zam.map((o, i) => <a key={o.orderId} className="t-w" href={`#/zamowienie/${encodeURIComponent(o.orderId)}`}><span><b>{i + 1}. {o.clientShortName || o.clientName}</b></span>
      <span className="r t-rzad"><small>{kg(o.kgHere)}</small><b className={o.complete ? 'dobrze' : ''}>{o.complete ? 'komplet' : `${o.unitsHere} z ${o.unitsTotal - o.unitsShippedBefore - (o.unitsOtherVehicles ?? 0)}`}</b></span></a>)}
  </section>
}

function Uwagi({ lista, czeka, brak }: { lista: ReturnType<typeof sprawy>; czeka: boolean; brak: boolean }) {
  const [wszystkie, setWszystkie] = useState(false)
  return <section className="t-p" aria-label="Wymaga uwagi"><h2>Wymaga uwagi{lista.length > 0 && <small>{lista.length}</small>}</h2>
    {!lista.length && <p className="t-czeka">{czeka ? 'Wczytuję…' : brak ? 'Nie udało się sprawdzić wszystkiego.' : 'Nic pilnego. Dziś i jutro niczego nie brakuje.'}</p>}
    {(wszystkie ? lista : lista.slice(0, SPRAW)).map(s => <a key={s.id} className={`t-w t-spr${s.pilne ? ' pilne' : ''}`} href={s.cel}><span><b>{s.tytul}</b><small>{s.opis}</small></span><ChevronRight size={16} aria-hidden="true" /></a>)}
    {lista.length > SPRAW && <button type="button" className="t-w t-wiecej" onClick={() => setWszystkie(!wszystkie)}>{wszystkie ? 'Pokaż mniej' : `Pokaż wszystkie, ${lista.length}`}</button>}
    {lista.length > 0 && brak && <p className="t-nota">Części danych nie udało się pobrać, lista może być niepełna.</p>}</section>
}

function Terminy() {
  const { orders, loading } = useOrders()
  const otwarte = orders.filter(o => !isClosed(o) && o.status !== 'draft').map(o => computeMetrics(o))
  const w = ([['overdue', 'Zaległe'], ['today', 'Dziś'], ['tomorrow', 'Jutro'], ['week', 'W 7 dni']] as const)
    .map(([b, t]) => { const x = otwarte.filter(m => m.bucket === b); return { b, t, n: x.length, kg: x.reduce((a, m) => a + m.orderedKg, 0), brak: x.reduce((a, m) => a + m.missingKg, 0) } })
  return <section className="t-p" aria-label="Zamówienia"><h2>Zamówienia do wyjazdu</h2>
    {loading && !orders.length ? <p className="t-czeka">Wczytuję…</p> : <div className="t-term">
      <div className="g" aria-hidden="true"><span>Wyjazd</span><span>Zam.</span><span>Razem</span><span>Brakuje</span></div>
      {w.map(x => <a key={x.b} href="#/zamowienia" className={x.n ? '' : 'pusty'}><b className={x.b === 'overdue' && x.n ? 'zle' : ''}>{x.t}</b><b>{x.n}</b><span>{x.n ? kg(x.kg) : ''}</span>
        <span>{!x.n ? '' : x.brak > 0 ? <em className={x.b === 'overdue' || x.b === 'today' ? 'zle' : ''}>{kg(x.brak)}</em> : <span className="dobrze">komplet</span>}</span></a>)}</div>}</section>
}

function NaMagazynie({ s, blad }: { s: StanSurowca | null; blad: boolean }) {
  const { stock } = useOrders()
  const suma = (typ: string) => s ? kg(s.pozycje.filter(p => p.typ === typ && !p.poTerminie).reduce((a, p) => a + p.stanKg, 0)) : blad ? 'brak danych' : '…'
  const wolne = stock.filter(wolna).reduce((a, p) => a + posKg(p), 0)
  const pola = [
    { n: 'Surowiec do rozbioru', v: suma('raw'), cel: 'surowiec' }, { n: 'Mięso', v: suma('meat'), cel: 'surowiec' },
    { n: 'Przyprawione', v: suma('seasoned'), cel: 'surowiec' }, { n: 'Wyrób gotowy', v: kg(stock.reduce((a, p) => a + posKg(p), 0)), pod: `wolne ${kg(wolne)}`, cel: 'magazyn' },
  ]
  return <section className="t-p" aria-label="Na magazynie"><h2>Na magazynie</h2><div className="t-pola">{pola.map(p => <a key={p.n} href={`#/${p.cel}`}><span>{p.n}</span><b>{p.v}</b>{p.pod && <small>{p.pod}</small>}</a>)}</div></section>
}
