import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ClipboardList, Plus, RefreshCw, ArrowLeft, Printer, CheckCircle2, Eraser, Filter, FileText } from 'lucide-react'
import { useApp, CommandBar, Dialog, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { drukuj } from '@/lib/print'
import { inwentaryzacjaApi, type SekcjaSpisu, type Spis, type SpisRoznice, type SpisWiersz } from '@/lib/api'
import { SEKCJE, dataPl, dzisIso, fmtIlosc, fmtRoznica, nazwaSekcji, parseLiczba, roznica } from './model'
import { ArkuszeSpisu, ProtokolSpisu } from './WydrukInwentaryzacji'

type Props = { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }
type ListaSpisow = Array<Omit<Spis, 'wiersze'> & { pozycji: number; wpisanych: number }>
const blad = (e: unknown) => (e instanceof Error ? e.message : String(e ?? ''))

/**
 * Inwentaryzacja — spis z natury (20.12.2026). Hala liczy na wydrukowanych
 * arkuszach, biuro przepisuje wieczorem w tej samej kolejności; zatwierdzenie
 * ustawia stany w programie na wartości ze spisu.
 */
export function InwentaryzacjaModule({ active, setCtx, setCmds }: Props) {
  const [spisId, setSpisId] = useState<string | null>(null)
  // Stała funkcja: nowa przy każdym renderze zmieniała polecenia paska, a ich ustawienie renderowało rodzica — pętla.
  const wstecz = useCallback(() => setSpisId(null), [])
  if (spisId) return <WidokSpisu id={spisId} active={active} setCtx={setCtx} setCmds={setCmds} onWstecz={wstecz} />
  return <ListaSpisowView active={active} setCtx={setCtx} setCmds={setCmds} onOtworz={setSpisId} />
}

function ListaSpisowView({ active, setCtx, setCmds, onOtworz }: Omit<Props, never> & { onOtworz: (id: string) => void }) {
  const [lista, setLista] = useState<ListaSpisow | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [nowy, setNowy] = useState(false)
  const wczytaj = useCallback(() => {
    setErr(null)
    inwentaryzacjaApi.lista().then(r => setLista(r ?? [])).catch(e => setErr(blad(e)))
  }, [])
  useEffect(() => { wczytaj() }, [wczytaj])
  const cmds = useMemo<Cmd[]>(() => [
    { id: 'new', group: 1, label: 'Nowy spis…', icon: <Plus size={17} />, run: () => setNowy(true) },
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj },
  ], [wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => { if (active) setCtx(<span>Spisów: <b>{lista?.length ?? 0}</b></span>) }, [active, lista, setCtx])
  return (
    <>
      <CommandBar title="Inwentaryzacja" count="spis z natury — arkusze, przepisanie, różnice, zatwierdzenie" cmds={cmds} />
      <div className="workarea"><div className="list-pane" style={{ flex: 1 }}><div className="tbl-wrap">
        <table className="tbl" role="grid" aria-label="Spisy z natury">
          <thead><tr><th>Numer</th><th>Data spisu</th><th>Liczący</th><th className="num">Wpisano</th><th>Status</th></tr></thead>
          <tbody>
            {!lista && !err && <SzkieletWierszy kolumny={5} wiersze={4} />}
            {err && <tr><td colSpan={5}><Pusto ikona={<ClipboardList size={20} />} tytul="Nie udało się pobrać spisów" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{err}</Pusto></td></tr>}
            {lista && !err && lista.length === 0 && <tr><td colSpan={5}><Pusto ikona={<ClipboardList size={20} />} tytul="Nie ma jeszcze spisu"
              akcja={<button className="btn sm primary" onClick={() => setNowy(true)}><Plus size={14} />Nowy spis</button>}>
              Nowy spis zbiera wszystko, co jest dziś na stanie, i przygotowuje arkusze do wydruku.</Pusto></td></tr>}
            {lista?.map((s, i) => (
              <tr key={s.id} className={`row${i % 2 ? ' zebra' : ''}`} onClick={() => onOtworz(s.id)}>
                <td className="strong code">{s.numer}</td><td className="tnum">{dataPl(s.dataSpisu)}</td><td>{s.liczacy}</td>
                <td className="num">{s.wpisanych} z {s.pozycji}</td>
                <td>{s.status === 'zatwierdzony' ? <span className="tag ok">zatwierdzony {dataPl(s.zatwierdzono)}</span> : <span className="tag">w przepisywaniu</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></div></div>
      {nowy && <NowySpisDialog onClose={() => setNowy(false)} onUtworzono={s => { setNowy(false); onOtworz(s.id) }} />}
    </>
  )
}

function NowySpisDialog({ onClose, onUtworzono }: { onClose: () => void; onUtworzono: (s: Spis) => void }) {
  const app = useApp()
  const [data, setData] = useState(dzisIso())
  const [kto, setKto] = useState('')
  const [busy, setBusy] = useState(false)
  const utworz = async () => {
    setBusy(true)
    try { onUtworzono(await inwentaryzacjaApi.utworz(data, kto.trim())) }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się utworzyć spisu', detail: blad(e) }) }
    finally { setBusy(false) }
  }
  return (
    <Dialog title="Nowy spis z natury" icon={<ClipboardList size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button>
        <button className="btn primary" disabled={busy || !data} onClick={utworz}><Plus size={15} />Utwórz spis</button></>}>
      <p className="muted">Spis zbierze wszystko, co jest teraz na stanie w programie: surowiec, mięso, przyprawione, produkty uboczne, przyprawy, opakowania i wyrób gotowy. Potem wydrukujesz arkusze dla hali.</p>
      <div className="inw-form">
        <label className="fld"><span>Data spisu</span><input className="field" type="date" value={data} onChange={e => setData(e.target.value)} /></label>
        <label className="fld"><span>Kto liczy</span><input className="field" value={kto} onChange={e => setKto(e.target.value)} placeholder="np. Jan i Anna" data-autofocus /></label>
      </div>
    </Dialog>
  )
}

function WidokSpisu({ id, active, setCtx, setCmds, onWstecz }: Props & { id: string; onWstecz: () => void }) {
  const app = useApp()
  const [spis, setSpis] = useState<Spis | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [sekcja, setSekcja] = useState<SekcjaSpisu | null>(null)
  const [tylkoRoznice, setTylkoRoznice] = useState(false)
  const [dialog, setDialog] = useState<null | 'dopisz' | 'zero' | 'zatwierdz' | 'arkusze' | 'protokol'>(null)

  const wczytaj = useCallback(() => {
    setErr(null)
    inwentaryzacjaApi.pobierz(id).then(s => {
      setSpis(s)
      setSekcja(cur => cur ?? (SEKCJE.find(x => s.wiersze.some(w => w.sekcja === x.key))?.key ?? 'surowiec'))
    }).catch(e => setErr(blad(e)))
  }, [id])
  // Także po powrocie do zakładki: pozycje mógł dopisać ktoś inny.
  useEffect(() => { if (active) wczytaj() }, [active, wczytaj])

  const zatwierdzony = spis?.status === 'zatwierdzony'
  const wiersze = useMemo(() => (spis?.wiersze ?? []).filter(w => w.sekcja === sekcja), [spis, sekcja])
  const widoczne = useMemo(() => (tylkoRoznice ? wiersze.filter(w => { const r = roznica(w); return r != null && Math.abs(r) >= 0.001 }) : wiersze), [wiersze, tylkoRoznice])
  const podmien = useCallback((w: SpisWiersz) => setSpis(s => (s ? { ...s, wiersze: s.wiersze.some(x => x.id === w.id) ? s.wiersze.map(x => (x.id === w.id ? { ...x, ...w } : x)) : [...s.wiersze, w] } : s)), [])

  const cmds = useMemo<Cmd[]>(() => {
    const c: Cmd[] = [{ id: 'back', group: 0, label: 'Wszystkie spisy', icon: <ArrowLeft size={17} />, run: onWstecz }]
    if (!spis) return c
    c.push({ id: 'sheets', group: 2, label: 'Drukuj arkusze…', icon: <Printer size={17} />, run: () => setDialog('arkusze') })
    if (!zatwierdzony) {
      c.push({ id: 'add', group: 1, label: 'Dopisz pozycję…', icon: <Plus size={17} />, run: () => setDialog('dopisz') })
      c.push({ id: 'zero', group: 1, label: 'Reszta sekcji = 0…', icon: <Eraser size={17} />, run: () => setDialog('zero') })
      c.push({ id: 'approve', group: 3, label: 'Zatwierdź spis…', icon: <CheckCircle2 size={17} />, run: () => setDialog('zatwierdz') })
    } else {
      c.push({ id: 'report', group: 2, label: 'Drukuj protokół…', icon: <FileText size={17} />, run: () => setDialog('protokol') })
    }
    c.push({ id: 'diff', group: 4, label: tylkoRoznice ? 'Pokaż wszystkie' : 'Tylko różnice', icon: <Filter size={17} />, run: () => setTylkoRoznice(v => !v) })
    return c
  }, [spis, zatwierdzony, tylkoRoznice, onWstecz])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  const wpisanych = spis?.wiersze.filter(w => w.policzono != null).length ?? 0
  useEffect(() => {
    if (active && spis) setCtx(<span>{spis.numer} · wpisano <b>{wpisanych}</b> z <b>{spis.wiersze.length}</b></span>)
  }, [active, spis, wpisanych, setCtx])

  if (err) return <><CommandBar title="Inwentaryzacja" cmds={cmds} /><Pusto ikona={<ClipboardList size={20} />} tytul="Nie udało się pobrać spisu" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{err}</Pusto></>
  if (!spis || !sekcja) return <><CommandBar title="Inwentaryzacja" cmds={cmds} /><table className="tbl"><tbody><SzkieletWierszy kolumny={6} wiersze={8} /></tbody></table></>

  return (
    <>
      <CommandBar title={`Spis ${spis.numer}`} count={`${dataPl(spis.dataSpisu)}${spis.liczacy ? ` · liczy ${spis.liczacy}` : ''}${zatwierdzony ? ` · zatwierdzony ${dataPl(spis.zatwierdzono)}` : ''}`} cmds={cmds} />
      <div className="inw-zakladki" role="tablist" aria-label="Sekcje spisu">
        {SEKCJE.map(s => {
          const ws = spis.wiersze.filter(w => w.sekcja === s.key)
          const wp = ws.filter(w => w.policzono != null).length
          return (
            <button key={s.key} role="tab" aria-selected={sekcja === s.key} className={`inw-zakladka${sekcja === s.key ? ' on' : ''}${ws.length && wp === ws.length ? ' gotowa' : ''}`}
              onClick={() => setSekcja(s.key)}>
              {s.label} <span className="inw-licznik">{wp}/{ws.length}</span>
            </button>
          )
        })}
      </div>
      <TabelaSekcji key={sekcja} spis={spis} sekcja={sekcja} wiersze={widoczne} tylkoOdczyt={zatwierdzony} onZapis={podmien} />
      {dialog === 'dopisz' && <DopiszDialog spis={spis} sekcja={sekcja} onClose={() => setDialog(null)} onZapis={w => { podmien(w); setDialog(null) }} />}
      {dialog === 'zero' && <ZeroDialog spis={spis} sekcja={sekcja} onClose={() => setDialog(null)} onZapis={() => { setDialog(null); wczytaj() }} />}
      {dialog === 'zatwierdz' && <ZatwierdzDialog spis={spis} onClose={() => setDialog(null)}
        onZapis={r => { setDialog(null); app.toast({ kind: 'ok', title: `Zatwierdzono ${r.numer}`, detail: `Poprawiono pozycji: ${r.korekt}, nowych partii: ${r.nowychPartii}` }); wczytaj() }} />}
      {(dialog === 'arkusze' || dialog === 'protokol') && <WydrukDialog spis={spis} rodzaj={dialog} sekcja={sekcja} onClose={() => setDialog(null)} />}
    </>
  )
}

function TabelaSekcji({ spis, sekcja, wiersze, tylkoOdczyt, onZapis }: {
  spis: Spis; sekcja: SekcjaSpisu; wiersze: SpisWiersz[]; tylkoOdczyt: boolean; onZapis: (w: SpisWiersz) => void
}) {
  const app = useApp()
  const pola = useRef<Array<HTMLInputElement | null>>([])
  const [szkic, setSzkic] = useState<Record<string, string>>({})
  const [zly, setZly] = useState<Record<string, boolean>>({})
  const wartosc = (w: SpisWiersz) => szkic[w.id] ?? (w.policzono == null ? '' : fmtIlosc(w.policzono))

  const zapisz = async (w: SpisWiersz) => {
    const tekst = szkic[w.id]
    if (tekst == null) return true
    const v = parseLiczba(tekst)
    if (v != null && Number.isNaN(v)) { setZly(z => ({ ...z, [w.id]: true })); return false }
    setZly(z => ({ ...z, [w.id]: false }))
    if (v === w.policzono) { setSzkic(({ [w.id]: _, ...r }) => r); return true }
    try {
      const nowy = await inwentaryzacjaApi.wpisz(spis.id, w.id, v)
      onZapis(nowy)
      setSzkic(({ [w.id]: _, ...r }) => r)
      return true
    } catch (e) { app.toast({ kind: 'warn', title: `Nie zapisano Lp ${w.lp}`, detail: blad(e) }); return false }
  }
  const dalej = (i: number) => { const n = pola.current[i + 1]; if (n) { n.focus(); n.select() } }

  if (wiersze.length === 0) return (
    <Pusto ikona={<ClipboardList size={20} />} tytul={`${nazwaSekcji(sekcja)} — brak pozycji`}>
      {tylkoOdczyt ? 'W tej sekcji nic nie było.' : 'Program nie ma tu nic na stanie. Jeśli na hali coś jest, dopisz pozycję.'}
    </Pusto>
  )
  return (
    <div className="workarea"><div className="list-pane" style={{ flex: 1 }}><div className="tbl-wrap">
      <table className="tbl inw-tbl" role="grid" aria-label={`Spis — ${nazwaSekcji(sekcja)}`}>
        <thead><tr>
          <th className="num">Lp</th><th>Partia</th><th>Nazwa</th><th>Data</th><th>Jedn.</th>
          <th className="num inw-pole">Policzono</th><th className="num">W programie</th><th className="num">Różnica</th><th>Uwagi</th>
        </tr></thead>
        <tbody>
          {wiersze.map((w, i) => {
            const r = roznica(w)
            return (
              <tr key={w.id} className={`row${i % 2 ? ' zebra' : ''}${w.dopisany ? ' inw-dopisany' : ''}`}>
                <td className="num tnum">{w.lp}</td>
                <td className="code">{w.partia || (w.dopisany ? <span className="faint">dopisano</span> : '')}</td>
                <td className="strong">{w.nazwa}</td>
                <td className="tnum">{dataPl(w.data)}</td>
                <td>{w.jednostka}</td>
                <td className="num inw-pole">
                  <input ref={el => { pola.current[i] = el }} className={`field num${zly[w.id] ? ' invalid' : ''}`} inputMode="decimal" disabled={tylkoOdczyt}
                    aria-label={`Policzono Lp ${w.lp}`} aria-invalid={zly[w.id] || undefined} value={wartosc(w)}
                    onChange={e => setSzkic(s => ({ ...s, [w.id]: e.target.value }))}
                    onBlur={() => { void zapisz(w) }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.altKey)) { e.preventDefault(); void zapisz(w); dalej(i) }
                      else if (e.key === 'ArrowUp') { e.preventDefault(); pola.current[i - 1]?.focus() }
                    }} />
                </td>
                <td className="num tnum muted">{fmtIlosc(w.stanSystemu)}</td>
                <td className={`num tnum${r != null && r < -0.0005 ? ' inw-minus' : r != null && r > 0.0005 ? ' inw-plus' : ''}`}>{r == null ? '' : fmtRoznica(r)}</td>
                <td className="muted">{w.uwagi}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div></div></div>
  )
}

function DopiszDialog({ spis, sekcja, onClose, onZapis }: { spis: Spis; sekcja: SekcjaSpisu; onClose: () => void; onZapis: (w: SpisWiersz) => void }) {
  const app = useApp()
  // Rodzaj bierzemy z pozycji tej sekcji, żeby nowa partia dostała właściwy materiał / recepturę / przyprawę.
  const wzory = useMemo(() => {
    const m = new Map<string, { nazwa: string; jednostka: string; ref: Record<string, unknown> }>()
    for (const w of spis.wiersze) if (w.sekcja === sekcja && w.nazwa && !m.has(w.nazwa)) m.set(w.nazwa, { nazwa: w.nazwa, jednostka: w.jednostka, ref: w.ref ?? {} })
    return [...m.values()].sort((a, b) => a.nazwa.localeCompare(b.nazwa, 'pl'))
  }, [spis, sekcja])
  const [wzor, setWzor] = useState('')
  const [nazwa, setNazwa] = useState('')
  const [ilosc, setIlosc] = useState('')
  const domyslnaJedn = SEKCJE.find(s => s.key === sekcja)?.jednostka ?? 'kg'
  const [jedn, setJedn] = useState(domyslnaJedn)
  const [busy, setBusy] = useState(false)
  const v = parseLiczba(ilosc)
  const ok = nazwa.trim() && v != null && !Number.isNaN(v) && v > 0
  const wybierz = (n: string) => {
    setWzor(n)
    const w = wzory.find(x => x.nazwa === n)
    if (w) { setNazwa(w.nazwa); setJedn(w.jednostka) }
  }
  const zapisz = async () => {
    setBusy(true)
    try {
      const ref = wzory.find(x => x.nazwa === wzor && x.nazwa === nazwa.trim())?.ref ?? {}
      onZapis(await inwentaryzacjaApi.dopisz(spis.id, { sekcja, nazwa: nazwa.trim(), ilosc: v as number, jednostka: jedn.trim() || domyslnaJedn, ref }))
    } catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się dopisać pozycji', detail: blad(e) }) }
    finally { setBusy(false) }
  }
  return (
    <Dialog title={`Dopisz pozycję — ${nazwaSekcji(sekcja)}`} icon={<Plus size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={!ok || busy} onClick={zapisz}><Plus size={15} />Dopisz</button></>}>
      <p className="muted">Towar, który jest na hali, a nie ma go na arkuszu. Po zatwierdzeniu spisu powstanie z niego nowa partia {spis.numer}/…{sekcja === 'wyrob' ? ' (wyrób bez etykiety trafia tylko do protokołu)' : ''}.</p>
      <div className="inw-form">
        {wzory.length > 0 && <label className="fld"><span>Jak pozycja</span>
          <select className="field" value={wzor} onChange={e => wybierz(e.target.value)}>
            <option value="">— inna (wpisz nazwę) —</option>
            {wzory.map(w => <option key={w.nazwa} value={w.nazwa}>{w.nazwa}</option>)}
          </select></label>}
        <label className="fld"><span>Nazwa</span><input className="field" value={nazwa} onChange={e => setNazwa(e.target.value)} data-autofocus /></label>
        <label className="fld"><span>Policzono</span><input className="field num" inputMode="decimal" value={ilosc} onChange={e => setIlosc(e.target.value)}
          aria-invalid={ilosc !== '' && !ok || undefined} /></label>
        <label className="fld"><span>Jednostka</span><input className="field" value={jedn} onChange={e => setJedn(e.target.value)} /></label>
      </div>
    </Dialog>
  )
}

function ZeroDialog({ spis, sekcja, onClose, onZapis }: { spis: Spis; sekcja: SekcjaSpisu; onClose: () => void; onZapis: () => void }) {
  const app = useApp()
  const puste = spis.wiersze.filter(w => w.sekcja === sekcja && w.policzono == null).length
  const [busy, setBusy] = useState(false)
  const ustaw = async () => {
    setBusy(true)
    try { const r = await inwentaryzacjaApi.zero(spis.id, sekcja); app.toast({ kind: 'ok', title: `Ustawiono 0 dla ${r.ustawiono} poz.` }); onZapis() }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się', detail: blad(e) }) }
    finally { setBusy(false) }
  }
  return (
    <Dialog title={`Reszta sekcji = 0 — ${nazwaSekcji(sekcja)}`} icon={<Eraser size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={!puste || busy} onClick={ustaw}>Ustaw 0 dla {puste} poz.</button></>}>
      <p>{puste ? <>Wszystkie <b>{puste}</b> niewpisane pozycje w tej sekcji dostaną <b>0</b> — czyli „nie ma tego na hali”. Po zatwierdzeniu zejdą ze stanu.</> : 'Wszystkie pozycje w tej sekcji są już wpisane.'}</p>
    </Dialog>
  )
}

function ZatwierdzDialog({ spis, onClose, onZapis }: { spis: Spis; onClose: () => void; onZapis: (r: { numer: string; korekt: number; nowychPartii: number }) => void }) {
  const app = useApp()
  const [r, setR] = useState<SpisRoznice | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { inwentaryzacjaApi.roznice(spis.id).then(setR).catch(e => app.toast({ kind: 'warn', title: 'Nie udało się policzyć różnic', detail: blad(e) })) }, [spis.id, app])
  const puste = useMemo(() => {
    const m = new Map<SekcjaSpisu, number[]>()
    for (const p of r?.puste ?? []) m.set(p.sekcja, [...(m.get(p.sekcja) ?? []), p.lp])
    return [...m.entries()]
  }, [r])
  const zatwierdz = async () => {
    setBusy(true)
    try { onZapis(await inwentaryzacjaApi.zatwierdz(spis.id)) }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie zatwierdzono spisu', detail: blad(e) }) }
    finally { setBusy(false) }
  }
  return (
    <Dialog wide title={`Zatwierdź spis ${spis.numer}`} icon={<CheckCircle2 size={20} />} onClose={onClose}
      footer={<><span className="left muted">Po zatwierdzeniu spisu nie można zmieniać</span><button className="btn" onClick={onClose}>Anuluj</button>
        <button className="btn primary" disabled={!r || puste.length > 0 || busy} onClick={zatwierdz}><CheckCircle2 size={15} />Zatwierdź i ustaw stany</button></>}>
      {!r && <p className="muted">Liczę różnice…</p>}
      {r && puste.length > 0 && <div className="inw-puste" role="alert">
        <b>Najpierw wpisz wszystkie pozycje ({r.puste.length}).</b>
        <ul>{puste.map(([s, lp]) => <li key={s}>{nazwaSekcji(s)}: Lp {lp.slice(0, 30).join(', ')}{lp.length > 30 ? ` i ${lp.length - 30} więcej` : ''}</li>)}</ul>
        Jeśli czegoś nie ma na hali, wpisz 0 albo użyj „Reszta sekcji = 0”.
      </div>}
      {r && <table className="tbl" aria-label="Podsumowanie różnic">
        <thead><tr><th>Sekcja</th><th className="num">Pozycji</th><th className="num">Wpisano</th><th className="num">Więcej niż w programie</th><th className="num">Mniej</th><th className="num">Różnica razem</th></tr></thead>
        <tbody>{r.sekcje.map(s => (
          <tr key={s.sekcja}><td className="strong">{nazwaSekcji(s.sekcja)}</td><td className="num">{s.pozycji}</td><td className="num">{s.wpisanych}</td>
            <td className="num">{s.plus}</td><td className="num">{s.minus}</td><td className="num tnum">{fmtRoznica(s.roznicaSuma)} {SEKCJE.find(x => x.key === s.sekcja)?.jednostka}</td></tr>
        ))}</tbody>
      </table>}
      {r && puste.length === 0 && <p className="muted">Stany w programie zostaną ustawione na wartości ze spisu, liczone od stanu w chwili zatwierdzenia. Wyrób gotowy: ilość sztuk partii zostanie ustawiona jak w spisie. Dopisane pozycje staną się nowymi partiami.</p>}
    </Dialog>
  )
}

function WydrukDialog({ spis, rodzaj, sekcja, onClose }: { spis: Spis; rodzaj: 'arkusze' | 'protokol'; sekcja: SekcjaSpisu; onClose: () => void }) {
  const [zakres, setZakres] = useState<'wszystkie' | 'biezaca'>('wszystkie')
  const [druk, setDruk] = useState(false)
  const sekcje = useMemo(() => (zakres === 'biezaca' ? [sekcja] : SEKCJE.map(s => s.key).filter(k => spis.wiersze.some(w => w.sekcja === k))), [zakres, sekcja, spis])
  const tytul = rodzaj === 'arkusze' ? `Arkusze ${spis.numer.replace(/\//g, '-')}` : `Protokol ${spis.numer.replace(/\//g, '-')}`
  useEffect(() => {
    if (!druk) return
    const prev = document.title
    document.title = tytul
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'inne', tytul }).finally(done) }, 60)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, tytul])
  const tresc = rodzaj === 'arkusze' ? <ArkuszeSpisu spis={spis} sekcje={sekcje} /> : <ProtokolSpisu spis={spis} />
  return (
    <>
      <Dialog xl title={rodzaj === 'arkusze' ? `Arkusze spisu — ${spis.numer}` : `Protokół — ${spis.numer}`} icon={<Printer size={20} />} onClose={onClose}
        footer={<>
          {rodzaj === 'arkusze' && <span className="left">
            <label className="radio"><input type="radio" checked={zakres === 'wszystkie'} onChange={() => setZakres('wszystkie')} /> wszystkie sekcje</label>{' '}
            <label className="radio"><input type="radio" checked={zakres === 'biezaca'} onChange={() => setZakres('biezaca')} /> tylko {nazwaSekcji(sekcja)}</label>
          </span>}
          <button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn primary" data-autofocus onClick={() => setDruk(true)}><Printer size={15} />Drukuj</button></>}>
        <div className="doc-preview"><div className="doc-paper">{tresc}</div></div>
      </Dialog>
      {druk && createPortal(<div className="print-sheet doc-print">{tresc}</div>, document.body)}
    </>
  )
}
