import React, { useState } from 'react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { wzApi } from '@/lib/api'
import { kgC, krotkaData } from '../modules/rozbior/statystyki/historia'
import { filtruj, grupy, terminOpis } from '../modules/surowce/model'
import { Wyrob } from './Wyrob'

export function Magazyn() {
  const [co, setCo] = useState<'surowiec' | 'wyrob'>('wyrob')
  return <>
    <div className="t-filtry" role="group" aria-label="Który magazyn"><button type="button" aria-pressed={co === 'wyrob'} onClick={() => setCo('wyrob')}>Wyrób gotowy</button><button type="button" aria-pressed={co === 'surowiec'} onClick={() => setCo('surowiec')}>Surowiec</button></div>
    {co === 'surowiec' ? <Surowiec /> : <Wyrob />}
  </>
}

function Surowiec() {
  const res = useApi(() => wzApi.stanSurowca())
  useNaZywo(['rozbior', 'przyjecia', 'plan'], res.refetch, { aktywny: true, minOdstepMs: 3000 })
  const d = res.data
  if (!d) return <p className="t-czeka">{res.error ? 'Nie udało się pobrać stanu' : 'Wczytuję stan…'}</p>
  const g = grupy(filtruj(d.pozycje, { widok: 'stan', towar: null, szukaj: '' }))
  if (!g.length) return <p className="t-czeka">Magazyn surowca jest pusty</p>
  return <>{g.map(t => <section key={t.towar} className="t-p"><h2>{t.towar}<b>{kgC(t.kg)} kg</b></h2>
    {t.poz.map(p => { const o = terminOpis(p.termin, d.dzis); return <div key={p.id} className="t-w"><span><b>{p.partia || 'bez partii'}</b><small>{p.dostawca}</small></span>
      <span className="r"><b>{kgC(p.stanKg)} kg</b><small>{p.termin ? <>do {krotkaData(p.termin)}{o.tekst && <>, {o.uwaga ? <em>{o.tekst}</em> : o.tekst}</>}</> : ''}</small></span></div> })}</section>)}</>
}
