import React, { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useAuth } from '@/features/auth/AuthContext'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { planowanieApi, type PlanDzien, type PlanWidok, type PlanWyjazd } from '@/lib/api'
import { Dialog, useApp } from '../shell/context'
import { inneMieso } from '../modules/plan-masowania/model'
import { DoPrzodu } from '../modules/planowanie/DoPrzodu'
import { WyjazdAkcje } from '../modules/planowanie/WyjazdAkcje'
import { akcjeWyjazdu, ddmm, dodajDni, isoDnia, jestCoRobic, kg, paskiMasowania, WAGA, zIso } from '../modules/planowanie/model'
import { ile } from '../data/tekst'
import { Barwa } from './Wyrob'

const DNI = ['Niedziela', 'Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota']
export const pelnyDzien = (iso: string) => `${DNI[zIso(iso).getDay()]} ${ddmm(iso)}`
export const kiedy = (iso: string) => { const d = isoDnia(new Date()); return iso === d ? 'dziś' : iso === dodajDni(d, 1) ? 'jutro' : iso === dodajDni(d, -1) ? 'wczoraj' : '' }
const adres = (ekran: string, iso: string) => `#/${ekran}/${iso}`

/** Pasek dnia: strzałki zmieniają dzień w adresie, bez dokładania kroków do „wstecz”. */
export function PasekDnia({ ekran, dzien }: { ekran: string; dzien: string }) {
  const idz = (n: number) => location.replace(adres(ekran, dodajDni(dzien, n)))
  return <div className="t-dzien" role="group" aria-label="Dzień">
    <button type="button" className="t-ikona" aria-label="Dzień wcześniej" onClick={() => idz(-1)}><ChevronLeft size={22} /></button>
    <span><b>{pelnyDzien(dzien)}</b>{kiedy(dzien) && <small>{kiedy(dzien)}</small>}</span>
    <button type="button" className="t-ikona" aria-label="Dzień później" onClick={() => idz(1)}><ChevronRight size={22} /></button></div>
}

const razem = (a: number, b: number) => (a + b > 0 ? kg(a + b) : '—')

export function Plan() {
  const dzis = isoDnia(new Date())
  const widok = useApi(() => planowanieApi.widok(dzis, 7)), wsk = useApi(() => planowanieApi.wskazniki())
  const [wszystkie, setWszystkie] = useState(false), [przod, setPrzod] = useState(false), { user } = useAuth()
  useNaZywo(['plan', 'zamowienia', 'wyrob'], () => { void widok.refetch(); void wsk.refetch() }, { aktywny: true, minOdstepMs: 3000 })
  const w = widok.data, zag = wsk.data?.zagrozenia ?? []
  if (!w) return <p className={widok.error ? 'pusto zle' : 'pusto'}>{widok.error ? `Nie udało się policzyć planu. ${widok.error}` : 'Liczę plan…'}</p>
  return <>
    <section className="t-p" aria-label="Najbliższe dni"><h2>Najbliższe dni<small>cel masowni {kg(w.ustawienia.celKg)}</small></h2>
      <div className="t-dni-h" aria-hidden="true"><span>Dzień</span><span>Masowanie</span><span>Produkcja</span></div>
      {w.dni.map(d => {
        const czeka = d.masowanieDoZaplanowaniaKg > 0
        return <a key={d.data} className={`t-dni${kiedy(d.data) === 'dziś' ? ' dzis' : ''}${!d.pracuje.masownia && !d.pracuje.produkcja && !d.wyjazdy.length ? ' pusty' : ''}`} href={adres('dzien', d.data)}>
          <span><b>{pelnyDzien(d.data)}</b><small>{[kiedy(d.data), d.wyjazdy.length ? ile(d.wyjazdy.length, 'wyjazd', 'wyjazdy', 'wyjazdów') : ''].filter(Boolean).join(', ') || 'bez wyjazdów'}</small></span>
          <span className="r">{d.pracuje.masownia ? <><b>{razem(d.masowanieZaplanowaneKg, d.masowanieDoZaplanowaniaKg)}</b>{czeka && <em>{d.masowanieSzkicKg > 0 ? 'szkic' : 'do ułożenia'}</em>}</> : <small>wolne</small>}</span>
          <span className="r">{d.pracuje.produkcja ? <><b>{razem(d.produkcjaZaplanowanaKg, d.produkcjaDoZaplanowaniaKg)}</b>{d.produkcjaDoZaplanowaniaKg > 0 && <em>do ułożenia</em>}</> : <small>wolne</small>}</span></a>
      })}
      {user?.role !== 'podglad' && <div className="t-akcje"><button type="button" className="btn" onClick={() => setPrzod(true)}>Produkcja do przodu</button></div>}</section>
    {przod && <DoPrzodu telefon onClose={() => setPrzod(false)} onZmiana={() => { void widok.refetch(); void wsk.refetch() }} />}
    <section className="t-p" aria-label="Zagrożenia"><h2>Zagrożenia{zag.length > 0 && <small>{zag.length}</small>}</h2>
      {!zag.length ? <p className="t-czeka">{wsk.data ? 'Brak. Plan idzie zgodnie z zamówieniami.' : wsk.error ? 'Nie udało się pobrać.' : 'Liczę…'}</p>
        : <ul className="t-zag">{(wszystkie ? zag : zag.slice(0, 5)).map((z, i) => <li key={i}><b style={{ color: WAGA[z.waga]?.kolor }}>{WAGA[z.waga]?.etykieta}</b><span>{z.tekst}</span></li>)}</ul>}
      {zag.length > 5 && <div className="t-akcje"><button type="button" className="btn" onClick={() => setWszystkie(x => !x)}>{wszystkie ? 'Pokaż mniej' : `Pokaż wszystkie (${zag.length})`}</button></div>}</section>
  </>
}

export function DzienPlanu({ dzien }: { dzien: string }) {
  const app = useApp(), { user } = useAuth()
  const res = useApi(() => planowanieApi.widok(dzien, 1), [dzien])
  const [akcje, setAkcje] = useState<PlanWyjazd | null>(null)
  const [pyta, setPyta] = useState(false), [busy, setBusy] = useState(false)
  useNaZywo(['plan', 'zamowienia', 'wyrob'], res.refetch, { aktywny: true, minOdstepMs: 3000 })
  const w: PlanWidok | null = res.data?.od === dzien ? res.data : null, d = w?.dni[0]
  const mozna = user?.role !== 'podglad' && dzien >= isoDnia(new Date())
  const uloz = async () => {
    setBusy(true)
    try {
      const r = await planowanieApi.szkic(dzien)
      app.toast({ kind: 'ok', title: 'Szkic ułożony', detail: `Masowanie ${ddmm(r.dzienMasowania)}, produkcja ${ddmm(r.dzienProdukcji)}. Hala zobaczy go dopiero po zatwierdzeniu.` })
      await res.refetch()
    } catch (e) { app.toast({ kind: 'warn', title: 'Szkic nie powstał', detail: e instanceof Error ? e.message : '' }) } finally { setBusy(false); setPyta(false) }
  }
  return <><PasekDnia ekran="dzien" dzien={dzien} />
    {!w || !d ? <p className={res.error ? 'pusto zle' : 'pusto'}>{res.error ? `Nie udało się policzyć planu. ${res.error}` : 'Liczę plan…'}</p> : <>
      <Masownia d={d} w={w} mozna={mozna} onUloz={() => setPyta(true)} />
      <section className="t-p" aria-label="Produkcja"><h2>Produkcja<b>{d.pracuje.produkcja ? razem(d.produkcjaZaplanowanaKg, d.produkcjaDoZaplanowaniaKg) : 'wolne'}</b></h2>
        {d.pracuje.produkcja && <dl className="t-dane"><div><dt>W planie</dt><dd>{kg(d.produkcjaZaplanowanaKg)}</dd></div>
          {d.produkcjaDoZaplanowaniaKg > 0 && <div><dt>Do ułożenia</dt><dd><em>{kg(d.produkcjaDoZaplanowaniaKg)}</em></dd></div>}
          {d.limitProdukcjiKg != null && <div><dt>Możliwości tego dnia</dt><dd>{kg(d.limitProdukcjiKg)}</dd></div>}</dl>}
        <a className="t-w" href={adres('produkcja', dzien)}><span><b>Plan produkcji</b><small>pozycje, palety, wysłanie na halę</small></span><ChevronRight size={20} aria-hidden="true" /></a></section>
      <Przydzialy w={w} dzien={dzien} />
      {!!d.mieso?.rodzaje.length && <section className="t-p" aria-label="Mięso"><h2>Mięso</h2><dl className="t-dane">{d.mieso.rodzaje.map(r => <div key={r.rodzaj}><dt>{r.nazwa}, potrzeba {kg(r.potrzeba)}</dt>
        <dd>{r.brak > 0 ? d.mieso!.twarde ? <span className="zle">brakuje {kg(r.brak)}</span> : <em>z dostaw {kg(r.brak)}</em> : <span className="dobrze">wystarczy</span>}</dd></div>)}</dl></section>}
      <section className="t-p" aria-label="Wyjazdy"><h2>Wyjazdy</h2>{!d.wyjazdy.length ? <p className="t-czeka">Tego dnia nic nie wyjeżdża</p>
        : d.wyjazdy.map(x => <React.Fragment key={x.orderId}><a className="t-w" href={`#/zamowienie/${encodeURIComponent(x.orderId)}`}><span><b>{x.klient || x.orderNo}</b><small>{x.orderNo}</small>{akcjeWyjazdu(x).map(a => <small key={a.tekst} className={a.ton === 'uwaga' ? 't-uw' : a.ton}>{a.tekst}</small>)}</span><span className="r"><b>{kg(x.kg)}</b></span></a>
          {mozna && jestCoRobic(x) && <div className="t-akcje"><button type="button" className="btn" onClick={() => setAkcje(x)}>Co zrobić?</button></div>}</React.Fragment>)}</section></>}
    {akcje && <WyjazdAkcje w={akcje} data={dzien} onClose={() => setAkcje(null)} onZmiana={() => { void res.refetch() }} />}
    {pyta && d && <Dialog title={`Szkic na ${pelnyDzien(dzien).toLowerCase()}`} onClose={() => setPyta(false)} footer={<><button className="btn" onClick={() => setPyta(false)}>Wróć</button>
      <button className="btn primary" disabled={busy} onClick={() => void uloz()}>{busy ? 'Układam…' : d.masowanieSzkicKg > 0 ? 'Zastąp szkic' : 'Ułóż szkic'}</button></>}>
      <p>System ułoży masowanie ({kg(d.masowanieDoZaplanowaniaKg)} mięsa) i produkcję na następny dzień: pilne, potem białe, potem żółte.</p>
      <p className="muted">Hala nic nie zobaczy, dopóki nie zapiszesz planu masowania i nie wyślesz planu produkcji.</p>
      {d.masowanieSzkicKg > 0 && <p className="note warn">Na ten dzień jest już szkic ({kg(d.masowanieSzkicKg)}). Zostanie zastąpiony.</p>}</Dialog>}
  </>
}

/** Które zamówienia robimy tego dnia, także te bez terminu i „do przodu”. */
function Przydzialy({ w, dzien }: { w: PlanWidok; dzien: string }) {
  const p = w.przydzialy.filter(x => x.dzienMasowania === dzien || x.dzienProdukcji === dzien)
  if (!p.length) return null
  return <section className="t-p" aria-label="Zamówienia w planie"><h2>Zamówienia w planie<small>{p.length}</small></h2>
    {p.map((x, i) => <a key={i} className="t-w" href={`#/zamowienie/${encodeURIComponent(x.orderId)}`}><span><b>{x.klient || x.orderNo}</b><small>{x.recipeName}, {x.wyjazd ? `wyjazd ${ddmm(x.wyjazd)}` : 'bez terminu'}</small>
      <small>masowanie {ddmm(x.dzienMasowania)}, produkcja {ddmm(x.dzienProdukcji)}</small></span><span className="r"><b>{kg(x.kgWyrobu)}</b></span></a>)}</section>
}

function Masownia({ d, w, mozna, onUloz }: { d: PlanDzien; w: PlanWidok; mozna: boolean; onUloz: () => void }) {
  const p = paskiMasowania(d.masowanieZaplanowaneKg, d.masowanieDoZaplanowaniaKg, w.ustawienia.celKg, w.ustawienia.maxKg)
  const wsady = (w.masowanieDnia ?? []).filter(x => x.dzien === d.data)
  return <section className="t-p" aria-label="Masowanie"><h2>Masowanie<b>{d.pracuje.masownia ? razem(d.masowanieZaplanowaneKg, d.masowanieDoZaplanowaniaKg) : 'wolne'}</b></h2>
    {d.pracuje.masownia && <><div className="t-miara"><div className="t-pasek" aria-hidden="true"><i style={{ width: `${p.zaplanowane}%` }} /><i className="czeka" style={{ width: `${p.doZaplanowania}%` }} /></div>
      <small>cel {kg(w.ustawienia.celKg)}{d.ponadCel && <>, <span className="zle">ponad cel</span></>}</small></div>
      <dl className="t-dane"><div><dt>W planie</dt><dd>{kg(d.masowanieZaplanowaneKg)}</dd></div>{d.masowanieDoZaplanowaniaKg > 0 && <div><dt>Do ułożenia</dt><dd><em>{kg(d.masowanieDoZaplanowaniaKg)}</em></dd></div>}</dl>
      {wsady.map(x => <div key={`${x.recipeId}|${x.materialTypeId ?? ''}`} className="t-w"><span><b><Barwa r={x.recipeName} />{x.recipeName}</b>{inneMieso(x) && <small>{inneMieso(x)}</small>}</span><span className="r"><b>{kg(x.kgMiesa)}</b></span></div>)}
      {mozna && d.masowanieDoZaplanowaniaKg > 0 && <div className="t-akcje"><button type="button" className={`btn${d.masowanieSzkicKg > 0 ? '' : ' primary'}`} onClick={onUloz}>{d.masowanieSzkicKg > 0 ? 'Ułóż szkic od nowa' : 'Ułóż szkic planu'}</button></div>}</>}
    <a className="t-w" href={adres('masowanie', d.data)}><span><b>Plan masowania</b><small>{d.masowanieSzkicKg > 0 ? <em>szkic {kg(d.masowanieSzkicKg)} czeka na zatwierdzenie</em> : 'receptury, kolejność, partie mięsa'}</small></span><ChevronRight size={20} aria-hidden="true" /></a>
  </section>
}
