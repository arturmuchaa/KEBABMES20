import React, { useCallback, useEffect, useState } from 'react'
import { useApp } from '../../../shell/context'
import { useOrders } from '../../../data/store'
import type { Order } from '../../../data/model'
import { FlagIcon } from '../../../ui/Glyphs'
import { biuroApi, type PropozycjaMagazynu } from '@/lib/api'

const nrKartonu = (n: number | null) => (n ? String(n).padStart(6, '0') : '—')

/**
 * Karton z magazynu, który różni się od pozycji zamówienia tylko tuleją
 * (właściciel 18.12.2026: „wyraźnie pytanie, że się różnią, i czy przypisać”).
 * Ścisłe dopasowania przypina automat — tu są tylko te z inną tuleją.
 */
export function PropozycjeMagazynu({ order }: { order: Order }) {
  const app = useApp()
  const { refresh } = useOrders()
  const [lista, setLista] = useState<PropozycjaMagazynu[]>([])
  const [odrzucone, setOdrzucone] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [blad, setBlad] = useState<string | null>(null)

  const pobierz = useCallback(() => {
    biuroApi.propozycjeMagazynu(order.id).then(setLista, () => setLista([]))
  }, [order.id])
  useEffect(() => { setOdrzucone([]); pobierz() }, [pobierz])

  const przypisz = async (p: PropozycjaMagazynu) => {
    setBusy(p.orphanId); setBlad(null)
    try {
      await biuroApi.przypiszZMagazynu(order.id, { orphanId: p.orphanId, lineId: p.lineId })
      setLista(l => l.filter(x => x.orphanId !== p.orphanId))
      await refresh()
      app.toast({ kind: 'ok', title: `Karton ${nrKartonu(p.cartonNo)} przypisany do ${order.no}` })
      pobierz()
    } catch (e) {
      setBlad(e instanceof Error ? e.message : 'Nie udało się przypisać kartonu')
    } finally { setBusy(null) }
  }

  const widoczne = lista.filter(p => !odrzucone.includes(p.orphanId))
  if (!widoczne.length && !blad) return null
  return (
    <div aria-label="Kartony na magazynie z inną tuleją">
      {widoczne.map(p => {
        const it = p.items[0]
        return (
          <div key={p.orphanId} className="note warn" role="group">
            <FlagIcon level="warn" size={15} />
            <div className="grow">
              <b>Na magazynie czeka karton {nrKartonu(p.cartonNo)}: tuleja {it?.packagingName || '—'}, w zamówieniu {p.linePackaging || '—'} — przypisać?</b>
              <div className="muted">{it ? `${it.recipeName} ${it.kgPerUnit} kg · ${it.qty} szt.` : ''}{p.sourceOrderNo ? ` · z ${p.sourceOrderNo}` : ''}</div>
            </div>
            <button className="btn sm primary" disabled={!!busy} onClick={() => void przypisz(p)}>Tak, przypisz</button>
            <button className="btn sm" disabled={!!busy} onClick={() => setOdrzucone(o => [...o, p.orphanId])}>Nie</button>
          </div>
        )
      })}
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie przypisano:</b> {blad}</div></div>}
    </div>
  )
}
