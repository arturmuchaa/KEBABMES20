import { useMemo, useState } from 'react'
import { FolderDown, Printer } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { teczkaApi, type SledzenieTrafienie } from '@/lib/api'
import { drukuj } from '@/lib/print'
import { doBase64 } from '@/lib/druk/base64'
import { natywny } from '@/lib/druk/natywny'
import { pokazPlik, zapiszPdf } from '@/lib/druk/zapis'
import { Dialog, useApp } from '../../../shell/context'
import { FlagIcon } from '../../../ui/Glyphs'
import { Kolko } from '../../../ui/Praca'
import { SzkieletBloku } from '../../../ui/Szkielet'
import { useFirma } from '../../../zaklad/firma'
import { ile } from '../../../data/tekst'
import { DolaczSkan } from '../../przyjecia/DolaczSkan'
import { zlozTeczke } from './zloz'

/** Komplet dokumentów partii w jednym PDF: co wchodzi, czego brakuje, zapis albo wydruk. */
export function TeczkaDialog({ start, onClose }: { start: SledzenieTrafienie; onClose: () => void }) {
  const app = useApp(), firma = useFirma()
  const res = useApi(() => teczkaApi.lista(start.typ, start.klucz), [start.typ, start.klucz])
  const [zmiany, setZmiany] = useState<Record<string, boolean>>({}), [n, setN] = useState<number | null>(null), [blad, setBlad] = useState('')
  const docs = useMemo(() => res.data?.dokumenty ?? [], [res.data]), braki = res.data?.braki ?? []
  const grupy = useMemo(() => [...new Set(docs.map(d => d.grupa))].map(g => ({ g, l: docs.filter(d => d.grupa === g) })), [docs])
  const wybrane = docs.filter(d => zmiany[d.klucz] ?? d.domyslnie), zajete = n !== null
  const tytul = `Dokumentacja partii ${start.klucz}`
  const zrob = async (co: 'zapisz' | 'drukuj') => {
    setBlad(''); setN(0)
    try {
      const pdf = await zlozTeczke(wybrane, { tytul, cmr: res.data?.cmr, zaklad: firma?.name ?? '', data: new Date().toLocaleDateString('pl-PL'), pobierz: teczkaApi.plik, onPostep: setN })
      if (co === 'drukuj' && await natywny.dostepny()) { await drukuj({ rodzaj: 'raport-sledzenia', tytul, pdfBase64: doBase64(pdf) }); return }
      const z = await zapiszPdf(`${tytul.replace(/[^\p{L}\p{N}]+/gu, '_')}.pdf`, pdf)
      app.toast({ kind: 'ok', title: 'Zapisano komplet dokumentów', detail: z.sciezka ?? z.nazwa })
      if (z.sciezka) void pokazPlik(z.sciezka)
    } catch (e) { setBlad(e instanceof Error ? e.message : String(e)) } finally { setN(null) }
  }
  return (
    <Dialog wide title={`Komplet dla weterynarii, ${start.klucz}`} icon={<FolderDown size={20} />} onClose={onClose}
      footer={<><span className="left muted" aria-live="polite">{zajete ? <span className="tk-praca"><Kolko maly />Przygotowuję {n} z {wybrane.length}</span> : docs.length ? `Wybrano ${wybrane.length} z ${docs.length}` : ''}</span>
        <button className="btn" onClick={onClose}>Zamknij</button>
        <button className="btn" disabled={zajete || !wybrane.length} onClick={() => void zrob('drukuj')}><Printer size={15} />Drukuj</button>
        <button className="btn primary" data-autofocus disabled={zajete || !wybrane.length} onClick={() => void zrob('zapisz')}><FolderDown size={15} />Zapisz jeden PDF</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Komplet nie powstał.</b> {blad}. Spróbuj ponownie albo odznacz ten dokument.</div></div>}
      {res.error ? <div className="note crit" role="alert"><div>Nie udało się zebrać dokumentów. {res.error}</div></div>
        : !res.data ? <SzkieletBloku linie={8} opis="Zbieram dokumenty partii…" />
          : <div className="tk">
              {braki.length > 0 && <section className="tk-braki" aria-label="Czego brakuje">
                <h3><FlagIcon level="warn" size={15} />Brakuje: {ile(braki.length, 'pozycja', 'pozycje', 'pozycji')}</h3>
                <ul>{braki.map((b, i) => <li key={i}><b>{b.nazwa}</b><span>{b.opis}{b.receptionId && <DolaczSkan receptionId={b.receptionId} nr={b.receptionNo ?? ''} onDone={() => void res.refetch()} />}</span></li>)}</ul></section>}
              {grupy.map(({ g, l }) => <section key={g} aria-label={g}><h3>{g}</h3>
                {l.map(d => <label key={d.klucz} className="tk-dok"><input type="checkbox" className="cbx" disabled={zajete} checked={zmiany[d.klucz] ?? d.domyslnie}
                  onChange={e => setZmiany(z => ({ ...z, [d.klucz]: e.target.checked }))} /><b>{d.nazwa}</b><span>{d.opis}</span></label>)}</section>)}
              {!!res.data.cmr?.length && <section aria-label="CMR"><h3>CMR</h3>
                {res.data.cmr.map(c => <div key={c.numer} className="tk-dok bez"><b>CMR {c.numer}</b><span>{c.opis}</span></div>)}
                <p className="tk-uwaga">Do kompletu wchodzi sam numer. Podpisane egzemplarze są w biurze.</p></section>}
              <p className="tk-uwaga">WZ i WM są w wersji bez cen i rozliczeń. Faktury nie wchodzą do kompletu.</p>
            </div>}
    </Dialog>
  )
}
