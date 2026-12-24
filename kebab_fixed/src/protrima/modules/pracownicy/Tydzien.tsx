import { ChevronLeft, ChevronRight } from 'lucide-react'
import { mondayOf } from '@/lib/workHours'
import type { GrupaPracy } from '@/lib/api'
import { GRUPA, dzisIso, nazwaOkresu, poczMies, przesun, type Tryb } from './model'

/** Wybór tygodnia albo miesiąca: strzałki, nazwa, powrót do domyślnego. */
export function Tydzien({ od, onZmiana, domyslny, powrot, tryb = 'tydzien' }: { tryb?: Tryb; od: string; onZmiana: (od: string) => void; domyslny: string; powrot: string }) {
  const n = tryb === 'tydzien' ? 'tydzień' : 'miesiąc'
  return (
    <div className="pr-tydz" role="group" aria-label="Okres">
      <button className="btn sm icon" aria-label={`Poprzedni ${n}`} onClick={() => onZmiana(przesun(od, tryb, -1))}><ChevronLeft size={16} /></button>
      <label className="pr-tydz-n"><b>{nazwaOkresu(od, tryb)}</b>
        <input type="date" value={od} aria-label={`Wybierz ${n}`} onChange={e => e.target.value && onZmiana((tryb === 'tydzien' ? mondayOf : poczMies)(e.target.value))} onClick={e => { try { e.currentTarget.showPicker() } catch { /* przeglądarka bez kalendarza */ } }} /></label>
      <button className="btn sm icon" aria-label={`Następny ${n}`} onClick={() => onZmiana(przesun(od, tryb, 1))}><ChevronRight size={16} /></button>
      {od !== domyslny && <button className="btn sm ghost" onClick={() => onZmiana(domyslny)}>{powrot}</button>}
    </div>
  )
}
export const tenTydzien = () => mondayOf(dzisIso())

/** Zakładki załogi: zawsze jedna grupa naraz, każda ze swoją liczbą osób. */
export function Grupy({ grupa, onZmiana, ile }: { grupa: GrupaPracy; onZmiana: (g: GrupaPracy) => void; ile: (g: GrupaPracy) => number }) {
  return (
    <div className="seg" role="group" aria-label="Grupa pracowników">{(Object.keys(GRUPA) as GrupaPracy[]).map(g =>
      <button key={g} aria-pressed={grupa === g} onClick={() => onZmiana(g)}>{GRUPA[g]} <span className="count">{ile(g)}</span></button>)}</div>
  )
}
