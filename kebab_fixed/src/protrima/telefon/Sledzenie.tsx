import React, { useEffect, useState } from 'react'
import { ChevronRight, Phone } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { hdiApi, sledzenieApi, wzApi, type SledzenieTrafienie, type SledzenieWynik } from '@/lib/api'
import { kg, num } from '../data/model'
import { dataPl } from '../modules/opakowania/model'
import { useClientNames } from '@/lib/clientNames'
import { nazwaPliku } from '../modules/wysylki/kurs'
import { PodgladPdf } from './PodgladPdf'

/** Skąd jest mięso i do kogo pojechało: to samo śledzenie co w biurze, na czas kontroli albo telefonu od klienta. */
export function Sledzenie() {
  const [q, setQ] = useState(''), [pytanie, setPytanie] = useState(''), [wybor, setWybor] = useState<SledzenieTrafienie | null>(null)
  useEffect(() => { const t = setTimeout(() => setPytanie(q.trim()), 350); return () => clearTimeout(t) }, [q])
  const res = useApi(() => pytanie.length < 2 ? Promise.resolve({ pytanie, l: [] as SledzenieTrafienie[] }) : sledzenieApi.szukaj(pytanie).then(l => ({ pytanie, l })), [pytanie])
  const l = res.data?.pytanie === pytanie ? res.data.l : null
  return <>
    <input className="t-szukaj" type="search" placeholder="Partia, numer dostawy albo HDI" aria-label="Szukaj partii" value={q} onChange={e => { setQ(e.target.value); setWybor(null) }} />
    {wybor ? <Wynik key={wybor.typ + wybor.klucz} t={wybor} /> : pytanie.length < 2 ? <p className="t-czeka">Wpisz cały numer z etykiety, dostawy albo dokumentu.</p>
      : !l ? <p className="t-czeka">{res.error ? 'Nie udało się wyszukać' : 'Szukam…'}</p> : !l.length ? <p className="t-czeka">Nie ma takiego numeru. Wpisz go w całości, tak jak na etykiecie albo dokumencie.</p>
        : <section className="t-p t-pod" aria-label="Znalezione">{l.map(t => <button type="button" key={t.typ + t.klucz} className="t-w" onClick={() => setWybor(t)}><span><b>{t.klucz}</b><small>{t.opis.split(' · ').filter(Boolean).join(', ')}</small></span><ChevronRight size={16} aria-hidden="true" /></button>)}</section>}
  </>
}

function Wynik({ t }: { t: SledzenieTrafienie }) {
  const res = useApi<SledzenieWynik>(() => sledzenieApi.wynik(t.typ, t.klucz)), w = res.data
  const [otwarty, setOtwarty] = useState<{ d: Papier; klient: string } | null>(null), klientNa = useClientNames()
  if (!w) return <p className="t-czeka">{res.error ? 'Nie udało się prześledzić partii' : 'Sprawdzam drogę partii…'}</p>
  const b = w.doPrzodu.bilans
  return <>
    <section className="t-p" aria-label="Bilans"><h2>{t.opis.split(' · ')[0]}</h2><div className="t-pola">{([['Wyprodukowano', b.wyprodukowanoSzt], ['Wysłano', b.wyslanoSzt], ['W mroźni', b.wMrozniSzt], ['Bez HDI', b.wydanoBezHdiSzt]] as const).map(([n, v]) => <div key={n}><span>{n}</span><b className={n === 'Bez HDI' && v > 0 ? 'zle' : ''}>{num(v)} szt.</b></div>)}</div></section>
    {w.wstecz.surowiec.length > 0 && <section className="t-p" aria-label="Skąd mięso"><h2>Skąd mięso</h2>{w.wstecz.surowiec.map(s => <div key={s.wsad} className="t-w"><span><b>Partia {s.wsad}</b><small>{s.znaleziona ? [s.supplier, s.material].filter(Boolean).join(', ') : 'nie ma jej w przyjęciach'}</small></span>
      <span className="r"><b>{s.receivedDate ? dataPl(s.receivedDate) : ''}</b><small>{s.documentNo ?? ''}</small></span></div>)}</section>}
    {w.doPrzodu.partie.length > 0 && <section className="t-p" aria-label="Wyrób"><h2>Wyrób</h2>{w.doPrzodu.partie.map(p => <div key={p.batchNo} className="t-w"><span><b>{p.batchNo}</b><small>{[p.recipe, p.producedDate && dataPl(p.producedDate)].filter(Boolean).join(', ')}</small></span><span className="r"><b>{num(p.szt)} szt.</b><small>{kg(p.kg)}</small></span></div>)}</section>}
    <section className="t-p" aria-label="Do kogo pojechało"><h2>Do kogo pojechało</h2>{!w.doPrzodu.klienci.length ? <p className="t-czeka">Jeszcze do nikogo</p> : w.doPrzodu.klienci.map((k, i) => <div key={k.clientId ?? i} className="t-odb">
      <div className="t-w"><span><b>{k.name}</b>{k.bezHdi && <small><em>bez HDI</em></small>}</span>
        <span className="r"><b>{num(k.szt)} szt.</b><small>{kg(k.kg)}</small></span>{k.phone && <a className="t-ikona" href={`tel:${k.phone.replace(/[^\d+]/g, '')}`} aria-label={`Zadzwoń, ${k.name}`}><Phone size={18} aria-hidden="true" /></a>}</div>
      {(k.papiery ?? []).map(d => <button type="button" key={d.rodzaj + d.id} className="t-w t-dok-odb" aria-label={`Otwórz ${nazwaPapieru(d)}`} onClick={() => setOtwarty({ d, klient: klientNa(k.name) })}>
        <span><b>{nazwaPapieru(d)}</b><small>{[RODZAJ(d), d.data && dataPl(d.data)].filter(Boolean).join(', ')}</small></span><ChevronRight size={16} aria-hidden="true" /></button>)}</div>)}</section>
    {otwarty && <PodgladPdf tytul={nazwaPapieru(otwarty.d)} url={otwarty.d.rodzaj === 'hdi' ? hdiApi.pdfUrl(otwarty.d.id) : wzApi.pdfUrl(otwarty.d.id)}
      plik={nazwaPliku(otwarty.klient, otwarty.d.rodzaj === 'hdi' ? 'HDI' : otwarty.d.numer.startsWith('WM') ? 'WM' : 'WZ', otwarty.d.numer)} onClose={() => setOtwarty(null)} />}
  </>
}

type Papier = NonNullable<SledzenieWynik['doPrzodu']['klienci'][number]['papiery']>[number]
/** Numery WZ i WM mają rodzaj w sobie, HDI nie. */
const nazwaPapieru = (d: Papier) => d.rodzaj === 'hdi' ? `HDI ${d.numer}` : d.numer
const RODZAJ = (d: Papier) => d.rodzaj === 'hdi' ? 'Handlowy dokument identyfikacyjny' : d.numer.startsWith('WM') ? 'Wydanie magazynowe' : 'Wydanie zewnętrzne'
