import React, { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { opakowaniaApi, wzApi } from '@/lib/api'
import { kgC, krotkaData } from '../modules/rozbior/statystyki/historia'
import { dataPl, dni, GRUPY, ilosc, jestPrzyprawa, kolejnosc, pozycjeGrupy, type Grupa, type Pozycja } from '../modules/opakowania/model'
import { filtruj, grupy, terminOpis } from '../modules/surowce/model'
import { Wyrob } from './Wyrob'

const MAGAZYNY = [['magazyn', 'Wyrób gotowy'], ['surowiec', 'Surowiec'], ['opakowania', 'Opakowania']] as const
export type EkranMagazynu = typeof MAGAZYNY[number][0]

/** Trzy magazyny pod trzema adresami; przełączenie podmienia krok, żeby „wstecz” wychodziło z magazynu. */
export function Magazyn({ co }: { co: EkranMagazynu }) {
  return <>
    <div className="t-filtry" role="group" aria-label="Który magazyn">{MAGAZYNY.map(([k, n]) => <button type="button" key={k} aria-pressed={co === k} onClick={() => location.replace(`#/${k}`)}>{n}</button>)}</div>
    {co === 'surowiec' ? <Surowiec /> : co === 'opakowania' ? <Opakowania /> : <Wyrob />}
  </>
}

function Surowiec() {
  const res = useApi(() => wzApi.stanSurowca())
  useNaZywo(['rozbior', 'przyjecia', 'plan'], res.refetch, { aktywny: true, minOdstepMs: 3000 })
  const d = res.data
  if (!d) return <p className="t-czeka">{res.error ? 'Nie udało się pobrać stanu' : 'Wczytuję stan…'}</p>
  const f = { towar: null, szukaj: '' }, g = grupy(filtruj(d.pozycje, { ...f, widok: 'stan' })), po = filtruj(d.pozycje, { ...f, widok: 'po' })
  if (!g.length && !po.length) return <p className="t-czeka">Magazyn surowca jest pusty</p>
  const wiersz = (p: typeof po[number], nazwa = '') => { const o = terminOpis(p.termin, d.dzis); return <div key={p.id} className="t-w"><span><b>{nazwa}{p.partia || 'bez partii'}</b><small>{p.dostawca}</small></span>
    <span className="r"><b>{kgC(p.stanKg)} kg</b><small>{p.termin ? <>do {krotkaData(p.termin)}{o.tekst && <>, {o.uwaga ? <em>{o.tekst}</em> : o.tekst}</>}</> : ''}</small></span></div> }
  return <>{po.length > 0 && <section className="t-p" aria-label="Po terminie"><h2 className="zle">Po terminie<b>{kgC(po.reduce((a, p) => a + p.stanKg, 0))} kg</b></h2>{po.map(p => wiersz(p, `${p.towar} `))}</section>}
    {g.map(t => <section key={t.towar} className="t-p" aria-label={t.towar}><h2>{t.towar}<b>{kgC(t.kg)} kg</b></h2>{t.poz.map(p => wiersz(p))}</section>)}</>
}

function Opakowania() {
  const res = useApi(() => opakowaniaApi.stan()), [otw, setOtw] = useState<string | null>(null)
  useNaZywo(['opakowania', 'plan'], res.refetch, { aktywny: true, minOdstepMs: 5000 })
  const d = res.data
  if (!d) return <p className="t-czeka">{res.error ? 'Nie udało się pobrać stanu' : 'Wczytuję stan…'}</p>
  const grupa = (g: Grupa, label: string) => {
    const poz = pozycjeGrupy(d, g).sort(kolejnosc), malo = poz.filter(p => p.poziom).length
    return poz.length > 0 && <section key={g} className="t-p" aria-label={label}><h2>{label}{malo > 0 && <em>{malo} do zamówienia</em>}</h2>{poz.map(p => <React.Fragment key={p.id}>
      <button type="button" className="t-w" aria-expanded={otw === p.id} onClick={() => setOtw(otw === p.id ? null : p.id)}><span><b>{p.nazwa}</b></span>
        <span className="r"><b>{ilosc(p.stan, p.jednostka)}</b><small><Zapas p={p} /></small></span><ChevronDown size={16} aria-hidden="true" /></button>
      {otw === p.id && <dl className="t-dane t-rozw"><div><dt>Zużycie w 4 tygodnie</dt><dd>{ilosc(p.zuzycie28, p.jednostka)}</dd></div>
        <div><dt>Ostatnia dostawa{p.ostatnia?.data ? ` ${dataPl(p.ostatnia.data)}` : ''}</dt><dd>{p.ostatnia ? ilosc(p.ostatnia.ilosc, p.jednostka) : 'brak'}</dd></div>
        {jestPrzyprawa(p) && p.partie.map(x => <div key={x.id}><dt>Partia {x.partia || 'bez numeru'}{x.termin ? `, do ${dataPl(x.termin)}` : ''}</dt><dd>{ilosc(x.ilosc, p.jednostka)}</dd></div>)}</dl>}</React.Fragment>)}</section>
  }
  return <>{GRUPY.map(g => grupa(g.key, g.label))}</>
}

const Zapas = ({ p }: { p: Pozycja }) => p.poziom === 'brak' ? <span className="zle">brak na stanie</span> : p.naDni == null ? <>nieużywane</> : p.poziom ? <em>wystarczy na {dni(p.naDni)}</em> : <>wystarczy na {dni(p.naDni)}</>
