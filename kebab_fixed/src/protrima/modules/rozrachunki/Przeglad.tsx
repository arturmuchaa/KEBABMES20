import React, { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useApp } from '../../shell/context'
import { fakturySubiektApi } from '@/lib/api'
import { dataPl, kwota } from '@/features/rozliczenia/druk'
import { dni, jestDlugWWalucie, kilogramy, podpisKursu, udzialFaktur, walutyPodsumowania, znakSalda, type Filtr, type Kontrahent, type ListaRozliczen, type SumaWaluty } from './model'
import { useZapis } from './wspolne'

/** Data za tydzień jako `31.12` — „powinno wpłynąć do”. */
function zaTydzien(dzis: string): string {
  const [r, m, d] = dzis.split('-').map(Number)
  return dataPl(new Date(Date.UTC(r, m - 1, d + 7)).toISOString().slice(0, 10)).slice(0, 5)
}

const WALUTA_SLOWNIE: Record<string, string> = { EUR: 'w euro', PLN: 'w złotówkach' }
/** „w euro”, „w złotówkach” — dwie kwoty obok siebie mają być dwiema grupami klientów, a nie przeliczeniem jednej. */
const wWalucie = (w: string) => WALUTA_SLOWNIE[w] ?? `w ${w}`

/**
 * Cztery odpowiedzi dla szefa: ile mi są winni, ile po terminie, ile zaraz wpłynie, ile wpłynęło.
 * Każda waluta to osobny, podpisany wiersz ze swoimi klientami.
 */
export function Najwazniejsze({ l, dzis, okres }: { l: ListaRozliczen; dzis: string; okres: string }) {
  const waluty = walutyPodsumowania(l)
  if (!waluty.length) return null
  const ilu = (w: string) => l.kontrahenci.filter(k => k.waluta === w && k.winien > 0).length
  const kw = (x: number, w: string, klasa = '') => (znakSalda(x) !== 0 ? <span className={`v${klasa}`}>{kwota(x, w)}</span> : <span className="v rr-nic">nic</span>)
  const rozbicie = (s: SumaWaluty, pole: 'doZaplaty' | 'poTerminie', w: string) => (
    <span className="s">faktury <b>{znakSalda(s.fv[pole]) > 0 ? kwota(s.fv[pole], w) : 'nic'}</b><i /> WZ <b>{znakSalda(s.wz[pole]) > 0 ? kwota(s.wz[pole], w) : 'nic'}</b></span>
  )
  return (
    <div className="box rr-sumyw">
      <table aria-label="Sumy rozrachunków">
        <thead><tr>
          <td />
          <th scope="col">Są winni</th><th scope="col">Z tego po terminie</th>
          <th scope="col">Powinno wpłynąć do {zaTydzien(dzis)}</th><th scope="col">Wpłynęło <span className="rr-okr">{okres}</span></th>
        </tr></thead>
        <tbody>
          {waluty.map(w => {
            const s = l.podsumowanie[w]
            return (
              <tr key={w} data-waluta={w}>
                <th scope="row">Klienci {wWalucie(w)}<span className="s">z długiem: {ilu(w)}</span></th>
                <td>{kw(s.naleznosci, w)}{znakSalda(s.naleznosci) > 0 && rozbicie(s, 'doZaplaty', w)}</td>
                <td>{kw(s.poTerminie, w, ' crit-ink')}{znakSalda(s.poTerminie) > 0 && rozbicie(s, 'poTerminie', w)}</td>
                <td>{kw(s.do7dni, w)}</td>
                <td>{kw(s.wplynelo, w)}{znakSalda(s.nadplaty) > 0 && <span className="s">nadpłaty <b className="ok-ink">{kwota(s.nadplaty, w)}</b></span>}</td>
              </tr>
            )
          })}
        </tbody>
        {jestDlugWWalucie(l) && <tfoot><RazemWZlotowkach l={l} /></tfoot>}
      </table>
    </div>
  )
}

/** Wszystko razem w złotówkach po kursie NBP — jedna liczba dla szefa, wyraźnie jako przeliczenie. */
function RazemWZlotowkach({ l }: { l: ListaRozliczen }) {
  const { naleznosci, poTerminie, kurs } = l.razemPln
  return (
    <tr>
      <th scope="row">Razem w przeliczeniu na złotówki</th>
      {naleznosci == null || poTerminie == null || !kurs
        ? <td colSpan={4}><span className="s">Kurs NBP jest teraz niedostępny, więc nie da się przeliczyć euro.</span></td>
        : <><td><span className="v">{kwota(naleznosci, 'PLN')}</span></td><td><span className={`v${znakSalda(poTerminie) > 0 ? ' crit-ink' : ''}`}>{kwota(poTerminie, 'PLN')}</span></td>
          <td colSpan={2}><span className="s">Euro przeliczone na złotówki,<br />{podpisKursu(kurs)}</span></td></>}
    </tr>
  )
}

/** Pasek sprzedaży w wybranym okresie: kilogramy na faktury i na WZ, ich stosunek i obrót. */
export function FakturyIWz({ l, okres }: { l: ListaRozliczen; okres: React.ReactNode }) {
  const waluty = walutyPodsumowania(l)
  const suma = (ks: 'fv' | 'wz') => waluty.reduce((a, w) => a + l.podsumowanie[w][ks].kg, 0)
  const obrot = waluty.filter(w => znakSalda(l.podsumowanie[w].obrot) !== 0).map(w => [wWalucie(w), kwota(l.podsumowanie[w].obrot, w)])
  return (
    <section className="box rr-pasek" aria-label="Faktury i WZ w okresie">
      <div className="rr-pasek-o"><h3>Sprzedaż</h3>{okres}</div>
      <Podzial fv={suma('fv')} wz={suma('wz')} />
      <div className="rr-obrot"><span>Obrót brutto</span>
        {obrot.length ? obrot.map(([w, o]) => <span key={w} className="rr-obrot-w"><span>{w}</span><b className="tnum">{o}</b></span>) : <b>nic</b>}</div>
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
      <table className="rr-wiek">
        <thead><tr><th scope="col">Po terminie</th>{waluty.map(w => <th key={w} scope="col">{wWalucie(w)}</th>)}</tr></thead>
        <tbody>
          {['do 7 dni', '8–30 dni', 'ponad 30 dni'].map((nazwa, i) => (
            <tr key={nazwa}><th scope="row">{nazwa}</th>{waluty.map(w => {
              const x = l.podsumowanie[w].wiek[i]
              return <td key={w} className={`tnum${znakSalda(x) > 0 ? i === 2 ? ' crit-ink' : '' : ' faint'}`}>{znakSalda(x) > 0 ? kwota(x, w) : 'nic'}</td>
            })}</tr>
          ))}
        </tbody>
      </table>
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
