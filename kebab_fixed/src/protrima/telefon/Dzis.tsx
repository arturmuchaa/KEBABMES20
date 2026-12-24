import React from 'react'
import { ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { biuroApi, deboningApi, type StatusyDnia, type ZaladunekAuta } from '@/lib/api'
import { computeMetrics, isClosed, kg, longDate, num, TODAY } from '../data/model'
import { useOrders } from '../data/store'
import { ile } from '../data/tekst'
import { SumySald, useSalda } from './Rozrachunki'
import { opisStatusu } from '../modules/dashboard/statusyDnia'
import { kgC, krotkaData, okresKlucz, wierszeBilansu } from '../modules/rozbior/statystyki/historia'
import { Liczby } from '../modules/rozbior/statystyki/Tabele'
import { okres } from '../modules/rozbior/statystyki/model'

const godz = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })

export function Dzis() {
  const { orders, loading } = useOrders()
  const statusy = useApi(() => biuroApi.statusyDnia())
  const auta = useApi(() => biuroApi.zaladunekNaZywo())
  const rozbior = useApi(async () => {
    const d = okres('dzis', new Date()).do, h = await deboningApi.historia(d, d), poprz = okresKlucz(h, 'poprzedni')
    // Rano i w dni bez rozbioru: ostatni dzień pracy zamiast pustego miejsca.
    return h.okres.kgQuarter === 0 && poprz && poprz.kgQuarter > 0 ? deboningApi.historia(poprz.do, poprz.do) : h
  })
  useNaZywo(['rozbior', 'przyjecia', 'plan', 'zaladunek', 'wyrob'], () => { void statusy.refetch(); void auta.refetch(); void rozbior.refetch() }, { aktywny: true, minOdstepMs: 3000 })

  const otwarte = orders.filter(o => !isClosed(o) && o.status !== 'draft').map(o => ({ o, m: computeMetrics(o) }))
  const grupy = [
    { t: 'Zaległe', f: 'overdue', zle: true }, { t: 'Na dziś', f: 'today' }, { t: 'Na jutro', f: 'tomorrow' },
  ].map(g => { const x = otwarte.filter(y => y.m.bucket === g.f); return { ...g, n: x.length, kg: x.reduce((a, y) => a + y.m.orderedKg, 0), brak: x.reduce((a, y) => a + y.m.missingKg, 0) } })
  const h = rozbior.data
  return <>
    <p className="t-data">{longDate(TODAY)}</p>
    <section className="t-p" aria-label="Przebieg dnia"><h2>Przebieg dnia</h2>
      {statusy.data ? <Etapy s={statusy.data} /> : <p className="t-czeka">{statusy.error ? 'Nie udało się pobrać.' : 'Wczytuję…'}</p>}</section>
    {(auta.data ?? []).map(a => <Auto key={a.vehicleId} a={a} />)}
    <section className="t-p" aria-label="Zamówienia"><h2>Zamówienia</h2>
      {loading && !orders.length ? <p className="t-czeka">Wczytuję…</p> : <div className="t-trzy">{grupy.map(g => (
        <a key={g.f} className={g.n ? '' : 'pusty'} href="#/zamowienia"><span>{g.t}</span><b className={g.zle && g.n ? 'zle' : ''}>{g.n}</b>
          {g.n > 0 && <><small>{kg(g.kg)}</small>{g.brak > 0 ? <em>brakuje <span className="nw">{kg(g.brak)}</span></em> : <small className="dobrze">komplet</small>}</>}</a>))}</div>}</section>
    <Naleznosci />
    <section className="t-p" aria-label="Rozbiór"><h2>{!h || h.od === okres('dzis', new Date()).od ? 'Rozbiór dziś' : `Rozbiór ${krotkaData(h.od)}`}{h && h.okres.kgQuarter > 0 && h.od !== okres('dzis', new Date()).od && <small>dziś nic nie zważono</small>}</h2>
      {!h ? <p className="t-czeka">{rozbior.error ? 'Nie udało się pobrać.' : 'Liczę…'}</p> : h.okres.kgQuarter === 0 ? <p className="t-czeka">Dziś jeszcze nic nie zważono</p> : <><Liczby h={h} dzis={new Date()} />
        <dl className="t-uboczne">{wierszeBilansu(h, h.od === okres('dzis', new Date()).od).filter(x => !x.cw && x.k !== 'kgMeat').map(x => <div key={x.k}><dt>{x.nazwa}</dt><dd><b>{x.kg ? x.proc : '–'}</b><small>{x.kg ? `${kgC(x.kg)} kg` : 'nie zważono'}</small></dd></div>)}</dl></>}
      <a className="t-w t-wiecej" href={`#/rozbior${h && h.okres.kgQuarter > 0 ? `/${h.od}` : ''}`}><span>Szczegóły rozbioru</span><ChevronRight size={18} aria-hidden="true" /></a></section>
  </>
}

function Naleznosci() {
  const { data: l, error } = useSalda()
  const zalega = l?.kontrahenci.filter(k => k.poTerminie > 0.004).length ?? 0
  return <section className="t-p" aria-label="Rozrachunki"><h2>Rozrachunki</h2>
    {!l ? <p className="t-czeka">{error ? 'Nie udało się pobrać.' : 'Liczę…'}</p> : <div className="t-sumy"><SumySald l={l} /></div>}
    <a className="t-w t-wiecej" href="#/rozrachunki"><span>{zalega ? `Kto zalega: ${ile(zalega, 'klient', 'klienci', 'klientów')}` : 'Salda klientów'}</span><ChevronRight size={18} aria-hidden="true" /></a></section>
}

function Etapy({ s }: { s: StatusyDnia }) {
  const w = [
    { k: 'przyjecia', n: 'Przyjęcie surowca', v: s.przyjecia.dostaw ? ile(s.przyjecia.dostaw, 'dostawa', 'dostawy', 'dostaw') : '' },
    { k: 'rozbior', n: 'Rozbiór', v: s.rozbior.miesoKg ? `${num(s.rozbior.miesoKg)} kg mięsa` : '' },
    { k: 'masowanie', n: 'Masowanie', v: '' },
    { k: 'realizacja', n: 'Produkcja', v: '' },
    { k: 'wysylki', n: 'Wysyłka', v: s.wysylki.zaladowaneKg ? kg(s.wysylki.zaladowaneKg) : '' },
  ] as const
  return <ol className="t-etapy">{w.map(e => (
    <li key={e.k} className={s[e.k].stan === 'czeka' ? 'czeka' : ''}><i className={`t-k ${s[e.k].stan}`} aria-hidden="true" /><span><b>{e.n}</b><small className={s[e.k].stan}>{opisStatusu(e.k, s[e.k])}</small></span><span className="r">{e.v}</span></li>))}</ol>
}

function Auto({ a }: { a: ZaladunekAuta }) {
  const zam = [...a.orders].sort((x, y) => (x.position ?? 0) - (y.position ?? 0))
  return <section className="t-p" aria-label={`Załadunek ${a.plate || a.name}`}><h2>Załadunek: {a.plate || a.name}</h2>
    <div className="t-pasek" role="progressbar" aria-label="Załadowane palety" aria-valuemin={0} aria-valuemax={a.unitsToLoad} aria-valuenow={a.unitsLoaded}><i style={{ width: `${a.unitsToLoad ? Math.min(100, a.unitsLoaded / a.unitsToLoad * 100) : 0}%` }} /></div>
    <p className="t-opis"><b>{a.unitsLoaded} z {a.unitsToLoad}</b> palet, {num(a.kgLoaded)} z {num(a.kgToLoad)} kg{a.lastLoadedAt ? `, ostatnia ${godz(a.lastLoadedAt)}` : ''}</p>
    {zam.map((o, i) => <a key={o.orderId} className="t-w" href={`#/zamowienie/${encodeURIComponent(o.orderId)}`}><span><b>{i + 1}. {o.clientShortName || o.clientName}</b><small>{o.orderNo}</small></span>
      <span className="r"><b className={o.complete ? 'dobrze' : ''}>{o.complete ? 'komplet' : `${o.unitsHere} z ${o.unitsTotal - o.unitsShippedBefore - (o.unitsOtherVehicles ?? 0)}`}</b><small>{kg(o.kgHere)}</small></span></a>)}
  </section>
}
