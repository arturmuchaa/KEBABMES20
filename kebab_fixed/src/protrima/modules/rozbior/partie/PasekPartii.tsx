import React, { useMemo, useState } from 'react'
import { Printer } from 'lucide-react'
import type { Zakres } from './model'

export interface StanPartii { zakres: Zakres; setZakres: (z: Zakres) => void; szukaj: string; setSzukaj: (s: string) => void }
export function useFiltrPartii(): StanPartii {
  const [zakres, setZakres] = useState<Zakres>('30'), [szukaj, setSzukaj] = useState('')
  return useMemo(() => ({ zakres, setZakres, szukaj, setSzukaj }), [zakres, szukaj])
}
export const ZAKRESY: [Zakres, string][] = [['magazyn', 'Na magazynie'], ['30', '30 dni'], ['90', '3 miesiące'], ['wszystko', 'Wszystkie']]

export function PasekPartii({ st, onDrukuj }: { st: StanPartii; onDrukuj: () => void }) {
  return <div className="sr-okres">
    <input className="field mag-szukaj" value={st.szukaj} onChange={e => st.setSzukaj(e.target.value)} placeholder="Partia, przyjęcie, dostawca" aria-label="Szukaj partii, przyjęcia lub dostawcy" />
    <div className="seg" role="group" aria-label="Które partie">{ZAKRESY.map(([k, n]) => <button key={k} type="button" aria-pressed={!st.szukaj.trim() && st.zakres === k} onClick={() => { st.setSzukaj(''); st.setZakres(k) }}>{n}</button>)}</div>
    <button type="button" className="btn sm" onClick={onDrukuj}><Printer size={14} />Drukuj</button>
  </div>
}
