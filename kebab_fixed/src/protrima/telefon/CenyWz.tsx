import React from 'react'
import { createPortal } from 'react-dom'
import { Dialog, useApp } from '../shell/context'
import { kg } from '../data/model'
import { liczbaCeny, useCenyWz } from '../modules/dokumenty/useCenyWz'

const kwota = (n: number, w: string) => `${new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ${w === 'EUR' ? '€' : 'zł'}`

/** Ceny na wystawionym WZ prosto z telefonu, zanim dokument pójdzie do klienta (właściciel 28.12.2026). */
export function CenyWz({ d, onClose, onZmiana }: { d: { id: string; numer: string }; onClose: () => void; onZmiana: () => void }) {
  const app = useApp()
  const c = useCenyWz(d, (s, w) => { app.toast({ kind: 'ok', title: `Zapisano ceny ${d.numer}`, detail: kwota(s, w) }); onZmiana(); onClose() })
  const znak = c.waluta === 'EUR' ? '€' : 'zł'
  // Poza listą dokumentów: okno nie może dziedziczyć jej ramek i tła.
  return createPortal(<Dialog title={`Ceny ${d.numer}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Wróć</button><button type="button" className="btn primary" disabled={!c.linie || c.zapis} onClick={() => void c.zapisz()}>{c.zapis ? 'Zapisuję…' : 'Zapisz ceny'}</button></>}>
    {c.err && <div className="t-blad" role="alert">{c.err}</div>}
    {!c.linie && !c.err && <p role="status">Wczytuję…</p>}
    {c.linie && <div className="wzc">
      <div className="t-wybor" role="group" aria-label="Waluta">{(['EUR', 'PLN'] as const).map(w => <button key={w} type="button" aria-pressed={c.waluta === w} onClick={() => c.setWaluta(w)}>{w}</button>)}</div>
      {c.linie.map((l, i) => <label key={i} className="wzc-w"><b>{l.name}</b><span className="tnum">{Number(l.total_kg) > 0 ? kg(Number(l.total_kg)) : `${l.qty} ${l.unit}`}</span>
        <span className="wz-p-in"><input className="field num" inputMode="decimal" placeholder="wpisz" value={c.ceny[i]} onFocus={e => e.currentTarget.select()} onChange={e => c.ustawCene(i, e.target.value)} aria-label={`Cena, ${l.name}`} /><span>{znak}/{Number(l.total_kg) > 0 ? 'kg' : l.unit}</span></span>
        <span className="tnum">{Number.isFinite(liczbaCeny(c.ceny[i])) ? kwota(c.baza(l) * liczbaCeny(c.ceny[i]), c.waluta) : ''}</span></label>)}
      {c.waluta === 'EUR' && <label className="wzc-w"><b>Kurs EUR</b><span className="tnum muted">NBP</span><span className="wz-p-in"><input className="field num" inputMode="decimal" value={c.kurs} onChange={e => c.setKurs(e.target.value)} aria-label="Kurs EUR" /><span>zł</span></span></label>}
      <div className="wzc-r"><span>Razem</span><b className="tnum">{kwota(c.suma, c.waluta)}</b></div></div>}
  </Dialog>, document.body)
}
