import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown, PenLine } from 'lucide-react'
import { productionCardsApi, type DostawaDoWyboru, type RozpisKarty, type WierszKarty } from '@/lib/api'
import { etykietaDostawy, fmtIle } from './model'

/**
 * Pole „dostawa” przy wierszu przyprawy/opakowania. Pokazuje podpowiedź FIFO
 * (albo zapisany wybór), a po kliknięciu listę dostaw z tym, co w nich zostało,
 * i opcję wpisania numeru ręcznie. Klawiatura: strzałki, Enter wybiera, Esc zamyka.
 */
export function WyborDostawy({ wiersz, dzien, cardId, zablokowane, onWybierz, poleRef }: {
  wiersz: WierszKarty; dzien: string; cardId: string; zablokowane?: boolean
  onWybierz: (rozpis: RozpisKarty[]) => void
  poleRef?: React.Ref<HTMLButtonElement>
}) {
  const [otwarte, setOtwarte] = useState(false)
  const [reczny, setReczny] = useState(false)
  const [dostawy, setDostawy] = useState<DostawaDoWyboru[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [kursor, setKursor] = useState(0)
  const [numer, setNumer] = useState('')
  const listaRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  const brak = !wiersz.bezDostawy && (wiersz.rozpis.length === 0 || wiersz.rozpis.some(r => !r.dfNo.trim()))
  const wybranoRecznie = wiersz.rozpis.some(r => r.chosenBy !== 'fifo')

  useEffect(() => {
    if (!otwarte) return
    setDostawy(null); setBlad(null); setKursor(0)
    productionCardsApi.lots(wiersz.kind, wiersz.itemRef, dzien, cardId)
      .then(d => setDostawy(d)).catch(e => setBlad(String((e as Error).message || e)))
  }, [otwarte, wiersz.kind, wiersz.itemRef, dzien, cardId])

  useEffect(() => { if (otwarte) listaRef.current?.focus() }, [otwarte, dostawy])

  useEffect(() => {
    if (!otwarte) return
    const klik = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOtwarte(false) }
    document.addEventListener('mousedown', klik)
    return () => document.removeEventListener('mousedown', klik)
  }, [otwarte])

  const opcje = dostawy ?? []
  const wybierz = (d: DostawaDoWyboru) => {
    setOtwarte(false)
    onWybierz([{ lotKind: d.lotKind, lotRef: d.lotRef, dfNo: d.dfNo, qty: wiersz.qty, supplierBatchNo: d.supplierBatchNo,
      expiryDate: d.expiryDate, chosenBy: 'reczny' }])
  }
  const naLiscie = (e: React.KeyboardEvent) => {
    const ile = opcje.length + 1
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOtwarte(false) }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setKursor(k => (k + 1) % ile) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setKursor(k => (k - 1 + ile) % ile) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (kursor < opcje.length) wybierz(opcje[kursor]); else { setOtwarte(false); setReczny(true) }
    }
  }
  const zapiszNumer = () => {
    const n = numer.trim()
    if (!n) return
    setReczny(false); setNumer('')
    onWybierz([{ lotKind: 'reczna', lotRef: null, dfNo: n, qty: wiersz.qty, chosenBy: 'reczny' }])
  }

  if (wiersz.bezDostawy) return <span className="faint kp-nd">nie dotyczy</span>

  if (reczny) return (
    <span className="kp-reczny">
      <input className="field sm" autoFocus aria-label={`Numer dostawy: ${wiersz.name}`} placeholder="np. DF/9/10" value={numer}
        onChange={e => setNumer(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); zapiszNumer() } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setReczny(false) } }} />
      <button type="button" className="btn sm" onClick={zapiszNumer}>OK</button>
    </span>
  )

  return (
    <div className="kp-dostawa" ref={wrapRef}>
      <button type="button" ref={poleRef} className={`kp-dostawa-pole${brak ? ' brak' : ''}`} disabled={zablokowane}
        aria-label={`Dostawa: ${wiersz.name}`} aria-haspopup="listbox" aria-expanded={otwarte}
        onClick={() => setOtwarte(o => !o)}>
        {brak
          ? <span className="kp-brak-txt">{wiersz.tryb === 'reczny' && wiersz.rozpis.length === 0 ? 'wpisz numer dostawy' : 'brak dostawy – wybierz albo wpisz'}</span>
          : <span className="kp-rozpis">{wiersz.rozpis.map((r, i) => <span key={i} className="kp-df">
              <b>{r.dfNo}</b>{wiersz.rozpis.length > 1 && <span className="sub"> {fmtIle(r.qty)} {wiersz.unit}</span>}
            </span>)}</span>}
        {!zablokowane && <ChevronDown size={14} className="kp-chev" />}
      </button>
      {!brak && wybranoRecznie && <span className="tag kp-recznie">wybrano ręcznie</span>}
      {!!wiersz.brak && wiersz.brak > 0 && !brak && <span className="tag warn" data-tip="Dostawy z ewidencji nie pokrywają całej ilości">brakuje {fmtIle(wiersz.brak)} {wiersz.unit}</span>}
      {otwarte && (
        <div className="kp-lista" role="listbox" tabIndex={0} ref={listaRef} onKeyDown={naLiscie} aria-label={`Dostawy: ${wiersz.name}`}>
          {blad && <div className="kp-lista-info crit-ink">{blad}</div>}
          {!dostawy && !blad && <div className="kp-lista-info faint">Wczytuję dostawy…</div>}
          {dostawy && dostawy.length === 0 && <div className="kp-lista-info faint">Brak dostaw tego {wiersz.kind === 'przyprawa' ? 'składnika' : 'opakowania'} w ewidencji — przyjmij je w Przyjęciach DF albo wpisz numer.</div>}
          {opcje.map((d, i) => (
            <div key={d.lotRef} role="option" aria-selected={kursor === i} className={`kp-opcja${kursor === i ? ' on' : ''}${d.zostalo <= 0 ? ' pusta' : ''}`}
              onMouseEnter={() => setKursor(i)} onMouseDown={e => e.preventDefault()} onClick={() => wybierz(d)}>
              {etykietaDostawy(d, wiersz.unit)}
            </div>
          ))}
          <div role="option" aria-selected={kursor === opcje.length} className={`kp-opcja kp-opcja-reczna${kursor === opcje.length ? ' on' : ''}`}
            onMouseEnter={() => setKursor(opcje.length)} onMouseDown={e => e.preventDefault()} onClick={() => { setOtwarte(false); setReczny(true) }}>
            <PenLine size={14} /> Wpisz numer ręcznie…
          </div>
        </div>
      )}
    </div>
  )
}
