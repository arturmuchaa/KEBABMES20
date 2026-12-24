import React, { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { cmrApi, hdiApi, wzApi } from '@/lib/api'
import { zCmr, zHdi, zWz, type Dok } from '../modules/dokumenty/model'
import { PodgladPdf } from './PodgladPdf'

const RODZAJE = [['wz', 'WZ'], ['hdi', 'HDI'], ['cmr', 'CMR']] as const
type R = typeof RODZAJE[number][0]
const MAKS = 60
const lista = (r: R): Promise<Dok[]> => r === 'wz' ? wzApi.list().then(x => (x as unknown as Record<string, unknown>[]).map(zWz)) : r === 'hdi' ? hdiApi.list().then(x => x.map(zHdi)) : cmrApi.list().then(x => x.map(zCmr))
const url = (d: Dok) => d.rodzaj === 'wz' ? wzApi.pdfUrl(d.id) : d.rodzaj === 'hdi' ? hdiApi.pdfUrl(d.id) : cmrApi.pdfUrl(d.id)
const data = (d: string) => d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : 'bez daty'

export function Dokumenty() {
  const [r, setR] = useState<R>('wz')
  return <>
    <div className="t-filtry" role="group" aria-label="Rodzaj dokumentu">{RODZAJE.map(([k, n]) => <button type="button" key={k} aria-pressed={r === k} onClick={() => setR(k)}>{n}</button>)}</div>
    <Lista key={r} r={r} />
  </>
}

function Lista({ r }: { r: R }) {
  const res = useApi(() => lista(r))
  const [szukaj, setSzukaj] = useState(''), [otwarty, setOtwarty] = useState<Dok | null>(null)
  const wynik = useMemo(() => {
    const q = szukaj.trim().toLowerCase()
    return (res.data ?? []).filter(d => d.stan === 'aktywny' && d.seria !== 'WM' && (!q || `${d.numer} ${d.klient} ${d.orderNo ?? ''}`.toLowerCase().includes(q)))
      .sort((a, b) => b.data.localeCompare(a.data) || b.numer.localeCompare(a.numer, 'pl', { numeric: true }))
  }, [res.data, szukaj])
  return <>
    <input className="t-szukaj" type="search" placeholder="Klient albo numer" aria-label="Szukaj dokumentu" value={szukaj} onChange={e => setSzukaj(e.target.value)} />
    {!res.data ? <p className="t-czeka">{res.error ? 'Nie udało się pobrać dokumentów' : 'Wczytuję dokumenty…'}</p> : !wynik.length ? <p className="t-czeka">Brak dokumentów</p>
      : <section className="t-p">{wynik.slice(0, MAKS).map(d => <button type="button" key={d.id} className="t-w" onClick={() => setOtwarty(d)}><span><b>{d.klient || 'bez klienta'}</b><small>{d.numer}{d.rodzajHdi && d.rodzaj === 'hdi' ? `, ${d.rodzajHdi}` : ''}</small></span>
        <span className="r"><small>{data(d.data)}</small></span><ChevronRight size={18} aria-hidden="true" /></button>)}</section>}
    {wynik.length > MAKS && <p className="t-czeka">Pokazuję {MAKS} najnowszych z {wynik.length}. Wpisz klienta albo numer.</p>}
    {otwarty && <PodgladPdf tytul={otwarty.numer} url={url(otwarty)} plik={`${otwarty.numer.replace(/[^\p{L}\p{N}]+/gu, '_')}.pdf`} onClose={() => setOtwarty(null)} />}
  </>
}
