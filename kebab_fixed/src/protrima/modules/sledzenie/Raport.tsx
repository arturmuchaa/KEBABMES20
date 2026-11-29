import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { drukuj } from '@/lib/print'
import { useFirma } from '../../zaklad/firma'
import type { SledzenieWynik } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from '../karty-pk/model'
import { nazwaRodzaju } from './Wynik'

/** Raport identyfikowalności dla PLW / audytu: wstecz, do przodu, bilans, odbiorcy z kontaktem. */
export function RaportIdentyfikowalnosci({ w }: { w: SledzenieWynik }) {
  const firma = useFirma()
  const b = w.doPrzodu.bilans
  const teraz = new Date().toLocaleString('pl-PL')
  return (
    <article className="doc-zam kp-doc" aria-label="Raport identyfikowalności">
      <header className="dz-head">
        <div className="dz-firm"><div><strong>{firma?.name ?? ''}</strong>
          <span>{[firma?.address, [firma?.postalCode, firma?.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</span>
          {firma?.vetNumber && <span>WNI {firma.vetNumber}</span>}</div></div>
        <div className="dz-title">
          <span className="dz-kind" style={{ fontSize: '13pt' }}>Raport identyfikowalności</span>
          <span className="dz-no">{w.start.klucz}</span>
          <dl><dt>Szukano</dt><dd>{nazwaRodzaju(w.start.typ)}</dd><dt>Podstawa</dt><dd>rozp. 178/2002 art. 18 · oPRP 2.6</dd><dt>Sporządzono</dt><dd>{teraz}</dd></dl>
        </div>
      </header>

      <h3 className="kp-doc-h">Bilans ilości</h3>
      <table className="dz-tbl"><tbody>
        <tr><td>Wyprodukowano</td><td className="r">{fmtIle(b.wyprodukowanoSzt)} szt · {fmtKg(b.wyprodukowanoKg)} kg</td>
          <td>Wysłano</td><td className="r">{fmtIle(b.wyslanoSzt)} szt</td><td>W mroźni</td><td className="r">{fmtIle(b.wMrozniSzt)} szt</td></tr>
        <tr><td>Na dokumentach HDI</td><td className="r">{fmtIle(b.naHdiSzt)} szt · {fmtKg(b.naHdiKg)} kg</td>
          <td>Różnica</td><td className="r">{fmtIle(b.roznicaSzt)} szt</td><td>Bez HDI</td><td className="r">{fmtIle(b.wydanoBezHdiSzt)} szt</td></tr>
      </tbody></table>
      {b.wydanoBezHdiSzt > 0 && <p className="kp-doc-uwagi"><b>Uwaga:</b> {fmtIle(b.wydanoBezHdiSzt)} szt wydano bez HDI — odbiorcy oznaczeni poniżej.</p>}

      <h3 className="kp-doc-h">Wstecz — pochodzenie surowca</h3>
      <table className="dz-tbl">
        <thead><tr><th>Partia surowca</th><th>Przyjęcie</th><th>Dostawca · partie dostawcy</th><th className="r">Rozbiór kg</th></tr></thead>
        <tbody>{w.wstecz.surowiec.map(s => <tr key={s.wsad}>
          <td>{s.wsad} <small>{s.material ?? ''}</small></td>
          <td>{s.receptionNo ?? 'brak w przyjęciach'} <small>{dataPl(s.receivedDate)}{s.documentNo ? ` · ${s.documentNo}` : ''}</small></td>
          <td>{s.supplier ?? '—'}{s.supplierBatches.length > 0 && <small>{s.supplierBatches.map(x => `${x.no}${x.slaughterDate ? ` (ubój ${dataPl(x.slaughterDate)})` : ''}`).join(', ')}</small>}</td>
          <td className="r">{fmtKg(s.rozbior.kgMiesa)}</td></tr>)}</tbody>
      </table>
      {w.wstecz.karty.length > 0 && <table className="dz-tbl" style={{ marginTop: 6 }}>
        <thead><tr><th>Karta realizacji produkcji</th><th>Przyprawy i opakowania — nr dostawy</th></tr></thead>
        <tbody>{w.wstecz.karty.map(k => <tr key={`${k.date}-${k.recipeId}`}>
          <td>{k.cardNo ?? '—'} <small>{k.recipe} · {dataPl(k.date)}</small></td>
          <td>{k.status === 'zatwierdzona' ? k.dostawy.map(d => `${d.name}: ${d.dfNo}`).join('; ') : k.status === 'szkic' ? 'karta niezatwierdzona' : 'brak karty'}</td></tr>)}</tbody>
      </table>}

      <h3 className="kp-doc-h">Do przodu — partie i dokumenty</h3>
      <table className="dz-tbl">
        <thead><tr><th>Partia wyrobu</th><th className="r">szt</th><th className="r">kg</th><th>Dokumenty (HDI / wydania)</th></tr></thead>
        <tbody>{w.doPrzodu.partie.map(p => <tr key={p.batchNo}>
          <td>{p.batchNo} <small>{p.recipe ?? ''} · {dataPl(p.producedDate)}</small></td>
          <td className="r">{fmtIle(p.szt)}</td><td className="r">{fmtKg(p.kg)}</td>
          <td>{[...p.hdi.filter(h => !h.wariant).map(h => `HDI ${h.number} ${h.client} ${fmtIle(h.szt)} szt`), ...p.wydania.map(d => `${d.number} ${fmtIle(d.szt)} szt`)].join('; ') || '—'}</td></tr>)}</tbody>
      </table>

      <h3 className="kp-doc-h">Odbiorcy</h3>
      <table className="dz-tbl">
        <thead><tr><th>Odbiorca</th><th>Adres</th><th>Kontakt</th><th className="r">szt</th><th className="r">kg</th></tr></thead>
        <tbody>{w.doPrzodu.klienci.map(k => <tr key={k.clientId ?? k.name}>
          <td>{k.name}{k.bezHdi && <small>bez HDI</small>}<small>{k.dokumenty.join(', ')}</small></td>
          <td>{k.address ?? '—'}</td><td>{[k.contact, k.phone, k.email].filter(Boolean).join(' · ') || '—'}</td>
          <td className="r">{fmtIle(k.szt)}</td><td className="r">{fmtKg(k.kg)}</td></tr>)}</tbody>
      </table>

      <footer className="dz-foot">
        <div className="dz-sign"><span> </span><small>sporządził</small></div>
        <div className="dz-sign"><span> </span><small>zatwierdził</small></div>
        <p>Raport identyfikowalności {w.start.klucz} · wydrukowano z PROTRIMA {teraz}</p>
      </footer>
    </article>
  )
}

export function RaportDialog({ w, onClose }: { w: SledzenieWynik; onClose: () => void }) {
  const [druk, setDruk] = useState(false)
  const tytul = `Raport identyfikowalnosci ${w.start.klucz.replace(/[/ ]/g, '-')}`
  useEffect(() => {
    if (!druk) return
    const prev = document.title
    document.title = tytul
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'raport-sledzenia', tytul }).finally(done) }, 60)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, tytul])
  return (
    <>
      <Dialog wide title={`Raport identyfikowalności — ${w.start.klucz}`} icon={<Printer size={20} />} onClose={onClose}
        footer={<><span className="left muted">A4 · dla PLW i audytu</span><button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn primary" data-autofocus onClick={() => setDruk(true)}><Printer size={15} />Drukuj</button></>}>
        <div className="doc-preview"><div className="doc-paper"><RaportIdentyfikowalnosci w={w} /></div></div>
      </Dialog>
      {druk && createPortal(<div className="print-sheet doc-print"><RaportIdentyfikowalnosci w={w} /></div>, document.body)}
    </>
  )
}
