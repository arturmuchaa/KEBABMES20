import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { FileText, RefreshCw, X } from 'lucide-react'
import { nazwyFakturyApi, type NazwaKebabu, type NazwaReceptury } from '@/lib/api'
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
  /** Zaznaczony rodzaj albo jego receptura (`r` puste = cały rodzaj). */
  const [sel, setSel] = useState<{ t: string; r: string } | null>(null)
  const wczytaj = useCallback(() => {
    setBlad(null)
    nazwyFakturyApi.lista().then(setLista).catch(e => setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać nazw'))
  }, [])
  useEffect(() => { if (active) wczytaj() }, [active, wczytaj])
  const cmds = useMemo<Cmd[]>(() => [{ id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj }], [wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => { if (active) setCtx(<span>Rodzajów kebabu: <b>{lista?.length ?? 0}</b></span>) }, [active, lista, setCtx])
  const rodzaj = lista?.find(k => k.id === sel?.t), receptura = rodzaj?.receptury.find(r => r.id === sel?.r)
  return (
    <>
      <CommandBar title="Kartoteka towarów" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Filtry">{zakladki}</div>
      <div className="workarea side">
        <div className="list-pane" style={{ flex: rodzaj ? '1 1 55%' : 1 }}><div className="tbl-wrap"><table className="tbl" aria-label="Kebab">
          <thead><tr><th>Rodzaj i receptura</th><th>Nazwa na fakturze i WZ</th><th>Symbol w Subiekcie</th></tr></thead>
          <tbody>
            {!lista && !blad && <SzkieletWierszy kolumny={3} />}
            {blad && <tr><td colSpan={3}><Pusto ikona={<FileText size={20} />} tytul="Nie udało się pobrać nazw" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{blad}</Pusto></td></tr>}
            {lista?.map(k => <Fragment key={k.id}><tr className={`row${sel?.t === k.id && !sel.r ? ' sel' : ''}`} aria-selected={sel?.t === k.id && !sel.r} onClick={() => setSel({ t: k.id, r: '' })}>
              <td style={{ whiteSpace: 'normal' }}><b>{k.nazwa}</b><div className="sub">{sklad(k)}</div></td>
              <td style={{ whiteSpace: 'normal' }}>{k.nazwa_faktury || <span className="tag warn">brak nazwy, faktury nie da się wystawić</span>}</td><td>{k.symbol}</td></tr>
              {k.receptury.map(r => <tr key={r.id} className={`row kt-rec${sel?.t === k.id && sel.r === r.id ? ' sel' : ''}`} aria-selected={sel?.t === k.id && sel.r === r.id} onClick={() => setSel({ t: k.id, r: r.id })}>
                <td>{r.nazwa}</td>{r.wlasna ? <><td style={{ whiteSpace: 'normal' }}>{r.nazwa_faktury}</td><td>{r.symbol}</td></> : <td colSpan={2} className="muted">jak cały rodzaj</td>}</tr>)}</Fragment>)}
          </tbody></table></div></div>
        {rodzaj && <Karta key={`${rodzaj.id}|${receptura?.id ?? ''}`} rodzaj={rodzaj} receptura={receptura} onClose={() => setSel(null)} onZapis={setLista} />}
      </div>
    </>
  )
}

/** Podpowiedź symbolu dla receptury: bez polskich liter, najwyżej 20 znaków. */
const symbolReceptury = (n: string) => `KEBAB ${n}`.toUpperCase().replace(/Ł/g, 'L').normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 20).trim()

function Karta({ rodzaj, receptura, onClose, onZapis }: { rodzaj: NazwaKebabu; receptura?: NazwaReceptury; onClose: () => void; onZapis: (l: NazwaKebabu[]) => void }) {
  const app = useApp()
  const k = receptura ?? rodzaj, tytul = receptura ? `${rodzaj.nazwa} ${receptura.nazwa}` : rodzaj.nazwa
  // Receptura bez własnej nazwy zaczyna od pustego pola i nowego symbolu: w Subiekcie to ma być osobny towar.
  const nowa = !!receptura && !receptura.wlasna
  const [nazwa, setNazwa] = useState(nowa ? '' : k.nazwa_faktury)
  const [symbol, setSymbol] = useState(nowa ? symbolReceptury(receptura!.nazwa) : k.symbol)
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const n = nazwa.trim(), s = symbol.trim().toUpperCase(), zmienione = nowa ? !!n : n !== k.nazwa_faktury || s !== k.symbol
  const zapisz = async (nz: string, sm: string) => {
    if (busy) return
    setBusy(true); setBlad(null)
    try {
      const l = await nazwyFakturyApi.zapisz(rodzaj.id, nz, sm, receptura?.id ?? ''), r = l.find(x => x.id === rodzaj.id), po = receptura ? r?.receptury.find(x => x.id === receptura.id) : r
      onZapis(l)
      if (po) { const pusta = !!receptura && !po.wlasna; setNazwa(pusta ? '' : po.nazwa_faktury); setSymbol(pusta ? symbolReceptury(receptura.nazwa) : po.symbol) }
      app.toast({ kind: 'ok', title: `Zapisano nazwę na fakturze: ${tytul}`, detail: po?.nazwa_faktury })
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać') } finally { setBusy(false) }
  }
  return (
    <div className="dock" aria-label={`Kebab ${tytul}`} style={{ flex: '1 1 45%', minWidth: 420 }}>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{tytul}</h2></div><div className="l2">{sklad(rodzaj)}</div></div>
        <div className="dock-actions"><button className="btn ghost icon" onClick={onClose} aria-label="Zamknij panel"><X size={17} /></button></div></div>
      <div className="dock-body"><form className="dock-pad" onSubmit={e => { e.preventDefault(); if (zmienione && n && s) void zapisz(n, s) }}>
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
        {nowa && <p>Teraz na fakturze: <b>{k.nazwa_faktury || 'brak nazwy'}</b>, tak jak cały rodzaj {rodzaj.nazwa}. Wpisz nazwę, jeśli ta receptura ma mieć inną.</p>}
        {!receptura && rodzaj.receptury.some(r => !r.wlasna) && <p className="muted">Ta nazwa obowiązuje we wszystkich recepturach bez własnej nazwy.</p>}
        <label className="fld"><span className="label">Nazwa na fakturze i WZ</span><input className="field" maxLength={50} value={nazwa} onChange={e => setNazwa(e.target.value)} aria-label="Nazwa na fakturze i WZ" />
          <span className="muted">{n.length} z 50 znaków, tyle mieści Subiekt</span></label>
        <label className="fld" style={{ maxWidth: 260 }}><span className="label">Symbol towaru w Subiekcie</span><input className="field" maxLength={20} value={symbol} onChange={e => setSymbol(e.target.value)} aria-label="Symbol towaru w Subiekcie" /></label>
        {!nowa && k.razem_z.length > 0 && s === k.symbol && <p className="muted">Ten sam towar w Subiekcie mają też: <b>{k.razem_z.join(', ')}</b>. Nowa nazwa będzie także u nich. Jeśli ma być inna tylko tutaj, wpisz inny symbol.</p>}
        {zmienione && <div className="note warn"><FlagIcon level="warn" size={15} /><div>{!nowa && s === k.symbol
          ? <>Zmień też nazwę towaru <b>{s}</b> w Subiekcie na dokładnie taką samą. Inaczej faktura nie powstanie.</>
          : <>W Subiekcie musi być towar o symbolu <b>{s || '…'}</b> i dokładnie takiej nazwie. Jeśli go nie ma, załóż go jako kopię {k.symbol || 'innego kebabu'}.</>}</div></div>}
        <div className="row-wrap"><button type="submit" className="btn primary" disabled={busy || !zmienione || !n || !s}>Zapisz nazwę</button>
          {k.wlasna && <button type="button" className="btn" disabled={busy} onClick={() => void zapisz('', '')}>{receptura ? 'Nazwa jak cały rodzaj' : 'Przywróć nazwę według mięsa'}</button>}</div>
        <p className="muted">Wystawione faktury zostają bez zmian.</p>
      </form></div>
    </div>
  )
}
