import React, { useEffect, useState } from 'react'
import { PlayCircle, Save } from 'lucide-react'
import { useApp } from '../../shell/context'
import { SzkieletBloku } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { productionCardsApi, type StanOtwarcia as Stan } from '@/lib/api'
import { dataPl, fmtIle } from './model'

const isoDzis = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const liczba = (v: string): number | null => { const t = v.replace(/\s/g, '').replace(',', '.'); if (!t) return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : null }

/**
 * Stan otwarcia ewidencji dostaw: od kiedy karta liczy FIFO i ile zostało
 * w każdej dostawie tego dnia. Przyprawy — podpowiedź z bieżącego stanu,
 * opakowania — bieżący stan rozdzielony od najnowszej dostawy.
 */
export function StanOtwarcia({ onZapisano }: { onZapisano?: (s: Stan) => void }) {
  const app = useApp()
  const [stan, setStan] = useState<Stan | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [start, setStart] = useState(isoDzis())
  const [wartosci, setWartosci] = useState<Record<string, string>>({})
  const [zapis, setZapis] = useState(false)
  const [bledyPol, setBledyPol] = useState<Record<string, string>>({})

  useEffect(() => {
    productionCardsApi.opening().then(s => {
      setStan(s); if (s.start) setStart(s.start)
      setWartosci(Object.fromEntries(s.dostawy.map(d => [d.lotRef, String(d.remaining ?? d.podpowiedz ?? 0).replace('.', ',')])))
    }).catch(e => setBlad(String((e as Error).message || e)))
  }, [])

  const zapisz = async () => {
    if (!stan) return
    const bl: Record<string, string> = {}
    const dostawy = stan.dostawy.map(d => {
      const n = liczba(wartosci[d.lotRef] ?? '')
      if (n == null) bl[d.lotRef] = 'Podaj liczbę ≥ 0'
      return { lotKind: d.lotKind, lotRef: d.lotRef, remaining: n ?? 0 }
    })
    setBledyPol(bl)
    if (Object.keys(bl).length) return
    setZapis(true)
    try {
      const s = await productionCardsApi.saveOpening({ start, dostawy })
      setStan(s); onZapisano?.(s)
      app.toast({ title: `Ewidencja dostaw od ${dataPl(start)}`, detail: 'Karty od tego dnia dostają podpowiedzi FIFO.', kind: 'ok' })
    } catch (e) {
      setBlad(String((e as Error).message || e))
    } finally { setZapis(false) }
  }

  if (!stan && !blad) return <SzkieletBloku linie={8} opis="Wczytuję dostawy…" />
  return (
    <div className="kp-otwarcie">
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      {stan && <>
        <div className="note info"><FlagIcon level="info" size={15} /><div>
          {stan.start ? <>Ewidencja dostaw działa od <b>{dataPl(stan.start)}</b>. Możesz poprawić „zostało” w dostawach; datę startu da się zmienić tylko przed pierwszym zatwierdzeniem.</>
            : <>Podaj, od którego dnia karta ma liczyć FIFO, i sprawdź, ile zostało w każdej otwartej dostawie. Dni wcześniejsze wypełniasz ręcznie, jak na papierze.</>}
        </div></div>
        <label className="kp-pole" style={{ maxWidth: 220 }}><span className="k">Data startu ewidencji</span>
          <input type="date" className="field sm" aria-label="Data startu ewidencji" value={start} onChange={e => setStart(e.target.value)} /></label>
        <div className="box">
          <table className="tbl kp-tbl" aria-label="Stan otwarcia dostaw">
            <thead><tr><th>Dostawa</th><th>Pozycja</th><th className="num">Przyjęto</th><th className="num">Zostało w dniu startu</th></tr></thead>
            <tbody>
              {stan.dostawy.map(d => (
                <tr key={`${d.lotKind}-${d.lotRef}`}>
                  <td><b>{d.dfNo}</b></td>
                  <td>{d.name} <span className="sub">{d.kind === 'przyprawa' ? 'przyprawa' : 'opakowanie'}</span></td>
                  <td className="num tnum">{fmtIle(d.przyjeto)} <span className="sub">{d.unit}</span></td>
                  <td className="num">
                    <input className="field sm num" style={{ width: 110 }} inputMode="decimal" aria-label={`Zostało: ${d.name} ${d.dfNo}`}
                      value={wartosci[d.lotRef] ?? ''} onChange={e => setWartosci(w => ({ ...w, [d.lotRef]: e.target.value }))} /> <span className="sub">{d.unit}</span>
                    {bledyPol[d.lotRef] && <div className="kp-blad crit-ink">{bledyPol[d.lotRef]}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="kp-stopka">
          <button type="button" className="btn primary" disabled={zapis} onClick={() => { void zapisz() }}>
            {stan.start ? <><Save size={15} />Zapisz stan otwarcia</> : <><PlayCircle size={15} />Uruchom ewidencję</>}</button>
        </div>
      </>}
    </div>
  )
}
