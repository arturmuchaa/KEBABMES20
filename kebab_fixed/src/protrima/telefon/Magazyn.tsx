import React, { useMemo, useState } from 'react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { wzApi } from '@/lib/api'
import { kg, num } from '../data/model'
import { posKg, type StockPos } from '../data/stock'
import { useOrders } from '../data/store'
import { ile } from '../data/tekst'
import { Rodzaj, Tuleja } from '../modules/orders/tabs/KafelPalety'
import { kgC, krotkaData } from '../modules/rozbior/statystyki/historia'
import { filtruj, grupy, terminOpis } from '../modules/surowce/model'

export function Magazyn() {
  const [co, setCo] = useState<'surowiec' | 'wyrob'>('surowiec')
  return <>
    <div className="t-filtry" role="group" aria-label="Który magazyn"><button type="button" aria-pressed={co === 'surowiec'} onClick={() => setCo('surowiec')}>Surowiec</button><button type="button" aria-pressed={co === 'wyrob'} onClick={() => setCo('wyrob')}>Wyrób gotowy</button></div>
    {co === 'surowiec' ? <Surowiec /> : <Wyrob />}
  </>
}

function Surowiec() {
  const res = useApi(() => wzApi.stanSurowca())
  useNaZywo(['rozbior', 'przyjecia', 'plan'], res.refetch, { aktywny: true, minOdstepMs: 3000 })
  const d = res.data
  if (!d) return <p className="t-czeka">{res.error ? 'Nie udało się pobrać stanu' : 'Wczytuję stan…'}</p>
  const g = grupy(filtruj(d.pozycje, { widok: 'stan', towar: null, szukaj: '' }))
  if (!g.length) return <p className="t-czeka">Magazyn surowca jest pusty</p>
  return <>{g.map(t => <section key={t.towar} className="t-p"><h2>{t.towar}<b>{kgC(t.kg)} kg</b></h2>
    {t.poz.map(p => { const o = terminOpis(p.termin, d.dzis); return <div key={p.id} className="t-w"><span><b>{p.partia || 'bez partii'}</b><small>{p.dostawca}</small></span>
      <span className="r"><b>{kgC(p.stanKg)} kg</b><small>{p.termin ? <>do {krotkaData(p.termin)}{o.tekst && <>, {o.uwaga ? <em>{o.tekst}</em> : o.tekst}</>}</> : ''}</small></span></div> })}</section>)}</>
}

/** Wyrób gotowy zebrany po rodzaju: ile leży wolne, a ile jest już dla zamówień. */
export function zbierzWyrob(stock: StockPos[]) {
  const m = new Map<string, { p: StockPos; szt: number; wolne: number; kg: number }>()
  for (const p of stock) {
    if (p.qty <= 0) continue
    const k = `${p.product}|${p.recipe}|${p.kgPerUnit}|${p.packaging}`
    const x = m.get(k) ?? { p, szt: 0, wolne: 0, kg: 0 }
    x.szt += p.qty; x.kg += posKg(p); if (!p.orderNo && p.status !== 'blocked') x.wolne += p.qty
    m.set(k, x)
  }
  return [...m.values()].sort((a, b) => a.p.recipe.localeCompare(b.p.recipe, 'pl') || b.p.kgPerUnit - a.p.kgPerUnit)
}

function Wyrob() {
  const { stock, loading } = useOrders()
  const w = useMemo(() => zbierzWyrob(stock), [stock])
  if (!w.length) return <p className="t-czeka">{loading ? 'Wczytuję…' : 'Magazyn wyrobu jest pusty'}</p>
  return <section className="t-p"><h2>Razem<b>{kg(w.reduce((a, x) => a + x.kg, 0))}</b></h2>
    {w.map(x => <div key={`${x.p.id}`} className="t-poz"><span className="t-l"><b>{x.p.recipe}</b><b className="nw">{kg(x.kg)}</b></span>
      <span className="t-ile">{num(x.szt)} szt. po {x.p.kgPerUnit.toLocaleString('pl-PL')} kg</span><span className="t-tagi"><Rodzaj p={x.p.product} /><Tuleja n={x.p.packaging} /></span>
      <small>{x.wolne ? `wolne ${ile(x.wolne, 'sztuka', 'sztuki', 'sztuk')}` : 'wszystko dla zamówień'}</small></div>)}</section>
}
