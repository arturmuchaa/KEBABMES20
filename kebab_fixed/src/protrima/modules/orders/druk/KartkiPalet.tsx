import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { drukuj } from '@/lib/print'
import { createPortal } from 'react-dom'
import { Printer, Boxes } from 'lucide-react'
import { Dialog } from '../../../shell/context'
import { useOrders } from '../../../data/store'
import { kg, type Order } from '../../../data/model'
import { FlagIcon } from '../../../ui/Glyphs'
import { PROBA_DRUK_KARTEK } from '../../../proba'
import { useClientNames, useClientRecipeNames } from '@/lib/clientNames'
import { kluczWyrobu } from '@/lib/kluczWyrobu'
import { buildCartonLabelContent, cartonLabelTotalKg, formatKgCompact } from '@/features/labels/cartonLabelLines'
import { palletQrPayload } from '@/features/labels/cartonQr'
import { dataMatrixDataUrl, kodNaEtykiete } from '@/features/labels/dataMatrix'
import { KOPII_NA_PALETE } from '@/features/labels/CartonLabel'
import { BEZ_ZAMIAN, TRYBY_NAZWY, naglowekWLiniach, nazwaNaKartce, type OpcjeKartki, type TrybNazwy, type Zamiany } from './nazwaKartki'
export { BEZ_ZAMIAN, DLUGA_NAZWA, TRYBY_NAZWY, naglowekWLiniach, nazwaNaKartce, type OpcjeKartki, type TrybNazwy, type Zamiany } from './nazwaKartki'
import { useApi } from '@/hooks/useApi'
import { productTypesApi, type CzescKartonu } from '@/lib/api'

/** Widełki pisma treści — te same co stary MES (właściciel 09.09.2026: sufit 90 pt, ani punktu więcej). */
const MAX_PT = 90
const MIN_PT = 14
const UDZIAL_WYSOKOSCI = 0.72
const SKALA_PODGLADU = 0.3

export interface Kartka {
  palletNo: number
  qr: string
  cornerNo: string
  clientName: string
  recipeHeader: string | null
  /** Długa nazwa jednego wyrobu w trybie „Rodzaj i receptura”: rodzaj w jednej linii, receptura pod nim. */
  headerLines?: string[]
  mainLines: string[]
  /** Wspólny karton: na kartce stoją wszyscy klienci, każdy ze swoimi sztukami. */
  czesci?: Array<{ klient: string; linie: string[]; kg: number; szt: number }>
  totalKg: number
  orderNo: string
  /** Lewy dół zamiast „ZAMÓWIENIE: …” — karton magazynowy ma tam „MAGAZYN” (jak stary MES). */
  stopka?: string
}

/** Rodzaje i receptury (przed zamianą), które stoją na wskazanych paletach — do pól zamiany przy druku. */
export function wyrobyPalet(order: Order, numery: number[],
  recepturaNa: (c: { id?: string; name?: string }, recipeId: string | undefined, fallback: string) => string,
  rodzajNa: (n: string) => string = n => n) {
  const linie = new Map(order.lines.map(l => [l.id, l]))
  const rodzaje = new Set<string>(), receptury = new Set<string>()
  for (const p of order.pallets.filter(x => numery.includes(x.no))) for (const it of p.items) {
    const l = linie.get(it.lineId)
    if (!l) continue
    const k = { id: order.client.id, name: order.client.name }
    const wlasna = recepturaNa(k, kluczWyrobu(l.productTypeId, l.recipeId), '')
    if (!wlasna && l.product && l.product !== '—') rodzaje.add(rodzajNa(l.product))
    const r = wlasna || recepturaNa(k, l.recipeId, l.recipe ?? '')
    if (r) receptury.add(r)
  }
  return { rodzaje: [...rodzaje].sort(), receptury: [...receptury].sort() }
}

/**
 * Treść kartek — zasady starego MES (`PalletLabelsBatchPrintPage`): receptura
 * nazwana tak jak u TEGO odbiorcy, grupy (nazwa, kg/szt, tuleja) z
 * `buildCartonLabelContent`, kolejność palet z wyboru, numer w rogu = karton.
 * Nazwę klienta i to, co pokazać (receptura / rodzaj / oba), wybiera się przy
 * druku (właściciel 30.10.2026: „lepiej przy druku niż w kontrahencie”).
 */
export function zbudujKartki(order: Order, numery: number[], klientNa: (n: string) => string,
  recepturaNa: (c: { id?: string; name?: string }, recipeId: string | undefined, fallback: string) => string,
  opcje: OpcjeKartki = {}): Kartka[] {
  const linie = new Map(order.lines.map(l => [l.id, l]))
  const rodzajNa = opcje.rodzajNa ?? ((n: string) => n)
  const klient = opcje.nazwa?.trim() || klientNa(order.client.name)
  const czescNaKartce = (c: CzescKartonu) => {
    const k = { id: c.clientId, name: c.clientName }
    const items = c.lines.map(l => {
      const wlasna = recepturaNa(k, kluczWyrobu(l.productTypeId, l.recipeId), '')
      const n = nazwaNaKartce(!wlasna && l.productTypeName ? rodzajNa(l.productTypeName) : '', wlasna || recepturaNa(k, l.recipeId, l.recipeName), opcje)
      return { qty: l.qty, kgPerUnit: l.kgPerUnit, recipeName: n.nazwa, packagingName: l.packagingName }
    })
    const { recipeHeader, lines } = buildCartonLabelContent(items)
    const nazwa = c.orderId === order.id ? klient : zapamietanaTresc(c.clientId).nazwa.trim() || klientNa(c.clientName)
    return { klient: nazwa, linie: lines.map(l => (recipeHeader ? `${l} ${recipeHeader}` : l)), kg: cartonLabelTotalKg(items), szt: c.qty }
  }
  return numery.map(nr => order.pallets.find(p => p.no === nr)).filter((p): p is NonNullable<typeof p> => !!p).map(p => {
    if ((p.wspolny?.length ?? 0) > 1) {
      // Jedna kartka na pudło: kod najstarszej części, skan liczy sztuki wszystkich klientów.
      const c0 = p.wspolny![0], czesci = p.wspolny!.map(czescNaKartce)
      return { palletNo: p.no, qr: palletQrPayload(c0.orderId, c0.palletNo), cornerNo: p.carton || `P${p.no}`,
        clientName: czesci.map(c => c.klient).join(' + '), recipeHeader: null, mainLines: [], czesci,
        totalKg: czesci.reduce((a, c) => a + c.kg, 0), orderNo: p.wspolny!.map(c => c.orderNo).join(' + ') }
    }
    const items = p.items.map(it => {
      const l = linie.get(it.lineId)
      const k = { id: order.client.id, name: order.client.name }
      // Własna nazwa wyrobu to cała nazwa — rodzaju już nie doklejamy.
      const wlasna = recepturaNa(k, kluczWyrobu(l?.productTypeId, l?.recipeId), '')
      const n = nazwaNaKartce(!wlasna && l?.product && l.product !== '—' ? rodzajNa(l.product) : '',
        wlasna || recepturaNa(k, l?.recipeId, l?.recipe ?? ''), opcje)
      return { qty: it.qty, kgPerUnit: Number(l?.kgPerUnit ?? 0), recipeName: n.nazwa, packagingName: l?.packaging ?? '', rodzaj: n.rodzaj, receptura: n.receptura }
    })
    const { recipeHeader, lines } = buildCartonLabelContent(items)
    const szt = items.reduce((a, i) => a + i.qty, 0)
    return {
      palletNo: p.no, qr: palletQrPayload(order.id, p.no), cornerNo: p.carton || `P${p.no}`,
      clientName: klient, recipeHeader, headerLines: naglowekWLiniach(recipeHeader, items.filter(i => i.kgPerUnit > 0), opcje.tryb ?? 'recipe'),
      // Paleta bez pozycji z wagą — sama liczba sztuk, żeby kartka nie wyszła pusta.
      mainLines: lines.length ? lines : [`${szt} SZT`], totalKg: cartonLabelTotalKg(items), orderNo: order.no,
    }
  })
}

/** Jedna kartka A4 poziomo (287 × 200 mm). `pt` = dobrany stopień; bez niego strona sama go dobiera. */
export function Strona({ k, qr, pt, onPt, proba }: { k: Kartka; qr: string; pt?: number; onPt?: (pt: number) => void; proba: boolean }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const txtRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<number | null>(pt ?? null)
  useLayoutEffect(() => {
    if (pt) return
    let porzucone = false
    const dopasuj = () => {
      const box = boxRef.current, t = txtRef.current
      if (!box || !t || porzucone) return
      const w = Math.max(120, box.clientWidth), h = Math.max(120, box.clientHeight) * UDZIAL_WYSOKOSCI
      const miesci = (v: number) => { t.style.fontSize = `${v}pt`; return t.scrollWidth <= w && t.scrollHeight <= h }
      let dol = MIN_PT, gora = MAX_PT, best = MIN_PT
      if (miesci(MAX_PT)) best = MAX_PT
      else while (gora - dol > 0.5) { const s = (dol + gora) / 2; if (miesci(s)) { best = s; dol = s } else gora = s }
      while (best > MIN_PT && !miesci(best)) best -= 0.5
      t.style.fontSize = `${best}pt`
      setFit(best); onPt?.(best)
    }
    const f = requestAnimationFrame(dopasuj)
    // Arial Black dociąga się po pierwszym renderze — inne metryki niż krój zastępczy.
    document.fonts?.ready.then(dopasuj).catch(() => undefined)
    return () => { porzucone = true; cancelAnimationFrame(f) }
  }, [k, pt]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="kp-page">
      {proba && <div className="kp-proba" aria-hidden>PRÓBA</div>}
      <div className="kp-corner">{k.cornerNo}</div>
      <div ref={boxRef} className="kp-box">
        <div ref={txtRef} className="kp-txt" style={{ fontSize: `${fit ?? MAX_PT}pt`, visibility: fit ? 'visible' : 'hidden' }}>
          {k.czesci?.map((c, i) => <div key={`w${i}`} className="kp-czesc"><div>{c.klient}</div>
            {c.linie.map((l, j) => <div key={j} className="kp-czesc-l">{l}</div>)}<div className="kp-czesc-kg">{formatKgCompact(c.kg)} KG</div></div>)}
          {!k.czesci && k.clientName && <div>{k.clientName}</div>}
          {k.headerLines ? k.headerLines.map((l, i) => <div key={`h${i}`}>{l}</div>) : k.recipeHeader && <div>{k.recipeHeader}</div>}
          {k.mainLines.map((l, i) => <div key={i} className={i === 0 ? 'kp-first' : undefined}>{l}</div>)}
        </div>
      </div>
      <div className="kp-foot">
        <div><div className="kp-wl">WAGA NETTO</div><div className="kp-wv">{formatKgCompact(k.totalKg)} KG{k.czesci && ` · ${k.czesci.reduce((a, c) => a + c.szt, 0)} SZT`}</div><div className="kp-ord">{k.stopka ?? `${k.czesci ? 'ZAMÓWIENIA' : 'ZAMÓWIENIE'}: ${k.orderNo}`}</div></div>
        <div className="kp-qr">
          <div className="kp-qr-slot">{qr ? <img src={qr} alt="QR" /> : proba ? <span>QR wyłączony w próbie</span> : null}</div>
          <div className="kp-qr-cap">{k.cornerNo}{k.orderNo && !k.czesci ? ` · ${k.orderNo}` : ''}</div>
        </div>
      </div>
    </div>
  )
}

/** Treść zapamiętana na tym komputerze dla klienta; brak pamięci = domyślna. */
function zapamietanaTresc(clientId: string): { nazwa: string; tryb: TrybNazwy; zamiany: Zamiany } {
  try {
    const z = JSON.parse(localStorage.getItem(`protrima.kartka.${clientId}`) ?? 'null')
    if (z && typeof z === 'object') {
      const mapa = (m: unknown) => (m && typeof m === 'object' ? Object.fromEntries(Object.entries(m as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')])) : {})
      return { nazwa: String(z.nazwa ?? ''), tryb: TRYBY_NAZWY.some(t => t.v === z.tryb) ? z.tryb : 'recipe', zamiany: { rodzaj: mapa(z.zamiany?.rodzaj), receptura: mapa(z.zamiany?.receptura) } }
    }
  } catch { /* brak pamięci — domyślne */ }
  return { nazwa: '', tryb: 'recipe', zamiany: BEZ_ZAMIAN }
}

/** Treść kartki ustawiana przy druku; ostatni wybór dla klienta pamięta ten komputer. */
export function useTrescKartki(clientId: string) {
  const klucz = `protrima.kartka.${clientId}`
  const [tresc, setTresc] = useState(() => zapamietanaTresc(clientId))
  const ustawTresc = (p: Partial<typeof tresc>) => setTresc(t => {
    const n = { ...t, ...p }
    try { localStorage.setItem(klucz, JSON.stringify(n)) } catch { /* bez zapamiętania */ }
    return n
  })
  return [tresc, ustawTresc] as const
}

export const maZamiany = (z: Zamiany) => Object.values(z.rodzaj).some(v => v.trim()) || Object.values(z.receptura).some(v => v.trim())

/**
 * Napis rodzaju i receptury na kartce — jak „Nazwa na kartce”: pusta = nazwa z kartoteki.
 * Zmienia WYŁĄCZNIE wydruk (właściciel 07.11.2026: „nie zmienić rodzaj i recepturę, a zmienić
 * nazwę wyświetlaną na kartce”) — zamówienie, kartoteka i dokumenty zostają bez zmian.
 * Pokazuje tylko to, co tryb drukuje (receptura / rodzaj / oba).
 */
export function ZamianyNazw({ rodzaje, receptury, tryb, zamiany, onChange }: {
  rodzaje: string[]; receptury: string[]; tryb: TrybNazwy; zamiany: Zamiany; onChange: (z: Zamiany) => void
}) {
  const wiersze = [
    ...(tryb !== 'recipe' ? rodzaje.map(n => ({ co: 'rodzaj' as const, n, t: 'Rodzaj' })) : []),
    ...(tryb !== 'type' ? receptury.map(n => ({ co: 'receptura' as const, n, t: 'Receptura' })) : []),
  ]
  if (!wiersze.length) return null
  return (
    <div className="kp-zamiany" role="group" aria-label="Rodzaj i receptura na kartce">
      <span className="sub">Napis na kartce — tylko wydruk; zamówienie, kartoteka i dokumenty bez zmian</span>
      {wiersze.map(w => (
        <label key={`${w.co}-${w.n}`} className="kp-zam">
          <span className="kp-zam-t">{w.t}</span>
          <input className="field" value={zamiany[w.co][w.n] ?? ''} placeholder={w.n}
            onChange={e => onChange({ ...zamiany, [w.co]: { ...zamiany[w.co], [w.n]: e.target.value } })}
            aria-label={`Napis na kartce zamiast ${w.t.toLowerCase()} ${w.n}`} />
        </label>
      ))}
    </div>
  )
}

/** Rodzaj pod nazwą z dokumentów („KEBAB MIX” zamiast „KEBAB MIX 95/5”). */
export function useRodzajNaDokumentach() {
  const typyRes = useApi(() => productTypesApi.list())
  return useMemo(() => {
    const m = new Map((typyRes.data ?? []).map(t => [t.name, (t.documentName || t.name).trim()]))
    return (n: string) => m.get(n) || n
  }, [typyRes.data])
}

/**
 * Druk kartek: kody DataMatrix (od 18.12.2026, liczone od razu), dobrany
 * stopień pisma każdej kartki i okno drukowania. Druk dopiero, gdy KAŻDA kartka
 * ma kod i stopień — kartka bez kodu jest nie do zeskanowania. W próbie bez
 * kodów (numery z kopii).
 */
export function useDrukKartek(kartki: Kartka[], proba: boolean, tytul: string, rejestr?: { orderId: string; palletIds: string[] }) {
  const [pt, setPt] = useState<Record<string, number>>({})
  const [druk, setDruk] = useState(false)
  // Klucz to zestaw adresów, nie tożsamość tablicy (inaczej liczenie przy każdym renderze).
  const adresy = kartki.map(k => k.qr).join('\n')
  const qr = useMemo<Record<string, string>>(() => (proba || !adresy ? {}
    : Object.fromEntries(adresy.split('\n').map(a => [a, dataMatrixDataUrl(kodNaEtykiete(a))]))), [adresy, proba])
  // W próbie kartka nie ma QR z założenia — gotowa po dopasowaniu pisma.
  const gotowe = kartki.length > 0 && kartki.every(k => (proba || qr[k.qr]) && pt[k.qr])
  useEffect(() => {
    if (!druk) return
    const prev = document.title
    document.title = tytul
    const done = () => setDruk(false)
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'kartki-palet', tytul: document.title, rejestr: proba ? undefined : rejestr }).finally(done) }, 80)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, tytul]) // eslint-disable-line react-hooks/exhaustive-deps
  const ustawPt = (k: Kartka) => (v: number) => setPt(s => (s[k.qr] === v ? s : { ...s, [k.qr]: v }))
  const arkusz = druk ? createPortal(<div className="print-sheet kartki-print">
    {kartki.flatMap(k => Array.from({ length: KOPII_NA_PALETE }, (_, i) => <Strona key={`${k.qr}-${i}`} k={k} qr={qr[k.qr] ?? ''} pt={pt[k.qr]} proba={proba} />))}
  </div>, document.body) : null
  return { qr, ustawPt, gotowe, druk, drukuj: () => setDruk(true), arkusz }
}

/**
 * Kartki na palety zamówienia — A4 poziomo, DWIE kopie na paletę (naklejane
 * na karton), wybór palet, podgląd. W PRÓBIE druk tylko próbny — napis PRÓBA,
 * bez kodu QR i bez wpisu do rejestru: kopia ma prawdziwe numery palet, a numer
 * nadany w kopii produkcja nada później innej palecie (ZASADY_PROBY pkt 4).
 * Wydruk służy do sprawdzenia zasobnika i ustawień drukarki (20.11.2026).
 */
export function KartkiPaletDialog({ orderId, palletNos, onClose, proba = import.meta.env.MODE === 'proba' }: {
  orderId: string; palletNos?: number[]; onClose: () => void; proba?: boolean
}) {
  const { orders } = useOrders()
  const order = orders.find(o => o.id === orderId)
  const klientNa = useClientNames()
  const recepturaNa = useClientRecipeNames()
  const wszystkie = useMemo(() => (order?.pallets ?? []).map(p => p.no).sort((a, b) => a - b), [order])
  const [wybrane, setWybrane] = useState<number[]>(() => (palletNos?.length ? palletNos : wszystkie))
  const [tresc, ustawTresc] = useTrescKartki(order?.client.id ?? '')
  const rodzajNa = useRodzajNaDokumentach()
  const nazwaKartoteki = order ? klientNa(order.client.name) : ''
  const kartki = useMemo(() => (order ? zbudujKartki(order, wybrane, klientNa, recepturaNa, { nazwa: tresc.nazwa, tryb: tresc.tryb, rodzajNa, zamiany: tresc.zamiany }) : []),
    [order, wybrane, klientNa, recepturaNa, tresc.nazwa, tresc.tryb, tresc.zamiany, rodzajNa])
  const wyroby = useMemo(() => (order ? wyrobyPalet(order, wybrane, recepturaNa, rodzajNa) : { rodzaje: [], receptury: [] }), [order, wybrane, recepturaNa, rodzajNa])
  const rejestr = useMemo(() => (order ? { orderId: order.id, palletIds: order.pallets.filter(p => wybrane.includes(p.no)).flatMap(p => (p.wspolny?.length ? p.wspolny.map(c => c.palletId) : [p.id])) } : undefined), [order, wybrane])
  const { qr, ustawPt, gotowe, druk, drukuj, arkusz } = useDrukKartek(kartki, proba, `Kartki palet — ${order?.no ?? ''}`, rejestr)

  if (!order) return null
  const przelacz = (nr: number) => setWybrane(w => (w.includes(nr) ? w.filter(x => x !== nr) : [...w, nr].sort((a, b) => a - b)))
  const kartek = kartki.length * KOPII_NA_PALETE
  return (
    <Dialog title={`Kartki palet — ${order.no}`} icon={<Boxes size={20} />} wide onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose} data-autofocus>Zamknij</button>
        <button className="btn primary" disabled={!gotowe || druk} onClick={drukuj} data-tip={proba ? PROBA_DRUK_KARTEK : undefined}>
          <Printer size={15} />{proba ? 'Drukuj próbnie ' : 'Drukuj '}{`${kartek} ${kartek === 1 ? 'kartkę' : kartek < 5 ? 'kartki' : 'kartek'}`}</button>
      </>}>
      {proba && <div className="note warn"><FlagIcon level="warn" size={15} /><div>{PROBA_DRUK_KARTEK}</div></div>}
      <div className="kp-layout">
        <div className="kp-list">
          <div className="kp-tresc" role="group" aria-label="Treść kartki">
            <span className="label">Treść kartki</span>
            <label className="fld"><span className="sub">Nazwa na kartce</span>
              <input className="field" value={tresc.nazwa} placeholder={nazwaKartoteki} onChange={e => ustawTresc({ nazwa: e.target.value })} aria-label="Nazwa klienta na kartce" /></label>
            <div className="fld"><span className="sub">Pokaż</span>
              <div className="seg kp-seg" role="group" aria-label="Co pokazać na kartce">
                {TRYBY_NAZWY.map(t => <button key={t.v} type="button" aria-pressed={tresc.tryb === t.v} onClick={() => ustawTresc({ tryb: t.v })}>{t.t}</button>)}
              </div></div>
            <ZamianyNazw rodzaje={wyroby.rodzaje} receptury={wyroby.receptury} tryb={tresc.tryb} zamiany={tresc.zamiany} onChange={zamiany => ustawTresc({ zamiany })} />
            {(tresc.nazwa || tresc.tryb !== 'recipe' || maZamiany(tresc.zamiany)) && <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => ustawTresc({ nazwa: '', tryb: 'recipe', zamiany: BEZ_ZAMIAN })}>Przywróć domyślne</button>}
          </div>
          <span className="label">Palety</span>
          <div className="row-wrap" style={{ marginBottom: 6 }} role="group" aria-label="Palety do wydruku">
            <button className="btn sm ghost" onClick={() => setWybrane(wszystkie)}>Wszystkie</button>
            <button className="btn sm ghost" onClick={() => setWybrane([])}>Żadna</button>
          </div>
          {order.pallets.slice().sort((a, b) => a.no - b.no).map(p => (
            <label key={p.id} className="kp-opt">
              <input type="checkbox" className="cbx" checked={wybrane.includes(p.no)} onChange={() => przelacz(p.no)} aria-label={`Paleta ${p.no}`} />
              <b>P{p.no}</b><span className="code muted">{p.carton}</span>
              <span className="num muted" style={{ marginLeft: 'auto' }}>{kg(cartonLabelTotalKg(p.items.map(it => ({ qty: it.qty, kgPerUnit: order.lines.find(l => l.id === it.lineId)?.kgPerUnit ?? 0 }))))}</span>
            </label>
          ))}
          <p className="muted" style={{ fontSize: 'var(--fs-sm)', margin: '8px 0 0' }}>{kartki.length} {kartki.length === 1 ? 'paleta' : 'palet'} × {KOPII_NA_PALETE} kopie = {kartek} kartek A4 (poziomo).</p>
        </div>
        <div className="kp-preview" aria-label="Podgląd kartek">
          {kartki.length === 0 && <div className="empty">Zaznacz palety do wydruku.</div>}
          {kartki.map(k => (
            <div key={k.qr} className="kp-thumb" style={{ ['--kp-s' as string]: SKALA_PODGLADU }} data-testid={`kartka-${k.palletNo}`}>
              <Strona k={k} qr={qr[k.qr] ?? ''} proba={proba} onPt={ustawPt(k)} />
            </div>
          ))}
        </div>
      </div>
      {arkusz}
    </Dialog>
  )
}
