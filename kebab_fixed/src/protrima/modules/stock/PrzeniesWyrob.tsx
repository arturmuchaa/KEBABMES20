import { useMemo, useRef, useState } from 'react'
import { ArrowRightLeft, Check, Search } from 'lucide-react'
import { Dialog, useApp } from '../../shell/context'
import { useOrders } from '../../data/store'
import { fmtDate, isClosed, kg, lineMissing, num, type Line, type Order } from '../../data/model'
import type { StockPos } from '../../data/stock'
import { FlagIcon } from '../../ui/Glyphs'
import { biuroApi } from '@/lib/api'

const zgodne = (a?: string, b?: string) => !a || !b || a === b
const taWaga = (p: StockPos, l: Line) => l.recipeId === p.recipeId && Math.abs(l.kgPerUnit - p.kgPerUnit) < 0.0005 && zgodne(p.productTypeId, l.productTypeId)
/** Ten sam wyrób co pozycja zamówienia — rodzaj i tuleja nieznane po jednej stronie pasują (jak na serwerze). */
const pasuje = (p: StockPos, l: Line) => taWaga(p, l) && zgodne(p.packaging, l.packaging)
const brakDla = (p: StockPos, o: Order) => o.lines.filter(l => pasuje(p, l)).reduce((a, l) => a + lineMissing(l), 0)

/** Rozłóż braki zamówienia na partie, od najstarszej; `juz` — sztuki wpisane wcześniej. */
export function dobierz(partie: StockPos[], o: Order, juz: Record<string, number> = {}): Record<string, number> {
  const braki = o.lines.map(l => ({ l, n: lineMissing(l) }))
  const wez = (p: StockPos, ile: number) => {
    let zostalo = ile
    for (const b of braki) if (zostalo > 0 && pasuje(p, b.l)) { const x = Math.min(b.n, zostalo); b.n -= x; zostalo -= x }
    return ile - zostalo
  }
  const wynik: Record<string, number> = { ...juz }
  partie.forEach(p => { if (juz[p.id]) wez(p, juz[p.id]) })
  partie.forEach(p => { const x = wez(p, p.qty - (juz[p.id] ?? 0)); if (x) wynik[p.id] = (juz[p.id] ?? 0) + x })
  return wynik
}

/**
 * Pojedyncze sztuki z wyrobu gotowego do innego zamówienia — BEZ kartonu
 * (właściciel 22.12.2026: pilne zamówienie, a towar leży pod innym klientem).
 * Zmienia się tylko przydział partii; kartony, rozpis palet i ilości
 * w zamówieniu źródłowym zostają, więc brakujące sztuki trzeba dorobić.
 * Sztuk ze spakowanego kartonu serwer nie wyda — od tego jest „Przenieś
 * sztuki…” na palecie.
 */
export function PrzeniesWyrobDialog({ ids, stock, onClose }: { ids: string[]; stock: StockPos[]; onClose: () => void }) {
  const app = useApp()
  const { orders, refresh } = useOrders()
  // Lista partii z chwili otwarcia: odświeżenie na żywo nie podmienia wierszy pod palcami.
  const [magazyn] = useState(stock)
  const [cel, setCel] = useState('')
  const [q, setQ] = useState('')
  const [ile, setIle] = useState<Record<string, string>>({})
  const [zReszta, setZReszta] = useState(false)
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const lock = useRef(false)

  const odNajstarszej = (a: StockPos, b: StockPos) => a.kgPerUnit - b.kgPerUnit || (a.prodDate?.getTime() ?? 0) - (b.prodDate?.getTime() ?? 0)
  const wybrane = useMemo(() => magazyn.filter(p => ids.includes(p.id)).sort(odNajstarszej), [magazyn, ids])
  const otwarte = orders.filter(o => !isClosed(o) && !wybrane.every(p => p.orderNo === o.no))
  const czekaja = otwarte
    .map(o => ({ o, brak: wybrane.filter((p, i) => wybrane.findIndex(x => x.recipeId === p.recipeId && x.kgPerUnit === p.kgPerUnit && x.productTypeId === p.productTypeId && x.packaging === p.packaging) === i && p.orderNo !== o.no).reduce((a, p) => a + brakDla(p, o), 0) }))
    .filter(x => x.brak > 0)
    .sort((a, b) => (a.o.delivery?.getTime() ?? Infinity) - (b.o.delivery?.getTime() ?? Infinity))
  const t = q.trim().toLowerCase()
  const lista = czekaja.filter(({ o }) => !t || `${o.no} ${o.client.name}`.toLowerCase().includes(t))
  const innaTuleja = czekaja.length ? [] : otwarte.flatMap(o => o.lines
    .filter(l => lineMissing(l) > 0 && wybrane.some(p => taWaga(p, l) && !pasuje(p, l))).map(l => ({ o, l })))
  const zam = orders.find(o => o.id === cel)

  // Inne partie z tych samych zamówień źródłowych, których celowi też brakuje.
  const zrodla = new Set(wybrane.map(p => p.orderNo ?? ''))
  const inne = zam ? magazyn.filter(p => !ids.includes(p.id) && zrodla.has(p.orderNo ?? '') && p.orderNo !== zam.no && p.qty > 0 && brakDla(p, zam) > 0) : []
  const doWyboru = zam ? wybrane.filter(p => p.orderNo !== zam.no) : wybrane
  const wszystkie = [...doWyboru, ...inne].sort(odNajstarszej)
  const liczby = Object.fromEntries(Object.entries(ile).map(([k, v]) => [k, Number(v.replace(',', '.')) || 0]))
  const reszta = zam ? dobierz(wszystkie, zam, liczby) : {}
  const ileReszty = Object.entries(reszta).reduce((a, [k, n]) => a + n - (liczby[k] ?? 0), 0)
  const partie = zReszta ? wszystkie.filter(p => ids.includes(p.id) || (ile[p.id] ?? '') !== '') : doWyboru

  const naTeksty = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).filter(([, n]) => n > 0).map(([k, n]) => [k, String(n)]))
  const wybierz = (o: Order) => { setCel(o.id); setZReszta(false); setBlad(null); setIle(naTeksty(dobierz(wybrane.filter(p => p.orderNo !== o.no), o))) }

  const bladWiersza = (p: StockPos): string | null => {
    const wpis = (ile[p.id] ?? '').trim()
    if (!wpis || !zam) return null
    const n = Number(wpis.replace(',', '.'))
    if (!Number.isInteger(n) || n < 0) return 'Wpisz całą liczbę sztuk'
    if (n > p.qty) return `W tej partii jest ${num(p.qty)} szt.`
    const razem = partie.filter(x => zam.lines.some(l => pasuje(x, l) && pasuje(p, l))).reduce((a, x) => a + (liczby[x.id] ?? 0), 0)
    const brak = brakDla(p, zam)
    return n > 0 && razem > brak ? `Zamówieniu brakuje tylko ${num(brak)} szt.` : null
  }
  const pozycje = partie.map(p => ({ p, n: liczby[p.id] ?? 0, err: bladWiersza(p) }))
  const items = pozycje.filter(x => x.n > 0)
  const sztuk = items.reduce((a, x) => a + x.n, 0)
  const gotowe = !!zam && sztuk > 0 && pozycje.every(x => !x.err)
  const klienciZrodla = [...new Set(items.filter(x => x.p.orderNo).map(x => x.p.clientName || x.p.orderNo!))]

  const zapisz = async () => {
    if (!gotowe || !zam || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      const w = await biuroApi.przeniesWyrob(zam.id, items.map(x => ({ goodsId: x.p.id, qty: x.n })))
      await refresh().catch(() => undefined)
      app.toast({ kind: 'ok', title: `Przeniesiono ${num(sztuk)} szt. do ${w.targetOrderNo}`, detail: klienciZrodla.length ? `Do dorobienia dla ${klienciZrodla.join(', ')}: ${num(sztuk)} szt.` : undefined })
      onClose()
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Serwer odmówił') } finally { lock.current = false; setBusy(false) }
  }

  return (
    <Dialog xl title="Przenieś sztuki do innego zamówienia" icon={<ArrowRightLeft size={20} color="var(--accent)" />} onClose={() => { if (!busy) onClose() }}
      footer={<>
        <span className="left">{zam && sztuk ? <><b className="num">{num(sztuk)} szt.</b> · {kg(items.reduce((a, x) => a + x.n * x.p.kgPerUnit, 0))} do <b>{zam.client.name}</b></> : 'Nie powstaje żaden karton — zmienia się tylko zamówienie'}</span>
        <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
        <button className="btn primary" onClick={() => void zapisz()} disabled={busy || !gotowe}>{busy ? 'Zapisywanie…' : sztuk ? `Przenieś ${num(sztuk)} szt.` : 'Przenieś'}</button>
      </>}>
      <div style={{ display: 'grid', gridTemplateColumns: '270px minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <div>
          <span className="label">1. Do którego zamówienia</span>
          {czekaja.length > 6 && <div className="field-wrap search" style={{ margin: '4px 0 6px' }}>
            <Search size={15} />
            <input className="field" autoFocus placeholder="Klient albo numer…" value={q} onChange={e => setQ(e.target.value)} aria-label="Szukaj zamówienia" />
          </div>}
          <div className="box" style={{ maxHeight: 360, overflow: 'auto', marginTop: 4 }} role="listbox" aria-label="Zamówienie docelowe">
            {!lista.length && <div className="empty" style={{ padding: 12 }}>
              {czekaja.length ? 'Nie ma takiego zamówienia na liście.' : 'Żadne otwarte zamówienie nie czeka na ten wyrób.'}
              {innaTuleja.slice(0, 4).map(({ o, l }) => <div key={l.id} className="sub" style={{ marginTop: 6 }}>{o.client.name}: brakuje {lineMissing(l)} szt. {num(l.kgPerUnit)} kg, ale z tuleją <b>{l.packaging}</b></div>)}
            </div>}
            {lista.map(({ o, brak }) => {
              const on = cel === o.id
              return (
                <div key={o.id} role="option" aria-selected={on} tabIndex={0} className={`row click${on ? ' sel' : ''}`}
                  style={{ padding: '8px 10px', borderBottom: '1px solid var(--line)', borderLeft: `3px solid ${on ? 'var(--accent)' : 'transparent'}`, background: on ? 'var(--accent-tint, var(--info-tint))' : undefined }}
                  onClick={() => wybierz(o)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); wybierz(o) } }}>
                  <div className="strong" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{on && <Check size={14} color="var(--accent)" aria-hidden="true" />}{o.client.name}</div>
                  <div className="sub">{o.no}{o.delivery ? ` · wyjazd ${fmtDate(o.delivery)}` : ''}</div>
                  <div className="sub">brakuje <b>{num(brak)} szt.</b> tego wyrobu</div>
                </div>
              )
            })}
          </div>
        </div>
        <div>
          <span className="label">2. Ile sztuk z której partii</span>
          <div className="box" style={{ marginTop: 4 }}>
            <table className="tbl">
              <thead><tr><th>Wyrób</th><th>Partia</th><th>Teraz w zamówieniu</th><th className="num" style={{ width: 70 }}>Na stanie</th><th className="num" style={{ width: 92 }}>Przenieś</th></tr></thead>
              <tbody>{pozycje.map(({ p, err }) => (
                <tr key={p.id} className="row editing">
                  <td style={{ whiteSpace: 'normal' }}><b>{p.recipe} {num(p.kgPerUnit)} kg</b><span className="sub" style={{ display: 'block' }}>{p.packaging}</span></td>
                  <td><span className="code">{p.batch}</span>{p.prodDate && <span className="sub" style={{ display: 'block' }}>{fmtDate(p.prodDate)}</span>}</td>
                  <td style={{ whiteSpace: 'normal' }}>{p.orderNo ? <>{p.clientName}<span className="sub" style={{ display: 'block' }}>{p.orderNo}</span></> : <span className="muted">wolne</span>}</td>
                  <td className="num">{num(p.qty)}</td>
                  <td className="num"><input className={`field num${err ? ' invalid' : ''}`} inputMode="numeric" placeholder="0" disabled={!zam || busy} value={ile[p.id] ?? ''}
                    onChange={e => setIle(x => ({ ...x, [p.id]: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void zapisz() } }}
                    aria-label={`Przenieś sztuk: partia ${p.batch}`} aria-invalid={!!err} />
                    {err && <span className="crit-ink" style={{ display: 'block', fontSize: 'var(--fs-sm)', whiteSpace: 'normal', textAlign: 'left' }}>{err}</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {zam && ileReszty > 0 && <button className="btn" style={{ marginTop: 10 }} disabled={busy} onClick={() => { setIle(naTeksty(reszta)); setZReszta(true) }}>
            Dobierz resztę, której brakuje: {num(ileReszty)} szt.</button>}
          {klienciZrodla.length > 0 && <div className="note info" style={{ marginTop: 10 }}><FlagIcon level="info" size={15} /><div>
            Zamówienie <b>{klienciZrodla.join(', ')}</b> się nie zmniejsza, kartony zostają bez zmian. Te {num(sztuk)} szt. trzeba dla niego dorobić.</div></div>}
          {blad && <div className="note crit" role="alert" style={{ marginTop: 10 }}><FlagIcon level="crit" size={15} /><div><b>Nie przeniesiono:</b> {blad}</div></div>}
        </div>
      </div>
    </Dialog>
  )
}
