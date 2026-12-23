import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { openDocumentBlob, wzApi, type PozycjaSurowca } from '@/lib/api'
import { drukuj } from '@/lib/print'
import { CommandBar, useApp, type Cmd } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { SzkieletBloku } from '../../ui/Szkielet'
import { kgC, krotkaData, zl } from '../rozbior/statystyki/historia'
import { Trojkat } from '../rozbior/statystyki/Tabele'
import { KartaPartii } from './KartaPartii'
import { csv, filtruj, grupy, listaTowarow, rozchod, sumaKg, terminOpis, type WidokStanu } from './model'

const WIDOKI: [WidokStanu, string][] = [['stan', 'Na stanie'], ['po', 'Po terminie'], ['zuzyte', 'Zużyte']]
const PUSTO: Record<WidokStanu, string> = { stan: 'Magazyn surowca jest pusty.', po: 'Żadna partia nie jest po terminie.', zuzyte: 'Żadna partia nie została zużyta w ostatnich 60 dniach.' }
/** Mięso z rozbioru: do pierwszego spisu stan bywa wyższy niż w chłodni (zużycie nie zawsze zapisane). */
const WG_ZAPISOW = 'Mięso z/s'
const kluczPoz = (p: PozycjaSurowca) => `${p.typ}:${p.id}`
/** Przyprawionego nie wydaje się na WZ — idzie do produkcji. */
const naWz = (p: PozycjaSurowca) => p.typ !== 'seasoned' && p.stanKg > 0
const plDzien = (iso: string) => iso.split('-').reverse().join('.')

/** Stan surowca: co, z jakiej partii i ile leży. Układ zatwierdzony przez właściciela 22.12.2026. */
export function StanSurowca({ active, setCtx, setCmds }: { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const app = useApp()
  const [widok, setWidok] = useState<WidokStanu>('stan')
  const [towar, setTowar] = useState<string | null>(null)
  const [szukaj, setSzukaj] = useState('')
  const [wybrana, setWybrana] = useState<string | null>(null)
  const [zazn, setZazn] = useState<ReadonlySet<string>>(new Set())
  const [drukuje, setDrukuje] = useState(false)
  const zuzyte = widok === 'zuzyte'
  const res = useApi(() => wzApi.stanSurowca(zuzyte).then(d => ({ zuzyte, d })), [zuzyte])
  useNaZywo(['rozbior', 'przyjecia', 'plan', 'zamowienia'], res.refetch, { aktywny: active, minOdstepMs: 2000 })
  const dane = res.data?.zuzyte === zuzyte ? res.data.d : null
  const dzis = dane?.dzis ?? ''

  const wWidoku = useMemo(() => filtruj(dane?.pozycje ?? [], { widok, towar: null, szukaj }), [dane, widok, szukaj])
  const towary = useMemo(() => listaTowarow(wWidoku), [wWidoku])
  const lista = useMemo(() => towar ? wWidoku.filter(p => p.towar === towar) : wWidoku, [wWidoku, towar])
  const grupyListy = useMemo(() => grupy(lista), [lista])
  const po = useMemo(() => (dane?.pozycje ?? []).filter(p => p.poTerminie), [dane])
  const sel = lista.find(p => kluczPoz(p) === wybrana) ?? lista[0] ?? null
  const doWz = (dane?.pozycje ?? []).filter(p => zazn.has(kluczPoz(p)) && naWz(p))

  const zmienWidok = (w: WidokStanu) => { setWidok(w); setTowar(null); setZazn(new Set()); setWybrana(null) }
  const zaznacz = (p: PozycjaSurowca) => setZazn(z => { const n = new Set(z), k = kluczPoz(p); if (!n.delete(k)) n.add(k); return n })
  const wystaw = () => { app.issueWzFromRaw(doWz.flatMap(p => p.ids)); setZazn(new Set()) }
  const excel = async () => {
    try { await openDocumentBlob(new Blob([new TextEncoder().encode(`\ufeff${csv(lista, dzis)}`)], { type: 'text/csv;charset=utf-8' }), `Stan surowca ${dzis}.csv`) }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się zapisać pliku', detail: e instanceof Error ? e.message : '' }) }
  }

  useEffect(() => { if (active) setCmds([]) }, [active, setCmds])
  useEffect(() => { if (active) setCtx(dane ? <span>Stan na {plDzien(dane.dzis)}{doWz.length ? <>, zaznaczono <b>{doWz.length}</b> ({kgC(sumaKg(doWz))} kg)</> : ''}</span> : null) }, [active, dane, doWz.length, setCtx]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!drukuje) return
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'inne', tytul: `Stan surowca ${dzis}` }).finally(() => setDrukuje(false)) }, 50)
    return () => window.clearTimeout(t)
  }, [drukuje]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Strzałki góra/dół przechodzą po partiach, spacja zaznacza do WZ. */
  const klawisz = (e: React.KeyboardEvent<HTMLElement>, p: PozycjaSurowca) => {
    if (e.key === ' ' && e.target === e.currentTarget) { e.preventDefault(); if (naWz(p)) zaznacz(p); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const n = lista[lista.indexOf(p) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (!n) return
    setWybrana(kluczPoz(n))
    e.currentTarget.closest('table')?.querySelector<HTMLElement>(`tr[data-k="${CSS.escape(kluczPoz(n))}"]`)?.focus()
  }

  const wiersze = (druk: boolean) => grupyListy.map(g => (
    <React.Fragment key={g.towar}>
      <tr className="gr"><td colSpan={druk ? 7 : 8}>{g.towar}</td><td className="r">{zuzyte ? '' : kgC(g.kg)}</td><td colSpan={2} /></tr>
      {g.poz.map(p => {
        const k = kluczPoz(p), t = zuzyte ? { tekst: '', uwaga: false } : terminOpis(p.termin, dzis), s = sel === p && !druk
        return (
          <tr key={k} data-k={k} className={druk ? undefined : `klik${s ? ' sel' : ''}`} aria-selected={druk ? undefined : s} tabIndex={druk ? undefined : s ? 0 : -1}
            onClick={druk ? undefined : () => setWybrana(k)} onKeyDown={druk ? undefined : e => klawisz(e, p)}>
            {!druk && <td className="cb" onClick={e => e.stopPropagation()}>{naWz(p) && !zuzyte && <input type="checkbox" className="cbx" checked={zazn.has(k)} onChange={() => zaznacz(p)} aria-label={`Zaznacz partię ${p.partia}, ${p.towar}`} />}</td>}
            <td><b>{p.partia}</b>{p.mrozone && <span className="slaby"> mrożone</span>}</td><td className="mag-dost">{p.dostawca}</td>
            <td>{p.przyjeto ? krotkaData(p.przyjeto) : ''}</td><td>{p.termin ? krotkaData(p.termin) : ''}</td>
            <td className={t.uwaga ? 'uwaga' : 'slaby'}>{t.uwaga && !druk && <Trojkat />}{t.tekst}</td>
            <td className="r l">{p.przychodKg == null ? '' : kgC(p.przychodKg)}</td><td className="r">{rozchod(p) == null ? '' : kgC(rozchod(p))}</td><td className="r stan">{kgC(p.stanKg)}</td>
            <td className="r slaby">{p.pojemniki || ''}</td><td className="r l" data-tip={p.cenaZRozbioru && p.cena != null && !druk ? 'Ćwiartka i robocizna rozbioru' : undefined}>{p.cena == null ? '' : zl(p.cena)}</td>
          </tr>
        )
      })}
    </React.Fragment>
  ))
  const naglowek = <><th>Partia</th><th>Dostawca</th><th>Przyjęto</th><th>Termin</th><th>Zostało</th><th className="r l">Przychód kg</th><th className="r">Rozchód kg</th><th className="r">Stan kg</th><th className="r">Pojemniki</th><th className="r l">Cena zł/kg</th></>

  return (
    <>
      <CommandBar title="Stan surowca" cmds={[]}
        widoki={<div className="seg" role="group" aria-label="Które partie">{WIDOKI.map(([k, n]) => <button key={k} type="button" aria-pressed={widok === k} onClick={() => zmienWidok(k)}>{n}</button>)}</div>}
        right={<div className="sr-okres">
          <input className="field mag-szukaj" value={szukaj} onChange={e => setSzukaj(e.target.value)} placeholder="Szukaj partii lub dostawcy" aria-label="Szukaj partii lub dostawcy" />
          <button type="button" className="btn sm" disabled={!doWz.length} data-tip={doWz.length ? undefined : 'Zaznacz partie na liście'} onClick={wystaw}>Wystaw WZ{doWz.length ? ` (${doWz.length})` : ''}</button>
          <button type="button" className="btn sm" disabled={!lista.length} onClick={() => setDrukuje(true)}>Drukuj</button>
          <button type="button" className="btn sm" disabled={!lista.length} onClick={() => void excel()}>Excel</button>
        </div>} />
      {res.error && !dane ? <div className="sr-ekran"><div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie udało się pobrać stanu:</b> {res.error} <button className="btn sm" onClick={() => void res.refetch()}>Spróbuj ponownie</button></div></div></div>
        : !dane ? <div className="sr-ekran"><SzkieletBloku linie={8} opis="Wczytuję stan surowca…" /></div>
          : <div className="mag">
            <section className="sr-p" aria-label="Towary">
              <div className="mag-lista"><table className="sr-t mag-tow">
                <thead><tr><th>Towar</th><th className="r">Stan kg</th><th className="r">Partii</th></tr></thead>
                <tbody>
                  {[{ towar: null, kg: null, partii: wWidoku.length }, ...towary].map(t => (
                    <tr key={t.towar ?? ''} className={`klik${t.towar === towar ? ' sel' : ''}`} aria-selected={t.towar === towar} tabIndex={0} onClick={() => setTowar(t.towar)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setTowar(t.towar) } }}>
                      <td>{t.towar ?? 'Wszystkie towary'}{t.towar === WG_ZAPISOW && !zuzyte ? ' *' : ''}</td><td className="r"><b>{t.kg == null || zuzyte ? '' : kgC(t.kg)}</b></td><td className="r slaby">{t.partii}</td></tr>
                  ))}
                </tbody>
              </table></div>
              {!zuzyte && towary.some(t => t.towar === WG_ZAPISOW) && <div className="sr-przyp">* Mięso z/s jest według zapisów. Po spisie pokaże to, co naprawdę leży.</div>}
            </section>
            <div className="mag-pr">
              <section className="sr-p" aria-label="Partie">
                <div className="mag-lista"><table className="sr-t" aria-label="Partie surowca">
                  <thead><tr><th className="cb" aria-label="Zaznacz" />{naglowek}</tr></thead>
                  <tbody>{lista.length ? wiersze(false) : <tr><td colSpan={11}><div className="empty">{szukaj ? 'Nic nie pasuje do wyszukiwania.' : PUSTO[widok]}</div></td></tr>}</tbody>
                </table></div>
                <div className="mag-stopa"><span>Partii <b>{lista.length}</b></span>{towar && !zuzyte && <span>Stan razem <b>{kgC(sumaKg(lista))} kg</b></span>}
                  {widok === 'stan' && po.length > 0 && <span className="ukryte">Wszystkie towary, ukryte po terminie: <b>{po.length}</b> partii, <b>{kgC(sumaKg(po))} kg</b></span>}
                  {zuzyte && <span className="ukryte">Partie zużyte z ostatnich {dane.zuzyteDni} dni</span>}</div>
              </section>
              {sel ? <KartaPartii key={kluczPoz(sel)} p={sel} wersja={dane} onZmiana={() => void res.refetch()} /> : <section className="sr-p"><div className="empty">Zaznacz partię, żeby zobaczyć jej ruchy.</div></section>}
            </div>
          </div>}
      {drukuje && createPortal(<div className="print-sheet sr-druk">
        <h1>Stan surowca, {plDzien(dzis)}</h1>
        <p>{WIDOKI.find(([k]) => k === widok)![1]}{towar ? `, ${towar}` : ''}{szukaj ? `, szukane: ${szukaj}` : ''}</p>
        <table className="sr-t"><thead><tr>{naglowek}</tr></thead><tbody>{wiersze(true)}</tbody></table>
        <div className="ps-foot">Partii {lista.length}.{lista.some(p => p.towar === WG_ZAPISOW) && !zuzyte ? ' Mięso z/s według zapisów, do policzenia przy spisie.' : ''}</div>
      </div>, document.body)}
    </>
  )
}
