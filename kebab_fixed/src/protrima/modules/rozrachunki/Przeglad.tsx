import React, { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useApp } from '../../shell/context'
import { fakturySubiektApi } from '@/lib/api'
import { dataPl, kwota } from '@/features/rozliczenia/druk'
import { dni, kilogramy, udzialFaktur, walutyPodsumowania, znakSalda, type Filtr, type Kontrahent, type ListaRozliczen, type SumaWaluty } from './model'
import { useZapis } from './wspolne'

/** Data za tydzień jako `31.12` — „powinno wpłynąć do”. */
function zaTydzien(dzis: string): string {
  const [r, m, d] = dzis.split('-').map(Number)
  return dataPl(new Date(Date.UTC(r, m - 1, d + 7)).toISOString().slice(0, 10)).slice(0, 5)
}

/** Kwoty każda w swojej linii — euro i złotówki nigdy się nie sumują. */
function Kwoty({ l, waluty, pole, klasa = '' }: { l: ListaRozliczen; waluty: string[]; pole: (s: SumaWaluty) => number; klasa?: string }) {
  const niezerowe = waluty.filter(w => znakSalda(pole(l.podsumowanie[w])) !== 0)
  if (!niezerowe.length) return <span className="v rr-nic">nic</span>
  return <>{niezerowe.map(w => <span key={w} className={`v${klasa}`}>{kwota(pole(l.podsumowanie[w]), w)}</span>)}</>
}

/** Skąd wzięła się kwota: osobno faktury i WZ, pod sumą. */
function Rozbicie({ l, waluty, pole }: { l: ListaRozliczen; waluty: string[]; pole: 'doZaplaty' | 'poTerminie' }) {
  const wiersz = (nazwa: string, ks: 'fv' | 'wz') => {
    const kw = waluty.filter(w => znakSalda(l.podsumowanie[w][ks][pole]) > 0).map(w => kwota(l.podsumowanie[w][ks][pole], w))
    return <span className="rr-rozb"><span>{nazwa}</span><b className="tnum">{kw.length ? kw.map(k => <span key={k}>{k}</span>) : 'nic'}</b></span>
  }
  return <span className="rr-rozb-w">{wiersz('faktury', 'fv')}{wiersz('WZ', 'wz')}</span>
}

/** Cztery odpowiedzi dla szefa: ile mi są winni, ile po terminie, ile zaraz wpłynie, ile wpłynęło. */
export function Najwazniejsze({ l, dzis, okres }: { l: ListaRozliczen; dzis: string; okres: string }) {
  const waluty = walutyPodsumowania(l)
  if (!waluty.length) return null
  const ilu = l.kontrahenci.filter(k => znakSalda(k.poTerminie) > 0).length
  const nadplaty = waluty.filter(w => znakSalda(l.podsumowanie[w].nadplaty) > 0).map(w => kwota(l.podsumowanie[w].nadplaty, w))
  return (
    <div className="box rr-naj" role="group" aria-label="Sumy rozrachunków">
      <div className="rr-sum">
        <span className="k">Klienci są winni</span>
        <Kwoty l={l} waluty={waluty} pole={s => s.naleznosci} />
        <Rozbicie l={l} waluty={waluty} pole="doZaplaty" />
      </div>
      <div className="rr-sum">
        <span className="k">Z tego po terminie</span>
        <Kwoty l={l} waluty={waluty} pole={s => s.poTerminie} klasa=" crit-ink" />
        {ilu > 0 ? <Rozbicie l={l} waluty={waluty} pole="poTerminie" /> : <span className="s">nikt nie zalega</span>}
      </div>
      <div className="rr-sum">
        <span className="k">Powinno wpłynąć do {zaTydzien(dzis)}</span>
        <Kwoty l={l} waluty={waluty} pole={s => s.do7dni} />
        <span className="s">termin w ciągu 7 dni, bez zaległości</span>
      </div>
      <div className="rr-sum">
        <span className="k">Wpłynęło</span>
        <Kwoty l={l} waluty={waluty} pole={s => s.wplynelo} />
        <span className="s">{okres}</span>
        {nadplaty.length > 0 && <span className="s">nadpłaty klientów: <b className="ok-ink tnum">{nadplaty.join(' i ')}</b></span>}
      </div>
    </div>
  )
}

/** Pasek sprzedaży w wybranym okresie: kilogramy na faktury i na WZ, ich stosunek i obrót. */
export function FakturyIWz({ l, okres }: { l: ListaRozliczen; okres: React.ReactNode }) {
  const waluty = walutyPodsumowania(l)
  const suma = (ks: 'fv' | 'wz') => waluty.reduce((a, w) => a + l.podsumowanie[w][ks].kg, 0)
  const obrot = waluty.filter(w => znakSalda(l.podsumowanie[w].obrot) !== 0).map(w => kwota(l.podsumowanie[w].obrot, w))
  return (
    <section className="box rr-pasek" aria-label="Faktury i WZ w okresie">
      <div className="rr-pasek-o"><h3>Sprzedaż</h3>{okres}</div>
      <Podzial fv={suma('fv')} wz={suma('wz')} />
      <div className="rr-obrot"><span>Obrót brutto</span><b className="tnum">{obrot.length ? obrot.map(o => <span key={o}>{o}</span>) : 'nic'}</b></div>
    </section>
  )
}

/** Stosunek faktur do WZ w kilogramach: pasek i liczby (pasek sam nie niesie treści). */
export function Podzial({ fv, wz }: { fv: number; wz: number }) {
  const u = udzialFaktur(fv, wz)
  const wiersz = (nazwa: string, kg: number, proc: number | null, klasa: string) => (
    <div className="rr-podz-w"><i className={klasa} aria-hidden="true" /><span>{nazwa}</span><b className="tnum">{kilogramy(kg)}</b><span className="tnum rr-podz-p">{proc == null ? '' : `${proc}%`}</span></div>
  )
  return (
    <div className="rr-podz" role="group" aria-label="Kilogramy na faktury i na WZ">
      {u != null && <div className="rr-podz-pas" aria-hidden="true"><i className="fv" style={{ width: `${u}%` }} /><i className="wz" style={{ width: `${100 - u}%` }} /></div>}
      {wiersz('Na faktury', fv, u, 'fv')}
      {wiersz('Na WZ', wz, u == null ? null : 100 - u, 'wz')}
      <div className="rr-podz-w razem"><i /><span>Razem</span><b className="tnum">{kilogramy(fv + wz)}</b><span className="rr-podz-p" /></div>
    </div>
  )
}

/** Jak stare są zaległości — im dalej w dół, tym trudniej je odzyskać. */
export function Wiek({ l }: { l: ListaRozliczen }) {
  const waluty = walutyPodsumowania(l)
  return (
    <section className="box rr-panel" aria-label="Jak stare są zaległości">
      <div className="rr-panel-h"><h3>Jak stare są zaległości</h3></div>
      <dl className="rr-wiek">
        {['do 7 dni', '8–30 dni', 'ponad 30 dni'].map((nazwa, i) => {
          const kw = waluty.filter(w => znakSalda(l.podsumowanie[w].wiek[i]) > 0).map(w => kwota(l.podsumowanie[w].wiek[i], w))
          return <div key={nazwa}><dt>{nazwa}</dt><dd className={`tnum${kw.length ? i === 2 ? ' crit-ink' : '' : ' faint'}`}>{kw.length ? kw.map(k => <span key={k}>{k}</span>) : 'nic'}</dd></div>
        })}
      </dl>
    </section>
  )
}

const ILE_NAZW = 3

/** Co trzeba dziś zrobić, żeby pieniądze się zgadzały. Nazwa klienta otwiera jego kartę. */
export function DoZrobienia({ l, onKlient, onFiltr, onOdswiez }: {
  l: ListaRozliczen; onKlient: (k: Kontrahent) => void; onFiltr: (f: Filtr) => void; onOdswiez: () => void
}) {
  const po = (f: (k: Kontrahent) => boolean) => l.kontrahenci.filter(f)
  const zalega = po(k => znakSalda(k.poTerminie) > 0).sort((a, b) => b.najstarszaDni - a.najstarszaDni)
  const bezKwoty = po(k => k.fvBezKwoty > 0), bezCen = po(k => k.czekaNaCeny > 0), dzwonki = po(k => k.przypomnienie)
  const suma = (lista: Kontrahent[], pole: 'fvBezKwoty' | 'czekaNaCeny') => lista.reduce((a, k) => a + k[pole], 0)
  const nazwy = (lista: Kontrahent[], opis?: (k: Kontrahent) => string, reszta?: Filtr) => (
    <span className="rr-zad-n">
      {lista.slice(0, ILE_NAZW).map(k => <button key={k.id} type="button" className="rr-link" onClick={() => onKlient(k)}>{k.nazwa}{opis ? `, ${opis(k)}` : ''}</button>)}
      {lista.length > ILE_NAZW && (reszta
        ? <button type="button" className="rr-link" onClick={() => onFiltr(reszta)}>i {lista.length - ILE_NAZW} więcej</button>
        : <span className="muted">i {lista.length - ILE_NAZW} więcej</span>)}
    </span>
  )
  const pusto = !zalega.length && !bezKwoty.length && !bezCen.length && !dzwonki.length
  return (
    <section className="box rr-panel rr-zadania" aria-label="Do zrobienia">
      <div className="rr-panel-h"><h3>Do zrobienia</h3></div>
      {pusto && <p className="muted rr-zad-pusto">Nic nie czeka.</p>}
      <ul>
        {zalega.length > 0 && <li><b>Upomnij się o zaległości</b><span className="rr-zad-c crit-ink tnum">{zalega.length}</span>{nazwy(zalega, k => dni(k.najstarszaDni), 'poTerminie')}</li>}
        {dzwonki.length > 0 && <li><b>Przypomnienia na dziś</b><span className="rr-zad-c tnum">{dzwonki.length}</span>{nazwy(dzwonki, undefined, 'przypomnienia')}</li>}
        {bezKwoty.length > 0 && <li><b>Faktury bez kwoty</b><span className="rr-zad-c warn-ink tnum">{suma(bezKwoty, 'fvBezKwoty')}</span>{nazwy(bezKwoty, k => String(k.fvBezKwoty))}
          <ZSubiekta onOdswiez={onOdswiez} /></li>}
        {bezCen.length > 0 && <li><b>WZ bez cen</b><span className="rr-zad-c warn-ink tnum">{suma(bezCen, 'czekaNaCeny')}</span>{nazwy(bezCen, k => String(k.czekaNaCeny))}</li>}
      </ul>
    </section>
  )
}

/** Program przy Subiekcie pyta serwer co 2 s i bierze po 5 faktur — kwoty schodzą się przez chwilę. */
const ODSWIEZ_PO = [6000, 15000, 30000, 60000]

/** Dociąga z Subiekta kwoty faktur, które biuro wystawiło tam samo. */
export function ZSubiekta({ onOdswiez }: { onOdswiez: () => void }) {
  const app = useApp()
  const { busy, blad, zapisz } = useZapis('Nie udało się zapytać Subiekta')
  const [pracuje, setPracuje] = useState(false)
  const zegary = useRef<number[]>([])
  const odswiez = useRef(onOdswiez)
  odswiez.current = onOdswiez
  useEffect(() => () => zegary.current.forEach(z => window.clearTimeout(z)), [])
  const pobierz = () => void zapisz(async () => {
    const w = await fakturySubiektApi.pobierzKwoty()
    if (!w.polaczony) throw new Error('komputer z Subiektem jest wyłączony albo nie ma na nim otwartej PROTRIMY')
    app.toast({ kind: 'ok', title: 'Pobieram kwoty z Subiekta', detail: 'pojawią się same w ciągu minuty' })
    setPracuje(true)
    zegary.current = ODSWIEZ_PO.map((ms, i) => window.setTimeout(() => { odswiez.current(); if (i === ODSWIEZ_PO.length - 1) setPracuje(false) }, ms))
  })
  return (
    <span className="rr-zsub">
      <button type="button" className="btn sm" disabled={busy || pracuje} onClick={pobierz}>
        <RefreshCw size={14} className={pracuje ? 'spin' : undefined} />{pracuje ? 'Pobieram kwoty…' : 'Pobierz kwoty z Subiekta'}</button>
      {blad && <span className="rr-pole-blad" role="alert">{blad}</span>}
    </span>
  )
}
