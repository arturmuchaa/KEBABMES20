import React, { useEffect, useState } from 'react'
import { CalendarClock, PackageOpen, PencilLine, Scissors } from 'lucide-react'
import { clientOrdersApi, type BrakiZamowienia, type PlanWyjazd } from '@/lib/api'
import { Dialog, useApp } from '../../shell/context'
import { ile } from '../../data/tekst'
import './wyjazdAkcje.css'
import { akcjeWyjazdu, ddmm, dzienTyg, kg } from './model'

const blad = (e: unknown) => e instanceof Error ? e.message : 'Nie udało się zapisać'

/** „Co zrobić?” przy wyjeździe: zmniejsz o braki, przełóż dzień, popraw zamówienie albo kartony (31.12.2026). */
export function WyjazdAkcje({ w, data, onClose, onZmiana, onEdytuj, onKartony }: {
  w: PlanWyjazd; data: string; onClose: () => void; onZmiana: () => void; onEdytuj?: () => void; onKartony?: () => void
}) {
  const app = useApp()
  const [b, setB] = useState<BrakiZamowienia | null>(null)
  const [ilosci, setIlosci] = useState<Record<string, string>>({})
  const [dzien, setDzien] = useState(data)
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false)
  useEffect(() => {
    clientOrdersApi.braki(w.orderId).then(x => {
      setB(x); setIlosci(Object.fromEntries(x.linie.map(l => [l.lineId, String(l.brak)])))
      if (x.linie.length && x.najwczesniej && x.najwczesniej > data) setDzien(x.najwczesniej)
    }).catch(e => setErr(blad(e)))
  }, [w.orderId, data])

  const zrob = async (f: () => Promise<void>) => {
    setBusy(true); setErr(null)
    try { await f(); onZmiana(); onClose() } catch (e) { setErr(blad(e)) } finally { setBusy(false) }
  }
  const szt = (l: BrakiZamowienia['linie'][number]) => Number((ilosci[l.lineId] ?? '').trim() || 0)
  const linie = b?.linie ?? []
  const zle = linie.some(l => !Number.isInteger(szt(l)) || szt(l) < 0 || szt(l) > l.brak)
  const minus = zle ? 0 : linie.reduce((s, l) => s + szt(l) * l.kgPerUnit, 0)
  const wPlanie = linie.reduce((s, l) => s + l.wPlanie, 0)
  const stoi = busy || !b || !!b.blokada

  const zmniejsz = () => zrob(async () => {
    const r = await clientOrdersApi.zmniejszOBraki(w.orderId, Object.fromEntries(linie.filter(l => szt(l) > 0).map(l => [l.lineId, szt(l)])))
    const nowe = r.kartony.filter(k => k.zostalo > 0).map(k => k.kartonNo), puste = r.kartony.filter(k => !k.zostalo).map(k => k.kartonNo)
    app.toast({ kind: 'ok', title: `${w.orderNo} mniejsze o ${kg(minus)}`,
      detail: [nowe.length ? `Wydrukuj nowe kartki kartonów: ${nowe.join(', ')}.` : '', puste.length ? `Puste kartony, wyrzuć kartki: ${puste.join(', ')}.` : ''].filter(Boolean).join(' ') || undefined })
  })
  const przeloz = () => zrob(async () => {
    await clientOrdersApi.przelozWyjazd(w.orderId, dzien)
    app.toast({ kind: 'ok', title: `${w.orderNo}: wyjazd ${dzienTyg(dzien)} ${ddmm(dzien)}` })
  })

  return (
    <Dialog title={`${w.klient || w.orderNo}, wyjazd ${dzienTyg(data)} ${ddmm(data)}`} onClose={onClose}
      footer={<button className="btn" onClick={onClose}>Zamknij</button>}>
      <p className="wa-stan"><span className="code">{w.orderNo}</span>{akcjeWyjazdu(w).map(a => <span key={a.tekst} className={`pl-akcja ${a.ton}`}>{a.tekst}</span>)}</p>
      {b?.blokada && <p className="wa-alarm">{b.blokada}</p>}
      {linie.length > 0 && (
        <section className="wa-sek" aria-label="Zmniejsz zamówienie">
          <h3>Zmniejsz zamówienie</h3>
          <table className="wa-tab"><thead><tr><th>Brakuje</th><th className="num">Zamówiono</th><th className="num">Zdejmij</th></tr></thead>
            <tbody>{linie.map(l => (
              <tr key={l.lineId}>
                <td><b>{ile(l.brak, 'sztuka', 'sztuki', 'sztuk')} po {String(l.kgPerUnit).replace('.', ',')} kg</b><small>{l.nazwa}</small></td>
                <td className="num">{l.zamowiono}</td>
                <td className="num"><input className="field sm" inputMode="numeric" disabled={stoi} value={ilosci[l.lineId] ?? ''} aria-label={`Zdejmij ${l.nazwa} ${l.kgPerUnit} kg`}
                  onChange={e => setIlosci(s => ({ ...s, [l.lineId]: e.target.value }))} /></td>
              </tr>))}</tbody></table>
          {zle && <p className="wa-alarm">Wpisz całe sztuki, najwyżej tyle, ile brakuje.</p>}
          {wPlanie > 0 && <p className="pl-akcja uwaga">W planie produkcji jest jeszcze {ile(wPlanie, 'taka sztuka', 'takie sztuki', 'takich sztuk')}. Zdejmij je też z planu.</p>}
          <button className="btn primary" disabled={stoi || zle || minus <= 0} onClick={() => void zmniejsz()}><Scissors size={16} />Zmniejsz o {kg(minus)}</button>
        </section>)}
      <section className="wa-sek" aria-label="Przełóż wyjazd">
        <h3>Przełóż wyjazd</h3>
        <div className="wa-rzad"><input type="date" className="field" aria-label="Nowy dzień wyjazdu" value={dzien} disabled={stoi} onChange={e => setDzien(e.target.value)} />
          <button className="btn" disabled={stoi || !dzien || dzien === data} onClick={() => void przeloz()}><CalendarClock size={16} />Przełóż</button></div>
        {linie.length > 0 && b?.najwczesniej && <p className="muted">Brakujące sztuki zdążą najwcześniej na {dzienTyg(b.najwczesniej)} {ddmm(b.najwczesniej)}, jeśli wystarczy mięsa i mocy.</p>}
      </section>
      {(onEdytuj || onKartony) && <section className="wa-sek wa-rzad" aria-label="Zamówienie">
        {onEdytuj && <button className="btn" disabled={busy} onClick={() => { onClose(); onEdytuj() }}><PencilLine size={16} />Edytuj zamówienie</button>}
        {onKartony && <button className="btn" disabled={busy} onClick={() => { onClose(); onKartony() }}><PackageOpen size={16} />Kartony zamówienia</button>}
      </section>}
      {err && <p className="wa-alarm" role="alert">{err}</p>}
    </Dialog>
  )
}
