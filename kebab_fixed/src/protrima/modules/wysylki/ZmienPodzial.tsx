import React, { useEffect, useRef, useState } from 'react'
import { Pencil } from 'lucide-react'
import { podzialApi, type PoZmianie, type StanPodzialu } from '@/lib/api'
import { Dialog, useApp } from '../../shell/context'
import { kg } from '../../data/model'
import { FlagIcon } from '../../ui/Glyphs'
import { Kolko } from '../../ui/Praca'
import { CenyNaWz } from './CenyNaWz'
import { FakturaOdbiorcy, type Faktury } from './FakturaSubiekt'
import { PodzialPozycji } from './PodzialPozycji'
import { bezCenyNaWz, calosc, doPola, dzieliPozycje, kgNaFakture, kgNaWz, kgSprzedazy, PUSTA_DECYZJA, tylkoUsluga, uklad, wpiszKg, zamowieniaDoWystawienia, zeSztuk, type Decyzja, type PozycjaKursu } from './kurs'
import { useRozklad } from './usePapieryKursu'

const tekst = (e: unknown, inaczej: string) => (e instanceof Error ? e.message : inaczej)
const FAKTURA_W_DRODZE = ['czeka', 'w_toku', 'do_sprawdzenia', 'blad']

export const mozeZmienicPodzial = (p: PozycjaKursu) => p.wz_status === 'wystawiony' && !tylkoUsluga(p)

/**
 * Klient zmienił zdanie po wystawieniu papierów (właściciel 28.12.2026: „możliwość edycji hurtowo
 * wszystkich dokumentów”). Jedno okno zmienia WZ, HDI i CMR naraz, pod tymi samymi numerami;
 * faktury nie da się zmienić, więc starą biuro koryguje do zera, a nowa powstaje obok.
 */
export function ZmienPodzialDialog({ p, kursId, onClose, onZmiana }: { p: PozycjaKursu; kursId: string; onClose: () => void; onZmiana: () => Promise<void> }) {
  const [stan, setStan] = useState<StanPodzialu | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  useEffect(() => { podzialApi.stan(kursId, p.order_id).then(setStan).catch(e => setBlad(tekst(e, 'Nie udało się wczytać podziału'))) }, [kursId, p.order_id])
  const przeszkoda = blad ?? stan?.przeszkoda ?? (stan && !stan.linie.length ? 'Tych papierów nie da się tu zmienić, bo powstały w starszej wersji programu.' : null)
  if (stan && !przeszkoda) return <Okno p={{ ...p, linie: stan.linie, cennik: stan.cennik, kg_zaladowane: stan.kg, kg_usluga: 0, wz_status: 'do_wystawienia' }} stan={stan} kursId={kursId} onClose={onClose} onZmiana={onZmiana} />
  return <Dialog title={`Zmień podział: ${p.client_name ?? ''}`} icon={<Pencil size={20} />} onClose={onClose} footer={<button type="button" className="btn" onClick={onClose} data-autofocus>Zamknij</button>}>
    {przeszkoda ? <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{przeszkoda}</div></div> : <p className="muted praca-linia" role="status"><Kolko maly />Wczytuję papiery…</p>}</Dialog>
}

function Okno({ p, stan, kursId, onClose, onZmiana }: { p: PozycjaKursu; stan: StanPodzialu; kursId: string; onClose: () => void; onZmiana: () => Promise<void> }) {
  const app = useApp()
  const teraz = Object.fromEntries(stan.linie.map(l => [l.id, l.qty_invoice ?? 0]))
  const [d, setD] = useState<Decyzja>(() => zeSztuk(p, PUSTA_DECYZJA, teraz))
  const [korekta, setKorekta] = useState(false), [pisze, setPisze] = useState(false)
  const [blad, setBlad] = useState<string | null>(null), [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const { sztuki, blad: bladRozkladu, ponow } = useRozklad(p, d, setD, kursId)
  const kto = p.client_name ?? '', u = uklad(p, d), dzieli = dzieliPozycje(p, d), fv = kgNaFakture(p, d), wz = kgNaWz(p, d)
  const wynik = zamowieniaDoWystawienia({ id: kursId, plate: '', finished_at: null, printed_at: null, pozycje: [p] }, { [p.order_id]: d })
  const nowe = d.szt ?? Object.fromEntries(stan.linie.map(l => [l.id, u === 'fv' ? l.qty : 0]))
  const bezZmian = stan.linie.every(l => (nowe[l.id] ?? 0) === teraz[l.id])
  const bezCen = bezCenyNaWz(p, d)
  const mozna = !('blad' in wynik) && !bezZmian && (!stan.faktura || korekta)
  const zmien = async () => {
    if (!mozna || 'blad' in wynik || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      await podzialApi.zmien(kursId, wynik.orders[0], korekta)
      app.toast({ kind: 'ok', title: `Zmieniono papiery: ${kto}`, detail: 'Numery zostały te same. Wydrukuj papiery jeszcze raz.' })
      await onZmiana().catch(() => undefined)
      onClose()
    } catch (e) { setBlad(tekst(e, 'Nie udało się zmienić podziału')); lock.current = false; setBusy(false) }
  }
  const pole = (co: 'fv' | 'wz', n: number, wpis: string) => <label className="fld"><span className="label">{co === 'fv' ? 'Na fakturę' : 'Na WZ'}</span>
    <span className="ko-in"><input className="field num" inputMode="decimal" value={!pisze && d.szt ? doPola(n) : wpis} onFocus={e => { setPisze(true); e.currentTarget.select() }} onBlur={() => setPisze(false)}
      onChange={e => setD(wpiszKg(p, d, co, e.target.value))} aria-label={`kg na ${co === 'fv' ? 'fakturę' : 'WZ'}, ${kto}`} /><span className="unit">kg</span></span></label>
  return (
    <Dialog title={`Zmień podział: ${kto}`} icon={<Pencil size={20} />} onClose={() => { if (!busy) onClose() }}
      footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>Wróć</button><button type="button" className="btn primary" disabled={!mozna || busy} onClick={() => void zmien()}>{busy ? 'Zmieniam…' : 'Zmień dokumenty'}</button></>}>
      <div className="zpd">
        <p className="muted">Wyjechało {kg(kgSprzedazy(p))}. Teraz na papierach: faktura {kg(stan.kg_fv)}, WZ {kg(stan.kg - stan.kg_fv)}.</p>
        <fieldset className="ko-fs zpd-kg" disabled={busy}>
          <div className="seg" role="group" aria-label={`Faktura i WZ, ${kto}`}>
            <button type="button" aria-pressed={u === 'fv' && !dzieli} onClick={() => setD(calosc(p, d, 'fv'))}>Faktura</button>
            <button type="button" aria-pressed={u === 'podzial' || dzieli} onClick={() => { if (u !== 'podzial' && !dzieli) setD(wpiszKg(p, d, 'fv', String(Math.round(kgSprzedazy(p) / 2)))) }}>Podział</button>
            <button type="button" aria-pressed={u === 'wz' && !dzieli} onClick={() => setD(calosc(p, d, 'wz'))}>WZ</button></div>
          {(u === 'podzial' || dzieli) && <>{pole('fv', fv, d.kgFv)}{pole('wz', wz, d.kgWz)}</>}
        </fieldset>
        {dzieli && <PodzialPozycji p={p} d={d} zmien={setD} sztuki={d.szt ?? sztuki} zamkniete={busy} />}
        {bladRozkladu && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{bladRozkladu} <button type="button" className="btn sm" onClick={ponow}>Przelicz ponownie</button></div></div>}
        <CenyNaWz p={p} d={d} zmien={setD} zablokowane={busy} />
        {'blad' in wynik ? <p className="muted">{wynik.blad}</p> : bezZmian ? <p className="muted">Zmień kilogramy albo pozycje, żeby poprawić dokumenty.</p> : <div className="zpd-co">
          <b>Zmienią się od razu, pod tymi samymi numerami:</b>
          <span>{[u !== 'fv' && 'WZ', u !== 'wz' && 'HDI do faktury', u !== 'wz' && 'CMR do faktury', 'rozrachunki klienta'].filter(Boolean).join(', ')}</span>
          {u === 'fv' && !!stan.wz && <span>WZ {stan.wz.number.replace(/^WZ\//, '')} zostanie anulowany.</span>}
          {u === 'wz' && stan.kg_fv > 0 && <span>HDI i CMR do faktury zostaną anulowane.</span>}
          <span className="muted">WM i stan magazynu zostają bez zmian. Stare wydruki wyrzuć i wydrukuj papiery jeszcze raz.</span></div>}
        {bezCen.length > 0 && !bezZmian && <div className="note warn"><FlagIcon level="warn" size={15} /><div>WZ wyjdzie bez ceny: {bezCen.join(', ')}.</div></div>}
        {!!stan.faktura && !bezZmian && <label className="ko-chk zpd-kor"><input type="checkbox" className="cbx" checked={korekta} disabled={busy} onChange={e => setKorekta(e.target.checked)} />
          <span>Fakturę <b>{stan.faktura}</b> koryguję do zera w Subiekcie. PROTRIMA tego nie zrobi.{u !== 'wz' && ' Nową fakturę wystawisz po zmianie papierów.'}</span></label>}
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      </div>
    </Dialog>
  )
}

/** Przy odbiorcy po zmianie podziału: co skorygować i nowa faktura (z Subiekta albo numer wpisany ręcznie). */
export function PoZmianiePodzialu({ z, p, kursId, faktury, onZmiana }: { z?: PoZmianie; p: PozycjaKursu; kursId: string; faktury: Faktury; onZmiana: () => void }) {
  const [numer, setNumer] = useState(''), [blad, setBlad] = useState<string | null>(null), [busy, setBusy] = useState(false)
  if (!z || (!z.czeka && !z.stare.length)) return null
  const stare = z.stare.join(', ')
  if (!z.czeka) return <span className="zpd-po muted">Do korekty do zera w Subiekcie: {stare}</span>
  const faktura = faktury.lista.find(f => f.orderId === p.order_id && FAKTURA_W_DRODZE.includes(f.status))
  const trwa = !!faktura && faktura.status !== 'blad'
  const zapisz = () => { setBusy(true); setBlad(null); podzialApi.numer(kursId, p.order_id, numer.trim()).then(() => { setNumer(''); onZmiana() }).catch(e => setBlad(tekst(e, 'Nie zapisano numeru'))).finally(() => setBusy(false)) }
  return (
    <div className="zpd-po czeka" role="group" aria-label={`Nowa faktura, ${p.client_name ?? ''}`}>
      <span><b>Wystaw nową fakturę na {kg(z.kg)}.</b>{stare && ` ${stare} skoryguj do zera w Subiekcie.`}</span>
      <div className="row-wrap">
        <FakturaOdbiorcy kursId={kursId} orderId={p.order_id} klient={p.client_name ?? ''} celKg={z.kg} szt={z.szt} faktura={faktura} faktury={faktury} />
        {!trwa && <><input className="field" value={numer} placeholder="albo wpisz numer" onChange={e => setNumer(e.target.value)} aria-label={`Numer nowej faktury, ${p.client_name ?? ''}`} />
          <button type="button" className="btn sm" disabled={busy || !numer.trim()} onClick={zapisz}>Zapisz numer</button></>}
      </div>
      {blad && <div className="note crit" role="alert">{blad}</div>}
    </div>
  )
}
