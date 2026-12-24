import React, { useState } from 'react'
import { FileText } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { rozliczeniaApi, rozliczeniaPdf } from '@/lib/api'
import { dataPl, kwota } from '@/features/rozliczenia/druk'
import { dni, dzisIso, etykietaStanu, FORMA_SLOWEM, kwotaDlugu, mapujKarte, najblizszyTermin, numerZSeria, type Dok, type Ksiega } from '../modules/rozrachunki/model'
import { PodgladPdf } from './PodgladPdf'
import { brakiSalda, plikSalda } from './salda'

const WPLAT = 5

/** Jeden klient: ile jest winien i za co, ostatnie wpłaty i saldo w PDF do wysłania. */
export function SaldoKlienta({ id }: { id: string }) {
  const res = useApi(() => rozliczeniaApi.karta(id).then(mapujKarte), [id])
  useNaZywo(['zaladunek'], res.refetch, { aktywny: true, minOdstepMs: 5000 })
  const [pdf, setPdf] = useState<string | null>(null)
  const k = res.data
  if (!k) return <p className="t-czeka">{res.error ? 'Nie udało się pobrać klienta' : 'Wczytuję…'}</p>
  const w = k.klient.waluta, { fv, wz } = k.ksiegi, winien = fv.doZaplaty + wz.doZaplaty, zalega = k.saldo.poTerminieFv + k.saldo.poTerminieWz
  const termin = najblizszyTermin(k), nadplata = fv.nadplata + wz.nadplata, braki = brakiSalda(k)
  const dlug = (['fv', 'wz'] as Ksiega[]).flatMap(ks => k.dokumenty[ks].filter(d => d.zostalo > 0.004).map(d => ({ d, ks }))).sort((a, b) => (a.d.termin ?? a.d.data).localeCompare(b.d.termin ?? b.d.data))
  const wplaty = [...k.wplaty].sort((a, b) => b.data.localeCompare(a.data)).slice(0, WPLAT)
  return <>
    <section className="t-p t-saldo" aria-label="Saldo">
      <p className="t-klient">{k.klient.nazwa}</p>
      <div className="t-suma"><span>{winien > 0.004 ? 'Jest winien' : 'Dług'}</span><b>{winien > 0.004 ? kwota(winien, w) : 'nic'}</b>{zalega > 0.004 && <em className="zle">po terminie {kwota(zalega, w)}</em>}</div>
      <dl className="t-dane">
        <div><dt>Faktury</dt><dd>{kwota(fv.doZaplaty, w)}</dd></div><div><dt>WZ</dt><dd>{kwota(wz.doZaplaty, w)}</dd></div>
        {nadplata > 0.004 && <div><dt>Nadpłata</dt><dd className="dobrze">{kwota(nadplata, w)}</dd></div>}
        {termin && <div><dt>Najbliższy termin</dt><dd>{dataPl(termin.data)}, {kwota(termin.kwota, w)}</dd></div>}
        {k.jakPlaci && <div><dt>Zwykle płaci</dt><dd>{k.jakPlaci.dni === 0 ? 'w terminie' : `${dni(Math.abs(k.jakPlaci.dni))} ${k.jakPlaci.dni > 0 ? 'po terminie' : 'przed terminem'}`}</dd></div>}</dl>
      <div className="t-akcje">{braki.map(b => <em key={b}>{b}</em>)}<button type="button" className="t-glowny" onClick={() => setPdf(dzisIso())}><FileText size={18} aria-hidden="true" />Saldo w PDF</button></div></section>
    <section className="t-p" aria-label="Niezapłacone"><h2>Niezapłacone{dlug.length > 0 && <small>{dlug.length}</small>}</h2>
      {!dlug.length ? <p className="t-czeka">Wszystko zapłacone</p> : dlug.map(({ d, ks }) => <Dokument key={d.id} d={d} ks={ks} w={w} />)}</section>
    {wplaty.length > 0 && <section className="t-p" aria-label="Ostatnie wpłaty"><h2>Ostatnie wpłaty</h2>{wplaty.map(p => <div key={p.id} className="t-w"><span><b>{dataPl(p.data)}</b><small>{FORMA_SLOWEM[p.forma] ?? p.forma}, {p.ksiega === 'wz' ? 'za WZ' : 'za faktury'}</small></span><span className="r"><b>{kwota(p.kwota, w)}</b></span></div>)}</section>}
    {pdf && <PodgladPdf tytul="Saldo" url={rozliczeniaPdf.zestawienie(id, pdf)} plik={plikSalda(k.klient.nazwa, pdf)} onClose={() => setPdf(null)} />}
  </>
}

function Dokument({ d, ks, w }: { d: Dok; ks: Ksiega; w: string }) {
  const st = etykietaStanu(d.stan)
  return <div className="t-w"><span><b>{d.otwarcie ? 'Saldo otwarcia' : numerZSeria(d.numer, ks)}</b><small>{d.termin ? `termin ${dataPl(d.termin)}, ` : ''}<span className={st.ton === 'late' ? 'zle' : ''}>{st.tekst.replace(' · ', ', ')}</span></small></span>
    <span className="r"><b>{kwotaDlugu(d.zostalo, w)}</b>{d.zaplacono > 0.004 && <small>z {kwota(d.kwota, w)}</small>}</span></div>
}
