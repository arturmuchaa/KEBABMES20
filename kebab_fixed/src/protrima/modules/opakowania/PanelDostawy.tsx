import { useRef, useState } from 'react'
import { Pencil, PenLine, Printer, Undo2, X } from 'lucide-react'
import { Dialog, useApp } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { drukujEtykiety, opisBledu, ROLKA_ETYKIET } from '../../drukarka/drukarka'
import { DRUK_ETYKIET, PROBA } from '../../proba'
import { PodpisDialog } from '../przyjecia/KontrolaHaccp'
import { ddfipLabelZpl } from '@/features/ingredients/ddfipLabelZpl'
import { ingredientReceptionsApi, type IngredientReception } from '@/lib/api'
import { dataPl, ilosc } from './model'

const ROLE = [{ k: 'wykonal', t: 'Wykonał' }, { k: 'sprawdzil', t: 'Sprawdził' }] as const
const ocena = (v: string) => (v === 'N' ? <b className="crit-ink">niezgodne</b> : 'bez zastrzeżeń')

export function PanelDostawy({ d, onClose, onPopraw, onZmiana }: { d: IngredientReception; onClose: () => void; onPopraw: () => void; onZmiana: () => void }) {
  const app = useApp()
  const [okno, setOkno] = useState<'cofnij' | 'etykiety' | 'wykonal' | 'sprawdzil' | null>(null)
  const cofnieta = !!d.cancelledAt, odmowa = d.decision === 'N'
  const stan = cofnieta ? 'cofnięta' : odmowa ? 'odmowa przyjęcia' : 'przyjęta'
  return (
    <div className="dock" aria-label={`Dostawa ${d.receptionNo}`} style={{ flex: '1 1 40%', minWidth: 420 }}>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{d.receptionNo}</h2></div><div className="l2">{d.supplierName}, {dataPl(d.receivedDate)}, <b>{stan}</b></div></div>
        <div className="dock-actions"><button className="btn ghost icon" onClick={onClose} aria-label="Zamknij panel"><X size={17} /></button></div></div>
      {!cofnieta && <div className="dk-akcje" role="toolbar" aria-label="Działania na dostawie">
        {!odmowa && <button className="btn sm" onClick={() => setOkno('etykiety')}><Printer size={14} />Etykiety na palety…</button>}
        <button className="btn sm" onClick={onPopraw}><Pencil size={14} />Popraw…</button>
        <button className="btn sm danger-ghost" onClick={() => setOkno('cofnij')}><Undo2 size={14} />Cofnij dostawę…</button></div>}
      <div className="dock-body op-panel">
        {cofnieta && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Dostawa cofnięta: {d.cancelReason}. Numer zostaje na karcie 1.3.1.</div></div>}
        {d.lines.length > 0 ? <table className="tbl" aria-label="Pozycje dostawy"><thead><tr><th>Towar</th><th className="num">Ilość</th><th>Partia dostawcy</th><th>Termin</th></tr></thead>
          <tbody>{d.lines.map(l => <tr key={l.id}><td className="strong">{l.ingredientName}</td><td className="num">{ilosc(l.qty, l.unit)}</td>
            <td>{l.batchNo || <span className="faint">{l.kind === 'packaging' ? '' : 'brak'}</span>}</td><td className="tnum">{dataPl(l.expiryDate)}</td></tr>)}</tbody></table>
          : <p>{d.assortment}</p>}
        <h3>Kontrola</h3>
        <dl className="op-dl"><dt>Dokument</dt><dd>{d.documentNo || <span className="warn-ink">brak numeru</span>}</dd><dt>Ocena wizualna</dt><dd>{ocena(d.visualCheck)}</dd>
          <dt>Zgodność i termin</dt><dd>{ocena(d.complianceCheck)}</dd>{d.notes && <><dt>Uwagi</dt><dd>{d.notes}</dd></>}</dl>
        {!cofnieta && <><h3>Podpisy</h3>
          <div className="op-podpisy">{ROLE.map(({ k, t }) => { const p = d.signatures[k]; const reczny = k === 'wykonal' ? d.doneBy : d.checkedBy; return (
            <div key={k}><span className="label">{t}</span>
              {p ? <><img src={p.png} alt="" /><b>{p.signerName}</b><span className="muted">{p.signedAt ? new Date(p.signedAt).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : ''}</span></>
                : <>{reczny && <span>{reczny} <span className="muted">(wpisane, bez podpisu)</span></span>}<button className="btn sm" onClick={() => setOkno(k)} aria-label={`Podpisz: ${t}`}><PenLine size={14} />Podpisz PIN-em</button></>}</div>) })}</div></>}
      </div>
      {(okno === 'wykonal' || okno === 'sprawdzil') && <PodpisDialog docType="ingredient_reception" docId={d.id} role={okno} onClose={() => setOkno(null)} onSigned={() => { onZmiana(); app.toast({ kind: 'ok', title: `Podpisano ${d.receptionNo}` }) }} />}
      {okno === 'cofnij' && <Cofnij d={d} onClose={() => setOkno(null)} onZapis={() => { onZmiana(); app.toast({ kind: 'ok', title: `Cofnięto dostawę ${d.receptionNo}` }) }} />}
      {okno === 'etykiety' && <Etykiety d={d} onClose={() => setOkno(null)} />}
    </div>
  )
}

function Cofnij({ d, onClose, onZapis }: { d: IngredientReception; onClose: () => void; onZapis: () => void }) {
  const [powod, setPowod] = useState('')
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const cofnij = async () => {
    if (busy || powod.trim().length < 3) return
    setBusy(true); setBlad(null)
    try { await ingredientReceptionsApi.cofnij(d.id, powod.trim()); onZapis(); onClose() } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się cofnąć'); setBusy(false) }
  }
  return <Dialog title={`Cofnij dostawę ${d.receptionNo}`} icon={<Undo2 size={20} />} onClose={onClose}
    footer={<><button className="btn" onClick={onClose}>Zostaw</button><button className="btn primary danger" disabled={busy || powod.trim().length < 3} onClick={() => void cofnij()}>Cofnij dostawę</button></>}>
    {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
    <p>{d.decision === 'N' ? 'Odmowa zostanie oznaczona jako cofnięta.' : 'Towar z tej dostawy zejdzie ze stanu.'} Numer i powód zostaną na karcie 1.3.1.</p>
    <label className="fld"><span className="label">Powód</span><input className="field" value={powod} onChange={e => setPowod(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void cofnij() }} placeholder="np. wpisana dwa razy" data-autofocus aria-label="Powód" /></label></Dialog>
}

function Etykiety({ d, onClose }: { d: IngredientReception; onClose: () => void }) {
  const [ile, setIle] = useState<Record<string, string>>({})
  const [druk, setDruk] = useState<{ stan: 'trwa' | 'ok' | 'blad'; tekst: string } | null>(null)
  const lock = useRef(false)
  const kopie = (id: string) => Math.max(0, Math.min(99, Number(ile[id] ?? 1) || 0))
  const razem = d.lines.reduce((s, l) => s + kopie(l.id), 0)
  const drukuj = async () => {
    if (PROBA) { setDruk({ stan: 'blad', tekst: DRUK_ETYKIET }); return }
    if (lock.current || !razem) return
    lock.current = true; setDruk({ stan: 'trwa', tekst: 'Łączę z drukarką…' })
    try {
      const zpl = d.lines.flatMap(l => Array.from({ length: kopie(l.id) }, () => ddfipLabelZpl({ receptionNo: d.receptionNo, ingredientName: l.ingredientName, qty: l.qty, unit: l.unit, batchNo: l.batchNo,
        expiryDate: l.expiryDate, supplierName: d.supplierName, documentNo: d.documentNo, receivedDate: d.receivedDate })))
      await drukujEtykiety(zpl, ROLKA_ETYKIET, { onStatus: tekst => setDruk({ stan: 'trwa', tekst }) })
      setDruk({ stan: 'ok', tekst: `Wydrukowano: ${razem}` })
    } catch (e) { setDruk({ stan: 'blad', tekst: await opisBledu(e) }) } finally { lock.current = false }
  }
  return <Dialog title={`Etykiety na palety, ${d.receptionNo}`} icon={<Printer size={20} />} onClose={onClose}
    footer={<><span className="left" role="status">{druk && druk.stan !== 'blad' ? druk.tekst : 'Rolka 100 × 150 mm'}</span><button className="btn" onClick={onClose}>Zamknij</button><button className="btn primary" disabled={!razem || druk?.stan === 'trwa'} onClick={() => void drukuj()}>Drukuj {razem}</button></>}>
    {druk?.stan === 'blad' && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{druk.tekst}</div></div>}
    <table className="tbl"><thead><tr><th>Towar</th><th className="num">Ilość</th><th className="num">Ile etykiet</th></tr></thead><tbody>{d.lines.map(l => <tr key={l.id}><td className="strong">{l.ingredientName}</td><td className="num">{ilosc(l.qty, l.unit)}</td>
      <td className="num"><input className="field num" style={{ width: 70 }} inputMode="numeric" value={ile[l.id] ?? '1'} onChange={e => setIle({ ...ile, [l.id]: e.target.value })} aria-label={`Ile etykiet, ${l.ingredientName}`} /></td></tr>)}</tbody></table></Dialog>
}
