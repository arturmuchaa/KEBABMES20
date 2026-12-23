import React, { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Printer } from 'lucide-react'
import { ETYKIETA_OKRESU, okres, przesun, type Okres, type RodzajOkresu } from './model'
import { krotkaData } from './historia'

export interface StanOkresu { o: Okres; rodzaj: RodzajOkresu; wybierz: (r: RodzajOkresu) => void; ustaw: (o: Okres) => void; przesunO: (k: -1 | 1) => void }

export function useOkresRozbioru(): StanOkresu {
  const [rodzaj, setRodzaj] = useState<RodzajOkresu>('dzis')
  const [o, setO] = useState<Okres>(() => okres('dzis', new Date()))
  return useMemo(() => ({
    o, rodzaj,
    wybierz: r => { setRodzaj(r); if (r !== 'zakres') { const { od, do: d } = okres(r, new Date()); setO({ od, do: d }) } },
    ustaw: n => { setRodzaj('zakres'); setO(n) },
    // Strzałka zostaje przy tej samej długości okresu; jeden dzień nadal wygląda jak dzień.
    przesunO: k => setO(p => { const n = przesun(p, k, new Date()); if (n !== p) setRodzaj(r => r === 'zakres' ? r : 'wczoraj'); return n }),
  }), [o, rodzaj])
}

const PRESETY: RodzajOkresu[] = ['dzis', '7dni', 'miesiac', 'zakres']
const slownie = (o: Okres) => o.od === o.do
  ? new Date(`${o.od}T12:00:00`).toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' })
  : `${krotkaData(o.od)} – ${krotkaData(o.do)}`

export function PasekOkresu({ st, onDrukuj }: { st: StanOkresu; onDrukuj?: () => void }) {
  const { o, rodzaj } = st
  return (
    <div className="sr-okres">
      <button type="button" className="btn sm ghost" aria-label="Poprzedni okres" onClick={() => st.przesunO(-1)}><ChevronLeft size={15} /></button>
      {rodzaj === 'zakres' ? <>
        <input type="date" className="field" value={o.od} aria-label="Od dnia" onChange={e => { const v = e.target.value; if (v) st.ustaw({ od: v, do: o.do < v ? v : o.do }) }} />
        <span className="slaby">–</span>
        <input type="date" className="field" value={o.do} aria-label="Do dnia" onChange={e => { const v = e.target.value; if (v) st.ustaw({ od: o.od > v ? v : o.od, do: v }) }} />
      </> : <span className="sr-dzien">{slownie(o)}</span>}
      <button type="button" className="btn sm ghost" aria-label="Następny okres" disabled={przesun(o, 1, new Date()) === o} onClick={() => st.przesunO(1)}><ChevronRight size={15} /></button>
      <div className="seg" role="group" aria-label="Okres">
        {PRESETY.map(r => <button key={r} type="button" aria-pressed={rodzaj === r} onClick={() => st.wybierz(r)}>{r === 'zakres' ? 'Od–do' : ETYKIETA_OKRESU[r]}</button>)}
      </div>
      {onDrukuj && <button type="button" className="btn sm" onClick={onDrukuj}><Printer size={14} />Drukuj</button>}
    </div>
  )
}
