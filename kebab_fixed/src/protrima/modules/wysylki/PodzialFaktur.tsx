import { Plus } from 'lucide-react'
import { kg } from '../../data/model'
import { doPola, kiloFaktur } from './kurs'

/**
 * Część fakturowa na kilku fakturach (właściciel 2.01.2027: „dwie faktury, jedna na 3000 kg, druga na 3500 kg,
 * a reszta na WZ”). Ostatnia faktura zawsze bierze resztę, więc suma się zgadza sama.
 */
export function PodzialFaktur({ razem, czesci, zamkniete, kto, zmien }: { razem: number; czesci?: string[]; zamkniete: boolean; kto: string; zmien: (c: string[] | undefined) => void }) {
  if (!czesci) return zamkniete ? null : <button type="button" className="btn sm ghost" onClick={() => zmien([doPola(Math.round(razem / 2))])} aria-label={`Podziel na dwie faktury, ${kto}`}><Plus size={15} />Podziel na dwie faktury</button>
  const kilo = kiloFaktur(razem, czesci)
  const ostatnia = Math.round((razem - czesci.reduce((s, c) => s + (Number(c.replace(/\s/g, '').replace(',', '.')) || 0), 0)) * 1000) / 1000
  return (
    <fieldset className="ko-fs dzf" disabled={zamkniete} aria-label={`Faktury, ${kto}`}>
      {czesci.map((c, i) => <label key={i} className="fld"><span className="label">Faktura {i + 1}</span>
        <span className="ko-in"><input className={`field num${kilo ? '' : ' invalid'}`} inputMode="decimal" value={c} onFocus={e => e.currentTarget.select()} aria-label={`kg na fakturze ${i + 1}, ${kto}`}
          onChange={e => { const v = e.target.value; zmien(czesci.map((x, j) => (j === i ? v : x))) }} /><span className="unit">kg</span></span></label>)}
      <span className="fld"><span className="label">Faktura {czesci.length + 1}</span><b className="dzf-reszta">{kilo ? kg(ostatnia) : 'za mało kg'}</b></span>
      {!zamkniete && <span className="row-wrap">
        {czesci.length < 5 && <button type="button" className="btn sm ghost" disabled={!kilo} onClick={() => zmien([...czesci, doPola(Math.round(ostatnia / 2))])}><Plus size={15} />Następna</button>}
        <button type="button" className="btn sm ghost" onClick={() => zmien(undefined)}>Jedna faktura</button></span>}
    </fieldset>
  )
}
