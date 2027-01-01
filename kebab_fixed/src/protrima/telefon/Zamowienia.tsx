import React, { useEffect, useMemo, useState } from 'react'
import { orderPalletsApi, type CzescKartonu, type OrderPallet } from '@/lib/api'
import { BUCKET_LABEL, computeMetrics, dueText, etapZamowienia, isClosed, kg, lineMissing, num, palletKg, PALLET_STATUS, type Bucket, type Line, type Metrics, type Order } from '../data/model'
import { useOrders } from '../data/store'
import { ile } from '../data/tekst'
import { PozycjePalety, Rodzaj, Tuleja } from '../modules/orders/tabs/KafelPalety'
import { pctPokrycia, poziomPokrycia } from '../ui/Meters'
import { useAuth } from '@/features/auth/AuthContext'
import { kluczPrzed } from '../modules/wysylki/kurs'
import { adresWyjazdu } from './Wyjazdy'
import { Barwa } from './Wyrob'
import { Kartka } from './Kartka'
import { DokumentyZamowienia } from './DokumentyZamowienia'

const KOLEJNOSC: Bucket[] = ['overdue', 'today', 'tomorrow', 'week', 'later', 'nodate', 'closed']
const FILTRY = [['otwarte', 'Otwarte'], ['braki', 'Z brakami'], ['zamkniete', 'Zakończone']] as const
type FiltrListy = typeof FILTRY[number][0]
const MAKS = 60
const bezOgonkow = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l')

export function ListaZamowien() {
  const { orders, loading } = useOrders()
  const [filtr, setFiltr] = useState<FiltrListy>('otwarte'), [szukaj, setSzukaj] = useState('')
  const lista = useMemo(() => {
    const q = bezOgonkow(szukaj.trim())
    return orders.filter(o => o.status !== 'cancelled').map(o => ({ o, m: computeMetrics(o) }))
      .filter(({ o, m }) => filtr === 'zamkniete' ? isClosed(o) : !isClosed(o) && (filtr !== 'braki' || (m.missingKg > 0 && o.status !== 'draft')))
      .filter(({ o }) => !q || bezOgonkow(`${o.no} ${o.client.name}`).includes(q))
      .sort((a, b) => filtr === 'zamkniete' ? (b.o.delivery ?? b.o.orderDate).getTime() - (a.o.delivery ?? a.o.orderDate).getTime()
        : (a.o.delivery?.getTime() ?? Infinity) - (b.o.delivery?.getTime() ?? Infinity) || a.o.no.localeCompare(b.o.no, 'pl'))
  }, [orders, filtr, szukaj])
  const widac = lista.slice(0, MAKS)
  return <>
    <input className="t-szukaj" type="search" placeholder="Klient albo numer" aria-label="Szukaj zamówienia" value={szukaj} onChange={e => setSzukaj(e.target.value)} />
    <div className="t-filtry" role="group" aria-label="Które zamówienia">{FILTRY.map(([k, n]) => <button type="button" key={k} aria-pressed={filtr === k} onClick={() => setFiltr(k)}>{n}</button>)}</div>
    {loading && !orders.length ? <p className="t-czeka">Wczytuję zamówienia…</p> : !lista.length ? <p className="t-czeka">Brak takich zamówień</p>
      : KOLEJNOSC.map(b => { const g = widac.filter(x => x.m.bucket === b); return g.length > 0 && (
        <section key={b} className="t-p t-karty"><h2 className={b === 'overdue' ? 'zle' : ''}>{BUCKET_LABEL[b]}<small>{kg(g.reduce((a, x) => a + x.m.orderedKg, 0))}</small></h2>{g.map(({ o, m }) => <Wiersz key={o.id} o={o} m={m} />)}</section>) })}
    {lista.length > MAKS && <p className="t-czeka">Pokazuję {MAKS} z {lista.length}. Wpisz klienta albo numer, żeby zawęzić.</p>}
  </>
}

function Wiersz({ o, m }: { o: Order; m: Metrics }) {
  const e = etapZamowienia(o, m), otwarte = !isClosed(o), brak = otwarte && o.status !== 'draft' && m.missingKg > 0
  return <a className="t-zam" href={`#/zamowienie/${encodeURIComponent(o.id)}`}>
    <Kartka d={o.delivery} zle={m.bucket === 'overdue'} />
    <span className="t-zam-t"><span className="t-l"><b className="t-nazwa">{o.client.name}{o.doPrzodu && <small className="t-przod">do przodu</small>}</b><b className="nw">{kg(m.orderedKg)}</b></span>
      <small>{o.no}{e.tekst !== 'Potwierdzone' && `, ${e.tekst.toLowerCase()}`}{e.szczegol ? `, ${e.szczegol}` : ''}</small>
      {otwarte && <span className="t-zam-p"><span className="t-pasek" aria-hidden="true"><i className={poziomPokrycia(m.coverPct)} style={{ width: `${Math.min(100, m.coverPct)}%` }} /></span><b>{pctPokrycia(m.coverPct)}%</b></span>}
      {brak ? <em>brakuje {num(m.missingQty)} szt., {kg(m.missingKg)}</em> : otwarte && o.status !== 'draft' && <small className="dobrze">wyrób kompletny</small>}</span>
  </a>
}

export function Zamowienie({ id }: { id: string }) {
  const { byId, loading } = useOrders()
  const { user } = useAuth()
  const o = byId(id)
  if (!o) return <p className="t-czeka">{loading ? 'Wczytuję…' : 'Nie ma takiego zamówienia'}</p>
  const m = computeMetrics(o), e = etapZamowienia(o, m)
  return <>
    <section className="t-p t-glowka"><b className="t-klient">{o.client.name}</b>
      <p>{e.tekst}{e.szczegol ? `, ${e.szczegol}` : ''}</p>
      {!isClosed(o) && <p className={m.bucket === 'overdue' ? 'zle' : ''}>Wyjazd: {dueText(o)}</p>}
      <dl><div><dt>Zamówiono</dt><dd>{kg(m.orderedKg)}</dd></div><div><dt>Pokrycie</dt><dd className={poziomPokrycia(m.coverPct)}>{pctPokrycia(m.coverPct)}%</dd></div><div><dt>Brakuje</dt><dd>{m.missingKg && !isClosed(o) ? kg(m.missingKg) : '0 kg'}</dd></div></dl>
      {o.notes && <p className="t-uwagi">{o.notes}</p>}
      {!isClosed(o) && o.status !== 'draft' && <a className="t-glowny" href={adresWyjazdu(kluczPrzed(o.id))}>{user?.role === 'podglad' ? 'Dokumenty wyjazdu' : 'Przygotuj do wyjazdu'}</a>}</section>
    {o.status !== 'draft' && <DokumentyZamowienia o={o} />}
    <section className="t-p" aria-label="Pozycje"><h2>Pozycje<small>{ile(o.lines.length, 'pozycja', 'pozycje', 'pozycji')}, {num(m.orderedQty)} szt.</small></h2>
      {o.lines.map(l => <Pozycja key={l.id} l={l} zamkniete={isClosed(o)} />)}</section>
    <Palety o={o} />
  </>
}

function Pozycja({ l, zamkniete }: { l: Line; zamkniete: boolean }) {
  const brak = zamkniete ? 0 : lineMissing(l)
  return <div className="t-poz"><span className="t-l"><b><Barwa r={l.recipe} />{l.recipe}</b><b className="nw">{kg(l.qty * l.kgPerUnit)}</b></span>
    <span className="t-ile">{num(l.qty)} szt. po {l.kgPerUnit.toLocaleString('pl-PL')} kg</span>
    <span className="t-tagi"><Rodzaj p={l.product} /><Tuleja n={l.packaging} />{l.usluga && <span className="tul">usługa</span>}</span>
    {!zamkniete && <small>{brak ? <em>brakuje {num(brak)} z {num(l.qty)} szt.</em> : <span className="dobrze">komplet</span>}</small>}</div>
}

/** „BETA 9 szt.” — kto jeszcze ma sztuki w tym samym kartonie. */
const wspolnyZ = (id?: string, czesci?: CzescKartonu[]) => (czesci ?? []).filter(c => c.palletId !== id).map(c => `${c.clientName} ${c.qty} szt.`).join(', ')

function Palety({ o }: { o: Order }) {
  // Palety zamkniętych zamówień nie są w odświeżaniu programu — doczytujemy je tu, jak w biurze.
  const zamkniete = isClosed(o)
  const [stare, setStare] = useState<OrderPallet[] | null | 'blad'>(null)
  useEffect(() => {
    if (!zamkniete) return
    let zywe = true
    setStare(null)
    orderPalletsApi.list(o.id).then(p => { if (zywe) setStare(p) }).catch(() => { if (zywe) setStare('blad') })
    return () => { zywe = false }
  }, [o.id, zamkniete])
  if (zamkniete && stare === null) return <p className="t-czeka">Wczytuję palety…</p>
  if (stare === 'blad') return <p className="t-czeka">Nie udało się wczytać palet</p>
  const palety = zamkniete
    ? (stare ?? []).map(p => {
      const items = p.items.filter(i => i.qty > 0)
      return { no: p.palletNo, carton: p.cartonNo, wspolnyZ: wspolnyZ(p.id, p.wspolny), stan: p.loadedAt || p.status === 'loaded' ? 'Wydana' : 'Nie załadowano', kg: items.reduce((a, i) => a + i.qty * (i.kgPerUnit || 0), 0),
        pozycje: items.map(i => ({ qty: i.qty, wyrob: { kgPerUnit: i.kgPerUnit || 0, receptura: i.recipeName || i.productTypeName || '—', rodzaj: i.recipeName ? i.productTypeName : undefined, tuleja: i.packagingName || undefined } })) }
    }).filter(p => p.pozycje.length)
    : o.pallets.map(p => ({ no: p.no, carton: p.carton, wspolnyZ: wspolnyZ(p.id, p.wspolny), stan: PALLET_STATUS[p.status], kg: palletKg(o, p),
      pozycje: p.items.map(i => { const l = o.lines.find(x => x.id === i.lineId); return { qty: i.qty, wyrob: l && { kgPerUnit: l.kgPerUnit, receptura: l.recipe, rodzaj: l.product, tuleja: l.packaging } } }) }))
  if (!palety.length) return <p className="t-czeka">Palety nierozpisane</p>
  return <section aria-label="Palety"><h2 className="t-sek">Palety<small>{palety.length}</small></h2>
    {palety.sort((a, b) => a.no - b.no).map(p => <article key={p.no} className="t-p pal"><div className="t-l"><b className="pno">Paleta {p.no}</b><small>{p.carton}</small></div>
      <PozycjePalety pozycje={p.pozycje} />{p.wspolnyZ && <p className="pal-wsp"><b>Wspólny karton</b><span>{p.wspolnyZ}</span></p>}<div className="t-l t-stopka"><span>{p.stan}</span><b>{kg(p.kg)}</b></div></article>)}</section>
}
