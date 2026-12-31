import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Bell, X } from 'lucide-react'
import { Dialog, useApp } from '../../../shell/context'
import { useApi } from '@/hooks/useApi'
import { vehicleLoadingApi, vehiclesApi, wyjazdySztukApi } from '@/lib/api'
import { useOrders } from '../../../data/store'
import { computeMetrics, fmtDay, isClosed, kg } from '../../../data/model'
import { FlagIcon } from '../../../ui/Glyphs'

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })

/** „Podjechał TIR”: biuro wybiera auto i zamówienia po kolei, magazyn dostaje dzwonek (właściciel 31.12.2026). */
export function PowiadomMagazyn({ zaznaczone, onClose }: { zaznaczone: string[]; onClose: () => void }) {
  const app = useApp()
  const { orders } = useOrders()
  const auta = useApi(() => vehiclesApi.list())
  const wezwania = useApi(() => wyjazdySztukApi.auta())
  const [autoId, setAutoId] = useState('')
  const [kolejnosc, setKolejnosc] = useState<string[]>(zaznaczone)
  const [uwagi, setUwagi] = useState('')
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [wczytane, setWczytane] = useState(true)
  const otwarte = useMemo(() => orders.filter(o => !isClosed(o) && o.status !== 'draft').map(o => ({ o, m: computeMetrics(o) }))
    .sort((a, b) => (a.o.delivery?.getTime() ?? 9e15) - (b.o.delivery?.getTime() ?? 9e15)), [orders])

  // Na aucie mogą już być zamówienia — zaczynamy od nich, żeby powiadomienie niczego po cichu nie zdjęło.
  useEffect(() => {
    if (!autoId) return
    let zywe = true
    setWczytane(false); setBlad(null)
    vehicleLoadingApi.state(autoId).then(s => { if (zywe) { const juz = s.orders.map(o => o.id); setKolejnosc([...juz, ...zaznaczone.filter(x => !juz.includes(x))]); setWczytane(true) } })
      .catch(e => { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się sprawdzić, co jest na aucie') })
    return () => { zywe = false }
  }, [autoId]) // eslint-disable-line react-hooks/exhaustive-deps

  const wezwanie = wezwania.data?.find(w => w.vehicle_id === autoId)
  const przesun = (i: number, o: number) => setKolejnosc(k => { const n = [...k]; [n[i], n[i + o]] = [n[i + o], n[i]]; return n })
  const nazwa = (id: string) => orders.find(o => o.id === id)
  const wyslij = async () => {
    if (busy) return
    setBusy(true); setBlad(null)
    try {
      const w = await wyjazdySztukApi.powiadom(autoId, kolejnosc, uwagi)
      app.toast({ kind: 'ok', title: 'Magazyn powiadomiony', detail: `${w.auto}: ${w.zamowienia.map(z => z.klient).join(', ')}` })
      onClose()
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się powiadomić magazynu'); setBusy(false) }
  }
  return (
    <Dialog title="Powiadom magazyn" icon={<Bell size={20} />} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Zamknij</button><button className="btn primary" disabled={busy || !autoId || !kolejnosc.length || !wczytane} onClick={() => void wyslij()}>{wezwanie ? 'Powiadom jeszcze raz' : 'Powiadom magazyn'}</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      {(wezwania.data?.length ?? 0) > 0 && <div className="note info"><FlagIcon level="info" size={15} /><div>{wezwania.data!.map(w => <div key={w.vehicle_id}><b>{w.auto} {w.plate}</b>: {w.odebrano_at ? `magazyn odebrał o ${hhmm(w.odebrano_at)}${w.odebral ? ` (${w.odebral})` : ''}` : `dzwoni od ${hhmm(w.wezwano_at)}, magazyn jeszcze nie odebrał`}</div>)}</div></div>}
      <div className="pm-pola">
        <label className="fld"><span className="label">Auto, które podjechało</span><select className="field" value={autoId} onChange={e => setAutoId(e.target.value)} data-autofocus aria-label="Auto">
          <option value="">Wybierz auto…</option>{(auta.data ?? []).filter(a => a.active).sort((a, b) => a.sortOrder - b.sortOrder).map(a => <option key={a.id} value={a.id}>{a.name} {a.plate}</option>)}</select></label>
        <label className="fld"><span className="label">Uwagi dla magazynu</span><input className="field" maxLength={200} value={uwagi} onChange={e => setUwagi(e.target.value)} placeholder="np. rampa 2, odjazd o 14:00" aria-label="Uwagi dla magazynu" /></label>
      </div>
      <div className="pm-listy">
        <div><h4>Zamówienia</h4><div className="pm-lista">{otwarte.filter(x => !kolejnosc.includes(x.o.id)).map(({ o, m }) =>
          <button key={o.id} type="button" className="pm-wiersz" onClick={() => setKolejnosc(k => [...k, o.id])}><b>{o.client.name}</b><span className="muted">{o.no}, {o.delivery ? fmtDay(o.delivery) : 'bez terminu'}, {kg(m.orderedKg)}</span></button>)}
          {otwarte.every(x => kolejnosc.includes(x.o.id)) && <p className="muted">Wszystkie są już wybrane.</p>}</div></div>
        <div><h4>Kolejność załadunku</h4><div className="pm-lista">
          {!kolejnosc.length && <p className="muted">Klikaj zamówienia po lewej w kolejności, w jakiej mają wejść na auto.</p>}
          {kolejnosc.map((id, i) => { const n = nazwa(id)?.client.name ?? 'Zamówienie'; return <div key={id} className="pm-wiersz pm-wybrane"><span className="pm-nr">{i + 1}</span><span><b>{n}</b><span className="muted">{nazwa(id)?.no}</span></span>
            <span className="pm-akcje"><button className="btn ghost icon sm" disabled={!i} onClick={() => przesun(i, -1)} aria-label={`${n} wcześniej`}><ArrowUp size={15} /></button>
              <button className="btn ghost icon sm" disabled={i === kolejnosc.length - 1} onClick={() => przesun(i, 1)} aria-label={`${n} później`}><ArrowDown size={15} /></button>
              <button className="btn ghost icon sm" onClick={() => setKolejnosc(k => k.filter(x => x !== id))} aria-label={`Zdejmij ${n}`}><X size={15} /></button></span></div> })}
        </div></div>
      </div>
    </Dialog>
  )
}
