import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { drukuj } from '@/lib/print'
import { DokumentNadzorowany, PolaDokumentu, Podpisy, Sekcja } from '../../druk/Nadzorowany'
import type { SprawaWycofania } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from '../karty-pk/model'

const PRZYCZYNY: Record<string, string> = { fizyczna: 'Zagrożenie fizyczne', biologiczna: 'Zagrożenie biologiczne', chemiczna: 'Zagrożenie chemiczne',
  kontrola_urzedowa: 'Wynik kontroli urzędowej', reklamacja: 'Reklamacja', inna: 'Inna' }
const INICJATORZY: Record<string, string> = { zaklad: 'Zakład', laboratorium: 'Laboratorium', reklamacja: 'Reklamacja klienta', z_urzedu: 'Z urzędu' }
const ZASIEGI: Record<string, string> = { hurt: 'Hurt', detal: 'Detal', hri: 'HRI', konsument: 'Konsument' }
const godz = (iso?: string | null) => (iso ? `${dataPl(iso)} ${new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` : '—')
const czas = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`

/** Raport z wycofania (albo testu) wg oPRP 2.7: dane, odbiorcy, bilans, analiza, chronologia. Wzór dokumentu nadzorowanego. */
export function RaportWycofania({ s }: { s: SprawaWycofania }) {
  const b = s.bilans
  const test = s.kind === 'test'
  const partie = s.snapshot?.doPrzodu?.partie?.map(p => p.batchNo).join(', ') || s.startKlucz
  return (
    <DokumentNadzorowany aria="Raport z wycofania" tytul={test ? 'Raport z testu wycofania' : 'Raport z wycofania z rynku'}
      podtytul="Księga HACCP, oPRP 2.7 Wycofanie i odwołanie produktu" symbol="oPRP 2.7"
      stopka={`${s.number}. Zapisy przechowuje się co najmniej 5 lat.`}>
      <PolaDokumentu pola={[
        { opis: 'Numer sprawy', wartosc: s.number, szer: 18 }, { opis: 'Rozpoczęto', wartosc: godz(s.startedAt), szer: 22 },
        { opis: 'Zakończono', wartosc: godz(s.closedAt), szer: 22 },
        test ? { opis: 'Czas testu (limit 4 h)', wartosc: `${czas(s.czasMin)} — ${s.wTerminie ? 'w limicie 4 h' : 'przekroczono 4 h'}` }
          : { opis: 'Powiadomienie PLW', wartosc: godz(s.plwNotifiedAt) },
      ]} />

      <Sekcja tytul="Środek spożywczy" />
      <table className="dn-tabela" aria-label="Środek spożywczy"><tbody>
        <tr><th style={{ width: '18%' }}>Nazwa</th><td>{s.productName ?? '—'}</td><th style={{ width: '18%' }}>Opakowanie</th><td>{s.packaging ?? '—'}</td></tr>
        <tr><th>Numer partii</th><td>{partie}</td><th>Termin przydatności</th><td>{dataPl(s.tps)}</td></tr>
        <tr><th>Przyczyna</th><td>{s.reasonKind ? PRZYCZYNY[s.reasonKind] ?? s.reasonKind : '—'}{s.reasonText && <div className="drobne">{s.reasonText}</div>}</td>
          <th>Inicjator, zasięg</th><td>{[s.initiator && INICJATORZY[s.initiator], s.scope && ZASIEGI[s.scope]].filter(Boolean).join(', ') || '—'}</td></tr>
        <tr><th>Sztab, telefon 24 h</th><td>{s.responsible ?? '—'}, {s.phone24h ?? '—'}</td><th>Powiadomienie PLW</th><td>{godz(s.plwNotifiedAt)}{s.plwNotes && <div className="drobne">{s.plwNotes}</div>}</td></tr>
      </tbody></table>

      <Sekcja tytul="Odbiorcy i potwierdzenia" />
      <table className="dn-tabela" aria-label="Odbiorcy i potwierdzenia">
        <thead><tr><th>Odbiorca, kontakt</th><th className="r">Wysłano</th><th>Komunikat</th><th>Potwierdzenie</th><th className="r">Zwrócono</th><th className="r">Zutylizowano</th><th className="r">Nieodzyskane</th></tr></thead>
        <tbody>{s.odbiorcy.map(o => <tr key={o.id}>
          <td><b>{o.name}</b>{o.bezHdi && <b> (bez HDI)</b>}<div className="drobne">{[o.phone, o.email].filter(Boolean).join(', ') || 'brak kontaktu'}</div></td>
          <td className="r">{fmtIle(o.shippedSzt)} szt<div className="drobne">{fmtKg(o.shippedKg)} kg</div></td>
          <td>{o.notifiedAt ? `${godz(o.notifiedAt)} ${o.notifiedHow ?? ''}` : '—'}</td>
          <td>{o.confirmedAt ? `${godz(o.confirmedAt)} ${o.confirmedBy ?? ''}` : 'brak'}</td>
          <td className="r">{fmtIle(o.returnedSzt)}</td><td className="r">{fmtIle(o.utilizedSzt)}</td><td className="r">{fmtIle(o.unrecoverableSzt)}</td></tr>)}</tbody>
      </table>

      <Sekcja tytul="Rozliczenie ilościowe" uwaga="w sztukach" />
      <table className="dn-tabela" aria-label="Rozliczenie ilościowe"><tbody>
        <tr><th style={{ width: '30%' }}>Wyprodukowano</th><td className="r">{fmtIle(b.wyprodukowano)}</td><th style={{ width: '30%' }}>Wysłano</th><td className="r">{fmtIle(b.wyslano)}</td></tr>
        <tr><th>Zwrócono od odbiorców</th><td className="r">{fmtIle(b.uOdbiorcowZwrocono)}</td><th>Zutylizowano (odbiorcy i zakład)</th><td className="r">{fmtIle(b.uOdbiorcowZutylizowano + b.wZakladzieZutylizowano)}</td></tr>
        <tr><th>Nieodzyskiwalne lub skonsumowane</th><td className="r">{fmtIle(b.nieodzyskiwalne)}</td><th>Zablokowano w zakładzie</th><td className="r">{fmtIle(b.wZakladzieZablokowano)}</td></tr>
        <tr><th><b>Nierozliczone</b></th><td className="r"><b>{fmtIle(b.nierozliczone)}</b></td><td colSpan={2}>{s.closeNote ? `Wyjaśnienie: ${s.closeNote}` : ''}</td></tr>
      </tbody></table>

      <Sekcja tytul="Analiza przyczyn, działania i ocena przebiegu" />
      <table className="dn-tabela" aria-label="Analiza"><tbody>
        <tr><th style={{ width: '28%' }}>Analiza przyczyn</th><td>{s.causeAnalysis || '—'}</td></tr>
        <tr><th>Działania zapobiegawcze</th><td>{s.preventiveActions || '—'}</td></tr>
        <tr><th>Ocena przebiegu</th><td>{s.assessment || '—'}</td></tr>
      </tbody></table>

      <Sekcja tytul="Chronologia" />
      <table className="dn-tabela" aria-label="Chronologia"><tbody>{s.zdarzenia.map((z, i) => <tr key={i}><td style={{ width: '22%' }}>{godz(z.at)}</td><td>{z.text}{z.by ? <span className="drobne">, {z.by}</span> : null}</td></tr>)}</tbody></table>

      <Podpisy pola={[{ opis: 'Sporządził (data, imię i nazwisko)', wartosc: s.createdBy ?? undefined }, { opis: 'Zatwierdził — sztab kryzysowy (data, imię i nazwisko)', wartosc: s.responsible ?? undefined }]} />
    </DokumentNadzorowany>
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
