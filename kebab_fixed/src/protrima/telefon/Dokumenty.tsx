import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Share2, X } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { blobToBase64, cmrApi, fetchBlob, hdiApi, wzApi } from '@/lib/api'
import { stronyPodgladu, type StronaPodgladu } from '@/lib/druk/podglad'
import { ile } from '../data/tekst'
import { zCmr, zHdi, zWz, type Dok } from '../modules/dokumenty/model'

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
    {otwarty && <Podglad d={otwarty} onClose={() => setOtwarty(null)} />}
  </>
}

function Podglad({ d, onClose }: { d: Dok; onClose: () => void }) {
  const [strony, setStrony] = useState<StronaPodgladu[]>([]), [ileStron, setIle] = useState(0)
  const [plik, setPlik] = useState<File | null>(null), [blad, setBlad] = useState('')
  const okno = useRef<HTMLDialogElement>(null)
  useEffect(() => { okno.current?.showModal?.() }, [])
  useEffect(() => {
    let zywe = true
    void (async () => {
      try {
        const b = await fetchBlob(url(d))
        if (!zywe) return
        setPlik(new File([b], `${d.numer.replace(/[^\p{L}\p{N}]+/gu, '_')}.pdf`, { type: 'application/pdf' }))
        await stronyPodgladu(await blobToBase64(b), (_i, s, n) => { if (zywe) { setIle(n); setStrony(x => [...x, s]) } }, () => zywe)
      } catch (e) { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się otworzyć dokumentu') }
    })()
    return () => { zywe = false }
  }, [d])
  const wyslij = async () => {
    if (!plik) return
    if (navigator.canShare?.({ files: [plik] })) { try { await navigator.share({ files: [plik], title: d.numer }) } catch (e) { if ((e as Error).name !== 'AbortError') setBlad('Nie udało się wysłać pliku') } return }
    const a = document.createElement('a'), u = URL.createObjectURL(plik)
    a.href = u; a.download = plik.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000)
  }
  return <dialog ref={okno} className="t-podglad" aria-label={`Dokument ${d.numer}`} onClose={onClose}>
    <header className="t-gora"><button type="button" className="t-ikona" aria-label="Zamknij" onClick={onClose}><X size={22} /></button><h1>{d.numer}</h1>
      <button type="button" className="t-wyslij" disabled={!plik} onClick={() => void wyslij()}><Share2 size={18} aria-hidden="true" />Wyślij</button></header>
    <div className="t-strony">{blad && <div className="t-blad" role="alert">{blad}</div>}
      {!strony.length && !blad && <p className="t-czeka">Otwieram dokument…</p>}
      {strony.map((s, i) => <img key={i} src={s.src} alt={`Strona ${i + 1}`} />)}
      {ileStron > 1 && <p className="t-czeka">{ile(ileStron, 'strona', 'strony', 'stron')}</p>}</div>
  </dialog>
}
