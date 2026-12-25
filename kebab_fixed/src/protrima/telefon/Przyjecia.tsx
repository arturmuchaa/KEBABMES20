import React, { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { ingredientReceptionsApi, receptionChecksApi, receptionsApi } from '@/lib/api'
import { kg } from '../data/model'
import { krotkaNazwa } from '../data/tekst'
import { braki, dataPl, ilosc } from '../modules/opakowania/model'
import { dodajDni, dzisIso } from '../modules/pracownicy/model'

/** Dostawy z ostatnich 30 dni: mięso i osobno opakowania z przyprawami. Przyjmuje i podpisuje biuro. */
export function Przyjecia() {
  const [co, setCo] = useState<'mieso' | 'df'>('mieso')
  return <>
    <div className="t-filtry" role="group" aria-label="Które dostawy"><button type="button" aria-pressed={co === 'mieso'} onClick={() => setCo('mieso')}>Mięso</button><button type="button" aria-pressed={co === 'df'} onClick={() => setCo('df')}>Opakowania i przyprawy</button></div>
    {co === 'mieso' ? <Mieso /> : <Pomocnicze />}
  </>
}

const Stan = ({ blad }: { blad: unknown }) => <p className="t-czeka">{blad ? 'Nie udało się pobrać dostaw' : 'Wczytuję dostawy…'}</p>
const PUSTO = <p className="t-czeka">Przez ostatnie 30 dni nie było dostaw</p>
/** Dni od najnowszego, w każdym dostawy w kolejności z serwera. */
const poDniach = <T extends { receivedDate: string }>(l: T[]) => { const m = new Map<string, T[]>(); for (const x of l) m.set(x.receivedDate, [...(m.get(x.receivedDate) ?? []), x]); return [...m].sort(([a], [b]) => b.localeCompare(a)) }

function Mieso() {
  const res = useApi(() => receptionsApi.list({ from: dodajDni(dzisIso(), -30), to: dzisIso() })), haccp = useApi(() => receptionChecksApi.pending(30)), [otw, setOtw] = useState<string | null>(null)
  useNaZywo(['przyjecia'], () => { void res.refetch(); void haccp.refetch() }, { aktywny: true, minOdstepMs: 3000 })
  if (!res.data) return <Stan blad={res.error} />
  if (!res.data.length) return PUSTO
  const bez = new Set((haccp.data ?? []).map((x: { id: string }) => x.id))
  return <>{poDniach(res.data).map(([d, l]) => <section key={d} className="t-p" aria-label={dataPl(d)}><h2>{dataPl(d)}<b>{kg(l.reduce((a, r) => a + r.kgTotal, 0))}</b></h2>{l.map(r => <React.Fragment key={r.id}>
    <button type="button" className="t-w" aria-expanded={otw === r.id} onClick={() => setOtw(otw === r.id ? null : r.id)}><span><b>{krotkaNazwa(r.supplierName)}</b><small>{r.receptionNo}{bez.has(r.id) && <>, <em>brak kontroli HACCP</em></>}</small></span>
      <span className="r"><b>{kg(r.kgTotal)}</b></span><ChevronDown size={16} aria-hidden="true" /></button>
    {otw === r.id && <dl className="t-dane t-rozw"><div><dt>Dokument</dt><dd>{r.documentNo || r.hdiNo || 'brak'}</dd></div>
      {r.batches.map(b => <div key={b.id}><dt>Partia {b.internalBatchNo}{b.materialName ? `, ${b.materialName}` : ''}{b.expiryDate ? `, do ${dataPl(b.expiryDate)}` : ''}</dt><dd>{kg(b.kgReceived)}</dd></div>)}</dl>}</React.Fragment>)}</section>)}</>
}

function Pomocnicze() {
  const res = useApi(() => ingredientReceptionsApi.list({ from: dodajDni(dzisIso(), -30), to: dzisIso() }))
  useNaZywo(['opakowania', 'przyjecia'], res.refetch, { aktywny: true, minOdstepMs: 5000 })
  if (!res.data) return <Stan blad={res.error} />
  if (!res.data.length) return PUSTO
  return <>{poDniach(res.data).map(([d, l]) => <section key={d} className="t-p" aria-label={dataPl(d)}><h2>{dataPl(d)}</h2>{l.map(r => { const b = braki(r); return <div key={r.id} className="t-poz">
    <span className="t-l"><b>{krotkaNazwa(r.supplierName)}</b><small>{r.receptionNo}</small></span>
    {r.decision === 'N' && <span className="zle">odmowa przyjęcia{r.notes ? `: ${r.notes}` : ''}</span>}
    {r.lines.map(x => <span key={x.id} className="t-l t-ile"><span>{x.ingredientName}</span><span className="nw">{ilosc(x.qty, x.unit)}</span></span>)}
    {b.length > 0 && <em>brakuje: {b.join('; ')}</em>}</div> })}</section>)}</>
}
