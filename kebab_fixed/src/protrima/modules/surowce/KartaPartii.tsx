import React, { useEffect, useMemo, useState } from 'react'
import { useApi } from '@/hooks/useApi'
import { meatStockApi, rawBatchesApi, wzApi, type PozycjaSurowca } from '@/lib/api'
import { Dialog, useApp } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { kgP, krotkaData } from '../rozbior/statystyki/historia'
import { korektaKg, zSaldem, type Karta } from './model'

const ETYKIETY: [string, string][] = [
  ['raw_batch_no', 'Partia przyjęcia'], ['supplier_batch_no', 'Partia dostawcy'], ['invoice_no', 'Dokument'], ['mixing_order_no', 'Masowanie'], ['slaughter_date', 'Ubój'],
  ['received_date', 'Przyjęcie'], ['weighed_at', 'Ważenie'], ['production_date', 'Produkcja'], ['expiry_date', 'Termin'], ['notes', 'Uwagi'],
]
const znakKg = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${kgP(n)}`
const DATY = new Set(['slaughter_date', 'received_date', 'weighed_at', 'production_date', 'expiry_date'])
const godz = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) }
const dzienLokalny = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleDateString('sv-SE') }

/** Dolny panel: ruchy i droga zaznaczonej partii, dane z przyjęcia, korekta stanu. */
export function KartaPartii({ p, onZmiana, wersja }: { p: PozycjaSurowca; onZmiana: () => void; /** Zmienia się po odświeżeniu listy — karta idzie razem z nią. */ wersja: unknown }) {
  const app = useApp()
  const [widok, setWidok] = useState<'ruchy' | 'droga'>('ruchy')
  const [korekta, setKorekta] = useState(false)
  // Grzbiety i kości ważone na raty to kilka wpisów jednej partii — ruchy pokazujemy razem.
  const klucz = `${p.typ}|${p.ids.join(',')}`
  const res = useApi(() => Promise.all(p.ids.map(id => wzApi.stockRawCard(p.typ, id) as Promise<Karta>)).then(karty => ({ klucz, karty })), [klucz])
  useEffect(() => { void res.refetch() }, [wersja]) // eslint-disable-line react-hooks/exhaustive-deps
  const karty = res.data?.klucz === klucz ? res.data.karty : null
  const k = karty?.[Math.max(0, p.ids.indexOf(p.id))]
  const ruchy = useMemo(() => karty ? zSaldem(
    karty.flatMap(x => x.movements).sort((a, b) => a.date.localeCompare(b.date)),
    karty.reduce((a, x) => a + x.stock.kg_available, 0)) : [], [karty])
  const mozna = p.typ === 'raw' || p.typ === 'meat'
  const sledz = () => { sessionStorage.setItem('sledzenie:partia', p.partia); app.openModule('sledzenie') }
  return (
    <section className="sr-p" aria-label="Zaznaczona partia">
      <div className="sr-ph mag-ph">
        <h3>Partia {p.partia}, {p.typ === 'seasoned' ? p.dostawca || 'mięso przyprawione' : p.towar.toLowerCase()}</h3>
        <div className="seg" role="group" aria-label="Widok partii">
          <button type="button" aria-pressed={widok === 'ruchy'} onClick={() => setWidok('ruchy')}>Ruchy</button>
          <button type="button" aria-pressed={widok === 'droga'} onClick={() => setWidok('droga')}>Śledzenie</button>
        </div>
        <span className="odstep" />
        {mozna && <button type="button" className="btn sm" onClick={() => setKorekta(true)}>Korekta stanu</button>}
        {p.typ !== 'seasoned' && <button type="button" className="btn sm" onClick={sledz}>Karta partii</button>}
      </div>
      {res.error && !k ? <div className="note crit" role="alert" style={{ margin: 12 }}><FlagIcon level="crit" size={15} /><div>{res.error} <button className="btn sm" onClick={() => void res.refetch()}>Spróbuj ponownie</button></div></div>
        : <div className="mag-karta">
          <div>{widok === 'ruchy'
            ? <table className="sr-t" aria-label="Ruchy partii">
              <thead><tr><th>Kiedy</th><th>Operacja</th><th>Dokument</th><th className="mag-kto">Kto</th><th className="r l">Przychód</th><th className="r">Rozchód</th><th className="r">Stan po</th></tr></thead>
              <tbody>
                {!k && <tr><td colSpan={7} className="slaby">Wczytuję ruchy…</td></tr>}
                {k && !ruchy.length && <tr><td colSpan={7} className="slaby">Ta partia nie ma zapisanych ruchów.</td></tr>}
                {ruchy.map(m => <tr key={m.id}><td>{krotkaData(dzienLokalny(m.date))} <span className="slaby">{godz(m.date)}</span></td><td>{m.label}</td><td>{m.number ?? ''}</td><td className="slaby mag-kto" data-tip={m.detail && m.detail.length > 14 ? m.detail : undefined}>{m.detail ?? ''}</td>
                  <td className="r l">{m.przychod == null ? '' : <span className="sr-ton dobrze">+{kgP(m.przychod)}</span>}</td><td className="r">{m.rozchod == null ? '' : <span className="sr-ton zle">−{kgP(m.rozchod)}</span>}</td><td className="r"><b>{m.po < 0 ? '−' : ''}{kgP(m.po)}</b></td></tr>)}
              </tbody></table>
            : <table className="sr-t" aria-label="Droga partii">
              <thead><tr><th>Etap</th><th>Numer</th><th>Kiedy</th><th className="r">kg</th><th>Uwagi</th></tr></thead>
              <tbody>{(k?.chain ?? []).map((s, i) => <tr key={i}><td>{s.current ? <b>{s.title}</b> : s.title}</td><td>{s.batch_no ?? ''}</td><td>{s.date ? krotkaData(s.date) : ''}</td><td className="r">{s.kg == null ? '' : kgP(s.kg)}</td><td className="slaby">{s.note ?? ''}</td></tr>)}</tbody></table>}
          </div>
          <div className="mag-dane"><table className="sr-t" aria-label="Dane partii"><tbody>
            {ETYKIETY.filter(([x]) => k?.identity[x] && !(x === 'expiry_date' && !p.termin)).map(([x, n]) => <tr key={x}><td className="slaby">{n}</td><td data-tip={DATY.has(x) ? undefined : k!.identity[x]!}>{DATY.has(x) ? krotkaData(k!.identity[x]!) : k!.identity[x]}</td></tr>)}
            {p.zarezerwowanoKg > 0 && <tr><td className="slaby">Zarezerwowane</td><td>{kgP(p.zarezerwowanoKg)} kg</td></tr>}
          </tbody></table></div>
        </div>}
      {korekta && <Korekta p={p} onClose={() => setKorekta(false)} onDone={onZmiana} />}
    </section>
  )
}

function Korekta({ p, onClose, onDone }: { p: PozycjaSurowca; onClose: () => void; onDone: () => void }) {
  const app = useApp()
  const [policzone, setPoliczone] = useState('')
  const [powod, setPowod] = useState('')
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const roznica = korektaKg(policzone, p.stanKg)
  const ok = roznica != null && Math.abs(roznica) >= .001 && powod.trim().length >= 3
  const zapisz = async () => {
    if (!ok || busy) return
    setBusy(true); setBlad(null)
    try {
      const dto = { kg: roznica!, reason: powod.trim() }
      await (p.typ === 'raw' ? rawBatchesApi.adjustStock(p.id, dto) : meatStockApi.adjust(p.id, dto))
      app.toast({ kind: 'ok', title: `Poprawiono stan partii ${p.partia}`, detail: `Teraz ${kgP(p.stanKg + roznica!)} kg (${znakKg(roznica!)} kg)` })
      onDone(); onClose()
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać'); setBusy(false) }
  }
  return (
    <Dialog title={`Korekta stanu, partia ${p.partia}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={!ok || busy} onClick={() => void zapisz()}>{busy ? 'Zapisuję…' : 'Zapisz korektę'}</button></>}>
      <div style={{ display: 'grid', gap: 12 }}>
        <div>{p.towar}, w programie <b>{kgP(p.stanKg)} kg</b>. Wpisz, ile naprawdę leży.</div>
        <label className="fld"><span className="label">Policzone kg</span><input className="field num" style={{ width: 160 }} inputMode="decimal" autoFocus value={policzone} onChange={e => setPoliczone(e.target.value)} /></label>
        <label className="fld"><span className="label">Powód</span><input className="field" value={powod} onChange={e => setPowod(e.target.value)} placeholder="np. przeliczenie chłodni" onKeyDown={e => { if (e.key === 'Enter') void zapisz() }} /></label>
        {roznica != null && <div>{roznica === 0 ? 'Zgadza się, nie ma czego poprawiać.' : <>Różnica: <b>{znakKg(roznica)} kg</b></>}</div>}
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie zapisano:</b> {blad}</div></div>}
      </div>
    </Dialog>
  )
}
