import React, { useState } from 'react'
import { CheckCircle2, ChevronRight } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { sledzenieApi, type SledzenieBrak, type SledzenieTrafienie } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from '../karty-pk/model'
import { SzkieletBloku } from '../../ui/Szkielet'

const GRUPY: { rodzaj: SledzenieBrak['rodzaj']; tytul: string; opis: string }[] = [
  { rodzaj: 'wyrob_bez_miesa', tytul: 'Wyrób bez partii mięsa', opis: 'Numer na wyrobie nie pasuje do żadnego przyjęcia. Przy wycofaniu mięsa ten wyrób nie zostanie znaleziony.' },
  { rodzaj: 'mieso_bez_wyrobu', tytul: 'Mięso bez wyrobu', opis: 'Partia jest zużyta, ale nie widać, w jaki wyrób poszła ani komu ją sprzedano.' },
  { rodzaj: 'bez_nr_dostawcy', tytul: 'Brak numeru partii dostawcy', opis: 'Gdy dostawca zgłosi problem po swoim numerze, program nie znajdzie tej partii. Numer dopiszesz w Przyjęciach surowca.' },
]
const OKRESY = [{ dni: 30, nazwa: '30 dni' }, { dni: 90, nazwa: '3 miesiące' }, { dni: 365, nazwa: 'Rok' }]
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Partie bez pełnego śladu: luki, które przy wycofaniu z rynku zostawiłyby część towaru poza listą. */
export function Braki({ onOtworz }: { onOtworz: (t: SledzenieTrafienie) => void }) {
  const [dni, setDni] = useState(90)
  const res = useApi(() => { const od = new Date(); od.setDate(od.getDate() - dni); return sledzenieApi.braki(iso(od), iso(new Date())) }, [dni])
  const l = res.data
  return (
    <section className="sl-braki" aria-label="Partie bez pełnego śladu">
      <header>
        <div><h2>Partie bez pełnego śladu</h2><p>Tych partii nie da się prześledzić od dostawcy do klienta.</p></div>
        <div className="seg" role="group" aria-label="Okres">{OKRESY.map(o =>
          <button key={o.dni} type="button" className={dni === o.dni ? 'on' : ''} aria-pressed={dni === o.dni} onClick={() => setDni(o.dni)}>{o.nazwa}</button>)}</div>
      </header>
      {res.error ? <div className="note crit" role="alert"><div>Nie udało się sprawdzić partii. {res.error}</div></div>
        : !l ? <SzkieletBloku linie={5} opis="Sprawdzam partie…" />
          : l.length === 0 ? <p className="sl-komplet"><CheckCircle2 size={17} aria-hidden="true" />Wszystkie partie z tego okresu mają pełny ślad.</p>
            : GRUPY.map(g => ({ ...g, w: l.filter(b => b.rodzaj === g.rodzaj) })).filter(g => g.w.length > 0).map(g => (
              <section key={g.rodzaj} className="sl-grupa" aria-label={g.tytul}>
                <h3>{g.tytul} <span>{g.w.length}</span></h3><p>{g.opis}</p>
                <table className="tbl"><thead><tr><th>Partia</th><th>Data</th><th>Towar</th><th>{g.rodzaj === 'wyrob_bez_miesa' ? '' : 'Dostawca'}</th><th className="num">Ilość</th><th aria-label="Otwórz" /></tr></thead>
                  <tbody>{g.w.map(b => (
                    <tr key={b.numer} onClick={() => onOtworz({ typ: b.typ, klucz: b.numer, opis: '' })}>
                      <td><b>{b.numer}</b></td><td>{dataPl(b.data)}</td><td>{b.nazwa ?? ''}</td><td className="sl-dostawca" title={b.dostawca ?? undefined}>{b.dostawca ?? ''}</td>
                      <td className="num">{b.szt != null && `${fmtIle(b.szt)} szt., `}{fmtKg(b.kg)} kg</td>
                      <td className="sl-otworz"><button type="button" aria-label={`Śledź partię ${b.numer}`} onClick={e => { e.stopPropagation(); onOtworz({ typ: b.typ, klucz: b.numer, opis: '' }) }}><ChevronRight size={16} aria-hidden="true" /></button></td>
                    </tr>))}</tbody></table>
              </section>))}
    </section>
  )
}
