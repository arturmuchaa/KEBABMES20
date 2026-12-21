import React, { useEffect, useState } from 'react'
import { clientOrdersApi } from '@/lib/api'

/** Priorytet zamówienia dla planowania (21.12.2026): wyższy planowany pierwszy,
 *  o ile zamówienia z wcześniejszym wyjazdem dalej zdążą. */
export const PRIORYTETY = ['Normalny', 'Wysoki', 'Najwyższy'] as const

export function PriorytetZnak({ n }: { n?: number }) {
  if (!n) return null
  return <span className={`prio-znak prio-${n}`} data-testid="priorytet-znak" title="Priorytet w planowaniu">{PRIORYTETY[n]}</span>
}

export function PriorytetWybor({ orderId, n, onZmiana, onBlad }: {
  orderId: string; n: number; onZmiana?: (n: number) => void; onBlad?: (e: unknown) => void
}) {
  const [wartosc, setWartosc] = useState(n)
  const [zapis, setZapis] = useState(false)
  useEffect(() => setWartosc(n), [n])
  return (
    <select aria-label="Priorytet" className={`prio-wybor prio-${wartosc}`} value={wartosc} disabled={zapis}
      onChange={async e => {
        const nowy = Number(e.target.value)
        const stary = wartosc
        setWartosc(nowy); setZapis(true)
        try { await clientOrdersApi.ustawPriorytet(orderId, nowy); onZmiana?.(nowy) }
        catch (err) { setWartosc(stary); onBlad?.(err) }
        finally { setZapis(false) }
      }}>
      {PRIORYTETY.map((t, i) => <option key={t} value={i}>{t}</option>)}
    </select>
  )
}
