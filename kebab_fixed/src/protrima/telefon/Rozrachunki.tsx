import React, { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { rozliczeniaApi } from '@/lib/api'
import { kwota } from '@/features/rozliczenia/druk'
import { dni, jestDlugWWalucie, kwotaDlugu, mapujListe, podpisKursu, walutyPodsumowania, type Kontrahent, type ListaRozliczen } from '../modules/rozrachunki/model'
import { ile } from '../data/tekst'
import { listaSald, type KtoSaldo } from './salda'
import { WyslijSalda } from './WyslijSalda'

const KTO: [KtoSaldo, string][] = [['zalegaja', 'Zalegają'], ['winni', 'Z długiem'], ['wszyscy', 'Wszyscy']]
const SLOWNIE: Record<string, string> = { EUR: 'Klienci w euro', PLN: 'Klienci w złotówkach' }
export const adresSalda = (id: string) => `#/saldo/${encodeURIComponent(id)}`

export function useSalda() {
  const res = useApi(() => rozliczeniaApi.lista().then(mapujListe))
  useNaZywo(['zaladunek'], res.refetch, { aktywny: true, minOdstepMs: 5000 })
  return res
}

/** Każda waluta to osobni klienci, więc osobny podpisany wiersz, nigdy przeliczenie. */
export const SumySald = ({ l }: { l: ListaRozliczen }) => <>{walutyPodsumowania(l).map(w => { const s = l.podsumowanie[w]
  return <div key={w} className="t-suma"><span>{SLOWNIE[w] ?? `Klienci w ${w}`}</span><b>{kwota(s.naleznosci, w)}</b>
    {s.poTerminie > 0.004 ? <em className="zle">po terminie {kwota(s.poTerminie, w)}</em> : <small>nic po terminie</small>}</div> })}
  {jestDlugWWalucie(l) && <RazemPln {...l.razemPln} />}</>

const RazemPln = ({ naleznosci, poTerminie, kurs }: ListaRozliczen['razemPln']) => naleznosci == null || poTerminie == null || !kurs
  ? <p className="t-suma razem"><span>Kurs NBP jest teraz niedostępny, nie da się przeliczyć euro.</span></p>
  : <div className="t-suma razem"><span>Razem w złotówkach</span><b>{kwota(naleznosci, 'PLN')}</b>{poTerminie > 0.004 && <em className="zle">po terminie {kwota(poTerminie, 'PLN')}</em>}<small>{podpisKursu(kurs)}</small></div>

export function Rozrachunki() {
  const res = useSalda()
  const [kto, setKto] = useState<KtoSaldo>('winni'), [szukaj, setSzukaj] = useState('')
  const [wybrani, setWybrani] = useState<string[]>([]), [okno, setOkno] = useState(false)
  const l = res.data
  if (!l) return <p className="t-czeka">{res.error ? 'Nie udało się pobrać rozrachunków' : 'Wczytuję rozrachunki…'}</p>
  const lista = listaSald(l.kontrahenci, kto, szukaj), zazn = l.kontrahenci.filter(k => wybrani.includes(k.id))
  const wszyscy = lista.length > 0 && lista.every(k => wybrani.includes(k.id))
  const przelacz = (id: string) => setWybrani(x => x.includes(id) ? x.filter(y => y !== id) : [...x, id])
  const przelaczWszystkich = () => setWybrani(x => wszyscy ? x.filter(id => !lista.some(k => k.id === id)) : [...new Set([...x, ...lista.map(k => k.id)])])
  return <>
    <section className="t-p t-sumy" aria-label="Ile są winni"><SumySald l={l} /></section>
    <div className="t-filtry t-ktorzy" role="group" aria-label="Którzy klienci">{KTO.map(([k, n]) => <button type="button" key={k} aria-pressed={kto === k} onClick={() => setKto(k)}>{n} {listaSald(l.kontrahenci, k, '').length}</button>)}</div>
    <input className="t-szukaj" type="search" placeholder="Nazwa klienta albo NIP" aria-label="Szukaj klienta" value={szukaj} onChange={e => setSzukaj(e.target.value)} />
    {!lista.length ? <p className="t-czeka">{szukaj ? 'Nie ma takiego klienta' : kto === 'zalegaja' ? 'Nikt nie zalega' : 'Nikt nie jest winien'}</p>
      : <section className="t-p" aria-label="Klienci">
        <div className="t-zaznacz"><span>Zaznacz, komu wysłać saldo</span><button type="button" onClick={przelaczWszystkich}>{wszyscy ? 'Odznacz' : 'Wszyscy'}</button></div>
        {lista.map(k => <div key={k.id} className="t-papier"><label><input type="checkbox" className="cbx" checked={wybrani.includes(k.id)} onChange={() => przelacz(k.id)} aria-label={`Zaznacz ${k.nazwa}`} /></label>
          <a className="t-w t-klw" href={adresSalda(k.id)}><span><b>{k.nazwa}</b><b className={k.winien > 0.004 ? '' : 'faint'}>{k.winien > 0.004 ? kwota(k.winien, k.waluta) : k.saldo > 0.004 ? kwotaDlugu(-k.saldo, k.waluta) : 'nic'}</b><Termin k={k} /></span><ChevronRight size={18} aria-hidden="true" /></a></div>)}</section>}
    {zazn.length > 0 && <div className="t-koszyk"><button type="button" className="btn" onClick={() => setWybrani([])}>Odznacz</button><button type="button" className="btn primary" onClick={() => setOkno(true)}>PDF: {ile(zazn.length, 'saldo', 'salda', 'sald')}</button></div>}
    {okno && <WyslijSalda klienci={zazn} onClose={() => setOkno(false)} />}
  </>
}

const Termin = ({ k }: { k: Kontrahent }) => k.poTerminie > 0.004 ? <small className="zle">{dni(k.najstarszaDni)} po terminie{k.poTerminie < k.winien - 0.004 ? `: ${kwota(k.poTerminie, k.waluta)}` : ''}</small>
  : k.winien > 0.004 && k.najblizszyTerminDni != null ? <small>{k.najblizszyTerminDni <= 0 ? 'termin dziś' : k.najblizszyTerminDni === 1 ? 'termin jutro' : `termin za ${dni(k.najblizszyTerminDni)}`}</small> : null
