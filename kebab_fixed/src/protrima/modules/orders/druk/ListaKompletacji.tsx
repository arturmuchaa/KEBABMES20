import React, { useEffect, useMemo, useState } from 'react'
import { drukuj } from '@/lib/print'
import { createPortal } from 'react-dom'
import { ClipboardList, Printer } from 'lucide-react'
import { Dialog } from '../../../shell/context'
import { useApi } from '@/hooks/useApi'
import { clientOrdersApi, orderPalletsApi, settingsApi, type OrderPallet } from '@/lib/api'
import type { ClientOrder } from '@/lib/mockApi'
import { naMagazynie, wydaneWCalosci, zostaloDoZrobienia } from '@/features/orders/lineShipping'
import { KartkaRozpisuPalet, RozpisPalet } from './RozpisPalet'

/** Co wychodzi z drukarki: lista z rozpisem palet, sama lista albo sam rozpis (osobny dokument). */
export type ZakresKompletacji = 'lista-rozpis' | 'lista' | 'rozpis'

const nf = (n: number, d = 0) => new Intl.NumberFormat('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d === 0 ? 3 : d }).format(n).replace(/^(-?\d)(\d{3})(?=,|$)/, '$1 $2')
const dataPl = (iso?: string) => { if (!iso) return '—'; const [y, m, d] = iso.slice(0, 10).split('-'); return d && m && y ? `${d}.${m}.${y}` : iso }

/** Wiersze listy — reguły jak stara kartka (OrderPickingPrintPage): zrobione = leży, zostało = do zrobienia, wydane w całości bez kratki. */
export function wierszeKompletacji(o: ClientOrder, pallets: OrderPallet[]) {
  const naPaletach: Record<string, Array<{ no: number; qty: number }>> = {}
  pallets.forEach(p => p.items.forEach(it => { (naPaletach[it.orderLineId] ??= []).push({ no: p.palletNo, qty: it.qty }) }))
  const rows = o.lines.map((l, i) => ({
    lp: i + 1, id: l.id, product: l.productTypeName || '—', recipe: l.recipeName || '', packaging: l.packagingName || '',
    qty: l.qty, kgPerUnit: l.kgPerUnit, kg: Number(l.totalKg) || l.qty * l.kgPerUnit,
    leży: naMagazynie(l), zostalo: zostaloDoZrobienia(l), wydane: wydaneWCalosci(l),
    palety: (naPaletach[l.id] ?? []).map(p => `P${p.no}${p.qty < l.qty ? `(${p.qty})` : ''}`),
  }))
  return { rows, szt: rows.reduce((a, r) => a + r.qty, 0), kg: rows.reduce((a, r) => a + r.kg, 0) }
}

/** Lista kompletacji — kartka wewnętrzna dla magazyniera (A4, kratki do odhaczenia). */
export function ListaKompletacjiDialog({ orderIds, onClose }: { orderIds: string[]; onClose: () => void }) {
  const klucz = orderIds.join(',')
  // Kilka zamówień naraz (zaznaczone na liście) — każde na osobnej stronie.
  const dane = useApi(() => Promise.all(orderIds.map(id => Promise.all([clientOrdersApi.byId(id), orderPalletsApi.list(id)]))), [klucz])
  const firmaRes = useApi(() => settingsApi.getCompany() as Promise<{ name?: string }>)
  const [druk, setDruk] = useState(false)
  const [zakres, setZakres] = useState<ZakresKompletacji>('lista-rozpis')
  const lista = (dane.data ?? []) as Array<[ClientOrder, OrderPallet[]]>
  const o = lista[0]?.[0] ?? null
  const gotowe = lista.length === orderIds.length && lista.length > 0 && !!firmaRes.data
  useEffect(() => {
    if (!druk || !o) return
    const prev = document.title
    const co = zakres === 'rozpis' ? 'Rozpis palet' : 'Kompletacja'
    document.title = lista.length > 1 ? `${co} ${lista.length} zamówień` : `${co} ${o.orderNo.replace(/\//g, '-')}`
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'lista-kompletacji', tytul: document.title }).finally(done) }, 60)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, o, lista.length, zakres])
  const doc = gotowe ? <>{lista.map(([zam, pal], i) => <div key={zam.id} className={i > 0 ? 'dk-page' : ''}>
    {zakres === 'rozpis'
      ? <KartkaRozpisuPalet o={zam} pallets={pal} firma={firmaRes.data!.name} />
      : <KartkaKompletacji o={zam} pallets={pal} firma={firmaRes.data!.name} rozpis={zakres === 'lista-rozpis'} />}
  </div>)}</> : null
  const bezPalet = gotowe && lista.every(([, pal]) => pal.length === 0)
  const err = dane.error || firmaRes.error
  return (
    <>
      <Dialog wide title={lista.length > 1 ? `Lista kompletacji — ${lista.length} zamówień` : o ? `Lista kompletacji — ${o.orderNo}` : 'Lista kompletacji'} icon={<ClipboardList size={20} color="var(--accent)" />} onClose={onClose}
        footer={<><span className="left" role="radiogroup" aria-label="Co drukować" style={{ display: 'inline-flex', gap: 14, alignItems: 'center' }}>
            {([['lista-rozpis', 'Lista z rozpisem palet'], ['lista', 'Sama lista'], ['rozpis', 'Sam rozpis palet']] as const).map(([k, t]) => (
              <label key={k} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
                data-tip={k === 'rozpis' ? 'Osobny dokument: palety z zawartością, bez pozycji' : k === 'lista-rozpis' ? 'Rozpis pod listą, gdy się mieści — inaczej cały na następnej stronie' : undefined}>
                <input type="radio" name="zakres-kompletacji" checked={zakres === k} disabled={k !== 'lista' && bezPalet} onChange={() => setZakres(k)} />{t}
              </label>))}
          </span>
          <button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn primary" disabled={!gotowe || (zakres === 'rozpis' && bezPalet)} onClick={() => setDruk(true)} data-autofocus><Printer size={15} />Drukuj</button></>}>
        {err && <div className="note crit">Nie udało się pobrać danych: {err}</div>}
        {!gotowe && !err && <div className="note">Przygotowywanie listy…</div>}
        {doc && <div className="doc-preview"><div className="doc-paper">{doc}</div></div>}
      </Dialog>
      {druk && doc && createPortal(<div className="print-sheet doc-print">{doc}</div>, document.body)}
    </>
  )
}

export function KartkaKompletacji({ o, pallets, firma, rozpis = true }: { o: ClientOrder; pallets: OrderPallet[]; firma?: string; rozpis?: boolean }) {
  const k = useMemo(() => wierszeKompletacji(o, pallets), [o, pallets])
  const inne = (o.towary ?? []).filter(t => !t.loadingId)
  return (
    <article className="doc-zam doc-komp" aria-label="Lista kompletacji">
      <header className="dz-head">
        <div className="dz-firm"><div><strong>{o.clientName}</strong><span>{firma}</span></div></div>
        <div className="dz-title">
          <span className="dz-kind" style={{ fontSize: '15pt' }}>Lista kompletacji</span>
          <span className="dz-no">{o.orderNo}</span>
          <dl><dt>Data zamówienia</dt><dd>{dataPl(o.orderDate)}</dd><dt>Wyjazd</dt><dd>{o.deliveryDate ? dataPl(o.deliveryDate) : '—'}</dd></dl>
        </div>
      </header>
      <table className="dz-tbl" style={{ marginTop: 12 }}>
        <thead><tr><th className="c-lp">Lp.</th><th>Wyrób · receptura · tuleja [palety]</th><th className="r">Szt.</th><th className="r">kg/szt</th><th className="r">kg</th><th className="r">Na mag.</th><th className="r">Zostało</th><th style={{ width: 52, textAlign: 'center' }}>✓</th></tr></thead>
        <tbody>{k.rows.map(r => (
          <tr key={r.id} className={r.wydane ? 'dk-wydane' : ''}>
            <td className="c-lp">{r.lp}</td>
            <td><b>{r.product}</b>{r.recipe && <> · {r.recipe}</>}{r.packaging && <span className="dk-mut"> · {r.packaging}</span>}{r.palety.length > 0 && <span className="dk-pal"> [{r.palety.join(', ')}]</span>}</td>
            <td className="r"><b>{nf(r.qty)}</b></td>
            <td className="r">{nf(r.kgPerUnit)}</td>
            <td className="r"><b>{nf(r.kg)}</b></td>
            <td className="r">{r.leży > 0 ? nf(r.leży) : '—'}</td>
            <td className="r"><b>{r.zostalo > 0 ? nf(r.zostalo) : '—'}</b></td>
            <td style={{ textAlign: 'center' }}>{r.wydane ? <span className="dk-wyd">WYDANE</span> : <span className="dk-box" aria-label="kratka" />}</td>
          </tr>
        ))}</tbody>
        <tfoot><tr><td /><td style={{ textAlign: 'right' }}>RAZEM</td><td className="r">{nf(k.szt)}</td><td /><td className="r">{nf(k.kg)}</td><td colSpan={3} /></tr></tfoot>
      </table>
      {!!inne.length && <table className="dz-tbl" style={{ marginTop: 10 }} aria-label="Inne towary">
        <thead><tr><th>Inne towary — dołóż do auta</th><th className="r">Ilość</th><th style={{ width: 52, textAlign: 'center' }}>✓</th></tr></thead>
        <tbody>{inne.map(t => <tr key={t.id}><td><b>{t.nazwa}</b></td><td className="r"><b>{nf(t.ilosc)}</b> {t.jednostka}</td>
          <td style={{ textAlign: 'center' }}><span className="dk-box" aria-label="kratka" /></td></tr>)}</tbody>
      </table>}
      <section className="dz-sum">
        <div className="dz-notes">{o.notes ? <><h3>Uwagi</h3><p>{o.notes}</p></> : null}</div>
        <dl className="dz-totals"><dt>Pozycji</dt><dd>{o.lines.length}</dd><dt>Sztuk</dt><dd>{nf(k.szt)}</dd><dt>Palet</dt><dd>{pallets.length}</dd><dt className="big">Masa</dt><dd className="big">{nf(k.kg, 1)} kg</dd></dl>
      </section>
      <footer className="dz-foot"><div className="dz-sign"><span> </span><small>skompletował(a)</small></div><div className="dz-sign"><span> </span><small>sprawdził(a)</small></div>
        <p>Lista kompletacji — dokument wewnętrzny · {o.orderNo} · wydruk {new Date().toLocaleString('pl-PL')}</p></footer>
      {rozpis && pallets.length > 0 && <RozpisPalet o={o} pallets={pallets} />}
    </article>
  )
}
