import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Share2 } from 'lucide-react'
import { fetchBlob, rozliczeniaApi, rozliczeniaPdf } from '@/lib/api'
import { dzisIso, mapujKarte, type Kontrahent } from '../modules/rozrachunki/model'
import { Dialog } from '../shell/context'
import { ile } from '../data/tekst'
import { Kolko } from '../ui/Praca'
import { pobierzPliki, wyslijPliki } from './PodgladPdf'
import { useClientNames } from '@/lib/clientNames'
import { brakiSalda, nazwyPlikow } from './salda'

type Stan = { plik?: Blob; braki?: string[]; blad?: string }

/**
 * Salda kilku klientów: dla każdego osobny PDF z własną nazwą, bo każdy klient dostaje tylko swoje.
 * „Wyślij” stoi przy kliencie, a „Pobierz wszystkie” zapisuje komplet w telefonie.
 */
export function WyslijSalda({ klienci, onClose }: { klienci: Kontrahent[]; onClose: () => void }) {
  const [lista] = useState(klienci), [dzien] = useState(() => dzisIso())
  const klientNa = useClientNames(), nazwy = useMemo(() => nazwyPlikow(lista.map(k => ({ id: k.id, nazwa: klientNa(k.nazwa) })), dzien), [lista, dzien, klientNa])
  const [stan, setStan] = useState<Record<string, Stan>>({}), [blad, setBlad] = useState(''), [proba, setProba] = useState(0)
  const gotoweRef = useRef<Record<string, Stan>>({})
  useEffect(() => {
    let zywe = true
    const ustaw = (id: string, s: Stan) => { if (zywe) { gotoweRef.current = { ...gotoweRef.current, [id]: s }; setStan(gotoweRef.current) } }
    void (async () => {
      // Po kolei: serwer rysuje każdy PDF osobno, a błąd jednego klienta nie zatrzymuje reszty.
      for (const k of lista) {
        if (!zywe) return
        if (gotoweRef.current[k.id]?.plik) continue
        ustaw(k.id, {})
        try {
          const [karta, b] = await Promise.all([rozliczeniaApi.karta(k.id).then(mapujKarte), fetchBlob(rozliczeniaPdf.zestawienie(k.id, dzien))])
          ustaw(k.id, { plik: b, braki: brakiSalda(karta, k.czekaNaCeny) })
        } catch (e) { ustaw(k.id, { blad: e instanceof Error && e.message ? e.message : 'Nie udało się przygotować PDF' }) }
      }
    })()
    return () => { zywe = false }
  }, [lista, dzien, proba])
  // Nazwa dopiero przy wysyłce: skróty klientów mogą się wczytać później niż PDF.
  const zNazwa = (k: Kontrahent) => { const b = stan[k.id]?.plik; return b ? [new File([b], nazwy.get(k.id)!, { type: 'application/pdf' })] : [] }
  const pliki = lista.flatMap(zNazwa), bledy = lista.filter(k => stan[k.id]?.blad).length
  const trwa = pliki.length + bledy < lista.length
  const zrob = (f: () => Promise<void>) => { setBlad(''); f().catch(e => setBlad((e as Error).message)) }
  return <Dialog title={lista.length === 1 ? 'Saldo klienta' : 'Salda klientów'} onClose={onClose}
    footer={<button type="button" className="btn primary" disabled={trwa || !pliki.length} onClick={() => zrob(() => pobierzPliki(pliki))}>
      {trwa ? <><Kolko maly />Przygotowuję {Math.min(lista.length, pliki.length + bledy + 1)} z {lista.length}</> : <><Download size={18} aria-hidden="true" />Pobierz {ile(pliki.length, 'plik', 'pliki', 'plików')}</>}</button>}>
    <ul className="t-salda">{lista.map(k => { const s = stan[k.id] ?? {}
      return <li key={k.id}><span><b>{nazwy.get(k.id)}</b>
        {s.blad ? <small className="zle" role="alert">{s.blad}</small> : !s.plik ? <small>przygotowuję…</small> : null}
        {s.braki?.map(b => <em key={b}>{b}</em>)}</span>
        {s.plik && <button type="button" className="btn" aria-label={`Wyślij saldo ${k.nazwa}`} onClick={() => zrob(() => wyslijPliki(zNazwa(k)))}><Share2 size={18} aria-hidden="true" />Wyślij</button>}</li> })}</ul>
    {!trwa && bledy > 0 && <button type="button" className="btn" onClick={() => { gotoweRef.current = Object.fromEntries(Object.entries(gotoweRef.current).filter(([, s]) => s.plik)); setStan(gotoweRef.current); setProba(n => n + 1) }}>Spróbuj jeszcze raz</button>}
    {blad && <div className="t-blad" role="alert">{blad}</div>}
  </Dialog>
}
