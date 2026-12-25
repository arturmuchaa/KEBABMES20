import React, { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Phone } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { clientsApi } from '@/lib/api'
import { isClosed } from '../data/model'
import { useOrders } from '../data/store'
import { ile, krotkaNazwa } from '../data/tekst'
import { adresSalda } from './Rozrachunki'

const bezOgonkow = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase()

/** Kartoteka pod ręką: telefon jednym dotknięciem, otwarte zamówienia i saldo klienta. */
export function Klienci() {
  const res = useApi(() => clientsApi.list()), { orders } = useOrders()
  const [szukaj, setSzukaj] = useState(''), [otw, setOtw] = useState<string | null>(null)
  const lista = useMemo(() => {
    const q = bezOgonkow(szukaj.trim())
    return (res.data ?? []).filter(k => k.active && (!q || bezOgonkow(`${k.name} ${k.displayName ?? ''} ${k.nip ?? ''} ${k.city ?? ''}`).includes(q))).map(k => ({ k, nazwa: k.displayName || krotkaNazwa(k.name) })).sort((a, b) => a.nazwa.localeCompare(b.nazwa, 'pl'))
  }, [res.data, szukaj])
  if (!res.data) return <p className="t-czeka">{res.error ? 'Nie udało się pobrać klientów' : 'Wczytuję klientów…'}</p>
  return <>
    <input className="t-szukaj" type="search" placeholder="Nazwa, miasto albo NIP" aria-label="Szukaj klienta" value={szukaj} onChange={e => setSzukaj(e.target.value)} />
    {!lista.length ? <p className="t-czeka">Nie ma takiego klienta</p> : <section className="t-p t-pod" aria-label="Klienci">{lista.map(({ k, nazwa }) => {
      const zam = orders.filter(o => o.client.id === k.id && !isClosed(o))
      return <React.Fragment key={k.id}><div className="t-kl"><button type="button" className="t-w" aria-expanded={otw === k.id} onClick={() => setOtw(otw === k.id ? null : k.id)}><span><b>{nazwa}</b><small>{[k.city, zam.length ? ile(zam.length, 'zamówienie', 'zamówienia', 'zamówień') : ''].filter(Boolean).join(', ')}</small></span><ChevronDown size={16} aria-hidden="true" /></button>
        {k.phone && <a className="t-ikona" href={`tel:${k.phone.replace(/[^\d+]/g, '')}`} aria-label={`Zadzwoń, ${nazwa}`}><Phone size={18} aria-hidden="true" /></a>}</div>
        {otw === k.id && <div className="t-rozw"><dl className="t-dane"><div><dt>Firma</dt><dd>{k.name}</dd></div>{k.nip && <div><dt>NIP</dt><dd>{k.nip}</dd></div>}
          {(k.address || k.city) && <div><dt>Adres</dt><dd>{[k.address, [k.postalCode, k.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</dd></div>}
          {k.contactName && <div><dt>Kontakt</dt><dd>{k.contactName}</dd></div>}{k.phone && <div><dt>Telefon</dt><dd>{k.phone}</dd></div>}{k.email && <div><dt>E-mail</dt><dd><a href={`mailto:${k.email}`}>{k.email}</a></dd></div>}</dl>
          {zam.map(o => <a key={o.id} className="t-w" href={`#/zamowienie/${encodeURIComponent(o.id)}`}><span>Zamówienie {o.no}</span><ChevronRight size={16} aria-hidden="true" /></a>)}
          <a className="t-w t-wiecej" href={adresSalda(k.id)}><span>Rozrachunki klienta</span><ChevronRight size={16} aria-hidden="true" /></a></div>}</React.Fragment> })}</section>}
  </>
}
