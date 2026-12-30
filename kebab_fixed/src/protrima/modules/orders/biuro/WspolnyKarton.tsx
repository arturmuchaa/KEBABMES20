import { useEffect, useMemo, useState } from 'react'
import { Check, Printer, Search, Split, UserPlus } from 'lucide-react'
import { Dialog, useApp } from '../../../shell/context'
import { useOrders } from '../../../data/store'
import { fmtDate, kg, num, type Order, type Pallet } from '../../../data/model'
import { FlagIcon } from '../../../ui/Glyphs'
import { dataZApi } from '../../../data/mapuj'
import { biuroApi, type CzescKartonu, type PozycjaDoPrzeniesienia, type PrzeniesienieOpcje } from '@/lib/api'

const NOWA = 'nowa'
const takiSam = (a: PozycjaDoPrzeniesienia, b: PozycjaDoPrzeniesienia) =>
  a.recipeId === b.recipeId && a.productTypeId === b.productTypeId && Math.abs(a.kgPerUnit - b.kgPerUnit) < 0.0005
const nazwaPoz = (p: PozycjaDoPrzeniesienia) => `${p.recipeName} ${num(p.kgPerUnit)} kg`
const liczba = (v: string | undefined) => { const t = (v ?? '').trim(); return t === '' ? 0 : Number(t.replace(',', '.')) }

/** „9 × 40 kg KIRMIZI” — część klienta w jednym wierszu. */
export const opisCzesci = (c: CzescKartonu) => c.lines.map(l => `${num(l.qty)} × ${num(l.kgPerUnit)} kg ${l.recipeName}`).join(', ')

/** Kto i ile ma we wspólnym kartonie — w szczegółach palety i po zapisie. */
export function SkladWspolnego({ czesci, orderId }: { czesci: CzescKartonu[]; orderId?: string }) {
  return (
    <table className="tbl wsp-tbl" aria-label="Kto ma ile w kartonie">
      <tbody>
        {czesci.map(c => <tr key={c.palletId} className="row">
          <td style={{ whiteSpace: 'normal' }}><b>{c.clientName}</b><span className="sub" style={{ display: 'block', marginLeft: 0 }}>{c.orderNo}{c.orderId === orderId ? ' · to zamówienie' : ''}</span>
            <span style={{ display: 'block' }}>{opisCzesci(c)}</span></td>
          <td className="num" style={{ verticalAlign: 'top' }}>{kg(c.kg)}</td></tr>)}
        <tr className="row"><td><b>Razem {num(czesci.reduce((a, c) => a + c.qty, 0))} szt.</b></td><td className="num"><b>{kg(czesci.reduce((a, c) => a + c.kg, 0))}</b></td></tr>
      </tbody>
    </table>
  )
}

/**
 * „Dołóż innego klienta…” (właściciel 30.12.2026): jeden fizyczny karton ze sztukami kilku klientów.
 * Jeden numer i jedna kartka, zamówienia i dokumenty osobne. Dwie drogi: sztuki już leżą w kartonie
 * (tylko zapisane na jednego klienta) albo dochodzą z drugiego zamówienia.
 */
export function DolozKlientaDialog({ p, onClose }: { p: Pallet; onClose: () => void }) {
  const app = useApp()
  const { refresh } = useOrders()
  const [opcje, setOpcje] = useState<PrzeniesienieOpcje | null>(null)
  const [cel, setCel] = useState('')
  const [q, setQ] = useState('')
  const [sposob, setSposob] = useState<'z_kartonu' | 'dokladam'>(p.status === 'created' ? 'dokladam' : 'z_kartonu')
  const [ile, setIle] = useState<Record<string, string>>({})
  const [dokad, setDokad] = useState<Record<string, string>>({})
  const [zrodlo, setZrodlo] = useState<'zmniejsz' | 'dorob'>('zmniejsz')
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [wynik, setWynik] = useState<CzescKartonu[] | null>(null)

  useEffect(() => {
    let zyje = true
    biuroApi.przeniesienieOpcje(p.id).then(o => zyje && setOpcje(o))
      .catch(e => zyje && setBlad(e instanceof Error ? e.message : 'Nie udało się wczytać kartonu'))
    return () => { zyje = false }
  }, [p.id])

  const zam = opcje?.orders.find(o => o.orderId === cel)
  const wolne = (zam?.lines ?? []).filter(l => l.free > 0)
  // Zmiana zamówienia albo sposobu = nowa tabela; „dokładam” podpowiada wszystko, co klient ma nierozpisane.
  useEffect(() => {
    setTried(false); setBlad(null)
    setIle(sposob === 'dokladam' ? Object.fromEntries(wolne.map(l => [l.lineId, String(l.free)])) : {})
    setDokad(Object.fromEntries((opcje?.items ?? []).map(it => {
      const te = (zam?.lines ?? []).filter(l => takiSam(it, l))
      // Ten sam wyrób z inną tuleją: człowiek wybiera, inaczej zamówienie urosłoby po cichu.
      return [it.lineId, te.find(l => l.packagingId === it.packagingId)?.lineId ?? (te.length ? '' : NOWA)]
    })))
  }, [cel, sposob, opcje]) // eslint-disable-line react-hooks/exhaustive-deps

  const widoczne = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (opcje?.orders ?? []).filter(o => !t || `${o.orderNo} ${o.clientName}`.toLowerCase().includes(t))
  }, [opcje, q])

  const wiersze = (sposob === 'z_kartonu' ? opcje?.items ?? [] : wolne).map(it => {
    const n = liczba(ile[it.lineId])
    const max = 'free' in it ? Number(it.free) : it.qty
    const te = sposob === 'z_kartonu' ? (zam?.lines ?? []).filter(l => takiSam(it, l)) : []
    const docel = te.find(l => l.lineId === dokad[it.lineId])
    const b = n === 0 ? null
      : !Number.isInteger(n) || n < 0 ? 'Wpisz całą liczbę sztuk'
      : n > max ? (sposob === 'z_kartonu' ? `W kartonie jest ${max} szt.` : `Nierozpisanych jest ${max} szt.`)
      : sposob === 'z_kartonu' && !dokad[it.lineId] ? 'Tuleja jest inna niż w zamówieniu. Wybierz pozycję'
      : docel && n > docel.free ? `W tej pozycji wolne są ${docel.free} szt.`
      : null
    return { it, n: Number.isFinite(n) && n > 0 ? n : 0, max, te, docel, b }
  })
  const wybrane = wiersze.filter(w => w.n > 0)
  const sztuk = wybrane.reduce((a, w) => a + w.n, 0)
  const masa = wybrane.reduce((a, w) => a + w.n * w.it.kgPerUnit, 0)
  const calosc = sposob === 'z_kartonu' && wiersze.length > 0 && wiersze.every(w => w.n === w.max)
  const gotowe = !!zam && sztuk > 0 && !wiersze.some(w => w.b) && !calosc

  const zapisz = async () => {
    setTried(true)
    if (!gotowe || busy) return
    setBusy(true); setBlad(null)
    try {
      const w = await biuroApi.dolozKlienta(p.id, { targetOrderId: cel, sposob, zrodlo,
        items: wybrane.map(x => ({ lineId: x.it.lineId, qty: x.n, targetLineId: x.docel?.lineId ?? '',
          changePackaging: !!x.docel && x.docel.packagingId !== x.it.packagingId })) })
      await refresh()
      app.toast({ kind: 'ok', title: `Karton ${w.cartonNo} jest wspólny`,
        detail: w.withdrawnFromColdStorage ? 'Wyjechał z mroźni, bo dochodzą sztuki. Zważ go ponownie przy wjeździe.' : undefined })
      setWynik(w.wspolny)
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Serwer odmówił') } finally { setBusy(false) }
  }

  if (wynik) return (
    <Dialog title={`Karton ${wynik[0].cartonNo} jest wspólny`} icon={<UserPlus size={20} color="var(--accent)" />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Zamknij</button>
        <button className="btn primary" data-autofocus onClick={() => { app.printPallets(wynik[0].orderId, [wynik[0].palletNo]); onClose() }}><Printer size={15} />Drukuj wspólną kartkę</button></>}>
      <div className="box"><SkladWspolnego czesci={wynik} /></div>
      <div className="note warn"><FlagIcon level="warn" size={15} /><div>Naklej na karton nową kartkę. Są na niej wszyscy klienci, numer jest ten sam. Na auto dodaj zamówienia wszystkich klientów, karton skanuje się raz.</div></div>
    </Dialog>
  )
  return (
    <Dialog xl title={`Dołóż innego klienta do kartonu ${p.carton}`} icon={<UserPlus size={20} color="var(--accent)" />} onClose={() => { if (!busy) onClose() }}
      footer={<><span className="left">{zam && sztuk ? <><b>{zam.clientName}</b>: {num(sztuk)} szt. · {kg(masa)}</> : 'Wybierz zamówienie i liczbę sztuk'}</span>
        <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
        <button className="btn primary" onClick={() => void zapisz()} disabled={busy || !opcje}>{busy ? 'Zapisywanie…' : 'Zrób wspólny karton'}</button></>}>
      {!opcje && !blad && <span className="muted">Wczytywanie…</span>}
      {opcje && <div style={{ display: 'grid', gridTemplateColumns: '250px minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <div>
          <span className="label">1. Zamówienie drugiego klienta</span>
          <div className="field-wrap search" style={{ margin: '4px 0 6px' }}><Search size={15} />
            <input className="field" autoFocus placeholder="Klient albo numer zamówienia…" value={q} onChange={e => setQ(e.target.value)} aria-label="Szukaj zamówienia" /></div>
          <div className="box" style={{ maxHeight: 340, overflow: 'auto' }} role="listbox" aria-label="Zamówienie drugiego klienta">
            {!widoczne.length && <div className="empty" style={{ padding: 10 }}>Brak otwartych zamówień bez wystawionych dokumentów.</div>}
            {widoczne.map(o => <div key={o.orderId} role="option" aria-selected={cel === o.orderId} tabIndex={0} className={`row click${cel === o.orderId ? ' sel' : ''}`}
              style={{ padding: '6px 10px', borderBottom: '1px solid var(--line)', borderLeft: `3px solid ${cel === o.orderId ? 'var(--accent)' : 'transparent'}`,
                background: cel === o.orderId ? 'var(--accent-tint, var(--info-tint))' : undefined }}
              onClick={() => setCel(o.orderId)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCel(o.orderId) } }}>
              <div className="strong" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{cel === o.orderId && <Check size={14} color="var(--accent)" aria-hidden="true" />}{o.clientName}</div>
              <div className="sub">{o.orderNo}{o.delivery ? ` · wyjazd ${fmtDate(dataZApi(o.delivery))}` : ''}</div>
            </div>)}
          </div>
          {tried && !zam && <div className="crit-ink" style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>Wybierz zamówienie.</div>}
        </div>
        <div>
          <span className="label" style={{ display: 'block' }}>2. Gdzie są te sztuki?</span>
          <div className="seg" role="radiogroup" aria-label="Gdzie są te sztuki" style={{ marginTop: 4 }}>
            <button role="radio" aria-checked={sposob === 'z_kartonu'} aria-pressed={sposob === 'z_kartonu'} onClick={() => setSposob('z_kartonu')}>Już leżą w tym kartonie</button>
            <button role="radio" aria-checked={sposob === 'dokladam'} aria-pressed={sposob === 'dokladam'} onClick={() => setSposob('dokladam')}>Dokładam je do kartonu</button>
          </div>
          <p className="muted" style={{ fontSize: 'var(--fs-sm)', margin: '6px 0 10px' }}>{sposob === 'z_kartonu'
            ? 'W kartonie nic się nie zmienia. Numer, miejsce w mroźni i ważenie zostają.'
            : p.status === 'created' ? 'Karton dostanie więcej sztuk, numer zostaje.' : 'Karton dostanie więcej sztuk, numer zostaje. Trzeba go będzie zważyć jeszcze raz.'}</p>
          <span className="label">3. Ile sztuk {zam ? `dla ${zam.clientName}` : 'dla drugiego klienta'}</span>
          <div className="box" style={{ marginTop: 4 }}><table className="tbl wsp-tbl">
            <thead><tr><th>{sposob === 'z_kartonu' ? 'W kartonie' : 'W zamówieniu'}</th><th className="num" style={{ width: 96 }}>{sposob === 'z_kartonu' ? 'Jest' : 'Bez palety'}</th><th className="num" style={{ width: 90 }}>Sztuk</th>
              {sposob === 'z_kartonu' && <th style={{ width: '40%' }}>Pozycja w zamówieniu</th>}</tr></thead>
            <tbody>
              {sposob === 'dokladam' && !zam && <tr><td colSpan={3}><span className="muted">Najpierw wybierz zamówienie.</span></td></tr>}
              {sposob === 'dokladam' && zam && !wolne.length && <tr><td colSpan={3}>Wszystkie sztuki tego zamówienia są już na paletach. Usuń je najpierw z tamtej palety.</td></tr>}
              {wiersze.map(({ it, max, te, b }) => <tr key={it.lineId} className="row editing">
                <td style={{ whiteSpace: 'normal' }}><b>{nazwaPoz(it)}</b><span className="sub" style={{ display: 'block', marginLeft: 0 }}>{[it.productTypeName, it.packagingName].filter(Boolean).join(' · ')}</span>
                  {b && <span className="crit-ink" style={{ display: 'block', fontSize: 'var(--fs-sm)' }}>{b}</span>}</td>
                <td className="num">{num(max)}</td>
                <td className="num"><input className={`field num${b ? ' invalid' : ''}`} inputMode="numeric" placeholder="0" value={ile[it.lineId] ?? ''} disabled={!zam}
                  onChange={e => setIle(x => ({ ...x, [it.lineId]: e.target.value }))} aria-label={`Sztuk: ${nazwaPoz(it)}`} /></td>
                {sposob === 'z_kartonu' && <td><select className="field" style={{ width: '100%' }} disabled={!zam} value={dokad[it.lineId] ?? ''} aria-label={`Pozycja w zamówieniu: ${nazwaPoz(it)}`}
                  onChange={e => setDokad(x => ({ ...x, [it.lineId]: e.target.value }))}>
                  <option value="">{zam ? 'wybierz pozycję' : 'najpierw wybierz zamówienie'}</option>
                  {te.map(l => <option key={l.lineId} value={l.lineId}>{l.packagingId === it.packagingId ? (l.packagingName || 'bez tulei') : `${l.packagingName || 'bez tulei'} (zmieni się na ${it.packagingName || 'bez tulei'})`}, wolne {l.free} z {l.qty} szt.</option>)}
                  {zam && <option value={NOWA}>nowa pozycja (dopisze się do zamówienia)</option>}
                </select></td>}
              </tr>)}
            </tbody></table></div>
          {tried && zam && !sztuk && <div className="crit-ink" style={{ fontSize: 'var(--fs-sm)', marginTop: 4 }}>Wpisz liczbę sztuk.</div>}
          {calosc && <div className="note warn" style={{ marginTop: 8 }}><FlagIcon level="warn" size={15} /><div>To cała zawartość kartonu. Jeśli cały ma jechać do drugiego klienta, użyj „Przenieś sztuki…”.</div></div>}
          {sposob === 'z_kartonu' && <>
            <span className="label" style={{ display: 'block', marginTop: 12 }}>4. Zamówienie {opcje.orderNo}</span>
            <div className="seg" role="radiogroup" aria-label="Co z tym zamówieniem" style={{ marginTop: 4 }}>
              <button role="radio" aria-checked={zrodlo === 'zmniejsz'} aria-pressed={zrodlo === 'zmniejsz'} onClick={() => setZrodlo('zmniejsz')}>Zmniejsz o te sztuki</button>
              <button role="radio" aria-checked={zrodlo === 'dorob'} aria-pressed={zrodlo === 'dorob'} onClick={() => setZrodlo('dorob')}>Zostaje, dorobimy brakujące</button>
            </div></>}
        </div>
      </div>}
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie zapisano:</b> {blad}</div></div>}
    </Dialog>
  )
}

/** „Rozdziel karton…” — z jednego pudła robią się osobne; najstarsza część trzyma numer. */
export function RozdzielKartonDialog({ order, p, onClose }: { order: Order; p: Pallet; onClose: () => void }) {
  const app = useApp()
  const { refresh } = useOrders()
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const [wynik, setWynik] = useState<Awaited<ReturnType<typeof biuroApi.rozdzielKarton>> | null>(null)
  const [czesci] = useState(p.wspolny ?? [])
  const zapisz = async () => {
    setBusy(true); setBlad(null)
    try { setWynik(await biuroApi.rozdzielKarton(p.id)); await refresh() }
    catch (e) { setBlad(e instanceof Error ? e.message : 'Serwer odmówił') } finally { setBusy(false) }
  }
  const drukuj = (orderId: string, no: number, karton: string) => <button className="btn sm" onClick={() => { app.printPallets(orderId, [no]); onClose() }}><Printer size={14} />Kartka {karton}</button>
  return (
    <Dialog title={`Rozdziel karton ${p.carton}`} icon={<Split size={20} color="var(--accent)" />} onClose={() => { if (!busy) onClose() }}
      footer={wynik ? <button className="btn primary" onClick={onClose} data-autofocus>Zamknij</button>
        : <><button className="btn" onClick={onClose} disabled={busy} data-autofocus>Anuluj</button>
          <button className="btn primary" onClick={() => void zapisz()} disabled={busy}>{busy ? 'Zapisywanie…' : 'Rozdziel karton'}</button></>}>
      {!wynik && <>
        <div className="box"><SkladWspolnego czesci={czesci} orderId={order.id} /></div>
        <p style={{ margin: 0 }}>Numer {p.carton} zostaje u klienta <b>{czesci[0]?.clientName}</b>. {czesci.length > 2 ? 'Pozostali dostaną nowe numery.' : <><b>{czesci[1]?.clientName}</b> dostanie nowy numer.</>}</p>
        {p.status !== 'created' && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Sztuki trzeba przełożyć do osobnych kartonów, nakleić nowe kartki i zważyć je ponownie.{p.status === 'cold' ? ' Karton wyjedzie z mroźni.' : ''}</div></div>}
      </>}
      {wynik && <>
        <p style={{ margin: 0 }}>Kartony są rozdzielone. Wydrukuj nową kartkę dla każdego:</p>
        <div className="box"><table className="tbl"><tbody>
          <tr className="row"><td><b>{czesci[0]?.clientName}</b></td><td className="num">{drukuj(wynik.orderId, wynik.palletNo, wynik.cartonNo)}</td></tr>
          {wynik.nowe.map(n => <tr key={n.palletId} className="row"><td><b>{n.clientName}</b></td><td className="num">{drukuj(n.orderId, n.palletNo, n.cartonNo)}</td></tr>)}
        </tbody></table></div>
      </>}
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie zapisano:</b> {blad}</div></div>}
    </Dialog>
  )
}
