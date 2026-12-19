import React, { useState } from 'react'
import { Warehouse } from 'lucide-react'
import { Dialog, useApp } from '../../../shell/context'
import { useOrders } from '../../../data/store'
import { num, palletQty, type Order, type Pallet } from '../../../data/model'
import { FlagIcon } from '../../../ui/Glyphs'
import { ile } from '../../../data/tekst'
import { biuroApi } from '@/lib/api'

/**
 * Odłożenie palet na magazyn (część D). Paleta czeka w poczekalni z tym samym
 * kartonem i miejscem w mroźni; sama dołącza do zamówienia tego klienta,
 * do którego pasuje. Biuro decyduje, co z zamówieniem: zmniejszyć czy dorobić.
 */
export function NaMagazynDialog({ order, pallets, onClose }: { order: Order; pallets: Pallet[]; onClose: () => void }) {
  const app = useApp()
  const { refresh } = useOrders()
  const [zrodlo, setZrodlo] = useState<'zmniejsz' | 'dorob' | null>(null)
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const szt = pallets.reduce((s, p) => s + palletQty(p), 0)
  const mozna = !busy && !!zrodlo && pallets.length > 0

  const odloz = async () => {
    if (!mozna || !zrodlo) return
    setBusy(true); setBlad(null)
    try {
      await biuroApi.naMagazyn(order.id, { palletIds: pallets.map(p => p.id), zrodlo })
      await refresh()
      app.toast({ kind: 'ok', title: `Odłożono na magazyn: ${ile(pallets.length, 'paleta', 'palety', 'palet')}`,
        detail: 'Dołączy sama do zamówienia tego klienta, do którego pasuje' })
      onClose()
    } catch (e) {
      setBlad(e instanceof Error ? e.message : 'Nie udało się odłożyć palet')
    } finally { setBusy(false) }
  }

  return (
    <Dialog title="Odłóż na magazyn" icon={<Warehouse size={20} color="var(--accent)" />}
      onClose={() => { if (!busy) onClose() }}
      footer={<>
        <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
        <button className="btn primary" disabled={!mozna} onClick={() => void odloz()}>{busy ? 'Odkładam…' : `Odłóż ${ile(pallets.length, 'paletę', 'palety', 'palet')}`}</button>
      </>}>
      <div className="pp-przen">
        <div className="pp-przen-sum"><b>{ile(pallets.length, 'paleta', 'palety', 'palet')} · {num(szt)} szt.</b><span className="muted"> z {order.no}</span></div>
        <div className="pp-przen-pal">{[...pallets].sort((a, b) => a.no - b.no).map(p => (
          <span key={p.id} className="tag outline"><b>P{p.no}</b>&nbsp;karton {p.carton}</span>))}</div>
        <fieldset className="pp-przen-cel">
          <legend>Co z zamówieniem {order.no}?</legend>
          <label className="radio"><input type="radio" name="zrodlo" checked={zrodlo === 'zmniejsz'} onChange={() => setZrodlo('zmniejsz')} />
            <span><b>Zmniejsz zamówienie</b> o te {num(szt)} szt.</span></label>
          <label className="radio"><input type="radio" name="zrodlo" checked={zrodlo === 'dorob'} onChange={() => setZrodlo('dorob')} />
            <span><b>Zostaw ilość</b> — te sztuki się dorobi</span></label>
        </fieldset>
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie odłożono:</b> {blad}</div></div>}
      </div>
    </Dialog>
  )
}
