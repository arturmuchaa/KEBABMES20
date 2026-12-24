import React, { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { hdiApi, zaladunkiApi } from '@/lib/api'
import { BUCKET_LABEL, computeMetrics, isClosed, kg, type Bucket, type Order } from '../data/model'
import { useOrders } from '../data/store'
import { zHdi } from '../modules/dokumenty/model'
import { kluczPrzed } from '../modules/wysylki/kurs'
import { Kartka } from './Kartka'

const KOLEJNOSC: Bucket[] = ['overdue', 'today', 'tomorrow', 'week', 'later', 'nodate']
export const adresWyjazdu = (kursId: string) => `#/wyjazd/${encodeURIComponent(kursId)}`

/** Zamówienia, którym można przygotować dokumenty, zanim magazyn zacznie ładować. */
export const doPrzygotowania = (orders: Order[]) => orders.filter(o => !isClosed(o) && o.status !== 'draft' && !o.zaladunek && !o.pallets.some(p => p.status === 'loaded' || p.status === 'shipped'))
  .sort((a, b) => (a.delivery?.getTime() ?? Infinity) - (b.delivery?.getTime() ?? Infinity) || a.client.name.localeCompare(b.client.name, 'pl'))

export function Wyjazdy() {
  const { orders, loading } = useOrders()
  const kursy = useApi(() => zaladunkiApi.doWydruku())
  const hdi = useApi(() => hdiApi.list())
  useNaZywo(['zaladunek', 'zamowienia'], () => { void kursy.refetch(); void hdi.refetch() }, { aktywny: true, minOdstepMs: 3000 })
  /** HDI jest w każdym komplecie (także „całość na fakturę”, gdy WZ nie ma). */
  const numery = useMemo(() => new Map((hdi.data ?? []).map(zHdi).filter(d => d.stan === 'aktywny' && d.orderNo).map(d => [d.orderNo!, d.numer])), [hdi.data])
  const lista = useMemo(() => doPrzygotowania(orders).map(o => ({ o, m: computeMetrics(o) })), [orders])
  const auta = kursy.data ?? []
  return <>
    {auta.length > 0 && <section className="t-p" aria-label="Auta po załadunku"><h2>Auta po załadunku</h2>
      {auta.map(a => <a key={a.id} className="t-w" href={adresWyjazdu(a.id)}><span><b>{a.plate || 'Auto bez numeru'}</b><small>{a.klienci.join(', ')}</small>
        <small>{a.doWystawienia ? <em>wystaw dokumenty</em> : <span className="dobrze">dokumenty wystawione</span>}</small></span><ChevronRight size={20} aria-hidden="true" /></a>)}</section>}
    {loading && !orders.length ? <p className="t-czeka">Wczytuję zamówienia…</p> : !lista.length ? <p className="t-czeka">Nic nie czeka na przygotowanie</p>
      : KOLEJNOSC.map(b => { const g = lista.filter(x => x.m.bucket === b); return g.length > 0 && (
        <section key={b} className="t-p" aria-label={BUCKET_LABEL[b]}><h2 className={b === 'overdue' ? 'zle' : ''}>{BUCKET_LABEL[b]}</h2>
          {g.map(({ o, m }) => <a key={o.id} className="t-w" href={adresWyjazdu(kluczPrzed(o.id))}><Kartka d={o.delivery} zle={b === 'overdue'} /><span><b>{o.client.name}</b><small>{o.no}</small>
            <small>{!hdi.data ? '' : numery.has(o.no) ? <span className="dobrze">wystawione, HDI {numery.get(o.no)}</span> : 'do przygotowania'}</small></span>
            <span className="r"><b>{kg(m.orderedKg)}</b></span><ChevronRight size={20} aria-hidden="true" /></a>)}</section>) })}
    <a className="t-w t-osobno" href="#/dokumenty"><span><b>Wystawione dokumenty</b><small>WZ, HDI i CMR wszystkich klientów</small></span><ChevronRight size={20} aria-hidden="true" /></a>
  </>
}
