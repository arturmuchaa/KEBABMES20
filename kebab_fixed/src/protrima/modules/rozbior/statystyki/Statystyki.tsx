import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { BarChart3 } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { deboningApi, type DeboningStats, type RozbiorHistoria, type RozbiorWycinek } from '@/lib/api'
import { drukuj } from '@/lib/print'
import { ile } from '../../../data/tekst'
import { Pusto } from '../../../ui/Pusto'
import { SzkieletBloku } from '../../../ui/Szkielet'
import { FlagIcon } from '../../../ui/Glyphs'
import { okres } from './model'
import { jedenDzien, kgC, kgP, krotkaData, nazwaWybranego, proc1, procPola, zdanieCeny, zdanieMiesa, zeZnakiem, zl, type Zdanie } from './historia'
import { BlokCeny, TabelaBilansu, TabelaCen, Trojkat } from './Tabele'
import { WykresCeny } from './WykresCeny'
import type { StanOkresu } from './PasekOkresu'

const godz = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) : '–'
const dzienGodz = (iso: string | null) => iso ? `${krotkaData(new Date(iso).toLocaleDateString('sv-SE'))} ${godz(iso)}` : '–'
const FRAKCJA = { meat: 'mięso', backs: 'grzbiety', bones: 'kości' } as const

/**
 * Statystyki rozbioru (układ zatwierdzony przez właściciela 22.12.2026): na górze
 * cena 1 kg mięsa z porównaniem do historii i ile wyszło z ćwiartki, pod spodem
 * stanowiska oraz partie i dostawcy. Kilogramy z tego samego liczenia co płace.
 */
export function Statystyki({ active, st, onPartia, setCtx, druk = 0 }: {
  active: boolean; st: StanOkresu; onPartia: (batchNo: string) => void; setCtx: (n: React.ReactNode) => void
  /** Zmiana wartości = polecenie wydruku z paska. */
  druk?: number
}) {
  const { o } = st
  const teraz = new Date()
  const naZywo = okres('zakres', teraz, o).naZywo
  // Dane pamiętają swój okres: po zmianie okresu stare liczby nie stoją pod nowym opisem.
  const klucz = `${o.od}|${o.do}`
  const res = useApi(() => Promise.all([deboningApi.stats(o.od, o.do, true), deboningApi.historia(o.od, o.do)])
    .then(([s, h]) => ({ klucz: `${o.od}|${o.do}`, s, h })), [o.od, o.do])
  const stanLive = useNaZywo(['rozbior'], res.refetch, { aktywny: active && naZywo })
  const dane = res.data && res.data.klucz === klucz ? res.data : null
  const s = dane?.s, h = dane?.h
  const pusto = !!s && s.summary.quarters === 0 && s.summary.kgBacks === 0 && s.summary.kgBones === 0

  useEffect(() => {
    if (!active) return
    setCtx(!s || !h ? null : <>
      <span>{nazwaWybranego(h, new Date())} {ile(s.summary.headcount, 'osoba', 'osoby', 'osób')} na {ile(s.summary.workers, 'stanowisku', 'stanowiskach', 'stanowiskach')}{s.live ? `, ostatnie ważenie ${godz(Object.values(s.live.lastWeighByWorker).sort().pop() ?? null)}` : ''}</span>
      <span>Ważenia ręczne <b>{s.weighing?.manualCount ?? 0}</b>, hasło 0099 <b>{s.overrides?.total ?? 0}</b>, poprawki <b>{s.corrections?.edits ?? 0}</b>, usunięte wpisy <b>{s.corrections?.deleted ?? 0}</b></span>
      {naZywo && <span>{stanLive === 'offline' ? 'Odświeżane co minutę' : 'Na żywo'}</span>}
    </>)
  }, [active, s, h, naZywo, stanLive, setCtx])

  const [drukuje, setDrukuje] = useState(false)
  useEffect(() => { if (druk) setDrukuje(true) }, [druk])
  useEffect(() => {
    if (!drukuje) return
    if (!s || !h || pusto) { setDrukuje(false); return }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'inne', tytul: `Rozbiór ${h.od === h.do ? h.od : `${h.od} – ${h.do}`}` }).finally(() => setDrukuje(false)) }, 50)
    return () => window.clearTimeout(t)
  }, [drukuje]) // eslint-disable-line react-hooks/exhaustive-deps

  if (res.error) return <div className="sr-ekran"><div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie udało się pobrać statystyk:</b> {res.error} <button className="btn sm" onClick={() => void res.refetch()}>Spróbuj ponownie</button></div></div></div>
  if (!s || !h) return <div className="sr-ekran"><SzkieletBloku linie={6} opis="Liczę statystyki rozbioru…" /></div>
  const wTrakcie = !!s.live
  return (
    <div className="sr-ekran">
      <div className="sr-2">
        <section className="sr-p" aria-label="Cena">
          <BlokCeny h={h} dzis={teraz} />
          <TabelaCen h={h} dzis={teraz} />
          {h.okres.kgBezCeny > 0 && <div className="sr-przyp"><Trojkat /><span className="uwaga">{kgC(h.okres.kgBezCeny)} kg ćwiartki bez ceny.</span> Wpisz ją w Przyjęciach surowca.</div>}
        </section>
        <section className="sr-p" aria-label="Wydajność">
          {pusto
            ? <Pusto ikona={<BarChart3 size={22} />} tytul={!jedenDzien(h) ? 'W tym okresie nie było rozbioru' : wTrakcie ? 'Dziś nic jeszcze nie zważono' : 'W tym dniu nie było rozbioru'}>
              {wTrakcie && s.live!.openTakes.length ? `Na hali ${ile(s.live!.openTakes.length, 'pobranie czeka', 'pobrania czekają', 'pobrań czeka')} na wagę.` : 'Wybierz inny dzień strzałkami u góry.'}</Pusto>
            : <><Naglowek z={zdanieMiesa(h)} /><TabelaBilansu h={h} dzis={teraz} pelna wTrakcie={wTrakcie} /></>}
        </section>
      </div>
      {(!pusto || wTrakcie) && <div className="sr-2 rowno">
        <div className="sr-kol">
          {!pusto && <Pracownicy s={s} h={h} teraz={teraz} />}
          {s.live && s.live.openTakes.length > 0 && <WToku live={s.live} />}
          {(s.manualList?.length ?? 0) > 0 && <Reczne s={s} />}
        </div>
        {!pusto && <div className="sr-kol">
          <WykresCeny h={h} />
          <Partie h={h} teraz={teraz} onPartia={onPartia} />
        </div>}
      </div>}
      {drukuje && createPortal(<div className="print-sheet sr-druk">
        <h1>Rozbiór, {h.od === h.do ? h.od.split('-').reverse().join('.') : `${h.od.split('-').reverse().join('.')} – ${h.do.split('-').reverse().join('.')}`}</h1>
        {[zdanieCeny(h, teraz), zdanieMiesa(h)].map((z, i) => <p key={i}><b>{z.naglowek}</b>. {z.opis}</p>)}
        <h2>Cena</h2><TabelaCen h={h} dzis={teraz} />
        <h2>Ile wyszło z ćwiartki</h2><TabelaBilansu h={h} dzis={teraz} pelna wTrakcie={wTrakcie} />
        <Pracownicy s={s} h={h} teraz={teraz} />
        <Partie h={h} teraz={teraz} onPartia={() => undefined} />
      </div>, document.body)}
    </div>
  )
}

const Naglowek = ({ z }: { z: Zdanie }) => <div className={`sr-zdanie ${z.ton ?? 'zwykle'}`}>{z.naglowek && <h2>{z.naglowek}</h2>}{z.opis && <p>{z.opis}</p>}</div>

/** Kilogramy mięsa ponad średnią (zielono) albo poniżej (czerwono), zawsze ze znakiem. */
const Odchylenie = ({ v }: { v: number }) => { const t = zeZnakiem(v); return <span className={`sr-ton ${t[0] === '+' ? 'dobrze' : t[0] === '−' ? 'zle' : 'zwykle'}`}>{t}</span> }

const Odchylenie1 = ({ v }: { v: number }) => { const t = zeZnakiem(v, 1); return <span className={`sr-ton ${t[0] === '+' ? 'dobrze' : t[0] === '−' ? 'zle' : 'zwykle'}`}>{t}</span> }

type KolPrac = 'workerName' | 'kgQuarter' | 'kgMeat' | 'avgYield' | 'okresKg' | 'dwaTygodnieKg' | 'kgPerHour'
function Pracownicy({ s, h, teraz }: { s: DeboningStats; h: RozbiorHistoria; teraz: Date }) {
  const [sort, setSort] = useState<{ k: KolPrac; dir: 1 | -1 }>({ k: 'kgQuarter', dir: -1 })
  const [otwarty, setOtwarty] = useState<string | null>(null)
  const wiersze = useMemo(() => {
    const po = new Map(h.stanowiska.map(x => [x.workerId, x]))
    return s.workers.map(w => ({ ...w, okresKg: po.get(w.workerId)?.okresKg ?? null, dwaTygodnieKg: po.get(w.workerId)?.dwaTygodnieKg ?? null }))
      .sort((a, b) => { const x = a[sort.k], y = b[sort.k]; return (typeof x === 'string' ? x.localeCompare(String(y), 'pl') : Number(x ?? -1e9) - Number(y ?? -1e9)) * sort.dir })
  }, [s.workers, h.stanowiska, sort])
  const mx = Math.max(50, ...wiersze.map(w => Math.abs(w.dwaTygodnieKg ?? 0)))
  const zDniami = !jedenDzien(h)
  const th = (k: KolPrac, tekst: string, klasa?: string, span?: number) => (
    <th className={klasa} colSpan={span} aria-sort={sort.k === k ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="sr-th" onClick={() => setSort(p => ({ k, dir: p.k === k ? (p.dir === 1 ? -1 : 1) : (k === 'workerName' ? 1 : -1) }))}>{tekst}</button></th>)
  const naz = nazwaWybranego(h, teraz)
  return (
    <section className="sr-p" aria-label="Pracownicy">
      <div className="sr-ph"><h3>Pracownicy</h3><span>kg mięsa więcej lub mniej niż średnio z tych samych partii</span></div>
      <table className="sr-t">
        <thead><tr>{th('workerName', 'Stanowisko')}{th('kgQuarter', 'Ćwiartka kg', 'r')}{th('kgMeat', 'Mięso kg', 'r')}{th('avgYield', 'Mięso %', 'r')}
          {th('okresKg', zDniami ? 'Okres kg' : `${naz} kg`, 'r l')}{th('dwaTygodnieKg', `Od ${krotkaData(h.stanowiskaOd)} kg`, 'l', 2)}{th('kgPerHour', 'kg/h os.', 'r l')}</tr></thead>
        <tbody>{wiersze.map(w => {
          const otw = otwarty === w.workerId, furtki = s.overrides?.byWorker[w.workerId] ?? 0
          const uwagi = [w.manualWeighings ? `${ile(w.manualWeighings, 'ważenie ręczne', 'ważenia ręczne', 'ważeń ręcznych')}, ${kgP(w.manualKg ?? 0)} kg` : '', furtki ? `hasło 0099: ${furtki}` : ''].filter(Boolean).join('; ')
          const proc = Math.min(50, Math.abs(w.dwaTygodnieKg ?? 0) / mx * 50)
          return (
            <React.Fragment key={w.workerId}>
              <tr className={zDniami ? `klik${otw ? ' sel' : ''}` : undefined} onClick={zDniami ? () => setOtwarty(otw ? null : w.workerId) : undefined} aria-expanded={zDniami ? otw : undefined}
                tabIndex={zDniami ? 0 : undefined} onKeyDown={zDniami ? e => { if (e.key === 'Enter') setOtwarty(otw ? null : w.workerId) } : undefined}>
                <td><b>{w.workerName}</b>{w.crewSize > 1 && <span className="slaby"> para</span>}{uwagi && <span aria-label={uwagi} data-tip={uwagi}> <Trojkat /></span>}</td>
                <td className="r">{kgC(w.kgQuarter)}</td><td className="r">{kgP(w.kgMeat)}</td><td className="r"><b>{proc1(w.avgYield)}%</b></td>
                <td className="r l">{w.okresKg == null ? '' : <Odchylenie v={w.okresKg} />}</td>
                <td className="r l" style={{ width: 56 }}>{w.dwaTygodnieKg == null ? '' : <Odchylenie v={w.dwaTygodnieKg} />}</td>
                <td>{w.dwaTygodnieKg != null && <span className="sr-odch" aria-hidden="true"><i className={w.dwaTygodnieKg > 0 ? 'dobrze' : 'zle'} style={{ left: `${w.dwaTygodnieKg > 0 ? 50 : 50 - proc}%`, width: `${proc}%` }} /></span>}</td>
                <td className="r l">{kgC(w.kgPerHour)}</td>
              </tr>
              {otw && zDniami && (s.workerDaily[w.workerId] ?? []).map(d => (
                <tr key={d.date}><td className="slaby" style={{ paddingLeft: 30 }}>{krotkaData(d.date)}</td><td className="r">{kgC(d.kgQuarter)}</td><td className="r">{kgP(d.kgMeat)}</td><td className="r">{proc1(d.avgYield)}%</td>
                  <td className="l" /><td className="l" colSpan={2} /><td className="l" /></tr>))}
            </React.Fragment>
          )
        })}</tbody>
        <tfoot><tr className="sum"><td>Razem</td><td className="r">{kgC(s.summary.kgQuarter)}</td><td className="r">{kgP(s.summary.kgMeat)}</td><td className="r">{proc1(s.summary.avgYield)}%</td>
          <td className="l" /><td className="l" colSpan={2} /><td className="r l">{kgC(s.summary.kgPerHour)}</td></tr></tfoot>
      </table>
    </section>
  )
}

function Partie({ h, teraz, onPartia }: { h: RozbiorHistoria; teraz: Date; onPartia: (n: string) => void }) {
  const q = h.dostawcy.reduce((a, d) => a + d.kgQuarter, 0)
  const sr = q ? h.dostawcy.reduce((a, d) => a + d.kgMeat, 0) / q * 100 : 0
  const ceny = h.dostawcy.flatMap(d => d.meatCostPerKg ?? [])
  const najtaniej = ceny.length > 1 ? Math.min(...ceny) : null
  const wiersz = (klucz: string, nazwa: React.ReactNode, w: RozbiorWycinek, opis?: string, tani = false) => {
    const y = procPola(w, 'kgMeat')
    return (
      <tr key={klucz}><td className="sr-part">{nazwa}</td><td className="r">{kgC(w.kgQuarter)}</td><td className="r"><b>{proc1(y)}%</b></td>
        <td className="r" data-tip={opis}>{y != null && sr > 0 && <Odchylenie1 v={y - sr} />}</td>
        <td className="r">{proc1(w.backsPct)}%</td><td className="r">{proc1(w.bonesPct)}%</td><td className="r l">{zl(w.pricePerKg)}</td><td className="r"><b className={tani ? 'sr-ton dobrze' : undefined} data-tip={tani ? 'Najtańsze mięso ze wszystkich dostawców' : undefined}>{tani && '▼ '}{zl(w.meatCostPerKg)}</b></td></tr>
    )
  }
  return (
    <section className="sr-p" aria-label="Partie i dostawcy">
      <div className="sr-ph"><h3>Partie i dostawcy</h3><span>cena mięsa to ćwiartka i robocizna rozbioru</span></div>
      <div className="sr-przew"><table className="sr-t">
        <thead><tr><th className="sr-part">Partia, dostawca</th><th className="r">Ćwiartka kg</th><th className="r">Mięso</th><th className="r" data-tip="Ile punktów procentowych mięsa więcej lub mniej niż średnio ze wszystkich dostawców">do średniej</th><th className="r">Grzbiety</th><th className="r">Kości</th><th className="r l">Cena zł</th><th className="r">1 kg mięsa zł</th></tr></thead>
        <tbody>
          {h.partie.length > 0 && <tr className="gr"><td colSpan={8}>{nazwaWybranego(h, teraz) === 'Dziś' ? 'Partie rozbierane dziś' : `Partie rozbierane ${nazwaWybranego(h, teraz)}`}</td></tr>}
          {h.partie.map(p => wiersz(p.partia, <><button type="button" className="numer" aria-label={`Partia ${p.partia}`} data-tip="Pokaż wpisy tej partii" onClick={() => onPartia(p.partia)}>{p.partia}</button> {p.dostawca}</>, p))}
          {h.dostawcy.length > 0 && <tr className="gr"><td colSpan={8}>Dostawcy ćwiartki od {krotkaData(h.dostawcyOd)}</td></tr>}
          {h.dostawcy.map(d => wiersz(`d:${d.dostawca}`, <b>{d.dostawca || 'Bez dostawcy'}</b>, d,
            d.partieMin != null && d.partieMax != null ? `Partie tego dostawcy: od ${proc1(d.partieMin)}% do ${proc1(d.partieMax)}% mięsa` : undefined, d.meatCostPerKg != null && d.meatCostPerKg === najtaniej))}
        </tbody>
      </table></div>
    </section>
  )
}

function WToku({ live }: { live: NonNullable<DeboningStats['live']> }) {
  return (
    <section className="sr-p" aria-label="W toku na hali">
      <div className="sr-ph"><h3>W toku na hali</h3><span>{ile(live.openTakes.length, 'pobranie czeka', 'pobrania czekają', 'pobrań czeka')} na wagę mięsa, {kgC(live.openTakes.reduce((a, t) => a + t.kgQuarter, 0))} kg ćwiartki</span></div>
      <table className="sr-t"><thead><tr><th>Stanowisko</th><th>Partia</th><th className="r">Ćwiartka kg</th><th className="r">Pobrano</th></tr></thead>
        <tbody>{live.openTakes.map(t => <tr key={t.entryId}><td><b>{t.workerName}</b></td><td>{t.batchNo}</td><td className="r">{kgC(t.kgQuarter)}</td><td className="r slaby">{dzienGodz(t.since)}</td></tr>)}</tbody></table>
    </section>
  )
}

function Reczne({ s }: { s: DeboningStats }) {
  return (
    <section className="sr-p" aria-label="Ważenia ręczne">
      <div className="sr-ph"><h3>Ważenia ręczne</h3><span>kilogramy wpisane na hali z klawiatury zamiast z wagi</span></div>
      <div className="sr-przew"><table className="sr-t"><thead><tr><th>Kiedy</th><th>Stanowisko</th><th>Partia</th><th>Co</th><th className="r">kg</th><th>Powód</th></tr></thead>
        <tbody>{(s.manualList ?? []).map((m, i) => <tr key={i}><td>{dzienGodz(m.at)}</td><td><b>{m.workerName ?? 'cała partia'}</b></td><td>{m.batchNo}</td><td>{FRAKCJA[m.fraction]}</td><td className="r">{kgP(m.kg)}</td><td>{m.reason || '–'}</td></tr>)}</tbody></table></div>
    </section>
  )
}
