import { ChevronLeft, ChevronRight } from 'lucide-react'
import { mondayOf } from '@/lib/workHours'
import type { GrupaPracy } from '@/lib/api'
import { GRUPA, dodajDni, dzisIso, zakresPl } from './model'

/** Wybór tygodnia: strzałki, nazwa, powrót do domyślnego. */
export function Tydzien({ od, onZmiana, domyslny, powrot }: { od: string; onZmiana: (od: string) => void; domyslny: string; powrot: string }) {
  return (
    <div className="pr-tydz" role="group" aria-label="Tydzień">
      <button className="btn sm icon" aria-label="Poprzedni tydzień" onClick={() => onZmiana(dodajDni(od, -7))}><ChevronLeft size={16} /></button>
      <label className="pr-tydz-n"><b>{zakresPl(od, dodajDni(od, 6))}</b>
        <input type="date" value={od} aria-label="Wybierz tydzień" onChange={e => e.target.value && onZmiana(mondayOf(e.target.value))} onClick={e => { try { e.currentTarget.showPicker() } catch { /* przeglądarka bez kalendarza */ } }} /></label>
      <button className="btn sm icon" aria-label="Następny tydzień" onClick={() => onZmiana(dodajDni(od, 7))}><ChevronRight size={16} /></button>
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
