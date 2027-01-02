import { useEffect, useState } from 'react'
import { Pencil } from 'lucide-react'
import { wyjazdySztukApi, type WyjazdSztuk } from '@/lib/api'
import { Dialog, useApp } from '../../../shell/context'
import { FlagIcon } from '../../../ui/Glyphs'
import { PoprawWyjazd } from './PoprawWyjazd'

export const komunikatPoprawki = (x: WyjazdSztuk) => ({ kind: 'ok' as const, title: 'Poprawiono wyjazd',
  detail: x.dokumenty ? `Wydrukuj jeszcze raz: ${[x.dokumenty.wm, x.dokumenty.hdi && `HDI ${x.dokumenty.hdi}`].filter(Boolean).join(', ')}` : undefined })

/** „Popraw wyjazd” otwarte z zamówienia albo z dokumentu: samo znajduje wyjazd, do którego należy zamówienie. */
export function PoprawZamowienie({ orderId, onClose, onZapis }: { orderId: string; onClose: () => void; onZapis: () => void }) {
  const app = useApp()
  const [w, setW] = useState<WyjazdSztuk | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  useEffect(() => {
    let zywe = true
    wyjazdySztukApi.lista().then(l => { if (!zywe) return
      const x = l.find(y => y.order_id === orderId)
      if (x) setW(x); else setBlad('Nie znaleziono wyjazdu do tego zamówienia. Poszukaj go w Zamówieniach, w zakładce „Wyjazdy sztuk”.')
    }).catch(e => { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać wyjazdu') })
    return () => { zywe = false }
  }, [orderId])
  if (w) return <PoprawWyjazd w={w} onClose={onClose} onZapis={x => { app.toast(komunikatPoprawki(x)); onZapis() }} />
  return <Dialog title="Popraw wyjazd" icon={<Pencil size={19} />} onClose={onClose} footer={<button className="btn" onClick={onClose}>Zamknij</button>}>
    {blad ? <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div> : <p className="muted" role="status">Wczytuję…</p>}</Dialog>
}
