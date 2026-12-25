import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { deboningApi, type PartiaSurowca } from '@/lib/api'
import { drukuj } from '@/lib/print'
import { FlagIcon } from '../../../ui/Glyphs'
import { SzkieletBloku } from '../../../ui/Szkielet'
import { kgP, krotkaData, proc1 } from '../statystyki/historia'
import { okres } from '../statystyki/model'
import { filtruj, NAJNOWSZE, posortuj, scalenia, suma, surowce, zmienSort, type Kolumna, type Sort, type Suma } from './model'
import { ZAKRESY, type StanPartii } from './PasekPartii'

const plDzien = (iso: string) => iso.split('-').reverse().join('.')
const kg = (v: number | null) => v == null ? '' : kgP(v)
/** Zero na magazynie blado: wzrok ma łapać to, co jeszcze leży. */
const stan = (v: number) => v > 0.05 ? <b>{kgP(v)}</b> : <span className="slaby">0</span>

/** Każda partia surowca w jednym rzędzie: ile przyszło, ile z niej wyszło i co zostało. */
export function Partie({ active, st, setCtx, druk, onPartia }: { active: boolean; st: StanPartii; setCtx: (n: React.ReactNode) => void; druk: number; onPartia: (nr: string) => void }) {
  const res = useApi(() => deboningApi.partie())
  useNaZywo(['rozbior', 'przyjecia', 'plan'], res.refetch, { aktywny: active, minOdstepMs: 3000 })
  const [surowiec, setSurowiec] = useState<string | null>(null), [sort, setSort] = useState<Sort>(NAJNOWSZE), [drukuje, setDrukuje] = useState(false)
  const dzis = okres('dzis', new Date()).do
  const wZakresie = useMemo(() => filtruj(res.data ?? [], st, dzis), [res.data, st, dzis])
  const rodzaje = useMemo(() => surowce(wZakresie), [wZakresie])
  // Wybrany surowiec, którego nie ma w nowym zakresie, nie może zostawić pustej listy bez powodu.
  const wybrany = rodzaje.some(([n]) => n === surowiec) ? surowiec : null
  const lista = useMemo(() => posortuj(wybrany ? wZakresie.filter(p => p.surowiec === wybrany) : wZakresie, sort), [wZakresie, wybrany, sort])
  const razem = useMemo(() => suma(lista), [lista])
  const sekcje = useMemo<[string, PartiaSurowca[]][]>(() => sort.k !== 'surowiec' ? [['', lista]] : [...new Set(lista.map(p => p.surowiec))].map(n => [n, lista.filter(p => p.surowiec === n)]), [lista, sort.k])

  useEffect(() => { if (active) setCtx(res.data ? <span>Partii <b>{razem.partii}</b>, na magazynie <b>{kgP(razem.magazynKg)} kg</b>{razem.doRozbioruKg > 0 && <>, do rozbioru <b>{kgP(razem.doRozbioruKg)} kg</b></>}</span> : null) }, [active, res.data, razem, setCtx])
  const pierwszyDruk = useRef(druk)
  useEffect(() => { if (druk !== pierwszyDruk.current) { pierwszyDruk.current = druk; setDrukuje(true) } }, [druk])
  useEffect(() => {
    if (!drukuje) return
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'inne', tytul: `Partie surowca ${dzis}` }).finally(() => setDrukuje(false)) }, 50)
    return () => window.clearTimeout(t)
  }, [drukuje]) // eslint-disable-line react-hooks/exhaustive-deps

  const th = (k: Kolumna, tekst: string, klasa = '', span?: number) => <th className={klasa} colSpan={span} aria-sort={sort.k === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
    <button type="button" className={`sr-th${sort.k === k ? ' on' : ''}`} onClick={() => setSort(s => zmienSort(s, k))}>{tekst}{sort.k === k && <i aria-hidden="true">{sort.dir === 1 ? '▲' : '▼'}</i>}</button></th>
  const naglowek = (ekran: boolean) => {
    const h = (k: Kolumna, tekst: string, klasa = '', span?: number) => ekran ? th(k, tekst, klasa, span) : <th className={klasa} colSpan={span}>{tekst}</th>
    return <thead><tr>{h('przyjecie', 'Przyjęcie')}{h('dostawca', 'Dostawca')}{h('partia', 'Partia')}{h('surowiec', 'Surowiec')}{h('przyszloKg', 'Przyszło kg', 'r')}
      {h('miesoPct', 'Mięso', 'r l', 2)}{h('grzbietyPct', 'Grzbiety', 'r l', 2)}{h('kosciPct', 'Kości', 'r l', 2)}{h('zostaloDoRozbioruKg', 'Do rozbioru kg', 'r l')}{h('magazynKg', 'Na magazynie kg', 'r')}</tr></thead>
  }
  const czesci = (x: Pick<PartiaSurowca, 'miesoKg' | 'grzbietyKg' | 'kosciKg' | 'miesoPct' | 'grzbietyPct' | 'kosciPct'>) => ([['miesoKg', 'miesoPct'], ['grzbietyKg', 'grzbietyPct'], ['kosciKg', 'kosciPct']] as const).map(([k, p], i) =>
    <React.Fragment key={k}><td className="r l">{i === 0 ? <b>{kg(x[k])}</b> : kg(x[k])}</td><td className="r pt-pr">{x[p] == null ? '' : `${proc1(x[p])}%`}</td></React.Fragment>)
  const podsumowanie = (s: Suma, nazwa: string, klasa: string) => <tr className={klasa}><td colSpan={4}>{nazwa}</td><td className="r">{kgP(s.przyszloKg)}</td>
    {czesci(s.rozebrane ? s : { miesoKg: null, grzbietyKg: null, kosciKg: null, miesoPct: null, grzbietyPct: null, kosciPct: null })}<td className="r l">{s.doRozbioruKg > 0.05 ? kgP(s.doRozbioruKg) : ''}</td><td className="r">{kgP(s.magazynKg)}</td></tr>

  const cialo = (ekran: boolean) => sekcje.map(([nazwa, l]) => { const span = scalenia(l); return <tbody key={nazwa}>
    {nazwa && podsumowanie(suma(l), `${nazwa}, partii ${l.length}`, 'gr')}
    {l.map((p, i) => <tr key={p.id} className={span[i] !== 1 && !(span[i] === 0 && span[i + 1] !== 0) ? 'pt-razem' : undefined}>
      {span[i] > 0 && <><td className="pt-prz" rowSpan={span[i]}><b>{p.przyjecie || 'bez numeru'}</b><span className="slaby">{p.data ? krotkaData(p.data) : ''}</span></td>
        <td className="pt-dost" rowSpan={span[i]}>{p.dostawca}{p.usluga && <span className="slaby"> usługa</span>}</td></>}
      <td className="pt-nr">{p.doRozbioru && ekran ? <button type="button" className="numer" aria-label={`Partia ${p.partia}`} data-tip="Pokaż ważenia tej partii" onClick={() => onPartia(p.partia)}>{p.partia}</button> : <b>{p.partia}</b>}</td>
      <td>{p.surowiec}{p.wTrakcie && <span className="sr-termin pt-trwa">w rozbiorze</span>}</td><td className="r"><b>{kgP(p.przyszloKg)}</b></td>
      {p.doRozbioru && p.miesoKg == null ? <td colSpan={6} className="l slaby">{p.wTrakcie ? 'jeszcze nie zważono' : p.zostaloDoRozbioruKg! >= p.przyszloKg - 0.05 ? 'jeszcze nie rozbierano' : 'brak ważeń z rozbioru'}</td> : czesci(p)}
      <td className="r l">{(p.zostaloDoRozbioruKg ?? 0) > 0.05 && <b>{kgP(p.zostaloDoRozbioruKg!)}</b>}</td><td className="r">{stan(p.magazynKg)}</td></tr>)}</tbody> })

  if (!res.data) return <div className="sr-ekran">{res.error ? <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie udało się pobrać partii:</b> {res.error} <button className="btn sm" onClick={() => void res.refetch()}>Spróbuj ponownie</button></div></div> : <SzkieletBloku linie={10} opis="Wczytuję partie…" />}</div>
  const puste = st.szukaj.trim() ? 'Nic nie pasuje do wyszukiwania.' : st.zakres === 'magazyn' ? 'Na magazynie nie ma surowca.' : 'W tym okresie nie było przyjęć.'
  return <div className="pt">
    <div className="seg pt-rodzaj" role="group" aria-label="Surowiec">{[[null, wZakresie.length] as [string | null, number], ...rodzaje].map(([n, ile]) => <button key={n ?? ''} type="button" aria-pressed={wybrany === n} onClick={() => setSurowiec(n)}>{n ?? 'Wszystkie surowce'}<span className="count"> {ile}</span></button>)}</div>
    <section className="sr-p" aria-label="Partie surowca">
      <div className="mag-lista"><table className="sr-t pt-t" aria-label="Partie surowca">{naglowek(true)}
        {lista.length ? cialo(true) : <tbody><tr><td colSpan={13}><div className="empty">{puste}</div></td></tr></tbody>}
        {lista.length > 0 && <tfoot>{podsumowanie(razem, `Razem, partii ${razem.partii}`, 'sum')}</tfoot>}</table></div>
    </section>
    {drukuje && createPortal(<div className="print-sheet sr-druk pt-druk"><h1>Partie surowca, stan na {plDzien(dzis)}</h1>
      <p>{st.szukaj.trim() ? `Szukane: ${st.szukaj.trim()}` : ZAKRESY.find(([k]) => k === st.zakres)![1]}{wybrany ? `, ${wybrany}` : ''}</p>
      <table className="sr-t pt-t">{naglowek(false)}{cialo(false)}<tbody>{podsumowanie(razem, `Razem, partii ${razem.partii}`, 'sum')}</tbody></table></div>, document.body)}
  </div>
}
