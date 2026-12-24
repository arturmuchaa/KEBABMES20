import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarPlus, Clock, Eye, MoreHorizontal, RefreshCw } from 'lucide-react'
import { useApp, CommandBar, Dialog, Menu, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { useNaZywo } from '@/hooks/useNaZywo'
import { mondayOf } from '@/lib/workHours'
import { zalogaApi, type DzienDoZapisu, type Pracownik, type WpisGodzin } from '@/lib/api'
import { STATUS, czytajDzien, dodajDni, dzienTyg, dzisIso, godzinDnia, ileOsob, krotko, liczba, piszDzien, zakresPl } from './model'
import { Tydzien, tenTydzien } from './Tydzien'

type Props = { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }
const tekstBledu = (e: unknown) => (e instanceof Error ? e.message : 'Nie udało się zapisać')
const niedziela = (iso: string) => new Date(`${iso}T12:00:00`).getDay() === 0

/**
 * Godziny pracy (24.12.2026): jedno pole na dzień zamiast dwóch okienek i menu.
 * „6-14:30” i Enter przechodzi do następnej osoby; druga zmiana po przecinku.
 */
export function GodzinyModule({ active, setCtx, setCmds }: Props) {
  const app = useApp()
  const [od, setOd] = useState(tenTydzien)
  const [ludzie, setLudzie] = useState<Pracownik[] | null>(null)
  const [wpisy, setWpisy] = useState<{ od: string; w: WpisGodzin[] } | null>(null)
  const [stare, setStare] = useState<Awaited<ReturnType<typeof zalogaApi.bezKonca>>>([])
  const [blad, setBlad] = useState<string | null>(null)
  const [okno, setOkno] = useState<'dzien' | { podglad: Pracownik } | null>(null)
  const nr = useRef(0)
  const dni = useMemo(() => Array.from({ length: 7 }, (_, i) => dodajDni(od, i)), [od])
  const wczytaj = useCallback(async () => {
    const n = ++nr.current
    try {
      const [p, w, s] = await Promise.all([zalogaApi.pracownicy(), zalogaApi.godziny(od, dodajDni(od, 6)), zalogaApi.bezKonca(od)])
      if (n !== nr.current) return
      setLudzie(p.filter(x => x.active && x.role === 'WORKER_GENERAL')); setWpisy({ od, w }); setStare(s); setBlad(null)
    } catch (e) { if (n === nr.current) setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać godzin') }
  }, [od])
  useEffect(() => { void wczytaj() }, [wczytaj])
  useNaZywo(['zaloga'], () => void wczytaj(), { aktywny: active })
  const gotowe = ludzie && wpisy?.od === od
  const mapa = useMemo(() => {
    const m = new Map<string, WpisGodzin[]>()
    for (const w of wpisy?.w ?? []) { const k = `${w.workerId}|${w.workDate}`; m.set(k, [...(m.get(k) ?? []), w].sort((a, b) => a.seq - b.seq)) }
    return m
  }, [wpisy])
  const dzien = (id: string, d: string) => mapa.get(`${id}|${d}`) ?? []
  const dzis = dzisIso()
  const otwarte = (wpisy?.w ?? []).filter(w => w.status === 'work' && w.timeFrom && !w.timeTo && w.workDate < dzis).length
  const zapisz = useCallback(async (lista: DzienDoZapisu[]) => { await zalogaApi.zapiszDni(lista); await wczytaj() }, [wczytaj])
  const cmds = useMemo<Cmd[]>(() => [
    { id: 'dzien', group: 1, primary: true, label: 'Wpisz dzień wielu osobom…', icon: <CalendarPlus size={17} />, run: () => setOkno('dzien'), disabled: !ludzie?.length },
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: () => void wczytaj() },
  ], [ludzie, wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  const razem = (wpisy?.w ?? []).reduce((s, w) => s + (w.hours ?? 0), 0)
  useEffect(() => { if (active) setCtx(<span>Godzin w tygodniu: <b>{liczba(razem)}</b></span>) }, [active, razem, setCtx])
  /** Enter i strzałki chodzą po kolumnie dnia — biuro wpisuje cały dzień z listy. */
  const idz = (el: HTMLElement, ile: number) => {
    const pola = [...el.closest('table')!.querySelectorAll<HTMLInputElement>(`input[data-dzien="${el.dataset.dzien}"]:not(:disabled)`)]
    const n = pola[pola.indexOf(el as HTMLInputElement) + ile]
    if (n) { n.focus(); n.select() } else el.blur()
  }
  return (
    <>
      <CommandBar title="Godziny pracy" count="osoby rozliczane za godziny i za dzień" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Tydzień i pomoc">
        <Tydzien od={od} onZmiana={setOd} domyslny={tenTydzien()} powrot="Ten tydzień" />
        {otwarte > 0 && <span className="tag warn">bez godziny końca: {otwarte}</span>}
        {stare.length > 0 && <button className="btn sm" data-tip={stare.slice(0, 12).map(s => `${s.nazwa} ${krotko(s.data)}`).join(', ')} onClick={() => setOd(mondayOf(stare[stare.length - 1].data))}>
          Wcześniej bez końca: {stare.length}</button>}
        <span className="grow" />
        <span className="muted pr-pomoc"><b>6-14:30</b>, dwie zmiany <b>7-15, 18-20</b>, <b>w</b> wolne, <b>u</b> urlop, <b>ch</b> chorobowe, <b>n</b> nieobecność</span>
      </div>
      <div className="workarea"><div className="list-pane" style={{ flex: 1 }}><div className="tbl-wrap">
        <table className="tbl pr-godz" aria-label="Godziny tygodnia">
          <thead><tr><th>Pracownik</th>{dni.map(d => <th key={d} className={d === dzis ? 'dzis' : undefined}>{dzienTyg(d)} <span className="muted">{krotko(d)}</span></th>)}<th className="num">Razem</th></tr></thead>
          <tbody>
            {!gotowe && !blad && <SzkieletWierszy kolumny={9} wiersze={8} />}
            {blad && <tr><td colSpan={9}><Pusto ikona={<Clock size={20} />} tytul="Nie udało się pobrać godzin" akcja={<button className="btn sm" onClick={() => void wczytaj()}>Spróbuj ponownie</button>}>{blad}</Pusto></td></tr>}
            {gotowe && !blad && !ludzie.length && <tr><td colSpan={9}><Pusto ikona={<Clock size={20} />} tytul="Nie ma osób na godziny">Dodaj je w Kartotece pracowników.</Pusto></td></tr>}
            {gotowe && !blad && ludzie.map(p => {
              const dniowka = p.payMode === 'daily'
              const suma = dniowka ? dni.filter(d => dzien(p.id, d)[0]?.status === 'work').length : dni.reduce((s, d) => s + dzien(p.id, d).reduce((x, w) => x + (w.hours ?? 0), 0), 0)
              return (
                <tr key={p.id}>
                  <td className="strong"><span className="pr-kto">{p.name}<button className="btn ghost icon sm" tabIndex={-1} aria-label={`Podgląd godzin: ${p.name}`} data-tip="Pokaż tylko jego godziny" onClick={() => setOkno({ podglad: p })}><Eye size={14} /></button></span></td>
                  {dni.map(d => <td key={d} className={d === dzis ? 'dzis' : undefined}>
                    <Pole wpisy={dzien(p.id, d)} dniowka={dniowka} data={d} etykieta={`${p.name}, ${dzienTyg(d)} ${krotko(d)}`} brak={d < dzis && !niedziela(d)} minal={d < dzis}
                      onIdz={idz} onZapis={x => zapisz([{ workerId: p.id, workDate: d, ...x }])} /></td>)}
                  <td className="num strong">{suma ? `${liczba(suma)} ${dniowka ? 'dni' : 'h'}` : <span className="faint">—</span>}</td>
                </tr>) })}
          </tbody>
          {gotowe && !!ludzie.length && <tfoot><tr><td>Razem</td>{dni.map(d => { const s = (wpisy?.w ?? []).filter(w => w.workDate === d).reduce((x, w) => x + (w.hours ?? 0), 0); return <td key={d}>{s ? `${liczba(s)} h` : '—'}</td> })}<td className="num">{liczba(razem)} h</td></tr></tfoot>}
        </table></div></div></div>
      {okno === 'dzien' && ludzie && <WpiszDzien ludzie={ludzie} start={dzis >= od && dzis <= dodajDni(od, 6) ? dzis : od} onClose={() => setOkno(null)}
        onZapis={async l => { await zapisz(l); app.toast({ kind: 'ok', title: `Wpisano dzień: ${ileOsob(l.length)}` }) }} />}
      {okno && okno !== 'dzien' && <Dialog title={okno.podglad.name} icon={<Clock size={20} />} onClose={() => setOkno(null)} footer={<button className="btn primary" onClick={() => setOkno(null)}>Zamknij</button>}>
        <p className="muted">{zakresPl(od, dodajDni(od, 6))}</p>
        <table className="tbl" aria-label={`Godziny: ${okno.podglad.name}`}><tbody>
          {dni.map(d => { const w = dzien(okno.podglad.id, d), s = w.reduce((x, z) => x + (z.hours ?? 0), 0); return <tr key={d}><td>{dzienTyg(d)} {krotko(d)}</td><td>{piszDzien(w) || <span className="faint">—</span>}</td><td className="num strong">{s ? `${liczba(s)} h` : ''}</td></tr> })}
        </tbody></table>
      </Dialog>}
    </>
  )
}

function Pole({ wpisy, dniowka, data, etykieta, brak, minal, onIdz, onZapis }: {
  wpisy: WpisGodzin[]; dniowka: boolean; data: string; etykieta: string; brak: boolean; minal: boolean
  onIdz: (el: HTMLElement, ile: number) => void; onZapis: (d: { status: string; zmiany: Array<{ od: string; do: string }> }) => Promise<void>
}) {
  const zapisane = piszDzien(wpisy)
  const [tekst, setTekst] = useState(zapisane)
  const [blad, setBlad] = useState<string | null>(null)
  const [menu, setMenu] = useState<Element | null>(null)
  const pisze = useRef(false), wToku = useRef<string | null>(null)
  // Odświeżenie na żywo nie zabiera tego, co biuro właśnie wpisuje, ani wpisu odrzuconego przez serwer.
  useEffect(() => { if (!pisze.current && !blad) setTekst(zapisane) }, [zapisane]) // eslint-disable-line react-hooks/exhaustive-deps
  const zapisz = async (t: string) => {
    pisze.current = false
    if (t.trim() === zapisane || t === wToku.current) { if (t.trim() === zapisane) setBlad(null); return }
    const d = czytajDzien(t, dniowka)
    if ('blad' in d) { setBlad(d.blad); return }
    setBlad(null); wToku.current = t
    try { await onZapis(d) } catch (e) { setBlad(tekstBledu(e)) } finally { wToku.current = null }
  }
  if (wpisy[0]?.settled) return <span className="pr-zamk" data-tip="Dzień rozliczony">{zapisane}</span>
  const d = czytajDzien(tekst, dniowka)
  const godz = 'blad' in d || dniowka ? 0 : godzinDnia(d)
  const otwarty = !('blad' in d) && d.status === 'work' && d.zmiany.some(z => !z.do)
  const dlugo = godz > 14
  const ustaw = (t: string) => { setTekst(t); void zapisz(t) }
  return (
    <span className={`pr-pole${blad ? ' zle' : otwarty && minal || dlugo ? ' uwaga' : brak && !tekst ? ' brak' : ''}`} data-tip={blad ?? (dlugo ? 'Ponad 14 godzin. Sprawdź wpis' : otwarty && minal ? 'Brakuje godziny końca' : undefined)}>
      <input className="field" value={tekst} data-dzien={data} aria-label={etykieta} aria-invalid={!!blad || undefined} autoComplete="off" spellCheck={false}
        onFocus={e => e.currentTarget.select()} onChange={e => { pisze.current = true; setTekst(e.target.value) }} onBlur={() => void zapisz(tekst)}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); onIdz(e.currentTarget, 1) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); onIdz(e.currentTarget, -1) }
          else if (e.key === 'Escape') { pisze.current = false; setBlad(null); setTekst(zapisane) }
        }} />
      <span className="pr-h">{blad ? '!' : godz ? liczba(godz) : otwarty ? '…' : ''}</span>
      <button className="pr-wiecej" tabIndex={-1} aria-label={`Wybierz: ${etykieta}`} onMouseDown={e => e.preventDefault()} onClick={e => setMenu(e.currentTarget)}><MoreHorizontal size={14} /></button>
      {menu && <Menu anchor={menu} align="right" onClose={() => setMenu(null)} items={[
        ...(dniowka ? ['work'] : []).concat(['off', 'vacation', 'sick', 'absent']).map(s => ({ label: STATUS[s], onSelect: () => ustaw(STATUS[s]) })),
        { sep: true }, { label: 'Wyczyść dzień', onSelect: () => ustaw('') }]} />}
    </span>
  )
}

/** Ten sam wpis dla wielu osób: typowy dzień, wspólne wolne. Wpisanych nie nadpisuje bez zaznaczenia. */
function WpiszDzien({ ludzie, start, onClose, onZapis }: { ludzie: Pracownik[]; start: string; onClose: () => void; onZapis: (l: DzienDoZapisu[]) => Promise<void> }) {
  const [data, setData] = useState(start)
  const [tekst, setTekst] = useState('')
  const [wpisy, setWpisy] = useState<Map<string, WpisGodzin[]> | null>(null)
  const [kto, setKto] = useState<Set<string>>(new Set())
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let zywe = true
    setWpisy(null); setBlad(null)
    if (data) zalogaApi.godziny(data, data).then(w => {
      if (!zywe) return
      const m = new Map<string, WpisGodzin[]>()
      for (const x of w) m.set(x.workerId, [...(m.get(x.workerId) ?? []), x])
      setWpisy(m); setKto(new Set(ludzie.filter(p => !m.has(p.id)).map(p => p.id)))
    }).catch(e => { if (zywe) setBlad(tekstBledu(e)) })
    return () => { zywe = false }
  }, [data, ludzie])
  const d = czytajDzien(tekst)
  const zly = 'blad' in d
  const lista = ludzie.filter(p => kto.has(p.id))
  const zapisz = async () => {
    if (busy || zly || !d.status || !lista.length || !wpisy) return
    setBusy(true); setBlad(null)
    try { await onZapis(lista.map(p => ({ workerId: p.id, workDate: data, status: d.status, zmiany: p.payMode === 'daily' ? [] : d.zmiany }))); onClose() }
    catch (e) { setBlad(tekstBledu(e)); setBusy(false) }
  }
  return (
    <Dialog title="Wpisz dzień wielu osobom" icon={<CalendarPlus size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={busy || zly || !d.status || !lista.length || !wpisy} onClick={() => void zapisz()}>Zapisz: {ileOsob(lista.length)}</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      <form className="it-form" onSubmit={e => { e.preventDefault(); void zapisz() }}>
        <label className="fld"><span className="label">Dzień</span><input type="date" className="field" value={data} onChange={e => setData(e.target.value)} aria-label="Dzień" /></label>
        <label className="fld"><span className="label">Godziny</span><input className={`field${tekst && zly ? ' invalid' : ''}`} value={tekst} placeholder="6-14:30 albo w" onChange={e => setTekst(e.target.value)} data-autofocus aria-label="Godziny" /></label>
        <button type="submit" hidden />
      </form>
      <div className="pr-lista" role="group" aria-label="Komu wpisać">
        {ludzie.map(p => { const w = wpisy?.get(p.id) ?? []; const zamk = !!w[0]?.settled; return (
          <label key={p.id} className="ko-chk"><input type="checkbox" className="cbx" disabled={zamk || !wpisy} checked={kto.has(p.id)}
            onChange={() => setKto(s => { const n = new Set(s); if (!n.delete(p.id)) n.add(p.id); return n })} /> {p.name}
            <span className="muted">{zamk ? 'rozliczony' : w.length ? `jest: ${piszDzien(w)}` : ''}</span></label>) })}
      </div>
    </Dialog>
  )
}
