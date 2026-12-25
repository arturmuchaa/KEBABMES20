import React, { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { zalogaApi, type DzienPlacy, type GrupaPracy, type OsobaPlacy } from '@/lib/api'
import { mondayOf } from '@/lib/workHours'
import { dodajDni, dzienTyg, dzisIso, GRUPA, JM, koniec, liczba, nazwaOkresu, przesun } from '../modules/pracownicy/model'

const GRUPY: GrupaPracy[] = ['WORKER_DEBONING', 'WORKER_PRODUCTION', 'WORKER_GENERAL']
const SKROT: Record<string, string> = { off: 'w', vacation: 'u', sick: 'ch', absent: 'n' }
const komorka = (d: DzienPlacy | undefined, o: OsobaPlacy) => !d ? '' : d.otwarty ? 'jest' : SKROT[d.status] ?? (d.ile ? (o.podstawa === 'daily' ? '1' : liczba(o.podstawa === 'kg' ? Math.round(d.ile) : d.ile)) : '')

/** Kto pracował i ile zrobił: jedna grupa naraz, tydzień w siedmiu kratkach. Bez stawek i kwot. */
export function Pracownicy() {
  const [od, setOd] = useState(() => mondayOf(dzisIso())), [g, setG] = useState<GrupaPracy>('WORKER_DEBONING')
  const res = useApi(() => zalogaApi.tydzien(od, koniec(od, 'tydzien')).then(t => ({ ...t, klucz: od })), [od])
  useNaZywo(['zaloga', 'rozbior'], res.refetch, { aktywny: true, minOdstepMs: 5000 })
  const dni = [0, 1, 2, 3, 4, 5, 6].map(n => dodajDni(od, n)), dane = res.data?.klucz === od ? res.data : null, nast = przesun(od, 'tydzien', 1)
  const osoby = (dane?.osoby ?? []).filter(o => o.rola === g && (o.aktywny || o.dni.some(d => d.ile > 0)))
    .map(o => ({ o, suma: o.dni.reduce((a, d) => a + d.ile, 0) })).sort((a, b) => b.suma - a.suma || a.o.nazwa.localeCompare(b.o.nazwa, 'pl'))
  const jm = osoby[0] && osoby.every(x => x.o.podstawa === osoby[0].o.podstawa) ? JM[osoby[0].o.podstawa] : ''
  return <>
    <div className="t-dzien" role="group" aria-label="Tydzień"><button type="button" className="t-ikona" aria-label="Tydzień wcześniej" onClick={() => setOd(przesun(od, 'tydzien', -1))}><ChevronLeft size={20} /></button>
      <span><b>{nazwaOkresu(od, 'tydzien')}</b></span><button type="button" className="t-ikona" aria-label="Tydzień później" disabled={nast > dzisIso()} onClick={() => setOd(nast)}><ChevronRight size={20} /></button></div>
    <div className="t-filtry" role="group" aria-label="Która grupa">{GRUPY.map(k => <button type="button" key={k} aria-pressed={g === k} onClick={() => setG(k)}>{GRUPA[k]}</button>)}</div>
    {!dane ? <p className="t-czeka">{res.error ? 'Nie udało się pobrać tygodnia' : 'Wczytuję…'}</p> : !osoby.length ? <p className="t-czeka">W tej grupie nikogo nie ma</p>
      : <section className="t-p" aria-label={GRUPA[g]}><h2>{GRUPA[g]}{jm && <b>{liczba(Math.round(osoby.reduce((a, x) => a + x.suma, 0) * 10) / 10)} {jm}</b>}</h2>
        {osoby.map(({ o, suma }) => <div key={o.id} className="t-os"><span className="t-l"><b>{o.nazwa}</b><b className={suma ? '' : 'faint'}>{suma ? `${liczba(Math.round(suma * 10) / 10)} ${JM[o.podstawa]}` : 'nic'}</b></span>
          <ol>{dni.map(d => { const x = o.dni.find(y => y.data === d); return <li key={d} className={d === dzisIso() ? 'dzis' : ''}><small>{dzienTyg(d)}</small><span>{komorka(x, o) || '–'}</span></li> })}</ol></div>)}</section>}
    <p className="t-nota">w: wolne, u: urlop, ch: chorobowe, n: nieobecność</p>
  </>
}
