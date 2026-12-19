import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { drukuj } from '@/lib/print'
import { useFirma } from '../../zaklad/firma'
import type { KartaPk, WierszKarty } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from './model'

const dostawy = (w: WierszKarty) => w.bezDostawy ? 'nie dotyczy'
  : w.rozpis.map(r => (w.rozpis.length > 1 ? `${r.dfNo} (${fmtIle(r.qty)} ${w.unit})` : r.dfNo)).join(', ') || '—'
const godz = (iso?: string | null) => (iso ? `${dataPl(iso)} ${iso.slice(11, 16)}` : '')

/** Jedna karta oPRP 2.5.1 na A4 — układ jak formularz z księgi HACCP, tylko czytelny. */
function JednaKarta({ k, firma }: { k: KartaPk; firma: ReturnType<typeof useFirma> }) {
  const szkic = k.status !== 'zatwierdzona'
  return (
    <article className="doc-zam kp-doc" aria-label={`Wydruk ${k.cardNo}`}>
      {szkic && <div className="kp-znak" aria-hidden="false">SZKIC – niezatwierdzona</div>}
      <header className="dz-head">
        <div className="dz-firm"><div>
          <strong>{firma?.name ?? ''}</strong>
          <span>{[firma?.address, [firma?.postalCode, firma?.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</span>
          {firma?.vetNumber && <span>WNI {firma.vetNumber}</span>}
        </div></div>
        <div className="dz-title">
          <span className="dz-kind" style={{ fontSize: '13pt' }}>Karta realizacji produkcji</span>
          <span className="dz-no">{k.cardNo}</span>
          <dl><dt>Formularz</dt><dd>oPRP 2.5.1</dd><dt>Data produkcji</dt><dd>{dataPl(k.date)}</dd><dt>Wyrób</dt><dd>{k.recipe.name}</dd>
            <dt>Realizowana ilość</dt><dd>{fmtKg(k.kgWyrobu)} kg</dd></dl>
        </div>
      </header>

      <h3 className="kp-doc-h">Składniki — mięso</h3>
      <table className="dz-tbl">
        <thead><tr><th>Partia surowca</th><th>Nr dostawy (przyjęcie)</th><th>Dostawca · partie dostawcy</th><th className="r">kg</th></tr></thead>
        <tbody>{k.mieso.map(m => <tr key={`${m.grupa}-${m.wsad}`}>
          <td>{m.wsad} <small>{m.materialName ?? ''}</small></td>
          <td>{m.receptionNo ?? 'brak w przyjęciach'} <small>{dataPl(m.receivedDate)}</small></td>
          <td>{m.supplierName ?? '—'}{m.supplierBatches.length > 0 && <small>{m.supplierBatches.map(b => b.no).join(', ')}</small>}</td>
          <td className="r">{fmtKg(m.kg)}</td></tr>)}</tbody>
      </table>

      <h3 className="kp-doc-h">Składniki — przyprawy, dodatki i opakowania</h3>
      <table className="dz-tbl">
        <thead><tr><th>Nazwa</th><th>Nr dostawy</th><th className="r">Ilość</th></tr></thead>
        <tbody>{[...k.skladniki, ...k.opakowania].map(w => <tr key={`${w.kind}-${w.itemRef}`}>
          <td>{w.name}</td><td>{dostawy(w)}</td>
          <td className="r">{fmtKg(w.qty, w.unit === 'szt' ? 0 : 2)} {w.unit}</td></tr>)}</tbody>
        <tfoot><tr><td colSpan={2}>Suma mięsa</td><td className="r">{fmtKg(k.kgMiesa)} kg</td></tr></tfoot>
      </table>

      <h3 className="kp-doc-h">Wyroby — terminy przydatności i numery partii</h3>
      <table className="dz-tbl">
        <thead><tr><th>Numer partii</th><th>Wyrób</th><th>Klient</th><th className="r">szt</th><th className="r">kg</th><th>TPS</th></tr></thead>
        <tbody>{k.wyroby.map((w, i) => <tr key={i}>
          <td>{w.batchNo}</td><td>{w.productTypeName ?? '—'} <small>{fmtIle(w.kgPerUnit)} kg</small></td><td>{w.clientName ?? 'magazyn'}</td>
          <td className="r">{fmtIle(w.szt)}</td><td className="r">{fmtKg(w.kg)}</td><td>{dataPl(w.tps)}</td></tr>)}</tbody>
      </table>

      <table className="dz-tbl kp-doc-pola">
        <tbody>
          <tr><td>Temperatura na koniec mrożenia wewnątrz szyszki</td><td className="r">{k.pola.freezeTempC != null ? `${fmtIle(k.pola.freezeTempC)} °C` : '________'}</td>
            <td>Czas trwania zamrażania</td><td className="r">{k.pola.freezeHours != null ? `${fmtIle(k.pola.freezeHours)} h` : '________'}</td></tr>
          <tr><td>Ocena organoleptyczna po wychłodzeniu</td><td className="r">{k.pola.organoleptic ?? '________'}</td>
            <td>Strata produkcyjna</td><td className="r">{k.pola.lossKg != null ? `${fmtKg(k.pola.lossKg)} kg` : '________'}</td></tr>
        </tbody>
      </table>
      {(k.pola.organolepticNote || k.pola.notes) && <p className="kp-doc-uwagi"><b>Uwagi:</b> {[k.pola.organolepticNote, k.pola.notes].filter(Boolean).join(' · ')}</p>}
      {k.confirmNote && <p className="kp-doc-uwagi"><b>Wyjaśnienie rozbieżności przy zatwierdzeniu:</b> {k.confirmNote}</p>}

      <footer className="dz-foot">
        <div className="dz-sign"><span>{k.pola.doneBy ?? ' '}</span><small>wykonał</small></div>
        <div className="dz-sign"><span>{szkic ? ' ' : `${k.confirmedBy ?? ''} ${godz(k.confirmedAt)}`}</span><small>zatwierdził{k.revision > 1 ? ` · rewizja ${k.revision}` : ''}</small></div>
        <p>Karta realizacji produkcji {k.cardNo} · wydrukowano z PROTRIMA {new Date().toLocaleString('pl-PL')}</p>
      </footer>
    </article>
  )
}

export function WydrukKartyPk({ karty }: { karty: KartaPk[] }) {
  const firma = useFirma()
  return <>{karty.map(k => <JednaKarta key={k.cardId} k={k} firma={firma} />)}</>
}

/** Podgląd przed drukiem i druk przez okno druku (rodzaj „karta-pk” w rejestrze wydruków). */
export function WydrukKartDialog({ karty, onClose }: { karty: KartaPk[]; onClose: () => void }) {
  const [druk, setDruk] = useState(false)
  const tytul = karty.length === 1 ? `Karta ${karty[0].cardNo.replace(/\//g, '-')}` : `Karty produkcji ${karty[0]?.date ?? ''}`
  useEffect(() => {
    if (!druk) return
    const prev = document.title
    document.title = tytul
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'karta-pk', tytul }).finally(done) }, 60)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, tytul])
  return (
    <>
      <Dialog wide title={karty.length === 1 ? `Wydruk — ${karty[0].cardNo}` : `Wydruk — ${karty.length} karty`} icon={<Printer size={20} />} onClose={onClose}
        footer={<><span className="left muted">A4, jedna karta na stronę</span><button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn primary" data-autofocus onClick={() => setDruk(true)}><Printer size={15} />Drukuj</button></>}>
        <div className="doc-preview">{karty.map(k => <div key={k.cardId} className="doc-paper kp-papier"><WydrukKartyPk karty={[k]} /></div>)}</div>
      </Dialog>
      {druk && createPortal(<div className="print-sheet doc-print"><WydrukKartyPk karty={karty} /></div>, document.body)}
    </>
  )
}
