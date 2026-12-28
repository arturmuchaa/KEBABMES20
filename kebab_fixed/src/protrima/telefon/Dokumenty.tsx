import React, { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { cmrApi, hdiApi, wzApi } from '@/lib/api'
import { zCmr, zHdi, zWz, type Dok } from '../modules/dokumenty/model'
import { Dialog } from '../shell/context'
import { ile } from '../data/tekst'
import { nazwaPliku, type PapierKursu } from '../modules/wysylki/kurs'
import { useClientNames } from '@/lib/clientNames'
import { Paczka } from './Paczka'
import { PodgladPdf } from './PodgladPdf'

const RODZAJE = [['wz', 'WZ'], ['hdi', 'HDI'], ['cmr', 'CMR']] as const
type R = typeof RODZAJE[number][0]
const MAKS = 60
const lista = (r: R): Promise<Dok[]> => r === 'wz' ? wzApi.list().then(x => (x as unknown as Record<string, unknown>[]).map(zWz)) : r === 'hdi' ? hdiApi.list().then(x => x.map(zHdi)) : cmrApi.list().then(x => x.map(zCmr))
const url = (d: Dok) => d.rodzaj === 'wz' ? wzApi.pdfUrl(d.id) : d.rodzaj === 'hdi' ? hdiApi.pdfUrl(d.id) : cmrApi.pdfUrl(d.id)
const data = (d: string) => d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : 'bez daty'

const papier = (d: Dok, klient: string): PapierKursu => ({ key: `${d.rodzaj}-${d.id}`, etykieta: d.rodzaj.toUpperCase(), numer: d.numer, url: url(d), plik: nazwaPliku(klient, d.rodzajHdi === 'do faktury' || (d.rodzaj === 'hdi' && d.rodzajHdi === 'usługa') ? `${d.rodzaj.toUpperCase()} ${d.rodzajHdi}` : d.rodzaj.toUpperCase(), d.numer),
  ...(d.rodzaj === 'wz' ? { bezCen: !d.zrodlo.valued } : {}) })
type Otworz = (d: PapierKursu) => void

/** Dokumenty wszystkich klientów. Zaznaczone zostają przy zmianie zakładki i szukaniu, więc paczkę zbiera się z kilku miejsc. */
export function Dokumenty() {
  const [r, setR] = useState<R>('wz'), [paczka, setPaczka] = useState<{ d: PapierKursu; klient: string }[]>([]), [okno, setOkno] = useState(false), [otwarty, setOtwarty] = useState<PapierKursu | null>(null)
  const klientNa = useClientNames(), [wersja, setWersja] = useState(0)
  const klienci = new Set(paczka.map(x => x.klient))
  const przelacz = (d: Dok) => setPaczka(x => { const p = papier(d, klientNa(d.klient)); return x.some(y => y.d.key === p.key) ? x.filter(y => y.d.key !== p.key) : [...x, { d: p, klient: klientNa(d.klient) }] })
  // Po wpisaniu cen: lista od nowa, a zebrana paczka zostaje i wie, że ceny już są.
  const poCenach = (key: string) => { setPaczka(x => x.map(y => y.d.key === key ? { ...y, d: { ...y.d, bezCen: false } } : y)); setWersja(v => v + 1) }
  return <>
    <div className="t-filtry" role="group" aria-label="Rodzaj dokumentu">{RODZAJE.map(([k, n]) => <button type="button" key={k} aria-pressed={r === k} onClick={() => setR(k)}>{n}</button>)}</div>
    <Lista key={`${r}${wersja}`} klientNa={klientNa} r={r} wybrane={new Set(paczka.map(x => x.d.key))} przelacz={przelacz} onOtworz={setOtwarty} />
    {paczka.length > 0 && <div className="t-koszyk"><button type="button" className="btn" onClick={() => setPaczka([])}>Odznacz</button><button type="button" className="btn primary" onClick={() => setOkno(true)}>Paczka: {ile(paczka.length, 'dokument', 'dokumenty', 'dokumentów')}</button></div>}
    {okno && <Dialog title="Paczka dokumentów" onClose={() => setOkno(false)}>{klienci.size > 1 && <p className="note warn">W paczce są dokumenty różnych klientów: {[...klienci].join(', ')}</p>}
      <div className="t-paczka"><Paczka papiery={paczka.map(x => x.d)} nazwa={klienci.size === 1 ? [...klienci][0] : 'dokumenty'} onOtworz={setOtwarty} onZmiana={poCenach} /></div></Dialog>}
    {otwarty && <PodgladPdf tytul={`${otwarty.etykieta} ${otwarty.numer}`} url={otwarty.url} plik={otwarty.plik} onClose={() => setOtwarty(null)} />}
  </>
}

function Lista({ r, wybrane, przelacz, onOtworz, klientNa }: { klientNa: (k: string) => string; r: R; wybrane: Set<string>; przelacz: (d: Dok) => void; onOtworz: Otworz }) {
  const res = useApi(() => lista(r))
  const [szukaj, setSzukaj] = useState('')
  const wynik = useMemo(() => {
    const q = szukaj.trim().toLowerCase()
    return (res.data ?? []).filter(d => d.stan === 'aktywny' && d.seria !== 'WM' && (!q || `${d.numer} ${d.klient} ${d.orderNo ?? ''}`.toLowerCase().includes(q)))
      .sort((a, b) => b.data.localeCompare(a.data) || b.numer.localeCompare(a.numer, 'pl', { numeric: true }))
  }, [res.data, szukaj])
  return <>
    <input className="t-szukaj" type="search" placeholder="Klient albo numer" aria-label="Szukaj dokumentu" value={szukaj} onChange={e => setSzukaj(e.target.value)} />
    {!res.data ? <p className="t-czeka">{res.error ? 'Nie udało się pobrać dokumentów' : 'Wczytuję dokumenty…'}</p> : !wynik.length ? <p className="t-czeka">Brak dokumentów</p>
      : <section className="t-p">{wynik.slice(0, MAKS).map(d => <div key={d.id} className="t-papier"><label><input type="checkbox" className="cbx" checked={wybrane.has(`${d.rodzaj}-${d.id}`)} onChange={() => przelacz(d)} aria-label={`Do paczki ${d.numer}`} /></label><button type="button" className="t-w" onClick={() => onOtworz(papier(d, klientNa(d.klient)))}><span><b>{d.klient || 'bez klienta'}</b><small>{d.numer}{d.rodzajHdi && d.rodzaj === 'hdi' ? `, ${d.rodzajHdi}` : ''}{d.rodzaj === 'wz' && d.zrodlo.valued === false && <em> bez cen</em>}</small></span>
        <span className="r"><small>{data(d.data)}</small></span><ChevronRight size={18} aria-hidden="true" /></button></div>)}</section>}
    {wynik.length > MAKS && <p className="t-czeka">Pokazuję {MAKS} najnowszych z {wynik.length}. Wpisz klienta albo numer.</p>}
  </>
}
