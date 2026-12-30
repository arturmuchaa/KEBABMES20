import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, PackageMinus, Printer, Search } from 'lucide-react'
import { Dialog, useApp } from '../../../shell/context'
import { useOrders } from '../../../data/store'
import { fmtDate, kg, num, palletKg, palletQty, type Order, type Pallet } from '../../../data/model'
import { dataZApi } from '../../../data/mapuj'
import { FlagIcon } from '../../../ui/Glyphs'
import { biuroApi, type UjecieOpcje } from '@/lib/api'

type Tryb = 'dorob' | 'mniejszy'

/**
 * Sztuki ze SPAKOWANEGO kartonu dla innego zamówienia (właściciel 22.12.2026).
 * Karton trzyma numer i miejsce w mroźni, na ujęte sztuki nie powstaje nowy.
 * Biuro decyduje: dorobić i dołożyć albo karton zostaje mniejszy; magazyn widzi
 * to przy skanie kartki, a karton wymaga nowego ważenia.
 */
export function UjmijSztukiDialog({ palletId, onClose }: { palletId: string; onClose: () => void }) {
  const app = useApp()
  const { refresh } = useOrders()
  const [o, setO] = useState<UjecieOpcje | null>(null)
  const [cel, setCel] = useState('')
  const [q, setQ] = useState('')
  const [ile, setIle] = useState<Record<string, string>>({})
  const [tryb, setTryb] = useState<Tryb | ''>('')
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const lock = useRef(false)

  useEffect(() => {
    let zyje = true
    biuroApi.ujecieOpcje(palletId).then(x => zyje && setO(x)).catch(e => zyje && setBlad(e instanceof Error ? e.message : 'Nie udało się wczytać kartonu'))
    return () => { zyje = false }
  }, [palletId])

  const zam = o?.orders.find(z => z.orderId === cel)
  const lista = useMemo(() => { const t = q.trim().toLowerCase(); return (o?.orders ?? []).filter(z => !t || `${z.orderNo} ${z.clientName}`.toLowerCase().includes(t)) }, [o, q])
  const pozycje = (o?.items ?? []).map(it => {
    const wpis = (ile[it.lineId] ?? '').trim(), n = Number(wpis.replace(',', '.')) || 0, brak = zam?.brakuje[it.lineId] ?? 0
    const err = !wpis ? null : !/^\d+$/.test(wpis) ? 'Wpisz całą liczbę sztuk' : n > it.qty ? `W kartonie jest ${num(it.qty)} szt.` : zam && n > brak ? `Zamówieniu brakuje ${num(brak)} szt.` : null
    return { it, n, err }
  })
  const szt = pozycje.reduce((a, p) => a + p.n, 0), masa = pozycje.reduce((a, p) => a + p.n * p.it.kgPerUnit, 0)
  const razem = (o?.items ?? []).reduce((a, i) => a + i.qty, 0), razemKg = (o?.items ?? []).reduce((a, i) => a + i.qty * i.kgPerUnit, 0)
  const wszystko = szt > 0 && szt >= razem
  const gotowe = !!zam && szt > 0 && !wszystko && !!tryb && pozycje.every(p => !p.err)

  const wybierz = (id: string) => {
    const z = o!.orders.find(x => x.orderId === id)!
    setCel(id); setBlad(null)
    setIle(Object.fromEntries(o!.items.map(i => [i.lineId, String(Math.min(i.qty, z.brakuje[i.lineId] ?? 0) || '')])))
  }
  const zapisz = async () => {
    if (!gotowe || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      const w = await biuroApi.ujmij(palletId, { targetOrderId: cel, tryb: tryb as Tryb, items: pozycje.filter(p => p.n > 0).map(p => ({ lineId: p.it.lineId, qty: p.n })) })
      await refresh().catch(() => undefined)
      app.toast({ kind: 'ok', title: `Ujęto ${num(szt)} szt. z kartonu ${w.cartonNo} dla ${w.targetOrderNo}`,
        detail: tryb === 'dorob' ? `Do dorobienia dla ${o!.clientName}: ${num(szt)} szt. Magazyn zobaczy brak przy skanie kartki.` : 'Wydrukuj nową kartkę. Magazyn naklei ją i zważy karton.' })
      if (tryb === 'mniejszy') app.printPallets(o!.orderId, [o!.palletNo])
      onClose()
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Serwer odmówił') } finally { lock.current = false; setBusy(false) }
  }

  const karta = (id: Tryb, tytul: string, opis: string) => (
    <button type="button" role="radio" aria-checked={tryb === id} className="ujm-wybor" disabled={busy} onClick={() => setTryb(id)}><b>{tytul}</b><span>{opis}</span></button>)

  return (
    <Dialog xl title={o ? `Ujmij sztuki z kartonu ${o.cartonNo}` : 'Ujmij sztuki z kartonu'} icon={<PackageMinus size={20} color="var(--accent)" />} onClose={() => { if (!busy) onClose() }}
      footer={<>
        <span className="left">{zam && szt ? <>Ujmujesz <b className="num">{num(szt)} szt.</b> · {kg(masa)} dla <b>{zam.clientName}</b></> : 'Wybierz klienta i wpisz, ile sztuk wyjąć'}</span>
        <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
        <button className="btn primary" onClick={() => void zapisz()} disabled={busy || !gotowe}>{busy ? 'Zapisywanie…' : szt ? `Ujmij ${num(szt)} szt.${tryb === 'mniejszy' ? ' i drukuj kartkę' : ''}` : 'Ujmij'}</button>
      </>}>
      {!o && !blad && <span className="muted">Wczytywanie…</span>}
      {o && <>
        <div className="box" style={{ padding: '8px 12px' }}><b>{o.clientName}</b> <span className="muted">{o.orderNo}</span> · paleta {o.palletNo} · {num(razem)} szt. · {kg(razemKg)}{o.status === 'cold_storage' ? ' · stoi w mroźni' : ''}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '260px minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
          <div>
            <span className="label">1. Komu dajemy te sztuki</span>
            {o.orders.length > 5 && <div className="field-wrap search" style={{ margin: '4px 0 6px' }}><Search size={15} /><input className="field" placeholder="Klient albo numer…" value={q} onChange={e => setQ(e.target.value)} aria-label="Szukaj zamówienia" /></div>}
            <div className="box" style={{ maxHeight: 360, overflow: 'auto', marginTop: 4 }} role="listbox" aria-label="Zamówienie docelowe">
              {!lista.length && <div className="empty" style={{ padding: 12 }}>{o.orders.length ? 'Nie ma takiego zamówienia na liście.' : 'Żadnemu otwartemu zamówieniu nie brakuje wyrobu z tego kartonu (liczy się też tuleja).'}</div>}
              {lista.map(z => {
                const on = z.orderId === cel, brak = o.items.reduce((a, i) => a + Math.min(i.qty, z.brakuje[i.lineId] ?? 0), 0)
                return (
                  <div key={z.orderId} role="option" aria-selected={on} tabIndex={0} className={`row click ujm-zam${on ? ' sel' : ''}`} onClick={() => wybierz(z.orderId)}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); wybierz(z.orderId) } }}>
                    <div className="strong">{on && <Check size={14} color="var(--accent)" aria-hidden="true" />} {z.clientName}</div>
                    <div className="muted">{z.orderNo}{z.delivery ? ` · wyjazd ${fmtDate(dataZApi(z.delivery))}` : ''}</div>
                    <div className="muted">z tego kartonu pasuje <b>{num(brak)} szt.</b></div>
                  </div>)
              })}
            </div>
          </div>
          <div>
            <span className="label">2. Ile sztuk wyjąć</span>
            <div className="box" style={{ marginTop: 4 }}><table className="tbl">
              <thead><tr><th>W kartonie</th><th className="num" style={{ width: 70 }}>Jest</th><th className="num" style={{ width: 100 }}>Wyjmij</th><th className="num" style={{ width: 90 }}>Zostanie</th></tr></thead>
              <tbody>{pozycje.map(({ it, n, err }) => (
                <tr key={it.lineId} className="row editing">
                  <td style={{ whiteSpace: 'normal' }}><b>{it.recipeName} {num(it.kgPerUnit)} kg</b><span className="muted" style={{ display: 'block', fontSize: 'var(--fs-sm)' }}>{[it.productTypeName, it.packagingName].filter(Boolean).join(' · ')}</span>
                    {err && <span className="crit-ink" style={{ display: 'block', fontSize: 'var(--fs-sm)' }}>{err}</span>}</td>
                  <td className="num">{num(it.qty)}</td>
                  <td className="num"><input className={`field num${err ? ' invalid' : ''}`} inputMode="numeric" placeholder="0" disabled={!zam || busy} value={ile[it.lineId] ?? ''} aria-invalid={!!err}
                    onChange={e => setIle(x => ({ ...x, [it.lineId]: e.target.value }))} aria-label={`Wyjmij sztuk: ${it.recipeName} ${num(it.kgPerUnit)} kg`} /></td>
                  <td className="num"><b>{num(Math.max(0, it.qty - n))}</b></td>
                </tr>))}</tbody></table></div>
            {wszystko && <div className="note warn" style={{ marginTop: 10 }}><FlagIcon level="warn" size={15} /><div>To cała zawartość kartonu. Użyj „Przenieś sztuki…”, wtedy przejdzie cały karton z tym samym numerem.</div></div>}
            <span className="label" style={{ display: 'block', margin: '14px 0 4px' }}>3. Co dalej z kartonem {o.cartonNo}</span>
            <div role="radiogroup" aria-label="Co dalej z kartonem" className="ujm-wybory">
              {karta('dorob', szt ? `Dorobimy i dołożymy ${num(szt)} szt.` : 'Dorobimy i dołożymy', `${o.clientName} dalej dostaje ${num(razem)} szt. Brak trafia do planu produkcji. Magazyn widzi przy skanie, czego brakuje, i po dołożeniu waży karton.`)}
              {karta('mniejszy', szt ? `Karton zostaje mniejszy: ${num(Math.max(0, razem - szt))} szt.` : 'Karton zostaje mniejszy', `Zamówienie ${o.clientName} zmniejsza się o ujęte sztuki. Drukujesz nową kartkę${szt ? ` na ${num(Math.max(0, razem - szt))} szt., ${kg(Math.max(0, razemKg - masa))}` : ''}, magazyn ją nakleja i waży karton ponownie.`)}
            </div>
            <div className="note info" style={{ marginTop: 12 }}><FlagIcon level="info" size={15} /><div>Karton zachowuje numer{o.status === 'cold_storage' ? ' i miejsce w mroźni' : ''}. Stare ważenie przestaje być ważne. Na ujęte sztuki nie powstaje nowy karton.</div></div>
          </div>
        </div>
      </>}
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie ujęto:</b> {blad}</div></div>}
    </Dialog>
  )
}

/** Karton czeka: czego brakuje, dla kogo ujęto i zmiana decyzji z biura. */
export function UjeciaPalety({ order, p, closed }: { order: Order; p: Pallet; closed: boolean }) {
  const app = useApp()
  const { refresh } = useOrders()
  const [pytanie, setPytanie] = useState<'dolozone' | 'zmniejsz' | null>(null)
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const u = p.ujecia ?? []
  if (!u.length && !p.nowaKartka) return null
  const dorob = u.filter(x => x.tryb === 'dorob'), pokaz = dorob.length ? dorob : u
  const szt = pokaz.reduce((a, x) => a + x.qty, 0), masa = pokaz.reduce((a, x) => a + x.qty * x.kgPerUnit, 0)
  const drukuj = () => app.printPallets(order.id, [p.no])
  const zapisz = async () => {
    if (!pytanie || busy) return
    setBusy(true); setBlad(null)
    try {
      await biuroApi.ujecieDecyzja(p.id, pytanie)
      await refresh().catch(() => undefined)
      app.toast({ kind: 'ok', title: pytanie === 'dolozone' ? `Karton ${p.carton} jest znów pełny` : `Karton ${p.carton} zmniejszony o ${num(szt)} szt.` })
      setPytanie(null)
      if (pytanie === 'zmniejsz') drukuj()
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Serwer odmówił') } finally { setBusy(false) }
  }
  return <>
    <div className="note warn"><FlagIcon level="warn" size={15} /><div>
      <b>{dorob.length ? `W kartonie brakuje ${num(szt)} szt.` : !u.length ? 'Na kartonie jest stara kartka' : p.nowaKartka ? `Karton zmniejszony o ${num(szt)} szt. Wydrukuj nową kartkę` : `Karton zmniejszony o ${num(szt)} szt., czeka na ważenie`}</b>
      {pokaz.map(x => <div key={x.id}>{num(x.qty)} × {x.recipeName} {num(x.kgPerUnit)} kg dla {x.dlaKlienta} ({x.dlaZamowienia}), {x.kto}</div>)}
      {p.nowaKartka && <div>Ma być na niej {(p.wspolny?.length ?? 0) > 1 ? <>{p.wspolny!.map(c => `${c.clientName} ${num(c.qty)} szt.`).join(', ')}, razem {num(p.wspolny!.reduce((a, c) => a + c.qty, 0))} szt., {kg(p.wspolny!.reduce((a, c) => a + c.kg, 0))}</> : <>{num(palletQty(p))} szt., {kg(palletKg(order, p))}</>}.{u.length > 0 && ' Magazyn ją naklei i zważy karton, dopiero wtedy wjedzie na auto.'}
        <div style={{ marginTop: 8 }}><button className="btn sm primary" onClick={drukuj}><Printer size={14} />Drukuj nową kartkę</button></div></div>}
      {dorob.length > 0 && !closed && <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
        <button className="btn sm" onClick={() => setPytanie('dolozone')}>Sztuki dołożone</button>
        <button className="btn sm" onClick={() => setPytanie('zmniejsz')}>Zmniejsz karton</button></div>}
    </div></div>
    {pytanie && <Dialog title={pytanie === 'dolozone' ? `Karton ${p.carton} jest znów pełny?` : `Zmniejszyć karton ${p.carton} o ${num(szt)} szt.?`} icon={<PackageMinus size={20} color="var(--accent)" />} onClose={() => { if (!busy) setPytanie(null) }}
      footer={<><button className="btn" data-autofocus disabled={busy} onClick={() => setPytanie(null)}>Wróć</button><button className="btn primary" disabled={busy} onClick={() => void zapisz()}>{busy ? 'Zapisywanie…' : pytanie === 'dolozone' ? 'Tak, sztuki dołożone' : 'Zmniejsz i drukuj kartkę'}</button></>}>
      <p>{pytanie === 'dolozone' ? `Potwierdzasz, że w kartonie leży znów ${num(palletQty(p))} szt., ${kg(palletKg(order, p))}. Ostrzeżenie w magazynie zniknie, a karton zostanie „nie ważony”.`
        : `Karton będzie miał ${num(palletQty(p) - szt)} szt., ${kg(palletKg(order, p) - masa)}, a zamówienie ${order.no} zmniejszy się o ${num(szt)} szt. Zaraz wydrukujesz nową kartkę, a magazyn zważy karton.`}</p>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
    </Dialog>}
  </>
}
