import React, { useMemo } from 'react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { deboningApi, wzApi } from '@/lib/api'
import { useApp } from '../../shell/context'
import { ile } from '../../data/tekst'
import { Pusto } from '../../ui/Pusto'
import { SzkieletBloku } from '../../ui/Szkielet'
import { CenaPulpit, Liczby, TabelaBilansu, Trojkat } from '../rozbior/statystyki/Tabele'
import { kgC, krotkaData } from '../rozbior/statystyki/historia'
import { okres } from '../rozbior/statystyki/model'
import { filtruj, grupy, najkrotszyTermin, terminOpis } from '../surowce/model'
import { Termin } from '../surowce/Termin'

/** Pulpit: cena i wynik rozbioru dziś oraz co leży w magazynie surowca (układ zatwierdzony 22.12.2026). */
export function SurowiecPulpit({ active }: { active: boolean }) {
  return <div className="p-surowiec"><RozbiorDzis active={active} /><Magazyn active={active} /></div>
}

const Blad = ({ tekst, onPonow }: { tekst: string; onPonow: () => void }) => <div className="sr-przyp" role="alert">Nie udało się pobrać: {tekst} <button className="btn sm" onClick={onPonow}>Spróbuj ponownie</button></div>

function RozbiorDzis({ active }: { active: boolean }) {
  const app = useApp()
  const res = useApi(() => {
    const { od, do: d } = okres('dzis', new Date())
    return Promise.all([deboningApi.stats(od, d, true), deboningApi.historia(od, d)]).then(([s, h]) => ({ s, h }))
  })
  useNaZywo(['rozbior'], res.refetch, { aktywny: active, minOdstepMs: 2000 })
  const { s, h } = res.data ?? {}
  const ostatnie = s?.live && Object.values(s.live.lastWeighByWorker).sort().pop()
  const nic = !!h && h.okres.kgQuarter === 0
  const naHali = s?.live?.openTakes ?? []
  return (
    <section className="sr-p" aria-label="Rozbiór dziś">
      <div className="sr-ph"><h3>Rozbiór dziś</h3>
        {s && !nic && <span>{ile(s.summary.headcount, 'osoba', 'osoby', 'osób')} na {ile(s.summary.workers, 'stanowisku', 'stanowiskach', 'stanowiskach')}{ostatnie ? `, ostatnie ważenie ${new Date(ostatnie).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>}
        <button type="button" className="btn sm" onClick={() => app.openModule('rozbior')}>Statystyki</button></div>
      {res.error && !h ? <Blad tekst={res.error} onPonow={() => void res.refetch()} /> : !h || !s ? <SzkieletBloku linie={6} opis="Liczę rozbiór…" /> : <>
        {!nic && <Liczby h={h} dzis={new Date()} />}
        <CenaPulpit h={h} dzis={new Date()} />
        {nic ? <Pusto tytul="Dziś jeszcze nic nie zważono">{naHali.length ? `Na hali ${ile(naHali.length, 'pobranie czeka', 'pobrania czekają', 'pobrań czeka')} na wagę mięsa.` : 'Liczby pojawią się same po pierwszym ważeniu.'}</Pusto>
          : <TabelaBilansu h={h} dzis={new Date()} wTrakcie={!!s.live} />}
        {h.okres.kgBezCeny > 0 && <div className="sr-przyp"><Trojkat /><span className="uwaga">{kgC(h.okres.kgBezCeny)} kg ćwiartki bez ceny.</span> Wpisz ją w Przyjęciach surowca.</div>}
      </>}
    </section>
  )
}

function Magazyn({ active }: { active: boolean }) {
  const app = useApp()
  const res = useApi(() => wzApi.stanSurowca())
  useNaZywo(['rozbior', 'przyjecia', 'plan', 'zamowienia'], res.refetch, { aktywny: active, minOdstepMs: 2000 })
  const d = res.data
  const wiersze = useMemo(() => grupy(filtruj(d?.pozycje ?? [], { widok: 'stan', towar: null, szukaj: '' })), [d])
  return (
    <section className="sr-p" aria-label="Surowiec na magazynie">
      <div className="sr-ph"><h3>Surowiec na magazynie</h3><button type="button" className="btn sm" onClick={() => app.openModule('surowce')}>Stan surowca</button></div>
      {res.error && !d ? <Blad tekst={res.error} onPonow={() => void res.refetch()} /> : !d ? <SzkieletBloku linie={6} opis="Wczytuję stan…" /> : !wiersze.length ? <Pusto tytul="Magazyn surowca jest pusty" /> : <>
        <table className="sr-t duza">
          <thead><tr><th>Towar</th><th className="r">Stan kg</th><th className="r">Partii</th><th className="r" colSpan={2}>Najkrótszy termin</th></tr></thead>
          <tbody>{wiersze.map(g => {
            const t = najkrotszyTermin(g.poz), o = terminOpis(t, d.dzis)
            return <tr key={g.towar}><td>{g.towar}{g.towar === 'Mięso z/s' ? ' *' : ''}</td><td className="r duz">{kgC(g.kg)}</td><td className="r slaby">{g.poz.length}</td>
              <td className="r">{t ? krotkaData(t) : ''}</td><td className="r sr-ile"><Termin o={o} /></td></tr>
          })}</tbody>
        </table>
        {wiersze.some(g => g.towar === 'Mięso z/s') && <div className="sr-przyp">* według zapisów, do policzenia przy spisie</div>}
      </>}
    </section>
  )
}
