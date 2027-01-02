import { useCallback, useEffect, useMemo, useState } from 'react'
import { FileText, RefreshCw, X } from 'lucide-react'
import { nazwyFakturyApi, type NazwaKebabu } from '@/lib/api'
import { CommandBar, useApp, type Cmd } from '../../shell/context'
import { num } from '../../data/model'
import { FlagIcon } from '../../ui/Glyphs'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { InneTowaryModule } from './InneTowaryModule'

type Props = { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }

/** Kartoteka w Magazynie: inne towary ze stanem oraz kebab z nazwą, pod którą idzie na fakturę (właściciel 2.01.2027). */
export function KartotekaTowarow(p: Props) {
  const [co, setCo] = useState<'inne' | 'kebab'>('inne')
  const zakladki = <div className="seg" role="tablist" aria-label="Rodzaj towaru">
    {([['inne', 'Inne towary'], ['kebab', 'Kebab']] as const).map(([k, n]) => <button key={k} type="button" role="tab" aria-selected={co === k} aria-pressed={co === k} onClick={() => setCo(k)}>{n}</button>)}</div>
  return co === 'inne' ? <InneTowaryModule {...p} zakladki={zakladki} /> : <NazwyKebabu {...p} zakladki={zakladki} />
}

const sklad = (k: NazwaKebabu) => k.sklad.map(s => `${s.nazwa} ${num(s.pct)} %`).join(', ')

function NazwyKebabu({ active, setCtx, setCmds, zakladki }: Props & { zakladki: React.ReactNode }) {
  const [lista, setLista] = useState<NazwaKebabu[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [id, setId] = useState<string | null>(null)
  const wczytaj = useCallback(() => {
    setBlad(null)
    nazwyFakturyApi.lista().then(setLista).catch(e => setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać nazw'))
  }, [])
  useEffect(() => { if (active) wczytaj() }, [active, wczytaj])
  const cmds = useMemo<Cmd[]>(() => [{ id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj }], [wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => { if (active) setCtx(<span>Rodzajów kebabu: <b>{lista?.length ?? 0}</b></span>) }, [active, lista, setCtx])
  const wybrany = lista?.find(k => k.id === id)
  return (
    <>
      <CommandBar title="Kartoteka towarów" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Filtry">{zakladki}</div>
      <div className="workarea side">
        <div className="list-pane" style={{ flex: wybrany ? '1 1 55%' : 1 }}><div className="tbl-wrap"><table className="tbl" aria-label="Kebab">
          <thead><tr><th>Rodzaj</th><th>Nazwa na fakturze i WZ</th><th>Symbol w Subiekcie</th></tr></thead>
          <tbody>
            {!lista && !blad && <SzkieletWierszy kolumny={3} />}
            {blad && <tr><td colSpan={3}><Pusto ikona={<FileText size={20} />} tytul="Nie udało się pobrać nazw" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{blad}</Pusto></td></tr>}
            {lista?.map((k, i) => <tr key={k.id} className={`row${i % 2 ? ' zebra' : ''}${k.id === id ? ' sel' : ''}`} aria-selected={k.id === id} onClick={() => setId(k.id)}>
              <td style={{ whiteSpace: 'normal' }}><b>{k.nazwa}</b><div className="sub">{sklad(k)}</div></td>
              <td style={{ whiteSpace: 'normal' }}>{k.nazwa_faktury || <span className="tag warn">brak nazwy, faktury nie da się wystawić</span>}</td><td>{k.symbol}</td></tr>)}
          </tbody></table></div></div>
        {wybrany && <Karta key={wybrany.id} k={wybrany} onClose={() => setId(null)} onZapis={setLista} />}
      </div>
    </>
  )
}

function Karta({ k, onClose, onZapis }: { k: NazwaKebabu; onClose: () => void; onZapis: (l: NazwaKebabu[]) => void }) {
  const app = useApp()
  const [nazwa, setNazwa] = useState(k.nazwa_faktury)
  const [symbol, setSymbol] = useState(k.symbol)
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const n = nazwa.trim(), s = symbol.trim().toUpperCase(), zmienione = n !== k.nazwa_faktury || s !== k.symbol
  const zapisz = async (nz: string, sm: string) => {
    if (busy) return
    setBusy(true); setBlad(null)
    try {
      const l = await nazwyFakturyApi.zapisz(k.id, nz, sm), po = l.find(x => x.id === k.id)
      onZapis(l); if (po) { setNazwa(po.nazwa_faktury); setSymbol(po.symbol) }
      app.toast({ kind: 'ok', title: `Zapisano nazwę na fakturze: ${k.nazwa}`, detail: po?.nazwa_faktury })
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać') } finally { setBusy(false) }
  }
  return (
    <div className="dock" aria-label={`Kebab ${k.nazwa}`} style={{ flex: '1 1 45%', minWidth: 420 }}>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{k.nazwa}</h2></div><div className="l2">{sklad(k)}</div></div>
        <div className="dock-actions"><button className="btn ghost icon" onClick={onClose} aria-label="Zamknij panel"><X size={17} /></button></div></div>
      <div className="dock-body"><form className="dock-pad" onSubmit={e => { e.preventDefault(); if (zmienione && n && s) void zapisz(n, s) }}>
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
        <label className="fld"><span className="label">Nazwa na fakturze i WZ</span><input className="field" maxLength={50} value={nazwa} onChange={e => setNazwa(e.target.value)} aria-label="Nazwa na fakturze i WZ" />
          <span className="muted">{n.length} z 50 znaków, tyle mieści Subiekt</span></label>
        <label className="fld" style={{ maxWidth: 260 }}><span className="label">Symbol towaru w Subiekcie</span><input className="field" maxLength={20} value={symbol} onChange={e => setSymbol(e.target.value)} aria-label="Symbol towaru w Subiekcie" /></label>
        {k.razem_z.length > 0 && s === k.symbol && <p className="muted">Ten sam towar w Subiekcie mają też: <b>{k.razem_z.join(', ')}</b>. Nowa nazwa będzie także u nich. Jeśli ma być inna tylko tutaj, wpisz inny symbol.</p>}
        {zmienione && <div className="note warn"><FlagIcon level="warn" size={15} /><div>{s === k.symbol
          ? <>Zmień też nazwę towaru <b>{s}</b> w Subiekcie na dokładnie taką samą. Inaczej faktura nie powstanie.</>
          : <>W Subiekcie musi być towar o symbolu <b>{s || '…'}</b> i dokładnie takiej nazwie. Jeśli go nie ma, załóż go jako kopię {k.symbol || 'innego kebabu'}.</>}</div></div>}
        <div className="row-wrap"><button type="submit" className="btn primary" disabled={busy || !zmienione || !n || !s}>Zapisz nazwę</button>
          {k.wlasna && <button type="button" className="btn" disabled={busy} onClick={() => void zapisz('', '')}>Przywróć nazwę według mięsa</button>}</div>
        <p className="muted">Wystawione faktury zostają bez zmian.</p>
      </form></div>
    </div>
  )
}
