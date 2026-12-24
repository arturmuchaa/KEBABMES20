import React, { useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { deboningApi, type DeboningStats, type RozbiorHistoria, type RozbiorWycinek } from '@/lib/api'
import { weekday } from '../data/model'
import { ile } from '../data/tekst'
import { etykietaOkresu, jedenDzien, kgC, kgP, krotkaData, nazwaWybranego, okresKlucz, proc1, procBilansu, procPola, roznicaCeny, tonCeny, wierszeBilansu, zeZnakiem, zl } from '../modules/rozbior/statystyki/historia'
import { ETYKIETA_OKRESU, okres, opisOkresu, przesun, type Okres, type RodzajOkresu } from '../modules/rozbior/statystyki/model'
import { Liczby } from '../modules/rozbior/statystyki/Tabele'
import { WykresCeny } from '../modules/rozbior/statystyki/WykresCeny'

const SKROTY = ['dzis', 'wczoraj', '7dni', 'miesiac'] as const
const DATA = '\\d{4}-\\d\\d-\\d\\d'
/** Okres w adresie: skrót, jeden dzień albo od_do. Dzięki temu „wstecz” wraca do poprzedniego widoku. */
export const OKRES_W_ADRESIE = new RegExp(`^(${SKROTY.join('|')}|${DATA}(_${DATA})?)$`)
export function okresZAdresu(id: string | undefined, dzis: Date): Okres & { skrot?: RodzajOkresu } {
  const skrot = SKROTY.find(s => s === (id ?? 'dzis'))
  if (skrot) { const { od, do: d } = okres(skrot, dzis); return { od, do: d, skrot } }
  const [od, d = od] = id!.split('_')
  return od <= d ? { od, do: d } : { od: d, do: od }
}
const adres = (o: Okres) => `#/rozbior/${o.od === o.do ? o.od : `${o.od}_${o.do}`}`
/** Zmiana okresu podmienia wpis w historii, żeby „wstecz” nie cofało po jednym dniu. */
const idz = (h: string) => location.replace(h)
const dzienTyg = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return weekday(new Date(y, m - 1, d)) }
const godz = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) : ''
const FRAKCJA = { meat: 'mięso', backs: 'grzbiety', bones: 'kości' } as const
const MAKS = 8

/** Szczegóły rozbioru: te same liczby co „Statystyki” w biurze, ułożone w wiersze na wąski ekran. */
export function Rozbior({ id }: { id?: string }) {
  const teraz = new Date(), o = okresZAdresu(id, teraz), klucz = `${o.od}|${o.do}`
  const naZywo = okres('zakres', teraz, o).naZywo
  const res = useApi(() => Promise.all([deboningApi.stats(o.od, o.do, true), deboningApi.historia(o.od, o.do)]).then(([s, h]) => ({ klucz, s, h })), [klucz])
  useNaZywo(['rozbior'], res.refetch, { aktywny: naZywo, minOdstepMs: 3000 })
  const dane = res.data?.klucz === klucz ? res.data : null
  return <>
    <Wybor o={o} teraz={teraz} />
    {dane ? <Tresc key={klucz} s={dane.s} h={dane.h} teraz={teraz} />
      : res.error ? <div className="t-tekst">Nie udało się pobrać statystyk.<br /><button type="button" className="btn" onClick={() => void res.refetch()}>Spróbuj ponownie</button></div> : <p className="t-czeka">Liczę rozbiór…</p>}
  </>
}

function Wybor({ o, teraz }: { o: Okres & { skrot?: RodzajOkresu }; teraz: Date }) {
  const [zakres, setZakres] = useState(false)
  const dalej = przesun(o, 1, teraz), max = okres('dzis', teraz).do
  const zazn = o.skrot ?? SKROTY.find(k => { const x = okres(k, teraz); return x.od === o.od && x.do === o.do })
  const pole = (nazwa: string, v: string, zmien: (x: string) => Okres) => <label>{nazwa}<input type="date" className="field" value={v} max={max} onChange={e => { if (e.target.value && e.target.value <= max) idz(adres(zmien(e.target.value))) }} /></label>
  return <section className="t-osobno t-okres" aria-label="Okres">
    <div className="t-filtry" role="group" aria-label="Szybki wybór okresu">{SKROTY.map(k => <button type="button" key={k} aria-pressed={k === zazn} onClick={() => idz(`#/rozbior/${k}`)}>{ETYKIETA_OKRESU[k]}</button>)}</div>
    <div className="t-okres-w"><button type="button" className="t-ikona" aria-label="Wcześniej" onClick={() => idz(adres(przesun(o, -1, teraz)))}><ChevronLeft size={22} /></button>
      <button type="button" className="t-okres-n" aria-expanded={zakres} onClick={() => setZakres(!zakres)}><b>{opisOkresu(o)}</b>{o.od === o.do && <small>{dzienTyg(o.od)}</small>}<ChevronDown size={18} aria-hidden="true" /></button>
      <button type="button" className="t-ikona" aria-label="Później" disabled={dalej.do === o.do} onClick={() => idz(adres(dalej))}><ChevronRight size={22} /></button></div>
    {zakres && <div className="t-dwa t-okres-d">{pole('Od', o.od, x => ({ od: x, do: x > o.do ? x : o.do }))}{pole('Do', o.do, x => ({ od: x < o.od ? x : o.od, do: x }))}</div>}
  </section>
}

function Tresc({ s, h, teraz }: { s: DeboningStats; h: RozbiorHistoria; teraz: Date }) {
  const wTrakcie = !!s.live, czeka = s.live?.openTakes ?? []
  const pusto = s.summary.quarters === 0 && s.summary.kgBacks === 0 && s.summary.kgBones === 0
  const poprz = okresKlucz(h, 'poprzedni')
  const wOkresie = h.dni.filter(d => d.data >= h.od && d.data <= h.do && d.kgQuarter > 0).reverse()
  const dzien = (d: RozbiorHistoria['dni'][number]) => <a key={d.data} className="t-w" href={`#/rozbior/${d.data}`}><Wycinek w={d} tytul={`${dzienTyg(d.data)} ${krotkaData(d.data)}`} /></a>
  return <>
    {pusto ? <div className="t-tekst"><b>{jedenDzien(h) ? (wTrakcie ? 'Dziś nic jeszcze nie zważono' : 'W tym dniu nie było rozbioru') : 'W tym okresie nie było rozbioru'}</b>
      {poprz && poprz.kgQuarter > 0 && <><br /><button type="button" className="btn" onClick={() => idz(adres({ od: poprz.do, do: poprz.do }))}>Pokaż ostatni dzień rozbioru, {krotkaData(poprz.do)}</button></>}</div>
      : <><section className="t-p" aria-label="Podsumowanie"><Liczby h={h} dzis={teraz} powod />
        {h.okres.kgBezCeny > 0 && <p className="t-uwaga">{kgC(h.okres.kgBezCeny)} kg ćwiartki nie ma ceny. Wpisz ją w Przyjęciach surowca w biurze.</p>}</section>
        <Bilans h={h} wTrakcie={wTrakcie} /></>}
    {czeka.length > 0 && <section className="t-p" aria-label="W toku na hali"><h2>W toku na hali<b>{kgC(czeka.reduce((a, t) => a + t.kgQuarter, 0))} kg</b></h2>
      {czeka.map(t => <div key={t.entryId} className="t-w"><span><b>{t.workerName}</b><small>partia {t.batchNo}</small></span><span className="r"><b>{kgC(t.kgQuarter)} kg</b><small>{t.since && `od ${godz(t.since)}`}</small></span></div>)}</section>}
    <Ceny h={h} teraz={teraz} />
    {!pusto && <>
      <WykresCeny h={h} />
      {!jedenDzien(h) && wOkresie.length > 0 && <Lista tytul="Dzień po dniu" ilosc={wOkresie.length} wiersze={wOkresie.map(dzien)} />}
      <Pracownicy s={s} h={h} />
      <Lista tytul="Partie" ilosc={h.partie.length} wiersze={[...h.partie].sort((a, b) => b.partia.localeCompare(a.partia, 'pl', { numeric: true })).map(p => <div key={p.partia} className="t-w"><Wycinek w={p} tytul={p.partia} pod={p.dostawca} /></div>)} />
    </>}
    <Lista tytul={`Dostawcy od ${krotkaData(h.dostawcyOd)}`} ilosc={h.dostawcy.length} wiersze={h.dostawcy.map(d => <div key={d.dostawca} className="t-w"><Wycinek w={d} tytul={d.dostawca || 'Bez dostawcy'}
      pod={d.partieMin != null && d.partieMax != null && d.partieMin !== d.partieMax ? `partie od ${proc1(d.partieMin)}% do ${proc1(d.partieMax)}% mięsa` : ''} /></div>)} />
    {(s.manualList?.length ?? 0) > 0 && <Lista tytul="Ważenia ręczne" ilosc={s.manualList!.length} wiersze={s.manualList!.map((m, i) => <div key={i} className="t-w"><span><b>{m.workerName ?? 'cała partia'}</b><small>partia {m.batchNo}, {FRAKCJA[m.fraction]}{m.reason && `, ${m.reason}`}</small></span>
      <span className="r"><b>{kgP(m.kg)} kg</b><small>{m.at && `${jedenDzien(h) ? '' : `${krotkaData(new Date(m.at).toLocaleDateString('sv-SE'))} `}${godz(m.at)}`}</small></span></div>)} />}
  </>
}

/** Dzień, partia albo dostawca: po prawej zawsze procent mięsa i cena 1 kg mięsa. */
function Wycinek({ w, tytul, pod }: { w: RozbiorWycinek; tytul: string; pod?: string }) {
  return <><span><b>{tytul}</b>{pod && <small>{pod}</small>}<small>ćwiartka {kgC(w.kgQuarter)} kg{w.pricePerKg != null && ` po ${zl(w.pricePerKg)} zł`}</small><small>{w.kgBacks || w.kgBones ? `grzbiety ${proc1(w.backsPct)}%, kości ${proc1(w.bonesPct)}%` : 'grzbiety i kości niezważone'}</small></span>
    <span className="r"><b className="t-duza">{proc1(procPola(w, 'kgMeat'))}%</b><small>{kgC(w.kgMeat)} kg mięsa</small><small>{w.meatCostPerKg == null ? 'bez ceny' : `${zl(w.meatCostPerKg)} zł za kg`}</small></span></>
}

function Lista({ tytul, ilosc, wiersze }: { tytul: string; ilosc: number; wiersze: React.ReactNode[] }) {
  const [wszystkie, setWszystkie] = useState(false)
  if (!ilosc) return null
  return <section className="t-p" aria-label={tytul}><h2>{tytul}{ilosc > MAKS && <small>{ilosc}</small>}</h2>{wszystkie ? wiersze : wiersze.slice(0, MAKS)}
    {ilosc > MAKS && !wszystkie && <button type="button" className="t-w t-wiecej" onClick={() => setWszystkie(true)}>Pokaż wszystkie, {ilosc}</button>}</section>
}

export function Bilans({ h, wTrakcie }: { h: RozbiorHistoria; wTrakcie: boolean }) {
  return <section className="t-p" aria-label="Ile wyszło z ćwiartki"><h2>Ile wyszło z ćwiartki</h2>{wierszeBilansu(h, wTrakcie).filter(x => !x.cw).map(x => <div key={x.k} className="t-w">
    <span><b>{x.nazwa}</b>{x.r && <small>zwykle {procBilansu(x.r.srednio, x.k)}{x.oc && <>, <span className={x.oc.ton === 'uwaga' ? 't-uw' : x.oc.ton}>{x.oc.tekst}</span></>}</small>}</span>
    <span className="r"><b className="t-duza">{x.proc}</b><small>{kgC(x.kg)} kg</small></span></div>)}</section>
}

function Ceny({ h, teraz }: { h: RozbiorHistoria; teraz: Date }) {
  const w = h.okresy.filter(o => o.kgQuarter > 0 && !(o.od === h.od && o.do === h.do)), kiedy = nazwaWybranego(h, teraz) === 'Dziś' ? 'dziś' : jedenDzien(h) ? 'tego dnia' : 'w okresie'
  if (!w.length) return null
  return <section className="t-p" aria-label="Cena 1 kg mięsa"><h2>1 kg mięsa wcześniej{h.okres.meatCostPerKg != null && <b>{kiedy} {zl(h.okres.meatCostPerKg)} zł</b>}</h2>{w.map(o => <div key={o.klucz} className="t-w">
    <span><b>{etykietaOkresu(o, h, teraz)}</b><small>ćwiartka {zl(o.pricePerKg)} zł, mięsa {proc1(o.avgYield)}%</small></span>
    <span className="r"><b className="t-duza">{zl(o.meatCostPerKg)} zł</b><small className={tonCeny(h.okres.meatCostPerKg, o.meatCostPerKg)}>{h.okres.meatCostPerKg != null && o.meatCostPerKg != null && `${kiedy} ${roznicaCeny(h.okres.meatCostPerKg, o.meatCostPerKg)}`}</small></span></div>)}</section>
}

function Pracownicy({ s, h }: { s: DeboningStats; h: RozbiorHistoria }) {
  const [otwarty, setOtwarty] = useState<string | null>(null)
  const po = new Map(h.stanowiska.map(x => [x.workerId, x]))
  if (!s.workers.length) return null
  const roz = (kg: number) => <span className={kg >= 5 ? 'dobrze' : kg <= -5 ? 'zle' : ''}>{zeZnakiem(kg)} kg</span>
  return <section className="t-p" aria-label="Pracownicy"><h2>Pracownicy<small>{kgC(s.summary.kgPerHour)} kg/h na osobę</small></h2>
    <p className="t-opis t-nota">Plus i minus: ile kg mięsa więcej lub mniej niż średnio z tych samych partii.</p>
    {[...s.workers].sort((a, b) => b.kgQuarter - a.kgQuarter).map(w => {
      const otw = otwarty === w.workerId, x = po.get(w.workerId), dni = s.workerDaily[w.workerId] ?? [], furtki = s.overrides?.byWorker[w.workerId] ?? 0
      return <React.Fragment key={w.workerId}><button type="button" className="t-w" aria-expanded={otw} onClick={() => setOtwarty(otw ? null : w.workerId)}>
        <span><b>{w.workerName}</b>{w.crewSize > 1 && ' (para)'}<small>ćwiartka {kgC(w.kgQuarter)} kg, mięso {kgP(w.kgMeat)} kg</small></span>
        <span className="r"><b className="t-duza">{proc1(w.avgYield)}%</b><small>{x && roz(x.okresKg)}</small></span><ChevronDown size={18} aria-hidden="true" /></button>
        {otw && <dl className="t-dane t-rozw"><div><dt>Tempo na osobę</dt><dd>{kgC(w.kgPerHour)} kg/h</dd></div>
          {x && <div><dt>Do średniej od {krotkaData(h.stanowiskaOd)}</dt><dd>{roz(x.dwaTygodnieKg)}</dd></div>}
          {!!w.manualWeighings && <div><dt>{ile(w.manualWeighings, 'ważenie ręczne', 'ważenia ręczne', 'ważeń ręcznych')}</dt><dd>{kgP(w.manualKg ?? 0)} kg</dd></div>}
          {furtki > 0 && <div><dt>Użyte hasło 0099</dt><dd>{ile(furtki, 'raz', 'razy', 'razy')}</dd></div>}
          {!jedenDzien(h) && dni.map(d => <div key={d.date}><dt>{dzienTyg(d.date)} {krotkaData(d.date)}, ćwiartka {kgC(d.kgQuarter)} kg</dt><dd>{proc1(d.avgYield)}%</dd></div>)}</dl>}
      </React.Fragment> })}</section>
}
