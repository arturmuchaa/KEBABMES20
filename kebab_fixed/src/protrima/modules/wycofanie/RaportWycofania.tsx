import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { drukuj } from '@/lib/print'
import { useFirma } from '../../zaklad/firma'
import type { SprawaWycofania } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from '../karty-pk/model'

const PRZYCZYNY: Record<string, string> = { fizyczna: 'Zagrożenie fizyczne', biologiczna: 'Zagrożenie biologiczne', chemiczna: 'Zagrożenie chemiczne',
  kontrola_urzedowa: 'Wynik kontroli urzędowej', reklamacja: 'Reklamacja', inna: 'Inna' }
const INICJATORZY: Record<string, string> = { zaklad: 'Zakład', laboratorium: 'Laboratorium', reklamacja: 'Reklamacja klienta', z_urzedu: 'Z urzędu' }
const ZASIEGI: Record<string, string> = { hurt: 'Hurt', detal: 'Detal', hri: 'HRI', konsument: 'Konsument' }
const godz = (iso?: string | null) => (iso ? `${dataPl(iso)} ${new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` : '—')
const czas = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`

/** Raport z wycofania (albo testu) wg oPRP 2.7: dane, chronologia, odbiorcy, bilans, analiza, ocena. */
export function RaportWycofania({ s }: { s: SprawaWycofania }) {
  const firma = useFirma()
  const b = s.bilans
  const test = s.kind === 'test'
  const partie = s.snapshot?.doPrzodu?.partie?.map(p => p.batchNo).join(', ') || s.startKlucz
  return (
    <article className="doc-zam kp-doc" aria-label="Raport z wycofania">
      <header className="dz-head">
        <div className="dz-firm"><div><strong>{firma?.name ?? ''}</strong>
          <span>{[firma?.address, [firma?.postalCode, firma?.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</span>
          {firma?.vetNumber && <span>WNI {firma.vetNumber}</span>}</div></div>
        <div className="dz-title">
          <span className="dz-kind" style={{ fontSize: '13pt' }}>{test ? 'Raport z testu wycofania' : 'Raport z wycofania z rynku'}</span>
          <span className="dz-no">{s.number}</span>
          <dl><dt>Procedura</dt><dd>oPRP 2.7</dd><dt>Rozpoczęto</dt><dd>{godz(s.startedAt)}</dd><dt>Zakończono</dt><dd>{godz(s.closedAt)}</dd>
            {test && <><dt>Czas testu</dt><dd>{czas(s.czasMin)} — {s.wTerminie ? 'w limicie 4 h' : 'przekroczono 4 h'}</dd></>}</dl>
        </div>
      </header>

      <h3 className="kp-doc-h">Środek spożywczy</h3>
      <table className="dz-tbl"><tbody>
        <tr><td>Nazwa</td><td>{s.productName ?? '—'}</td><td>Opakowanie</td><td>{s.packaging ?? '—'}</td></tr>
        <tr><td>Numer partii</td><td>{partie}</td><td>Termin przydatności</td><td>{dataPl(s.tps)}</td></tr>
        <tr><td>Przyczyna</td><td>{s.reasonKind ? PRZYCZYNY[s.reasonKind] ?? s.reasonKind : '—'}{s.reasonText && <small>{s.reasonText}</small>}</td>
          <td>Inicjator · zasięg</td><td>{[s.initiator && INICJATORZY[s.initiator], s.scope && ZASIEGI[s.scope]].filter(Boolean).join(' · ') || '—'}</td></tr>
        <tr><td>Sztab · telefon 24 h</td><td>{s.responsible ?? '—'} · {s.phone24h ?? '—'}</td><td>Powiadomienie PLW</td><td>{godz(s.plwNotifiedAt)}{s.plwNotes && <small>{s.plwNotes}</small>}</td></tr>
      </tbody></table>

      <h3 className="kp-doc-h">Odbiorcy i potwierdzenia</h3>
      <table className="dz-tbl">
        <thead><tr><th>Odbiorca</th><th className="r">Wysłano</th><th>Komunikat</th><th>Potwierdzenie</th><th className="r">Zwr.</th><th className="r">Zutyl.</th><th className="r">Nieodz.</th></tr></thead>
        <tbody>{s.odbiorcy.map(o => <tr key={o.id}>
          <td>{o.name}{o.bezHdi && <small>bez HDI</small>}<small>{[o.phone, o.email].filter(Boolean).join(' · ') || 'brak kontaktu'}</small></td>
          <td className="r">{fmtIle(o.shippedSzt)} szt<small>{fmtKg(o.shippedKg)} kg</small></td>
          <td>{o.notifiedAt ? `${godz(o.notifiedAt)} ${o.notifiedHow ?? ''}` : '—'}</td>
          <td>{o.confirmedAt ? `${godz(o.confirmedAt)} ${o.confirmedBy ?? ''}` : 'brak'}</td>
          <td className="r">{fmtIle(o.returnedSzt)}</td><td className="r">{fmtIle(o.utilizedSzt)}</td><td className="r">{fmtIle(o.unrecoverableSzt)}</td></tr>)}</tbody>
      </table>

      <h3 className="kp-doc-h">Rozliczenie ilościowe</h3>
      <table className="dz-tbl"><tbody>
        <tr><td>Wyprodukowano</td><td className="r">{fmtIle(b.wyprodukowano)} szt</td><td>Wysłano</td><td className="r">{fmtIle(b.wyslano)} szt</td></tr>
        <tr><td>Zwrócono od odbiorców</td><td className="r">{fmtIle(b.uOdbiorcowZwrocono)}</td><td>Zutylizowano (odbiorcy + zakład)</td><td className="r">{fmtIle(b.uOdbiorcowZutylizowano + b.wZakladzieZutylizowano)}</td></tr>
        <tr><td>Nieodzyskiwalne / skonsumowane</td><td className="r">{fmtIle(b.nieodzyskiwalne)}</td><td>Zablokowano w zakładzie</td><td className="r">{fmtIle(b.wZakladzieZablokowano)}</td></tr>
        <tr><td><b>Nierozliczone</b></td><td className="r"><b>{fmtIle(b.nierozliczone)}</b></td><td colSpan={2}>{s.closeNote ? `Wyjaśnienie: ${s.closeNote}` : ''}</td></tr>
      </tbody></table>

      <h3 className="kp-doc-h">Analiza przyczyn, działania, ocena przebiegu</h3>
      <table className="dz-tbl"><tbody>
        <tr><td style={{ width: '28%' }}>Analiza przyczyn</td><td>{s.causeAnalysis || '—'}</td></tr>
        <tr><td>Działania zapobiegawcze</td><td>{s.preventiveActions || '—'}</td></tr>
        <tr><td>Ocena przebiegu</td><td>{s.assessment || '—'}</td></tr>
      </tbody></table>

      <h3 className="kp-doc-h">Chronologia</h3>
      <table className="dz-tbl"><tbody>{s.zdarzenia.map((z, i) => <tr key={i}><td style={{ width: '22%' }}>{godz(z.at)}</td><td>{z.text}<small>{z.by}</small></td></tr>)}</tbody></table>

      <footer className="dz-foot">
        <div className="dz-sign"><span>{s.createdBy ?? ' '}</span><small>sporządził</small></div>
        <div className="dz-sign"><span>{s.responsible ?? ' '}</span><small>zatwierdził (sztab kryzysowy)</small></div>
        <p>{s.number} · zapisy przechowywane min. 5 lat · wydrukowano z PROTRIMA {new Date().toLocaleString('pl-PL')}</p>
      </footer>
    </article>
  )
}

export function RaportWycofaniaDialog({ s, onClose }: { s: SprawaWycofania; onClose: () => void }) {
  const [druk, setDruk] = useState(false)
  const tytul = `Raport ${s.number.replace(/\//g, '-')}`
  useEffect(() => {
    if (!druk) return
    const prev = document.title
    document.title = tytul
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'raport-wycofania', tytul }).finally(done) }, 60)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, tytul])
  return (
    <>
      <Dialog wide title={`Raport końcowy — ${s.number}`} icon={<Printer size={20} />} onClose={onClose}
        footer={<><span className="left muted">A4 · do segregatora HACCP i dla PLW</span><button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn primary" data-autofocus onClick={() => setDruk(true)}><Printer size={15} />Drukuj</button></>}>
        <div className="doc-preview"><div className="doc-paper"><RaportWycofania s={s} /></div></div>
      </Dialog>
      {druk && createPortal(<div className="print-sheet doc-print"><RaportWycofania s={s} /></div>, document.body)}
    </>
  )
}
