import React, { useEffect, useState } from 'react'
import { ChevronRight, Printer, Share2 } from 'lucide-react'
import { fetchBlob } from '@/lib/api'
import { ile } from '../data/tekst'
import { Kolko } from '../ui/Praca'
import { polaczPdf, wyborSalda, type PapierKursu, type ZrodloPapierow } from '../modules/wysylki/kurs'
import { useAuth } from '@/features/auth/AuthContext'
import { SaldoNaWz, zakresSalda, type ZakresSalda } from '../modules/wysylki/SaldoNaWz'
import { CenyWz } from './CenyWz'
import { DrukujWBiurze } from './DrukujWBiurze'
import { wyslijPliki } from './PodgladPdf'

/** Wewnętrzny WM nie idzie do klienta, chyba że ktoś go sam zaznaczy. */
export const domyslnie = (d: PapierKursu) => !d.etykieta.startsWith('WM')
const MAKS_NAZWA = 120
/** Kilka papierów w jednym PDF: „POLAT WZ 50-12-26, HDI 120-12-26.pdf”; przy długiej liście „POLAT 9 dokumentów.pdf”. */
export function nazwaPaczki(klient: string, d: PapierKursu[]): string {
  if (d.length === 1) return d[0].plik
  const k = klient.replace(/[\\/:*?"<>|\s]+/g, ' ').trim(), nazwy = d.map(x => x.plik.replace(/\.pdf$/i, ''))
  const wspolny = !!k && nazwy.every(n => n.startsWith(`${k} `))
  const pelna = wspolny ? `${k} ${nazwy.map(n => n.slice(k.length + 1)).join(', ')}` : nazwy.join(', ')
  return `${pelna.length <= MAKS_NAZWA ? pelna : `${k} ${ile(d.length, 'dokument', 'dokumenty', 'dokumentów')}`.trim()}.pdf`
}

/** Paczka do wysłania: ptaszek przy każdym dokumencie, jeden PDF albo osobne pliki. Dotknięcie nazwy otwiera podgląd. */
export function Paczka({ papiery, nazwa, zrodlo, onOtworz, onZmiana }: { /** Dokumenty jednego klienta: przy WZ można wtedy wybrać saldo. */ zrodlo?: ZrodloPapierow; /** Po zapisaniu cen: wczytaj dokumenty od nowa. */ onZmiana: (key: string) => void; papiery: PapierKursu[]; nazwa: string; onOtworz: (d: PapierKursu) => void }) {
  const [zmiany, setZmiany] = useState<Record<string, boolean>>({}), [osobno, setOsobno] = useState(false)
  const [pliki, setPliki] = useState<File[] | null>(null), [n, setN] = useState<number | null>(null), [blad, setBlad] = useState('')
  const tylkoPodglad = useAuth().user?.role === 'podglad'
  const [ceny, setCeny] = useState<PapierKursu | null>(null), [wersja, setWersja] = useState(0), [druk, setDruk] = useState(false)
  const saldoSerwera = zrodlo ? zakresSalda(zrodlo) : 'wszystko', [saldo, setSaldo] = useState<ZakresSalda>(saldoSerwera), [zapisSalda, setZapisSalda] = useState(false)
  useEffect(() => setSaldo(saldoSerwera), [saldoSerwera])
  const ostatniaWz = zrodlo && wyborSalda(zrodlo) && !tylkoPodglad ? papiery.filter(d => d.etykieta === 'WZ').pop()?.key : undefined
  const jest = (d: PapierKursu) => zmiany[d.key] ?? domyslnie(d)
  const wybrane = papiery.filter(jest), klucz = `${wersja}|${saldo}|${osobno}|${wybrane.map(d => d.key).join()}`
  useEffect(() => { setPliki(null); setBlad('') }, [klucz])
  const ustaw = (v: boolean) => setZmiany(Object.fromEntries(papiery.map(d => [d.key, v])))
  const przygotuj = async () => {
    setBlad(''); setN(0)
    // Faktura drukuje się w dwóch egzemplarzach, ale klientowi wysyłamy ją raz.
    const raz = wybrane.map(d => ({ ...d, kopie: 1 }))
    try {
      if (osobno) { const out: File[] = []; for (const d of raz) { out.push(new File([await fetchBlob(d.url)], d.plik, { type: 'application/pdf' })); setN(out.length) } setPliki(out) }
      else setPliki([new File([await polaczPdf(raz, setN)], nazwaPaczki(nazwa, wybrane), { type: 'application/pdf' })])
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się przygotować PDF') } finally { setN(null) }
  }
  const zajete = n !== null || zapisSalda
  return <>
    <div className="t-zaznacz"><span>Do wysłania {wybrane.length} z {papiery.length}</span><button type="button" disabled={zajete} onClick={() => ustaw(wybrane.length < papiery.length)}>{wybrane.length < papiery.length ? 'Zaznacz wszystkie' : 'Odznacz wszystkie'}</button></div>
    {papiery.map(d => <React.Fragment key={d.key}><div className="t-papier"><label><input type="checkbox" className="cbx" checked={jest(d)} disabled={zajete} onChange={e => setZmiany(z => ({ ...z, [d.key]: e.target.checked }))} aria-label={`${d.etykieta} ${d.numer}`} /></label>
      <button type="button" className="t-w" onClick={() => onOtworz(d)} aria-label={`Otwórz ${d.etykieta} ${d.numer}`}><span><b>{d.etykieta}</b><small>{d.numer}{d.bezCen && <em> bez cen</em>}</small></span><ChevronRight size={20} aria-hidden="true" /></button>
      {d.key.startsWith('wz-') && d.bezCen !== undefined && !tylkoPodglad && <button type="button" className={`btn t-ceny${d.bezCen ? ' primary' : ''}`} disabled={zajete} onClick={() => setCeny(d)} aria-label={`${d.bezCen ? 'Wpisz ceny' : 'Popraw ceny'}, ${d.numer}`}>{d.bezCen ? 'Wpisz ceny' : 'Ceny'}</button>}</div>
      {d.key === ostatniaWz && <div className="t-saldo-wz"><span aria-hidden="true">Na dole WZ</span><SaldoNaWz clientId={zrodlo!.client_id!} klient={zrodlo!.client_name || nazwa} zakres={saldo} zablokowany={n !== null}
        onZmiana={setSaldo} onZapisuje={t => { setZapisSalda(t); if (!t) onZmiana(d.key) }} /></div>}</React.Fragment>)}
    {ceny && <CenyWz d={{ id: ceny.key.slice(3), numer: ceny.numer }} onClose={() => setCeny(null)} onZmiana={() => { setWersja(v => v + 1); onZmiana(ceny.key) }} />}
    <div className="t-akcje">
      {wybrane.length > 1 && <div className="t-wybor" role="group" aria-label="Jak wysłać"><button type="button" disabled={zajete} aria-pressed={!osobno} onClick={() => setOsobno(false)}>Jeden PDF</button><button type="button" disabled={zajete} aria-pressed={osobno} onClick={() => setOsobno(true)}>Osobne pliki</button></div>}
      {wybrane.some(d => d.bezCen) && <div className="t-uwaga" role="alert">{wybrane.filter(d => d.bezCen).map(d => d.numer).join(', ')}: na dokumencie nie ma cen. Wpisz je, zanim wyślesz klientowi.</div>}
      {blad && <div className="t-blad" role="alert">{blad}</div>}
      {pliki ? <button type="button" className="t-glowny" onClick={() => wyslijPliki(pliki).catch(e => setBlad((e as Error).message))}><Share2 size={18} aria-hidden="true" />Wyślij {ile(wybrane.length, 'dokument', 'dokumenty', 'dokumentów')}</button>
        : <button type="button" className="btn" disabled={zajete || !wybrane.length} onClick={() => void przygotuj()}>{n !== null ? <><Kolko maly />Przygotowuję {n} z {wybrane.length}</> : wybrane.length ? `Przygotuj ${ile(wybrane.length, 'dokument', 'dokumenty', 'dokumentów')} do wysłania` : 'Zaznacz dokumenty'}</button>}
      {!tylkoPodglad && <button type="button" className="btn" disabled={zajete || !wybrane.length} onClick={() => setDruk(true)}><Printer size={18} aria-hidden="true" />Drukuj w biurze</button>}</div>
    {druk && <DrukujWBiurze papiery={wybrane} onClose={() => setDruk(false)} />}
  </>
}
