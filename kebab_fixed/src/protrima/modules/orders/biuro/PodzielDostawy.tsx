import React, { useMemo, useState } from 'react'
import { Split } from 'lucide-react'
import { Dialog, useApp } from '../../../shell/context'
import { useOrders } from '../../../data/store'
import { kg, num, palletKg, palletQty, type Order, type Pallet } from '../../../data/model'
import { FlagIcon } from '../../../ui/Glyphs'
import { ile } from '../../../data/tekst'
import { biuroApi } from '@/lib/api'

const isoDnia = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const dzienPo = (d?: Date) => { const x = d ? new Date(d) : new Date(); x.setDate(x.getDate() + 1); return isoDnia(x) }

/**
 * Podział zamówienia na dostawy (część D, właściciel 18.12.2026: „YALCIN Z/4 —
 * 15 palet jutro, reszta w poniedziałek”). Zaznaczone palety i nierozpisane
 * sztuki przechodzą do nowego, potwierdzonego zamówienia z datą wyjazdu.
 * Palety trzymają karton, ważenie i miejsce w mroźni; stare kartki działają.
 */
export function PodzielDostawyDialog({ order, pallets, onClose }: { order: Order; pallets: Pallet[]; onClose: () => void }) {
  const app = useApp()
  const { refresh } = useOrders()
  const [data, setData] = useState(dzienPo(order.delivery))
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)

  const nierozpisane = useMemo(() => {
    const on: Record<string, number> = {}
    order.pallets.forEach(p => p.items.forEach(it => { on[it.lineId] = (on[it.lineId] ?? 0) + it.qty }))
    return Object.fromEntries(order.lines.map(l => [l.id, Math.max(0, l.qty - (on[l.id] ?? 0))]))
  }, [order])
  // Bez palet w zamówieniu nie ma „reszty po paletach” — sztuki wpisuje biuro.
  const [sztuki, setSztuki] = useState<Record<string, number>>(() =>
    Object.fromEntries(order.lines.map(l => [l.id, order.pallets.length ? nierozpisane[l.id] : 0])))

  const szt = pallets.reduce((s, p) => s + palletQty(p), 0) + Object.values(sztuki).reduce((s, q) => s + q, 0)
  const masa = pallets.reduce((s, p) => s + palletKg(order, p), 0)
    + order.lines.reduce((s, l) => s + (sztuki[l.id] ?? 0) * l.kgPerUnit, 0)
  const mozna = !busy && !!data && szt > 0

  const podziel = async () => {
    if (!mozna) return
    setBusy(true); setBlad(null)
    try {
      const w = await biuroApi.podziel(order.id, {
        palletIds: pallets.map(p => p.id),
        lines: order.lines.filter(l => (sztuki[l.id] ?? 0) > 0).map(l => ({ lineId: l.id, qty: sztuki[l.id] })),
        deliveryDate: data,
      })
      await refresh()
      app.toast({ kind: 'ok', title: `Następna dostawa: ${w.targetOrderNo}`,
        detail: `${num(w.units)} szt. — zamówienie potwierdzone, kartki palet działają jak dotąd` })
      onClose()
    } catch (e) {
      setBlad(e instanceof Error ? e.message : 'Nie udało się podzielić zamówienia')
    } finally { setBusy(false) }
  }

  return (
    <Dialog wide title="Podziel na dostawy" icon={<Split size={20} color="var(--accent)" />}
      onClose={() => { if (!busy) onClose() }}
      footer={<>
        <span className="left muted">Następna dostawa: {num(szt)} szt. · {kg(masa)}</span>
        <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
        <button className="btn primary" data-autofocus disabled={!mozna} onClick={() => void podziel()}>{busy ? 'Dzielę…' : 'Podziel'}</button>
      </>}>
      <div className="pp-przen">
        <label className="pp-przen-sum">
          <b>Data wyjazdu następnej dostawy</b>{' '}
          <input type="date" className="field" value={data} onChange={e => setData(e.target.value)} aria-label="Data wyjazdu następnej dostawy" />
        </label>
        <div>
          <b>Palety na następną dostawę: </b>
          {pallets.length ? [...pallets].sort((a, b) => a.no - b.no).map(p => (
            <span key={p.id} className="tag outline"><b>P{p.no}</b>&nbsp;karton {p.carton} · {palletQty(p)} szt.</span>
          )) : <span className="muted">żadne — zaznacz palety ptaszkiem na liście, żeby je dołączyć</span>}
        </div>
        <table className="tbl">
          <thead><tr><th>Pozycja</th><th className="num">Nierozpisane</th><th className="num">Na następną dostawę</th></tr></thead>
          <tbody>{order.lines.map(l => (
            <tr key={l.id}>
              <td>{l.recipe} {l.kgPerUnit} kg{l.packaging ? ` · ${l.packaging}` : ''}</td>
              <td className="num tnum">{num(nierozpisane[l.id])} szt.</td>
              <td className="num">
                <input type="number" className="field tnum" min={0} max={nierozpisane[l.id]} value={sztuki[l.id] ?? 0}
                  disabled={!nierozpisane[l.id]} aria-label={`Na następną dostawę: ${l.recipe} ${l.kgPerUnit} kg`}
                  onChange={e => setSztuki(s => ({ ...s, [l.id]: Math.max(0, Math.min(nierozpisane[l.id], Math.floor(Number(e.target.value) || 0))) }))} /> szt.
              </td>
            </tr>
          ))}</tbody>
        </table>
        <div className="note"><FlagIcon level="info" size={15} /><div>
          {order.no} maleje o to, co przechodzi. {ile(pallets.length, 'Paleta trzyma', 'Palety trzymają', 'Palety trzymają')} karton, ważenie i miejsce w mroźni — magazyn skanuje stare kartki.
          Sztuki rozpisane na palety przechodzą tylko razem z paletą.
        </div></div>
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie podzielono:</b> {blad}</div></div>}
      </div>
    </Dialog>
  )
}
