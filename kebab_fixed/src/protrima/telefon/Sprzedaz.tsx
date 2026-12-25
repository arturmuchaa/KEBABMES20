import React, { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { wyrobRuchApi, type RuchWyrobu, type WyrobRuch } from '@/lib/api'
import { Liczby } from '../modules/wyrob-ruch/Liczby'
import { NAZWA_SKROTU, SKROTY, kgT, liczba, naBiezaco, okresSkrotu, okresStartowy, opis, przesunOkres, tenSam, uwagi, wiersze, type OkresRuchu } from '../modules/wyrob-ruch/model'

export function useRuch(o: OkresRuchu) {
  const klucz = `${o.od}|${o.do}`
  const res = useApi(() => wyrobRuchApi.pobierz(o.od, o.do).then(d => ({ klucz, d })), [klucz])
  useNaZywo(['wyrob', 'zaladunek', 'zamowienia'], res.refetch, { aktywny: naBiezaco(o, new Date()), minOdstepMs: 3000 })
  return { d: res.data?.klucz === klucz ? res.data.d : null, blad: !!res.error, ponow: () => void res.refetch() }
}

/** Produkcja i sprzedaż: te same liczby co w biurze, wiersze zamiast tabel. */
export function Sprzedaz() {
  const teraz = new Date(), [o, setO] = useState<OkresRuchu>(() => okresStartowy(new Date()))
  const { d, blad, ponow } = useRuch(o), dalej = przesunOkres(o, 1, teraz)
  return <>
    <section className="t-osobno t-okres" aria-label="Okres">
      <div className="t-filtry t-nierowne" role="group" aria-label="Szybki wybór okresu">{SKROTY.map(k => { const s = okresSkrotu(k, teraz); return <button type="button" key={k} aria-pressed={o.krok === k && tenSam(o, s)} onClick={() => setO(s)}>{NAZWA_SKROTU[k]}</button> })}</div>
      <div className="t-okres-w"><button type="button" className="t-ikona" aria-label="Wcześniej" onClick={() => setO(przesunOkres(o, -1, teraz)!)}><ChevronLeft size={22} /></button>
        <span className="t-okres-n"><b>{opis(o)}</b></span>
        <button type="button" className="t-ikona" aria-label="Później" disabled={!dalej} onClick={() => dalej && setO(dalej)}><ChevronRight size={22} /></button></div>
    </section>
    {d ? <Tresc d={d} teraz={teraz} onOkres={n => { setO(n); window.scrollTo(0, 0) }} />
      : blad ? <div className="t-tekst">Nie udało się pobrać danych.<br /><button type="button" className="btn" onClick={ponow}>Spróbuj ponownie</button></div> : <p className="t-czeka">Liczę…</p>}
  </>
}

function Tresc({ d, teraz, onOkres }: { d: WyrobRuch; teraz: Date; onOkres: (o: OkresRuchu) => void }) {
  const w = wiersze(d, teraz), u = uwagi(d)
  return <>
    <section className="t-osobno" aria-label="Podsumowanie"><Liczby d={d} />
      {u.map(x => <div key={x.k} className="t-w"><span><b>{x.nazwa}</b><small>{x.opis}</small></span><span className={`r${x.pilne ? ' t-uw' : ''}`}><b>{kgT(x.kg)}</b></span></div>)}</section>
    {w.length === 0 ? <div className="t-tekst">W tym okresie nic nie zapisano.</div> : <>
      {(w.length > 1 || w[0].okres) && <section className="t-p" aria-label="Po kolei"><h2>{w[0].klucz.length === 7 ? 'Miesiące' : 'Dni'}</h2>
        {w.map(x => x.okres ? <button type="button" key={x.klucz} className="t-w" onClick={() => onOkres(x.okres!)}><Wiersz nazwa={x.nazwa} r={x.r} /><ChevronRight size={16} aria-hidden="true" /></button>
          : <div key={x.klucz} className="t-w"><Wiersz nazwa={x.nazwa} r={x.r} /></div>)}</section>}
      <section className="t-p" aria-label="Rodzaje kebaba"><h2>Rodzaje kebaba</h2>{d.rodzaje.map(x => <div key={x.nazwa} className="t-w"><Wiersz nazwa={x.nazwa} r={x} /></div>)}</section>
    </>}
  </>
}

function Wiersz({ nazwa, r }: { nazwa: string; r: RuchWyrobu }) {
  return <span className="t-ruch"><b>{nazwa}</b><span>{([['wyprodukowano', r.produkcja.kg], ['na faktury', r.faktury.kg], ['na WZ', r.wz.kg]] as const).map(([n, v]) => <span key={n}><small>{n}</small>{v ? liczba(v) : '–'}</span>)}</span></span>
}

/** Pulpit: dzisiejsze i narastające liczby bez wchodzenia głębiej. */
export function SprzedazPulpit() {
  const [o] = useState(() => okresStartowy(new Date())), { d, blad } = useRuch(o)
  return <section className="t-p" aria-label="Produkcja i sprzedaż"><h2>Produkcja i sprzedaż<small>{o.krok === 'rok' ? 'od 1 stycznia' : 'w tym miesiącu'}</small></h2>
    {d ? <Liczby d={d} /> : <p className="t-czeka">{blad ? 'Nie udało się pobrać.' : 'Liczę…'}</p>}
    <a className="t-w t-wiecej" href="#/sprzedaz"><span>Dni, miesiące i rodzaje</span><ChevronRight size={16} aria-hidden="true" /></a></section>
}
