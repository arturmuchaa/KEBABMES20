import React, { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-react'
import { fmtDay, isClosed, kg, num } from '../data/model'
import { posKg, type StockPos } from '../data/stock'
import { useOrders } from '../data/store'
import { ile } from '../data/tekst'
import { Rodzaj, Tuleja } from '../modules/orders/tabs/KafelPalety'
import { kluczPrzed } from '../modules/wysylki/kurs'
import { Dialog } from '../shell/context'
import { barwa, filtrujWyrob, opcje, ulozWyrob, waga, wolna, WOLNE, type Cecha, type Filtry, type Grupuj, type Ktore, type Sortuj, type WierszWyrobu } from './wyrobLista'
import { adresWyjazdu } from './Wyjazdy'

const GRUPY: [Grupuj, string][] = [['receptura', 'receptury'], ['klient', 'klienta'], ['waga', 'wagi sztuki'], ['rodzaj', 'rodzaju'], ['data', 'dnia produkcji']]
const SORTY: [Sortuj, string][] = [['waga', 'waga sztuki'], ['kg', 'najwięcej kg'], ['szt', 'najwięcej sztuk'], ['stare', 'najstarsze']]
const KTORE: [Ktore, string][] = [['wszystko', 'Wszystko'], ['wolne', 'Wolne'], ['zajete', 'Dla zamówień']]
const CECHY: [Cecha, string][] = [['receptura', 'Receptura'], ['rodzaj', 'Rodzaj'], ['waga', 'Waga sztuki'], ['tuleja', 'Tuleja'], ['klient', 'Klient']]

/** Ostatni układ listy zostaje na tym telefonie; filtry zaczynają zawsze od zera, żeby nic nie znikało po cichu. */
function useZapamietany<T extends string>(klucz: string, dozwolone: [T, string][], start: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => { try { const x = localStorage.getItem(klucz) as T; return dozwolone.some(([k]) => k === x) ? x : start } catch { return start } })
  return [v, x => { setV(x); try { localStorage.setItem(klucz, x) } catch { /* prywatne okno */ } }]
}

export const Barwa = ({ r }: { r: string }) => <i className={`t-barwa ${barwa(r)}`} aria-hidden="true" />
const dzienPl = (iso: string) => /^\d{4}-/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso

export function Wyrob() {
  const { stock, loading } = useOrders()
  const [ktore, setKtore] = useState<Ktore>('wszystko'), [f, setF] = useState<Filtry>({}), [szukaj, setSzukaj] = useState('')
  const [g, setG] = useZapamietany<Grupuj>('telefon.wyrob.grupy', GRUPY, 'receptura'), [s, setS] = useZapamietany<Sortuj>('telefon.wyrob.sort', SORTY, 'waga')
  const [okno, setOkno] = useState(false), [wiersz, setWiersz] = useState<WierszWyrobu | null>(null), [zwiniete, setZwiniete] = useState<Set<string>>(new Set())
  const wynik = useMemo(() => filtrujWyrob(stock, ktore, f, szukaj), [stock, ktore, f, szukaj])
  const grupy = useMemo(() => ulozWyrob(wynik, g, s), [wynik, g, s])
  const ileKg = (k: Ktore) => filtrujWyrob(stock, k, f, szukaj).reduce((a, p) => a + posKg(p), 0)
  const wybrane = CECHY.flatMap(([c]) => (f[c] ?? []).map(v => ({ c, v })))
  const przelacz = (c: Cecha, v: string) => setF(x => ({ ...x, [c]: x[c]?.includes(v) ? x[c]!.filter(y => y !== v) : [...(x[c] ?? []), v] }))
  if (!stock.some(p => p.qty > 0)) return <p className="t-czeka">{loading ? 'Wczytuję…' : 'Magazyn wyrobu jest pusty'}</p>
  const szt = wynik.reduce((a, p) => a + p.qty, 0)
  return <>
    <div className="t-stan" role="group" aria-label="Które sztuki">{KTORE.map(([k, n]) => <button type="button" key={k} aria-pressed={ktore === k} onClick={() => setKtore(k)}><span>{n}</span><b>{kg(ileKg(k))}</b></button>)}</div>
    <div className="t-narzedzia">
      <input className="t-szukaj" type="search" placeholder="Receptura, klient, partia, karton" aria-label="Szukaj wyrobu" value={szukaj} onChange={e => setSzukaj(e.target.value)} />
      <button type="button" className={`btn${wybrane.length ? ' jest' : ''}`} onClick={() => setOkno(true)}><SlidersHorizontal size={18} aria-hidden="true" />Filtry{wybrane.length ? ` (${wybrane.length})` : ''}</button></div>
    <div className="t-dwa t-uklad"><label>Grupuj według<select className="field" value={g} onChange={e => { setG(e.target.value as Grupuj); setZwiniete(new Set()) }}>{GRUPY.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
      <label>Kolejność<select className="field" value={s} onChange={e => setS(e.target.value as Sortuj)}>{SORTY.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label></div>
    {wybrane.length > 0 && <div className="t-wybrane">{wybrane.map(({ c, v }) => <button type="button" key={c + v} onClick={() => przelacz(c, v)} aria-label={`Usuń filtr ${v}`}>{v}<span aria-hidden="true">✕</span></button>)}<button type="button" className="czysc" onClick={() => setF({})}>Wyczyść</button></div>}
    {!grupy.length ? <p className="t-czeka">Nic nie pasuje do filtrów</p> : grupy.map(x => {
      const otwarta = !zwiniete.has(x.klucz), tytul = g === 'data' ? dzienPl(x.klucz) : x.klucz
      return <section key={x.klucz} className="t-p" aria-label={tytul}>
        <h2><button type="button" className="t-grupa" aria-expanded={otwarta} onClick={() => setZwiniete(z => { const n = new Set(z); if (!n.delete(x.klucz)) n.add(x.klucz); return n })}>
          <span>{g === 'receptura' && <Barwa r={x.klucz} />}{tytul}<ChevronDown size={18} aria-hidden="true" /></span><span className="r"><b>{kg(x.kg)}</b><small>{num(x.szt)} szt.</small></span></button></h2>
        {otwarta && x.wiersze.map(w => <button type="button" key={w.klucz} className="t-w t-szt" onClick={() => setWiersz(w)}>
          <b className="t-waga">{waga(w.p.kgPerUnit)}</b>
          <span>{g !== 'receptura' && <strong><Barwa r={w.p.recipe} />{w.p.recipe}</strong>}<span className="t-tagi"><Rodzaj p={w.p.product} /><Tuleja n={w.p.packaging} /></span>
            {g !== 'klient' && ktore !== 'wolne' && w.wolne > 0 && <small className="dobrze">{w.wolne === w.szt ? 'wolne' : `wolne ${num(w.wolne)} szt.`}</small>}</span>
          <span className="r"><b>{num(w.szt)} szt.</b><small>{kg(w.kg)}</small></span></button>)}</section> })}
    {grupy.length > 0 && <p className="t-razem">Razem {num(szt)} szt., {kg(wynik.reduce((a, p) => a + posKg(p), 0))}</p>}
    {okno && <Dialog title="Filtry" onClose={() => setOkno(false)} footer={<><button type="button" className="btn" disabled={!wybrane.length} onClick={() => setF({})}>Wyczyść</button><button type="button" className="btn primary" onClick={() => setOkno(false)}>Pokaż {ile(szt, 'sztukę', 'sztuki', 'sztuk')}</button></>}>
      {CECHY.map(([c, n]) => <fieldset key={c}><legend>{n}</legend><div className="t-opcje">{opcje(stock, c, ktore, f, szukaj).map(o => <button type="button" key={o.v} aria-pressed={!!f[c]?.includes(o.v)} onClick={() => przelacz(c, o.v)}>{c === 'receptura' && <Barwa r={o.v} />}{o.v}<small>{num(o.szt)}</small></button>)}</div></fieldset>)}</Dialog>}
    {wiersz && <Szczegoly w={wiersz} onClose={() => setWiersz(null)} />}
  </>
}

/** Skąd są te sztuki: klient, partia, dzień produkcji, kartony. Z zamówienia od razu do jego dokumentów. */
function Szczegoly({ w, onClose }: { w: WierszWyrobu; onClose: () => void }) {
  const { byId } = useOrders()
  const m = new Map<string, StockPos[]>()
  for (const p of w.pozycje) { const k = p.orderNo ?? (wolna(p) ? WOLNE : 'Zablokowane'); m.set(k, [...(m.get(k) ?? []), p]) }
  return <Dialog title={<><Barwa r={w.p.recipe} />{w.p.recipe}, {waga(w.p.kgPerUnit)}</>} onClose={onClose}>
    <p className="t-l"><span className="t-tagi"><Rodzaj p={w.p.product} /><Tuleja n={w.p.packaging} /></span><b>{num(w.szt)} szt., {kg(w.kg)}</b></p>
    {[...m].sort(([a], [b]) => a === WOLNE ? -1 : b === WOLNE ? 1 : a.localeCompare(b, 'pl', { numeric: true })).map(([k, poz]) => {
      const o = poz[0].orderId ? byId(poz[0].orderId) : undefined, n = poz.reduce((a, p) => a + p.qty, 0)
      return <section key={k} className="t-skad" aria-label={k}><h3><b>{poz[0].orderNo ? poz[0].clientName || k : k}</b><span>{num(n)} szt.</span></h3>{poz[0].orderNo && <small>{k}</small>}
        <ul>{poz.map(p => <li key={p.id}><span>partia <b>{p.batch || 'brak'}</b>{p.prodDate && `, z dnia ${fmtDay(p.prodDate)}`}{p.cartons.length > 0 && `, ${p.cartons.length === 1 ? 'karton' : 'kartony'} ${p.cartons.join(', ')}`}</span><span className="nw">{num(p.qty)} szt.</span></li>)}</ul>
        {o && <div className="t-dwa"><a className="btn" href={`#/zamowienie/${encodeURIComponent(o.id)}`}>Zamówienie</a>{!isClosed(o) && o.status !== 'draft' && <a className="btn" href={adresWyjazdu(kluczPrzed(o.id))}>Dokumenty<ChevronRight size={16} aria-hidden="true" /></a>}</div>}</section> })}
  </Dialog>
}
