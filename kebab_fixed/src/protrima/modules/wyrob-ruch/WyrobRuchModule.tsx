import React, { useEffect, useMemo, useState } from 'react'
import { BarChart3, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { CommandBar, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { wyrobRuchApi, type RuchWyrobu, type WyrobRuch } from '@/lib/api'
import { Liczby } from './Liczby'
import { NAZWA_SKROTU, SKROTY, kgT, liczba, naBiezaco, okresSkrotu, okresStartowy, opis, przesunOkres, tenSam, uwagi, wiersze, wydano, type OkresRuchu } from './model'

type Props = { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }

/** Ile wyprodukowano, ile poszło na faktury i na WZ — na żywo. Tylko do odczytu. */
export function WyrobRuchModule({ active, setCtx, setCmds }: Props) {
  const teraz = new Date()
  const [o, setO] = useState<OkresRuchu>(() => okresStartowy(new Date()))
  const klucz = `${o.od}|${o.do}`, biezacy = naBiezaco(o, teraz)
  const res = useApi(() => wyrobRuchApi.pobierz(o.od, o.do).then(d => ({ klucz, d })), [klucz])
  const stan = useNaZywo(['wyrob', 'zaladunek', 'zamowienia'], res.refetch, { aktywny: active && biezacy, minOdstepMs: 3000 })
  const d = res.data?.klucz === klucz ? res.data.d : null
  const dalej = przesunOkres(o, 1, teraz), refetch = res.refetch

  const cmds = useMemo<Cmd[]>(() => [{ id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: () => void refetch() }], [refetch])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => { if (active) setCtx(<span>{!biezacy ? 'Okres zakończony' : stan === 'online' ? 'Na żywo' : 'Odświeżane co minutę'}</span>) }, [active, biezacy, stan, setCtx])

  return <>
    <CommandBar title="Produkcja i sprzedaż" count="ile wyprodukowano, ile poszło na faktury, a ile na WZ" cmds={cmds} />
    <div className="workarea"><div className="list-pane" style={{ flex: 1, overflow: 'auto' }}><div className="sr-ekran">
      <div className="sr-okres">
        <button type="button" className="btn sm ghost" aria-label="Poprzedni okres" onClick={() => setO(przesunOkres(o, -1, teraz)!)}><ChevronLeft size={15} /></button>
        {o.krok === 'zakres' ? <>
          <input type="date" className="field" aria-label="Od dnia" value={o.od} onChange={e => { const v = e.target.value; if (v) setO({ krok: 'zakres', od: v, do: o.do < v ? v : o.do }) }} /><span className="slaby">–</span>
          <input type="date" className="field" aria-label="Do dnia" value={o.do} onChange={e => { const v = e.target.value; if (v) setO({ krok: 'zakres', od: o.od > v ? v : o.od, do: v }) }} />
        </> : <span className="sr-dzien">{opis(o)}</span>}
        <button type="button" className="btn sm ghost" aria-label="Następny okres" disabled={!dalej} onClick={() => dalej && setO(dalej)}><ChevronRight size={15} /></button>
        <div className="seg" role="group" aria-label="Okres">
          {SKROTY.map(k => { const s = okresSkrotu(k, teraz); return <button key={k} type="button" aria-pressed={o.krok === k && tenSam(o, s)} onClick={() => setO(s)}>{NAZWA_SKROTU[k]}</button> })}
          <button type="button" aria-pressed={o.krok === 'zakres'} onClick={() => setO({ ...o, krok: 'zakres' })}>Od–do</button>
        </div>
      </div>
      {d ? <Tresc d={d} teraz={teraz} onOkres={setO} />
        : res.error ? <Pusto ikona={<BarChart3 size={20} />} tytul="Nie udało się pobrać danych" akcja={<button className="btn sm" onClick={() => void refetch()}>Spróbuj ponownie</button>}>{String(res.error)}</Pusto>
          : <p className="slaby">Liczę…</p>}
    </div></div></div>
  </>
}

function Tresc({ d, teraz, onOkres }: { d: WyrobRuch; teraz: Date; onOkres: (o: OkresRuchu) => void }) {
  const w = wiersze(d, teraz), u = uwagi(d), poMiesiacach = w.some(x => x.klucz.length === 7), usluga = d.razem.usluga.kg > 0
  return <>
    <section className="sr-p" aria-label="Podsumowanie"><Liczby d={d} /></section>
    {u.length > 0 && <section className="sr-p" aria-label="Do wyjaśnienia i poza sprzedażą"><table className="sr-t duza"><tbody>
      {u.map(x => <tr key={x.k}><td>{x.nazwa}</td><td className={`r${x.pilne ? ' sr-termin' : ''}`}><b>{kgT(x.kg)}</b></td><td className="slaby" style={{ width: '70%' }}>{x.opis}</td></tr>)}</tbody></table></section>}
    {w.length === 0 ? <Pusto ikona={<BarChart3 size={20} />} tytul="W tym okresie nic nie zapisano">Tu pojawi się towar dodany w Wyrobie gotowym i wysyłki po załadunku.</Pusto>
      : <div className="sr-2 rowno">
        <Tabela tytul={poMiesiacach ? 'Miesiące' : 'Dni'} pierwsza={poMiesiacach ? 'Miesiąc' : 'Dzień'} usluga={usluga} razem={d.razem}
          w={w.map(x => ({ ...x, onClick: x.okres ? () => onOkres(x.okres!) : undefined }))} />
        <Tabela tytul="Rodzaje kebaba" pierwsza="Rodzaj" usluga={usluga} w={d.rodzaje.map(x => ({ klucz: x.nazwa, nazwa: x.nazwa, r: x }))} />
      </div>}
  </>
}

const kg = (n: number) => n ? liczba(n) : '–'
function Tabela({ tytul, pierwsza, w, usluga, razem }: { tytul: string; pierwsza: string; usluga: boolean; razem?: RuchWyrobu; w: Array<{ klucz: string; nazwa: string; r: RuchWyrobu; onClick?: () => void }> }) {
  const kom = (r: RuchWyrobu) => <><td className="r"><b>{kg(r.produkcja.kg)}</b></td><td className="r">{kg(r.faktury.kg)}</td><td className="r">{kg(r.wz.kg)}</td>{usluga && <td className="r">{kg(r.usluga.kg)}</td>}<td className="r">{kg(wydano(r))}</td></>
  return <section className="sr-p"><div className="sr-ph"><h3>{tytul}</h3><span>kilogramy</span></div>
    <table className="sr-t duza" aria-label={tytul}>
      <thead><tr><th>{pierwsza}</th><th className="r">Wyprodukowano</th><th className="r">Na faktury</th><th className="r">Na WZ</th>{usluga && <th className="r">Usługowo</th>}<th className="r">Razem wydano</th></tr></thead>
      <tbody>{w.map(x => <tr key={x.klucz}><td>{x.onClick ? <button type="button" className="wr-link" onClick={x.onClick}>{x.nazwa}</button> : x.nazwa}</td>{kom(x.r)}</tr>)}
        {razem && w.length > 1 && <tr className="wyb"><td>Razem</td>{kom(razem)}</tr>}</tbody>
    </table></section>
}
