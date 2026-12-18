import React, { useEffect, useState } from 'react'
import { orderPalletsApi, type OrderPallet } from '@/lib/api'
import { kg, type Order } from '../../../data/model'
import { ile } from '../../../data/tekst'
import { Pusto } from '../../../ui/Pusto'

/**
 * Wysłane palety zakończonego zamówienia — tylko podgląd, do reklamacji
 * (właściciel 18.12.2026: „ile palet i jakie były i tyle”, plus ważenie z hali).
 * Palety zakończonych zamówień nie są w odświeżaniu programu (data/store.tsx),
 * więc doczytujemy je tutaj, na żądanie. Żadnych akcji.
 */
const kg1 = (n: number) => `${new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n)} kg`
const kiedy = (iso?: string | null) => {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (x: number) => String(x).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const sztuk = (p: OrderPallet) => p.items.reduce((a, it) => a + (it.qty > 0 ? it.qty : 0), 0)
const kgZamowienia = (p: OrderPallet) => p.items.reduce((a, it) => a + (it.qty > 0 ? it.qty * (it.kgPerUnit || 0) : 0), 0)

export function WyslanePalety({ order }: { order: Order }) {
  const [palety, setPalety] = useState<null | 'blad' | OrderPallet[]>(null)
  useEffect(() => {
    let zywe = true
    setPalety(null)
    orderPalletsApi.list(order.id)
      .then(l => { if (zywe) setPalety(l.filter(p => sztuk(p) > 0).sort((a, b) => a.palletNo - b.palletNo)) })
      .catch(() => { if (zywe) setPalety('blad') })
    return () => { zywe = false }
  }, [order.id])

  if (palety === null) return <div className="dock-pad muted">Wczytuję palety…</div>
  if (palety === 'blad') return <div className="dock-pad"><div className="note warn" role="alert">Nie udało się wczytać palet tego zamówienia. Spróbuj ponownie za chwilę.</div></div>
  if (!palety.length) return <div className="dock-pad"><Pusto tytul="Brak palet w tym zamówieniu">To zamówienie nie miało rozpisanych palet.</Pusto></div>

  const szt = palety.reduce((a, p) => a + sztuk(p), 0)
  const razemKg = palety.reduce((a, p) => a + kgZamowienia(p), 0)
  return (
    <div className="dock-pad">
      <div className="sect-h"><h3>Wysłane palety</h3>
        <span className="sub">{ile(palety.length, 'paleta', 'palety', 'palet')} · {szt} szt. · {kg(razemKg)}{order.zaladunek?.plate ? ` · auto ${order.zaladunek.plate}` : ''}</span></div>
      <div className="box"><table className="tbl">
        <thead><tr><th>Paleta</th><th>Karton</th><th>Zawartość</th><th className="num">Sztuk</th><th className="num">kg (zamówienie)</th><th>Ważenie na hali</th><th>Załadowano</th></tr></thead>
        <tbody>{palety.map((p, i) => {
          const w = p.weighing
          return (
            <tr key={p.id ?? p.palletNo} className={`row${i % 2 ? ' zebra' : ''}`}>
              <td className="strong">P{p.palletNo}</td>
              <td className="code">{p.cartonNo || '—'}</td>
              <td style={{ whiteSpace: 'normal' }}>{p.items.filter(it => it.qty > 0).map((it, j) => (
                <div key={j}>{`${it.qty} × ${it.recipeName || it.productTypeName || '—'} ${it.kgPerUnit} kg${it.packagingName ? ` · ${it.packagingName}` : ''}`}</div>))}</td>
              <td className="num">{sztuk(p)}</td>
              <td className="num">{kg(kgZamowienia(p))}</td>
              <td style={{ whiteSpace: 'normal' }}>{w ? <>
                <div>netto {kg1(w.netKg)} · brutto {kg1(w.grossKg)}</div>
                {w.diffKg != null && <div className="muted">{w.diffKg > 0 ? '+' : ''}{kg1(w.diffKg)} <span className={`tag ${w.ok ? 'ok' : 'warn'}`}>{w.ok ? 'w normie' : 'poza tolerancją'}</span></div>}
                <div className="muted">{[w.operator, kiedy(w.at)].filter(x => x && x !== '—').join(', ')}</div>
              </> : <span className="muted">nie ważono</span>}</td>
              <td className="tnum">{p.status === 'loaded' || p.loadedAt ? kiedy(p.loadedAt) : <span className="tag warn">nie załadowano</span>}</td>
            </tr>
          )
        })}</tbody>
      </table></div>
    </div>
  )
}
