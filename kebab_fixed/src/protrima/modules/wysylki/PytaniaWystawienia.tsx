import React, { useState } from 'react'
import { Truck } from 'lucide-react'
import { Dialog, useApp } from '../../shell/context'
import { zaladunkiApi, type Carrier } from '@/lib/api'
import { zCmr, PUSTA_DECYZJA, type Decyzja, type PozycjaKursu, type Transport } from './kurs'

/**
 * Pytania tuż przed wystawieniem (właściciel 30.12.2026), te same w biurze i na telefonie:
 * czy polski klient w ogóle dostaje CMR, czy na pewno bez przewoźnika i bez numeru auta.
 */
export function PytaniaWystawienia({ czekajace, decyzje, zmien, transport, setTransport, carriers, wybierzPrzewoznika, przed }: {
  /** Przed załadunkiem auta zwykle jeszcze nie znamy — o numer pytamy dopiero przy kursie. */
  przed: boolean
  czekajace: PozycjaKursu[]; decyzje: Record<string, Decyzja>; zmien: (id: string, d: Decyzja) => void
  transport: Transport; setTransport: (f: (t: Transport) => Transport) => void; carriers: Carrier[] | null; wybierzPrzewoznika: (id: string) => void
}) {
  // Wybór przewoźnika zostaje na ekranie, żeby można go było od razu poprawić.
  const [brakowalo] = useState({ przewoznika: !transport.carrier_id, auta: !przed && !transport.plate.trim() })
  const dec = (p: PozycjaKursu) => decyzje[p.order_id] ?? PUSTA_DECYZJA
  const polscy = czekajace.filter(p => p.cmr_pytanie)
  const beda = czekajace.some(p => zCmr(p, dec(p)))
  return <>
    {polscy.length > 0 && <div className="pyt" role="group" aria-label="CMR dla klientów z Polski">
      <b>Czy wystawić CMR?</b><span className="muted">Klient z Polski. Bez CMR numer się nie zużyje.</span>
      {polscy.map(p => <div key={p.order_id} className="pyt-w"><span>{p.client_name || p.order_no}</span>
        <div className="seg" role="group" aria-label={`CMR, ${p.client_name || p.order_no}`}>
          <button type="button" aria-pressed={!zCmr(p, dec(p))} onClick={() => zmien(p.order_id, { ...dec(p), cmr: false })}>Bez CMR</button>
          <button type="button" aria-pressed={zCmr(p, dec(p))} onClick={() => zmien(p.order_id, { ...dec(p), cmr: true })}>Wystaw CMR</button></div></div>)}
    </div>}
    {((brakowalo.przewoznika && beda) || brakowalo.auta) && <div className="pyt uwaga" role="group" aria-label="Przewoźnik i numer auta">
      {brakowalo.przewoznika && beda && <><b>{transport.carrier_id ? 'Przewoźnik wybrany.' : 'Czy na pewno bez przewoźnika?'}</b>
        <label className="fld"><span className="label">Przewoźnik na CMR</span><select className="field" value={transport.carrier_id} onChange={e => wybierzPrzewoznika(e.target.value)} aria-label="Przewoźnik na CMR">
          <option value="">bez przewoźnika</option>{(carriers ?? []).map(c => <option key={c.id} value={c.id}>{c.name}{c.city ? `, ${c.city}` : ''}</option>)}</select></label></>}
      {brakowalo.auta && <><b>{transport.plate.trim() ? 'Numer auta wpisany.' : 'Brak numeru auta.'}</b>
        <label className="fld"><span className="label">Numer rejestracyjny (HDI, WZ i CMR)</span><input className="field" autoCapitalize="characters" value={transport.plate} onChange={e => setTransport(t => ({ ...t, plate: e.target.value }))} aria-label="Numer rejestracyjny auta" /></label></>}
    </div>}
  </>
}

/** „Wystaw” mówi wprost, że papiery wyjdą bez przewoźnika — to jest odpowiedź na pytanie. */
export const bezPrzewoznika = (czekajace: PozycjaKursu[], decyzje: Record<string, Decyzja>, t: Transport) =>
  !t.carrier_id && czekajace.some(p => zCmr(p, decyzje[p.order_id] ?? PUSTA_DECYZJA))

/** Numer auta wpisany albo poprawiony po wystawieniu trafia na wszystkie papiery kursu. */
export function NumerAutaDialog({ kursId, plate, onClose, onZmiana }: { kursId: string; plate: string; onClose: () => void; onZmiana: () => void }) {
  const app = useApp()
  const [nr, setNr] = useState(plate), [busy, setBusy] = useState(false), [blad, setBlad] = useState<string | null>(null)
  const zapisz = async () => {
    if (busy || !nr.trim()) return
    setBusy(true); setBlad(null)
    try {
      const r = await zaladunkiApi.numerAuta(kursId, nr.trim())
      app.toast({ kind: 'ok', title: `Numer auta: ${r.plate}`, detail: 'Jest na HDI, WZ i CMR tego kursu.' })
      onZmiana(); onClose()
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać numeru auta') } finally { setBusy(false) }
  }
  return <Dialog title="Numer auta" icon={<Truck size={20} />} onClose={onClose}
    footer={<><button type="button" className="btn" onClick={onClose}>Wróć</button><button type="button" className="btn primary" disabled={busy || !nr.trim()} onClick={() => void zapisz()}>Zapisz numer</button></>}>
    <label className="fld"><span className="label">Numer rejestracyjny</span><input className="field" data-autofocus autoCapitalize="characters" value={nr} onChange={e => setNr(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void zapisz() }} aria-label="Nowy numer rejestracyjny" /></label>
    <p className="muted">Zmieni się na wszystkich HDI, WZ i WM tego kursu oraz na CMR z przewoźnikiem. Wydrukowane wcześniej dokumenty trzeba wydrukować jeszcze raz.</p>
    {blad && <div className="note crit" role="alert">{blad}</div>}</Dialog>
}
