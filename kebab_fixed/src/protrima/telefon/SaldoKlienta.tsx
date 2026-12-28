import React, { useState } from 'react'
import { ChevronRight, FileText, History } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { fakturySubiektApi, rozliczeniaApi, rozliczeniaPdf, wzApi } from '@/lib/api'
import { dataPl, kwota } from '@/features/rozliczenia/druk'
import { dni, dzisIso, etykietaStanu, FORMA_SLOWEM, kwotaDlugu, mapujKarte, najblizszyTermin, numerZSeria, poprzedniMiesiac, zakresObrotu, type Dok, type Ksiega } from '../modules/rozrachunki/model'
import { Dialog } from '../shell/context'
import { useClientNames } from '@/lib/clientNames'
import { nazwaPliku } from '../modules/wysylki/kurs'
import { PodgladPdf } from './PodgladPdf'
import { brakiSalda, plikHistorii, plikSalda } from './salda'

const WPLAT = 5, PORCJA = 20
type Papier = { tytul: string; url: string; plik: string }

/** Jeden klient: ile jest winien i za co, ostatnie wpłaty, każdy dokument do otwarcia, saldo i historia w PDF do wysłania. */
export function SaldoKlienta({ id }: { id: string }) {
  const res = useApi(() => rozliczeniaApi.karta(id).then(mapujKarte), [id])
  useNaZywo(['zaladunek'], res.refetch, { aktywny: true, minOdstepMs: 5000 })
  const [pdf, setPdf] = useState<Papier | null>(null), [okres, setOkres] = useState(false)
  const klientNa = useClientNames()
  const [wszystkie, setWszystkie] = useState(false), [ilu, setIlu] = useState(PORCJA)
  const k = res.data
  if (!k) return <p className="t-czeka">{res.error ? 'Nie udało się pobrać klienta' : 'Wczytuję…'}</p>
  const w = k.klient.waluta, { fv, wz } = k.ksiegi, winien = fv.doZaplaty + wz.doZaplaty, zalega = k.saldo.poTerminieFv + k.saldo.poTerminieWz
  const termin = najblizszyTermin(k), nadplata = fv.nadplata + wz.nadplata, braki = brakiSalda(k)
  const dlug = (['fv', 'wz'] as Ksiega[]).flatMap(ks => k.dokumenty[ks].filter(d => d.zostalo > 0.004).map(d => ({ d, ks }))).sort((a, b) => (a.d.termin ?? a.d.data).localeCompare(b.d.termin ?? b.d.data))
  const dokumenty = !wszystkie ? dlug : (['fv', 'wz'] as Ksiega[]).flatMap(ks => k.dokumenty[ks].map(d => ({ d, ks }))).sort((a, b) => b.d.data.localeCompare(a.d.data) || b.d.numer.localeCompare(a.d.numer, 'pl', { numeric: true }))
  const widac = dokumenty.slice(0, ilu), dzis = dzisIso()
  const okresy = [['Ten miesiąc', zakresObrotu({ okres: 'miesiac', od: '', do: '' }, dzis)], ['Poprzedni miesiąc', poprzedniMiesiac(dzis)], ['Od początku rozliczeń', { od: k.start, do: dzis }]] as const
  const historia = (z: { od: string; do: string }) => { setOkres(false); setPdf({ tytul: 'Historia rozliczeń', url: rozliczeniaPdf.historia(id, z.od, z.do), plik: plikHistorii(klientNa(k.klient.nazwa), z.od, z.do) }) }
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
      <div className="t-akcje">{braki.map(b => <em key={b}>{b}</em>)}<button type="button" className="t-glowny" onClick={() => setPdf({ tytul: 'Saldo', url: rozliczeniaPdf.zestawienie(id, dzis), plik: plikSalda(klientNa(k.klient.nazwa), dzis) })}><FileText size={18} aria-hidden="true" />Saldo w PDF</button>
        <button type="button" className="btn" onClick={() => setOkres(true)}><History size={18} aria-hidden="true" />Historia w PDF</button></div></section>
    <div className="t-filtry" role="group" aria-label="Które dokumenty">{([[false, 'Niezapłacone'], [true, 'Wszystkie']] as const).map(([v, n]) => <button type="button" key={n} aria-pressed={wszystkie === v} onClick={() => { setWszystkie(v); setIlu(PORCJA) }}>{n}</button>)}</div>
    <section className="t-p" aria-label={wszystkie ? 'Wszystkie dokumenty' : 'Niezapłacone'}><h2>{wszystkie ? 'Wszystkie dokumenty' : 'Niezapłacone'}{dokumenty.length > 0 && <small>{dokumenty.length}</small>}</h2>
      {!dokumenty.length ? <p className="t-czeka">{wszystkie ? 'Brak dokumentów' : 'Wszystko zapłacone'}</p> : widac.map(({ d, ks }) => <Dokument key={d.id} klient={klientNa(k.klient.nazwa)} d={d} ks={ks} w={w} wszystkie={wszystkie} onOtworz={setPdf} />)}
      {dokumenty.length > ilu && <div className="t-akcje"><button type="button" className="btn" onClick={() => setIlu(x => x + PORCJA)}>Pokaż więcej</button></div>}
      {widac.some(x => !x.d.pdf) && <p className="t-czeka">Dokumenty bez strzałki nie mają PDF w PROTRIMIE</p>}</section>
    {wplaty.length > 0 && <section className="t-p" aria-label="Ostatnie wpłaty"><h2>Ostatnie wpłaty</h2>{wplaty.map(p => <div key={p.id} className="t-w"><span><b>{dataPl(p.data)}</b><small>{FORMA_SLOWEM[p.forma] ?? p.forma}, {p.ksiega === 'wz' ? 'za WZ' : 'za faktury'}</small></span><span className="r"><b>{kwota(p.kwota, w)}</b></span></div>)}</section>}
    {okres && <Dialog title="Historia rozliczeń" icon={<History size={20} />} onClose={() => setOkres(false)}>
      {okresy.map(([n, z]) => <button key={n} type="button" className="t-w" onClick={() => historia(z)}><span><b>{n}</b><small>{dataPl(z.od)} – {dataPl(z.do)}</small></span><ChevronRight size={20} aria-hidden="true" /></button>)}</Dialog>}
    {pdf && <PodgladPdf {...pdf} onClose={() => setPdf(null)} />}
  </>
}

function Dokument({ klient, d, ks, w, wszystkie, onOtworz }: { klient: string; d: Dok; ks: Ksiega; w: string; wszystkie: boolean; onOtworz: (p: Papier) => void }) {
  const st = etykietaStanu(d.stan), nr = d.otwarcie ? 'Saldo otwarcia' : numerZSeria(d.numer, ks)
  const tresc = <><span><b>{nr}</b><small>{wszystkie ? `${dataPl(d.data)}, ${/^(za |dziś|jutro)/.test(st.tekst) ? 'termin ' : ''}` : d.termin ? `termin ${dataPl(d.termin)}, ` : ''}<span className={st.ton === 'late' ? 'zle' : ''}>{st.tekst.replace(' · ', ', ')}</span></small></span>
    <span className="r"><b>{d.bezKwoty ? 'bez kwoty' : wszystkie ? kwota(d.kwota, w) : kwotaDlugu(d.zostalo, w)}</b>{!wszystkie && d.zaplacono > 0.004 && <small>z {kwota(d.kwota, w)}</small>}{wszystkie && d.zostalo > 0.004 && d.zaplacono > 0.004 && <small>zostało {kwota(d.zostalo, w)}</small>}</span></>
  const p = d.pdf
  if (!p) return <div className="t-w">{tresc}</div>
  const url = p.rodzaj === 'wz' ? wzApi.pdfUrl(p.id) : fakturySubiektApi.pdfUrl(p.id)
  return <button type="button" className="t-w" aria-label={`Otwórz ${nr}`} onClick={() => onOtworz({ tytul: nr, url, plik: nazwaPliku(klient, ks === 'wz' ? 'WZ' : 'FAKTURA', nr) })}>{tresc}<ChevronRight size={20} aria-hidden="true" /></button>
}
