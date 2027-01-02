import { useMemo, useState } from 'react'
import { Printer, ReceiptText, Search, X } from 'lucide-react'
import { fakturySubiektApi, type StatusFaktury, type WystawionaFaktura } from '@/lib/api'
import { drukujPdfZSerwera } from '@/lib/druk/pdfZSerwera'
import { kg } from '../../data/model'
import { useApp } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { OdlaczDialog, PdfPonownie, PostepFaktury, SprawdzDialog, komunikat, kwota } from '../wysylki/FakturaSubiekt'
import { ZalozTowaryDialog } from '../wysylki/ZalozTowary'
import { nazwaPliku } from '../wysylki/kurs'
import { PodgladFaktury } from './PodgladFaktury'

const data = (iso: string) => iso.slice(0, 10).split('-').reverse().join('.')
const STAN: Record<StatusFaktury, [string, string]> = { czeka: ['info', 'Czeka na Subiekta'], w_toku: ['info', 'Subiekt wystawia'], wystawiona: ['ok', 'Wystawiona'], blad: ['crit', 'Nie powstała'],
  do_sprawdzenia: ['warn', 'Sprawdź w Subiekcie'], anulowana: ['outline', 'Anulowana'], korygowana: ['outline', 'Do korekty'] }
const wartosc = (f: WystawionaFaktura) => (f.gross != null ? `${kwota(f.gross, f.currency)}` : f.netValue ? `${kwota(f.netValue, f.currency)} netto` : '')

export function Wystawione({ lista, blad, polaczony, odswiez }: { lista: WystawionaFaktura[] | null; blad: string | null; polaczony: boolean; odswiez: () => Promise<void> }) {
  const [szukaj, setSzukaj] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const widoczne = useMemo(() => { const q = szukaj.trim().toLowerCase(); return (lista ?? []).filter(f => !q || `${f.invoiceNo} ${f.clientName} ${f.wm.join(' ')}`.toLowerCase().includes(q)) }, [lista, szukaj])
  const wybrana = lista?.find(f => f.id === sel)
  return <>
    <div className="toolbar" role="toolbar" aria-label="Szukanie faktur"><div className="field-wrap search"><Search size={15} />
      <input className="field" placeholder="Numer, klient, WM…" value={szukaj} aria-label="Szukaj faktury" onChange={e => setSzukaj(e.target.value)} /></div></div>
    <div className={`workarea${wybrana ? ' side' : ''}`}>
      <div className="list-pane" style={{ flex: '1 1 60%' }}><div className="tbl-wrap"><table className="tbl" aria-label="Wystawione faktury">
        <thead><tr><th>Data</th><th>Numer</th><th>Klient</th><th>Dotyczy</th><th className="num">Kwota brutto</th><th className="hide-m">Termin</th><th>Stan</th></tr></thead>
        <tbody>
          {!lista && !blad && <SzkieletWierszy kolumny={7} />}
          {!lista && blad && <tr><td colSpan={7}><Pusto ikona={<ReceiptText size={20} />} tytul="Nie udało się pobrać faktur" akcja={<button className="btn sm" onClick={() => void odswiez()}>Spróbuj ponownie</button>}>{blad}</Pusto></td></tr>}
          {lista && !widoczne.length && <tr><td colSpan={7}><Pusto ikona={<ReceiptText size={20} />} tytul={szukaj ? 'Żadna faktura nie pasuje' : 'Nie ma jeszcze faktur'}>{szukaj ? 'Zmień wyszukiwanie.' : 'Pojawią się tu faktury z kursów i z dostaw sztuk.'}</Pusto></td></tr>}
          {widoczne.map((f, i) => <tr key={f.id} className={`row${i % 2 ? ' zebra' : ''}${f.id === sel ? ' sel' : ''}`} aria-selected={f.id === sel} onClick={() => setSel(f.id)}>
            <td className="tnum">{data(f.data)}</td><td className="strong">{f.invoiceNo}</td><td style={{ whiteSpace: 'normal' }}>{f.clientName}</td><td style={{ whiteSpace: 'normal' }}>{f.wm.join(', ')}</td>
            <td className="num">{wartosc(f)}</td><td className="tnum hide-m">{f.termin ? data(f.termin) : ''}</td><td><span className={`tag ${STAN[f.status][0]}`}>{STAN[f.status][1]}</span></td></tr>)}
        </tbody></table></div></div>
      {wybrana && <Panel key={wybrana.id} f={wybrana} polaczony={polaczony} kolejka={!!lista?.some(x => x.status === 'w_toku')} odswiez={odswiez} onClose={() => setSel(null)} />}
    </div>
  </>
}

function Panel({ f, polaczony, kolejka, odswiez, onClose }: { f: WystawionaFaktura; polaczony: boolean; kolejka: boolean; odswiez: () => Promise<void>; onClose: () => void }) {
  const app = useApp()
  const [okno, setOkno] = useState<'sprawdz' | 'zaloz' | 'odlacz' | null>(null)
  const [busy, setBusy] = useState(false)
  const zamknij = () => { setOkno(null); void odswiez() }
  const rob = async (co: () => Promise<unknown>, blad: string) => {
    setBusy(true)
    try { await co() } catch (e) { app.toast({ kind: 'warn', title: blad, detail: komunikat(e, '') }) } finally { setBusy(false); void odswiez() }
  }
  const zbiorcza = f.zrodlo === 'zbiorcza', brakuje = f.brakTowarow.length > 0
  return (
    <div className="dock" style={{ flex: '1 1 40%', minWidth: 460 }} aria-label={`Faktura ${f.invoiceNo || f.clientName}`}>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{f.invoiceNo || 'Faktura bez numeru'}</h2><span className={`tag ${STAN[f.status][0]}`}>{STAN[f.status][1]}</span></div>
        <div className="l2">{[f.clientName, f.kg ? kg(f.kg) : '', wartosc(f), f.termin && `termin ${data(f.termin)}`].filter(Boolean).join(', ')}</div></div>
        <div className="dock-actions"><button className="btn ghost icon" onClick={onClose} aria-label="Zamknij panel"><X size={17} /></button></div></div>
      <div className="dock-body"><div className="dock-pad">
        {f.wm.length > 0 && <p>Dotyczy dostaw: <b>{f.wm.join(', ')}</b></p>}
        {(f.status === 'czeka' || f.status === 'w_toku') && <PostepFaktury key={f.status} wToku={f.status === 'w_toku'} kolejka={f.status === 'czeka' && kolejka} onWycofaj={() => void rob(() => fakturySubiektApi.anuluj(f.id), 'Nie wycofano faktury')} />}
        {f.error && <div className={`note ${f.status === 'blad' ? 'crit' : 'warn'}`} role="alert"><FlagIcon level={f.status === 'blad' ? 'crit' : 'warn'} size={15} /><div>{f.status === 'blad' && <b>Faktura nie powstała. </b>}{f.error}</div></div>}
        <div className="row-wrap">
          {f.hasPdf && <button className="btn primary" disabled={busy} onClick={() => void rob(() => drukujPdfZSerwera({ url: fakturySubiektApi.pdfUrl(f.id), nazwa: nazwaPliku(f.clientName, 'FAKTURA', f.invoiceNo), rodzaj: 'faktura', dokumentId: f.id }), 'Nie otwarto faktury')}><Printer size={15} />Drukuj / PDF</button>}
          {f.status === 'wystawiona' && f.zrodlo !== 'reczna' && <PdfPonownie faktura={f} faktury={{ odswiez }} />}
          {f.status === 'do_sprawdzenia' && <button className="btn primary" onClick={() => setOkno('sprawdz')}>Sprawdź fakturę w Subiekcie…</button>}
          {zbiorcza && f.status === 'blad' && (brakuje
            ? <button className="btn primary" disabled={!polaczony} onClick={() => setOkno('zaloz')}>Załóż towar w Subiekcie…</button>
            : <button className="btn primary" disabled={busy || !polaczony} onClick={() => void rob(() => fakturySubiektApi.ponow(f.id), 'Nie wystawiono ponownie')}>Wystaw ponownie</button>)}
          {zbiorcza && f.status === 'blad' && <button className="btn" disabled={busy} onClick={() => void rob(() => fakturySubiektApi.anuluj(f.id), 'Nie wycofano faktury')}>Wycofaj, dostawy wrócą na listę</button>}
          {zbiorcza && f.status === 'wystawiona' && <button className="btn ghost" onClick={() => setOkno('odlacz')}>Usunięta w Subiekcie…</button>}
        </div>
        {f.zrodlo === 'reczna' && <p className="muted">Numer wpisany w Rozrachunkach. Wydruk jest w Subiekcie.</p>}
        {f.zrodlo === 'kurs' && f.status !== 'wystawiona' && <p className="muted">Ta faktura jest z papierów kursu, tam można ją wystawić ponownie.</p>}
      </div>
        {/* Po „Pobierz PDF ponownie” klucz się zmienia i podgląd bierze nowy plik. */}
        {f.hasPdf && <PodgladFaktury key={String(f.pdfCzeka)} id={f.id} numer={f.invoiceNo} />}
      </div>
      {okno === 'sprawdz' && <SprawdzDialog f={f} onClose={zamknij} />}
      {okno === 'zaloz' && <ZalozTowaryDialog f={f} celKg={f.celKg} onClose={zamknij} />}
      {okno === 'odlacz' && <OdlaczDialog f={f} onOdlaczona={zamknij} onClose={zamknij} />}
    </div>
  )
}
