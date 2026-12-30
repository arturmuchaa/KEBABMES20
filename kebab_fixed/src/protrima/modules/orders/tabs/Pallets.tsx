import React, { useEffect, useMemo, useState } from 'react'
import { Plus, Printer, Wand2, Boxes, Lock, ScanLine, Pencil, Trash2, Check, Truck, ArrowRightLeft, LogOut, Split, Warehouse, PackageMinus, UserPlus } from 'lucide-react'
import { useApp, Dialog } from '../../../shell/context'
import { useOrders } from '../../../data/store'
import { computeMetrics, kg, num, palletKg, palletQty, PALLET_STATUS, type Order, type Pallet } from '../../../data/model'
import { PalletFlow, PalletStatusLabel, FlagIcon } from '../../../ui/Glyphs'
import { Pusto } from '../../../ui/Pusto'
import { ile, odm } from '../../../data/tekst'
import { WazeniePalety } from './WazeniePalety'
import { PasekAkcji, PasekZaznaczenia, AkcjeRzeczy, type Akcja } from '../../../ui/Akcje'
import { useDzialaniaZakladki } from '../dzialania'
import { nasluchujWydrukow } from '@/lib/druk/rejestr'
import { orderPalletsApi, type OrderPallet } from '@/lib/api'
import { WyjazdZBiuraDialog } from '../biuro/WyjazdZBiura'
import { PrzeniesSztukiDialog } from '../biuro/PrzeniesSztuki'
import { UjeciaPalety, UjmijSztukiDialog } from '../biuro/UjmijSztuki'
import { PrzeniesPaletyDialog } from '../biuro/PrzeniesPalety'
import { DolozKlientaDialog, RozdzielKartonDialog, SkladWspolnego, opisCzesci } from '../biuro/WspolnyKarton'
import { WyjazdZMrozniDialog } from '../biuro/WyjazdZMrozni'
import { PodzielDostawyDialog } from '../biuro/PodzielDostawy'
import { NaMagazynDialog } from '../biuro/NaMagazyn'
import { PropozycjeMagazynu } from '../biuro/PropozycjeMagazynu'
import { WyslanePalety } from './WyslanePalety'
import { PozycjePalety, Rodzaj, Tuleja } from './KafelPalety'
import { bezPalety, bledyPalety, rozpisz, sztukNaPalete, wykryjSztuki, zDodanymi, zZmieniona, MAX_KG_RESZTKI, STANDARD_SZTUK, WARIANTY_SZTUK, type ItemLite } from '../palety/model'

/** Zasada numeracji palet — w notce przy szczegółach palety i w podpowiedzi „Nowa paleta”. */
const STALE_NUMERY = 'Numery palet i kartonów są stałe — usunięta paleta nie oddaje numeru, nowa dostaje kolejny.'

/**
 * Palety zamówienia. Zapis przez orderPalletsApi.save — zawsze ze świeżej listy
 * z serwera (palety/model.ts), numer i karton nowej palety nadaje serwer.
 * Kartki palet: KartkiPaletDialog (w próbie bez QR i bez druku — prawdziwe adresy palet).
 */
export function PalletsTab({ order }: { order: Order }) {
  // Zakończone: palety tylko do podglądu, doczytane na żądanie (reklamacje).
  return order.status === 'done' ? <WyslanePalety order={order} /> : <PaletyZamowienia order={order} />
}

function PaletyZamowienia({ order }: { order: Order }) {
  const app = useApp()
  const { refresh, orders } = useOrders()
  const m = computeMetrics(order)
  const [selNo, setSelNo] = useState<number | null>(order.pallets[0]?.no ?? null)
  const [marked, setMarked] = useState<number[]>([])
  const [dlg, setDlg] = useState<null | { t: 'new' } | { t: 'edit'; p: Pallet } | { t: 'del'; p: Pallet } | { t: 'auto' } | { t: 'wyjazd' } | { t: 'przenies'; p: Pallet } | { t: 'ujmij'; p: Pallet } | { t: 'mroznia'; p: Pallet } | { t: 'przeniesPalety' } | { t: 'podziel' } | { t: 'naMagazyn' } | { t: 'doloz'; p: Pallet } | { t: 'rozdziel'; p: Pallet }>(null)
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const [wszystkiePoz, setWszystkiePoz] = useState(false)
  const closed = order.status === 'done' || order.status === 'cancelled'
  useEffect(() => { setSelNo(order.pallets[0]?.no ?? null); setMarked([]); setWszystkiePoz(false) }, [order.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Po wydruku kartek (także z innego okna) znaczniki „wydrukowano” od razu, bez czekania na odpytanie.
  useEffect(() => nasluchujWydrukow(d => { if (d.orderId === order.id) void refresh() }), [order.id, refresh])

  const onPal = useMemo(() => {
    const r: Record<string, number> = {}
    order.pallets.forEach(p => p.items.forEach(it => { r[it.lineId] = (r[it.lineId] ?? 0) + it.qty }))
    return r
  }, [order.pallets])
  /** Wolne sztuki pozycji, opcjonalnie oddając zawartość edytowanej palety. */
  const wolne = (pomin?: Pallet) => Object.fromEntries(order.lines.map(l => [l.id,
    Math.max(0, l.qty - (onPal[l.id] ?? 0) + (pomin?.items.find(i => i.lineId === l.id)?.qty ?? 0))]))
  const sel = order.pallets.find(p => p.no === selNo) ?? null
  const lineOf = (id: string) => order.lines.find(l => l.id === id)

  /** Zapis: świeża lista z serwera → zmiana → PUT → odświeżenie widoku. Odmowa serwera jego słowami. */
  const zapisz = async (build: (fresh: OrderPallet[]) => OrderPallet[], ok: string, poZapisie?: (zapisane: OrderPallet[]) => void) => {
    setBusy(true); setBlad(null)
    try {
      const fresh = await orderPalletsApi.list(order.id)
      const zapisane = await orderPalletsApi.save(order.id, build(fresh))
      await refresh()
      app.toast({ kind: 'ok', title: ok })
      poZapisie?.(zapisane)
      setDlg(null)
    } catch (e) {
      setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać palet')
    } finally { setBusy(false) }
  }

  const maPalety = order.pallets.length > 0
  const bezKartki = order.pallets.filter(p => !p.printedAt).length
  // Pasek „Rozpisanie”: pozycja rozpisana w całości to norma — zwinięta do liczby (duże zamówienie ma 20+ pozycji
  // i w panelu z boku pasek spychał palety o ekran niżej). Widać pozycje w toku i rozpis ponad zamówienie.
  const pelne = order.lines.filter(l => (onPal[l.id] ?? 0) === l.qty)
  const naPasku = wszystkiePoz ? order.lines : order.lines.filter(l => (onPal[l.id] ?? 0) !== l.qty)

  // Jeden układ akcji (projekt 2026-12-19): pasek zakładki · pasek zaznaczenia · akcje palety.
  const doRuchu = order.pallets.filter(p => marked.includes(p.no) && p.status !== 'loaded' && p.status !== 'shipped')
  const bezZazn = 'Zaznacz palety ptaszkiem'
  const pasek: Akcja[] = [
    { id: 'druk', label: 'Drukuj wszystkie kartki', icon: <Printer size={15} />, ukryta: !maPalety, run: () => app.printPallets(order.id) },
    { id: 'zaladuj', label: 'Załaduj na auto z biura…', icon: <Truck size={15} />, disabled: busy, glowna: true, przygaszona: m.unassignedQty > 0,
      ukryta: closed || !order.pallets.some(p => p.status !== 'shipped' && palletQty(p) > 0),
      tip: 'Załaduj kartony na auto i zakończ kurs z biura — gdy na HMI nikt nie potwierdził załadunku', run: () => setDlg({ t: 'wyjazd' }) },
    { id: 'nowa', label: 'Nowa paleta', icon: <Plus size={15} />, wMenu: true, ukryta: closed || !maPalety, disabled: busy || m.unassignedQty === 0, run: () => setDlg({ t: 'new' }) },
    { id: 'auto', label: 'Rozpisz automatycznie', icon: <Wand2 size={15} />, wMenu: true, ukryta: closed || !maPalety, disabled: busy || m.unassignedQty === 0, run: () => setDlg({ t: 'auto' }) },
    { id: 'podziel', label: 'Podziel na dostawy…', icon: <Split size={15} />, wMenu: true, ukryta: closed || !order.lines.length, disabled: busy,
      tip: 'Część zamówienia na inny dzień: zaznaczone palety i nierozpisane sztuki do nowego zamówienia z datą wyjazdu', run: () => setDlg({ t: 'podziel' }) },
    { id: 'na-magazyn', label: 'Odłóż na magazyn…', icon: <Warehouse size={15} />, wMenu: true, ukryta: closed || !maPalety, disabled: busy || !doRuchu.length,
      tip: doRuchu.length ? 'Palety czekają na magazynie z tym samym kartonem i miejscem w mroźni — dołączą do następnego zamówienia klienta' : bezZazn, run: () => setDlg({ t: 'naMagazyn' }) },
  ]
  const zaznaczenie: Akcja[] = [
    { id: 'druk-zazn', label: `Drukuj kartki (${marked.length})`, krotko: 'Drukuj', icon: <Printer size={15} />, disabled: !marked.length, tip: marked.length ? undefined : bezZazn,
      run: () => app.printPallets(order.id, marked) },
    { id: 'przenies-palety', label: 'Przenieś…', icon: <ArrowRightLeft size={15} />, ukryta: closed, disabled: busy || !doRuchu.length,
      tip: doRuchu.length ? 'Całe palety — także zważone — do innego zamówienia klienta albo do nowego. Kartki działają dalej.' : 'Palety na aucie albo wysłane nie przechodzą do innego zamówienia',
      run: () => setDlg({ t: 'przeniesPalety' }) },
    { ...pasek[4], wMenu: false, krotko: 'Podziel' },
    { ...pasek[5], wMenu: false, krotko: 'Na magazyn' },
  ]
  // Wspólny karton: sztuk nie wyjmuje się po cichu jednemu klientowi — najpierw „Rozdziel karton…”.
  const wspolny = (p: Pallet) => (p.wspolny?.length ?? 0) > 1
  const przedAutem = (p: Pallet) => p.status !== 'loaded' && p.status !== 'shipped'
  const akcjePalety = (p: Pallet): Akcja[] => closed ? [] : [
    { id: 'ujmij', label: 'Ujmij sztuki…', icon: <PackageMinus size={14} />, disabled: busy,
      ukryta: wspolny(p) || !((p.status === 'packed' || p.status === 'cold') && palletQty(p) > 1),
      tip: 'Wyjmij część sztuk ze spakowanego kartonu dla innego zamówienia — karton zostaje, nowy nie powstaje', run: () => setDlg({ t: 'ujmij', p }) },
    { id: 'przenies-sztuki', label: 'Przenieś sztuki…', icon: <ArrowRightLeft size={14} />, disabled: busy,
      ukryta: wspolny(p) || !((p.status === 'created' || p.status === 'packed' || p.status === 'cold') && palletQty(p) > 0),
      tip: 'Daj sztuki z tego kartonu innemu zamówieniu — także innego klienta', run: () => setDlg({ t: 'przenies', p }) },
    { id: 'doloz-klienta', label: 'Dołóż innego klienta…', icon: <UserPlus size={14} />, disabled: busy, ukryta: !przedAutem(p) || palletQty(p) === 0,
      tip: 'Wspólny karton: jeden numer i jedna kartka, a zamówienia i dokumenty każdego klienta osobne', run: () => setDlg({ t: 'doloz', p }) },
    { id: 'rozdziel', label: 'Rozdziel karton…', icon: <Split size={14} />, disabled: busy, ukryta: !przedAutem(p) || !wspolny(p),
      tip: 'Każdy klient znowu dostaje osobny karton', run: () => setDlg({ t: 'rozdziel', p }) },
    { id: 'mroznia', label: 'Wyjedź z mroźni…', icon: <LogOut size={14} />, disabled: busy, ukryta: p.status !== 'cold',
      tip: 'Karton wraca z mroźni do pakowania — do poprawek, jak „Wyjedź z mroźni” na HMI', run: () => setDlg({ t: 'mroznia', p }) },
    { id: 'edit', label: 'Zmień zawartość', icon: <Pencil size={14} />, disabled: busy, ukryta: p.status !== 'created', run: () => setDlg({ t: 'edit', p }) },
    { id: 'del', label: 'Usuń paletę', icon: <Trash2 size={14} />, danger: true, disabled: busy, ukryta: p.status !== 'created', run: () => setDlg({ t: 'del', p }) },
  ]
  useDzialaniaZakladki('Palety', [...pasek, ...zaznaczenie.map(a => a.disabled && !marked.length ? { ...a, tip: bezZazn } : a)])

  return (
    <div className="dock-pad">
      {!closed && <PropozycjeMagazynu order={order} />}
      {blad && !dlg && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie zapisano:</b> {blad}</div></div>}
      {/* Bez palet nie ma czego wybrać — kolumna szczegółów znika, a pusty stan zajmuje całą szerokość
          (.pal-layout.solo: jedna kolumna siatki zamiast pustego miejsca po prawej). */}
      <div className={`pal-layout${maPalety ? '' : ' solo'}`}>
        <div className="pal-main">
          <div className="sect-h">
            <h3>Palety zamówienia</h3>
            {(maPalety || !closed) && <span className="sub">{m.palletsTotal ? `${m.palletsReady} z ${m.palletsTotal} gotowych · ${m.palletsLoaded} załadowanych` : 'nierozpisane'}</span>}
            {bezKartki > 0 && <span className="warn-ink strong" data-tip="Tych kartek nikt jeszcze nie wydrukował — mroźnia nie zeskanuje palety bez kartki">{ile(bezKartki, 'paleta', 'palety', 'palet')} bez kartki</span>}
            {(maPalety || !closed) && <PasekAkcji akcje={pasek} />}
          </div>
          <PasekZaznaczenia ile={marked.length} rzeczownik={['paletę', 'palety', 'palet']} akcje={zaznaczenie} onOdznacz={() => setMarked([])} />
          {order.lines.length > 0 && maPalety && (
            <div className="box astrip" aria-label="Rozpisanie pozycji na palety">
              {/* Akcja w nagłówku paska, nie na jego końcu — w panelu z boku koniec paska bywa ekran niżej. */}
              <div className="astrip-h">
                <span className="ah">Rozpisanie</span>
                <span className="grow" />
                {m.unassignedQty > 0
                  ? (closed ? <span className="muted">{num(m.unassignedQty)} szt. bez palety</span>
                    : <button className="btn sm primary" disabled={busy} onClick={() => setDlg({ t: 'auto' })}><Wand2 size={14} />Rozpisz pozostałe ({num(m.unassignedQty)} szt.)</button>)
                  : <span className="tag ok"><Check size={13} aria-hidden="true" />wszystko rozpisane</span>}
              </div>
              <div className="astrip-b">
                {naPasku.map(l => {
                  const on = onPal[l.id] ?? 0
                  return (
                    <span key={l.id} className={`achip${on > l.qty ? ' over' : ''}`} data-tip={`Poz. ${l.lp}: ${l.product}, ${l.recipe} ${l.kgPerUnit} kg${l.packaging ? `, tuleja ${l.packaging}` : ''}\nNa paletach ${on} z ${l.qty} szt.${on > l.qty ? `\nROZPIS PONAD ZAMÓWIENIE o ${on - l.qty} szt.` : ''}`}>
                      <span className="t"><span><Rodzaj p={l.product} />{l.recipe} {l.kgPerUnit} kg<Tuleja n={l.packaging} /></span>
                        <span className="num">{on > l.qty && <span className="alert-ico crit"><FlagIcon level="crit" size={13} /></span>}<b>{on}</b>/{l.qty}</span></span>
                      <span className="bar" aria-hidden="true"><i style={{ width: `${Math.min(100, on / l.qty * 100)}%` }} /></span>
                    </span>
                  )
                })}
                {pelne.length > 0 && (
                  <button type="button" className="btn sm ghost achip-more" aria-expanded={wszystkiePoz} onClick={() => setWszystkiePoz(v => !v)}>
                    {wszystkiePoz ? 'Zwiń rozpisane w całości'
                      : <><Check size={14} aria-hidden="true" />{ile(pelne.length, 'pozycja rozpisana', 'pozycje rozpisane', 'pozycji rozpisanych')} w całości · pokaż</>}
                  </button>
                )}
              </div>
            </div>
          )}
          {/* Palet zamkniętych zamówień program nie wczytuje (data/store.tsx) — nie twierdzimy, że ich nie było. */}
          {!maPalety && closed && (
            <div className="box"><Pusto ikona={<Boxes size={22} />} tytul="Zamówienie zamknięte">Palet zamkniętego zamówienia już się tu nie pokazuje — rozpis się nie zmienia.</Pusto></div>
          )}
          {!maPalety && !closed && (
            <div className="box empty-state">
              <Boxes size={28} color="var(--ink-3)" />
              <div className="es-text">
                <div className="strong">Palety nie są rozpisane</div>
                <div className="muted" style={{ fontSize: 'var(--fs-sm)' }}>{num(m.unassignedQty)} szt. ({kg(m.orderedKg)}) czeka na przypisanie. Rozpis automatyczny układa pełne palety wg standardu sztuk (np. 20 × 40 kg), resztki łączy po recepturze — przed zapisem zobaczysz podgląd.</div>
              </div>
              <button className="btn" disabled={busy} onClick={() => setDlg({ t: 'new' })} data-tip={STALE_NUMERY}><Plus size={15} />Nowa paleta</button>
              <button className="btn primary" disabled={busy} onClick={() => setDlg({ t: 'auto' })}><Wand2 size={15} />Rozpisz automatycznie</button>
            </div>
          )}
          {maPalety && (
            <div className="pal-grid">
              {[...order.pallets].sort((a, b) => a.no - b.no).map(p => (
                <PalletCard key={p.id} order={order} p={p} sel={p.no === selNo} marked={marked.includes(p.no)}
                  onSelect={() => setSelNo(p.no)} onMark={() => setMarked(ms => ms.includes(p.no) ? ms.filter(n => n !== p.no) : [...ms, p.no])} />
              ))}
              {!closed && (
                <button className="pal add" onClick={() => setDlg({ t: 'new' })} disabled={m.unassignedQty === 0 || busy} data-tip={m.unassignedQty === 0 ? 'Wszystkie sztuki są już rozpisane' : STALE_NUMERY}>
                  <Plus size={18} />Nowa paleta<span className="muted" style={{ fontSize: 'var(--fs-sm)', fontWeight: 400 }}>{m.unassignedQty ? `${num(m.unassignedQty)} szt. do rozpisania` : 'wszystko rozpisane'}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {maPalety && <aside className="side">
          {!sel && <div className="box" style={{ padding: 14 }}><span className="muted">Wybierz paletę, aby zobaczyć jej etapy i zmienić zawartość.</span></div>}
          {sel && (
            <div className="box">
              <div className="panel-h"><h2 style={{ fontSize: 'var(--fs-md)' }}>Paleta {sel.no}</h2><span className="code muted">karton {sel.carton}</span>
                <span className="tools"><PalletStatusLabel status={sel.status} /></span></div>
              <div style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <PalletFlow status={sel.status} />
                <dl className="kv">
                  <dt>Zawartość</dt><dd className="num">{palletQty(sel)} szt. · {kg(palletKg(order, sel))}</dd>
                  <dt>Spakowana</dt><dd>{sel.status === 'created' ? 'nie — rozpisana' : sel.status === 'packing' ? 'w pakowaniu' : 'tak'}</dd>
                  <dt>Mroźnia</dt><dd className="num">{sel.coldAt ?? '—'}</dd>
                  <dt>Załadowano</dt><dd className="num">{sel.loadedAt ?? '—'}</dd>
                  <dt>Rejestracja</dt><dd>{sel.by ? <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><ScanLine size={14} />{sel.by}</span> : '—'}</dd>
                </dl>
                {wspolny(sel) && <div><span className="label">Wspólny karton</span><div className="box" style={{ marginTop: 4 }}><SkladWspolnego czesci={sel.wspolny!} orderId={order.id} /></div></div>}
                <UjeciaPalety key={sel.id} order={order} p={sel} closed={closed} />
                <AkcjeRzeczy tytul={`Działania na palecie ${sel.no}`} akcje={akcjePalety(sel)} />
                {!sel.ujecia?.length && <WazeniePalety p={sel} />}
                {!closed && sel.status !== 'created' && <div className="note"><Lock size={15} /><div>Paleta jest w obiegu ({PALLET_STATUS[sel.status].toLowerCase()}) — zawartość zmienisz po cofnięciu na halę.{sel.status === 'cold' || sel.status === 'packed' ? ' Sztuki możesz przenieść do innego zamówienia. Cały karton przeniesiesz z tym samym numerem i miejscem w mroźni; przy części sztuk karton wyjedzie z mroźni.' : ''}</div></div>}
              </div>
            </div>
          )}
          <div className="note"><Lock size={15} /><div>{STALE_NUMERY}</div></div>
        </aside>}
      </div>

      {dlg?.t === 'new' && <PaletaDialog title="Nowa paleta" order={order} wolne={wolne()} busy={busy} blad={blad} onClose={() => { setDlg(null); setBlad(null) }}
        onSave={items => zapisz(fresh => zDodanymi(fresh, [{ items }]), 'Dodano paletę', z => setSelNo(Math.max(...z.map(p => p.palletNo))))} />}
      {dlg?.t === 'edit' && <PaletaDialog title={`Paleta ${dlg.p.no} — zawartość`} order={order} wolne={wolne(dlg.p)} start={dlg.p.items} busy={busy} blad={blad} onClose={() => { setDlg(null); setBlad(null) }}
        onSave={items => zapisz(fresh => zZmieniona(fresh, dlg.p.id, items), `Zapisano paletę ${dlg.p.no}`)} />}
      {dlg?.t === 'del' && <Dialog title={`Usunąć paletę ${dlg.p.no}?`} icon={<Trash2 size={20} color="var(--crit)" />} onClose={() => { if (!busy) { setDlg(null); setBlad(null) } }}
        footer={<><button className="btn" onClick={() => { setDlg(null); setBlad(null) }} data-autofocus disabled={busy}>Wróć</button>
          <button className="btn primary" style={{ background: 'var(--crit)', borderColor: 'var(--crit)' }} disabled={busy}
            onClick={() => zapisz(fresh => bezPalety(fresh, dlg.p.id), `Usunięto paletę ${dlg.p.no}`, () => setSelNo(null))}>{busy ? 'Zapisywanie…' : 'Usuń paletę'}</button></>}>
        <p>Karton <span className="code">{dlg.p.carton}</span> · {palletQty(dlg.p)} szt. · {kg(palletKg(order, dlg.p))}. Sztuki wrócą do puli „do rozpisania”.</p>
        <div className="note warn"><FlagIcon level="warn" size={15} /><div>Numer {dlg.p.no} i karton zostają zablokowane — nie zostaną nadane innej palecie (wydrukowana kartka nie wskaże innego towaru).</div></div>
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie zapisano:</b> {blad}</div></div>}
      </Dialog>}
      {dlg?.t === 'wyjazd' && <WyjazdZBiuraDialog order={order} onClose={() => setDlg(null)} />}
      {dlg?.t === 'przeniesPalety' && <PrzeniesPaletyDialog order={order} inne={orders ?? []}
        pallets={order.pallets.filter(p => marked.includes(p.no) && p.status !== 'loaded' && p.status !== 'shipped')}
        onClose={() => { setDlg(null); setMarked([]) }} />}
      {dlg?.t === 'podziel' && <PodzielDostawyDialog order={order}
        pallets={order.pallets.filter(p => marked.includes(p.no) && p.status !== 'loaded' && p.status !== 'shipped')}
        onClose={() => { setDlg(null); setMarked([]) }} />}
      {dlg?.t === 'naMagazyn' && <NaMagazynDialog order={order}
        pallets={order.pallets.filter(p => marked.includes(p.no) && p.status !== 'loaded' && p.status !== 'shipped')}
        onClose={() => { setDlg(null); setMarked([]) }} />}
      {dlg?.t === 'mroznia' && <WyjazdZMrozniDialog order={order} p={dlg.p} onClose={() => setDlg(null)} />}
      {dlg?.t === 'doloz' && <DolozKlientaDialog p={dlg.p} onClose={() => setDlg(null)} />}
      {dlg?.t === 'rozdziel' && <RozdzielKartonDialog order={order} p={dlg.p} onClose={() => setDlg(null)} />}
      {dlg?.t === 'ujmij' && <UjmijSztukiDialog palletId={dlg.p.id} onClose={() => setDlg(null)} />}
      {dlg?.t === 'przenies' && <PrzeniesSztukiDialog palletId={dlg.p.id} onClose={() => setDlg(null)} />}
      {dlg?.t === 'auto' && <RozpisDialog order={order} wolne={wolne()} busy={busy} blad={blad} onClose={() => { setDlg(null); setBlad(null) }}
        onSave={plan => zapisz(fresh => zDodanymi(fresh, plan.map(p => ({ items: p.items }))), `Utworzono ${ile(plan.length, 'paletę', 'palety', 'palet')}`)} lineOf={lineOf} />}
    </div>
  )
}

function PalletCard({ order, p, sel, marked, onSelect, onMark }: { order: Order; p: Pallet; sel: boolean; marked: boolean; onSelect: () => void; onMark: () => void }) {
  return (
    <div className={`pal${sel ? ' sel' : ''}`} role="button" tabIndex={0} aria-pressed={sel} onClick={onSelect}
      onKeyDown={e => { if (e.key === 'Enter') onSelect(); if (e.key === ' ') { e.preventDefault(); onMark() } }}
      aria-label={`Paleta ${p.no}, karton ${p.carton}, ${PALLET_STATUS[p.status]}`}>
      <div className="ph">
        <span className="pno">Paleta {p.no}</span><span className="pc code">{p.carton}</span>
        <input type="checkbox" className="cbx" checked={marked} onChange={onMark} onClick={e => e.stopPropagation()} aria-label={`Zaznacz paletę ${p.no} (wydruk kartek, przeniesienie)`} />
      </div>
      <PozycjePalety pozycje={p.items.map(it => {
        const l = order.lines.find(x => x.id === it.lineId)
        return { qty: it.qty, wyrob: l && { kgPerUnit: l.kgPerUnit, receptura: l.recipe, rodzaj: l.product, tuleja: l.packaging } }
      })} />
      <WspolnyZ p={p} />
      {p.nowaKartka ? <div className="pprint warn-ink strong">wydrukuj nową kartkę</div> : p.printedAt
        ? <div className="pprint">{`wydrukowano ${p.printedAt}${p.printedBy ? ` · ${p.printedBy}` : ''}${(p.printCount ?? 0) > 1 ? ` · ${p.printCount}×` : ''}`}</div>
        : <div className="pprint warn-ink">kartka niewydrukowana</div>}
      <div className="pf">
        {p.ujecia?.length ? <span className="tag warn">{p.ujecia.some(u => u.tryb === 'dorob') ? `brakuje ${p.ujecia.filter(u => u.tryb === 'dorob').reduce((a, u) => a + u.qty, 0)} szt.` : 'do zważenia'}</span> : <PalletStatusLabel status={p.status} />}
        <PalletFlow status={p.status} />
        <span className="tot">{kg(palletKg(order, p))}</span>
      </div>
    </div>
  )
}

/** Na kafelku: z kim ten karton jest wspólny i ile jest w nim razem. */
function WspolnyZ({ p }: { p: Pallet }) {
  const inni = (p.wspolny ?? []).filter(c => c.palletId !== p.id)
  if (!inni.length) return null
  return <div className="pal-wsp"><b>Wspólny karton</b>
    {inni.map(c => <span key={c.palletId}>{c.clientName}: {opisCzesci(c)}</span>)}
    <span>razem {num(p.wspolny!.reduce((a, c) => a + c.qty, 0))} szt. · {kg(p.wspolny!.reduce((a, c) => a + c.kg, 0))}</span></div>
}

/** Okno nowej palety / zmiany zawartości: ile sztuk z każdej pozycji, limit = to, co zostało do rozpisania. */
export function PaletaDialog({ title, order, wolne, start, busy, blad, onClose, onSave }: {
  title: string; order: Order; wolne: Record<string, number>; start?: ItemLite[]; busy: boolean; blad: string | null
  onClose: () => void; onSave: (items: ItemLite[]) => void
}) {
  const pozycje = order.lines.filter(l => (wolne[l.id] ?? 0) > 0 || start?.some(s => s.lineId === l.id))
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries((start ?? []).map(s => [s.lineId, String(s.qty)])))
  const [tried, setTried] = useState(false)
  const items = Object.entries(qty).filter(([, v]) => v.trim() !== '').map(([id, v]) => ({ lineId: id, qty: Number(v.replace(',', '.')) }))
  const niezerowe = items.filter(i => i.qty !== 0)
  const errs = bledyPalety(niezerowe, wolne)
  const total = niezerowe.reduce((a, it) => a + (Number.isFinite(it.qty) ? it.qty * (order.lines.find(l => l.id === it.lineId)?.kgPerUnit ?? 0) : 0), 0)
  const empty = niezerowe.length === 0
  const go = () => { setTried(true); if (!empty && !Object.keys(errs).length && !busy) onSave(niezerowe) }
  return (
    <Dialog title={title} icon={<Boxes size={20} color="var(--accent)" />} onClose={() => { if (!busy) onClose() }}
      footer={<><span className="left">Masa palety: <b className="num">{kg(total)}</b>{total > 1000 && <span className="warn-ink"> · ponad 1000 kg</span>}</span>
        <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
        <button className="btn primary" onClick={go} disabled={busy}>{busy ? 'Zapisywanie…' : start ? 'Zapisz paletę' : 'Dodaj paletę'}</button></>}>
      <p className="muted" style={{ fontSize: 'var(--fs-sm)', margin: 0 }}>Wpisz, ile sztuk z każdej pozycji leży na palecie. {start ? 'Numer palety i karton się nie zmieniają.' : 'Numer i karton zostaną nadane automatycznie i nie zmienią się później.'}</p>
      <div className="box">
        <table className="tbl">
          <thead><tr><th>Pozycja</th><th className="num">Do rozpisania</th><th className="num" style={{ width: 130 }}>Na palecie</th></tr></thead>
          <tbody>{pozycje.map((l, i) => (
            <React.Fragment key={l.id}>
              <tr className="row editing"><td><Rodzaj p={l.product} /><b>{l.recipe}</b> {l.kgPerUnit} kg <span className="sub">poz. {l.lp}{l.packaging ? ` · ${l.packaging}` : ''}</span></td>
                <td className="num">{wolne[l.id] ?? 0} szt.</td>
                <td className="num"><input className={`field num${tried && errs[l.id] ? ' invalid' : ''}`} inputMode="numeric" value={qty[l.id] ?? ''} placeholder="0" autoFocus={i === 0}
                  onChange={e => setQty(q => ({ ...q, [l.id]: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') go() }} aria-label={`Sztuk z pozycji ${l.lp}`} /></td></tr>
              {tried && errs[l.id] && <tr className="err-row"><td colSpan={3}><span className="crit-ink" style={{ fontSize: 'var(--fs-sm)' }}>{errs[l.id]}</span></td></tr>}
            </React.Fragment>))}</tbody>
        </table>
      </div>
      {tried && empty && <div className="note crit"><FlagIcon level="crit" size={15} /><div>Wpisz ilość przynajmniej dla jednej pozycji.</div></div>}
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie zapisano:</b> {blad}</div></div>}
    </Dialog>
  )
}

/** Rozpis automatyczny pozostałych sztuk — standard pakowania biura, podgląd palet przed zapisem. */
export function RozpisDialog({ order, wolne, busy, blad, onClose, onSave, lineOf }: {
  order: Order; wolne: Record<string, number>; busy: boolean; blad: string | null
  onClose: () => void; onSave: (plan: ReturnType<typeof rozpisz>) => void; lineOf: (id: string) => Order['lines'][number] | undefined
}) {
  const wagi = useMemo(() => [...new Set(order.lines.filter(l => (wolne[l.id] ?? 0) > 0).map(l => l.kgPerUnit))].sort((a, b) => b - a), [order.lines, wolne])
  // 25 kg / 35 kg: wariant wykryty z palet już rozpisanych w zamówieniu albo z ilości (wykryjSztuki).
  const wykryte = useMemo(() => wykryjSztuki(order.lines, order.pallets), [order.lines, order.pallets])
  const [sztuk, setSztuk] = useState<Record<string, string>>(() => Object.fromEntries(wagi.map(w => [String(w), String(sztukNaPalete(w, wykryte))])))
  const [maxKg, setMaxKg] = useState(String(MAX_KG_RESZTKI))
  const [mieszane, setMieszane] = useState(true)
  const nadpisz = Object.fromEntries(Object.entries(sztuk).map(([w, v]) => [w, Math.floor(Number(v))]).filter(([, v]) => Number(v) > 0))
  const lim = Number(maxKg.replace(',', '.'))
  const ok = Number.isFinite(lim) && lim >= 100 && lim <= 1500 && wagi.every(w => Number(sztuk[String(w)]) >= 1)
  const plan = useMemo(() => ok ? rozpisz(order.lines, wolne, { nadpisz, maxKg: lim, mieszane }) : [], [order.lines, wolne, ok, lim, mieszane, JSON.stringify(nadpisz)]) // eslint-disable-line react-hooks/exhaustive-deps
  const pelnych = plan.filter(p => p.items.length === 1 && p.szt === sztukNaPalete(lineOf(p.items[0].lineId)?.kgPerUnit ?? 0, nadpisz)).length
  return (
    <Dialog wide title="Rozpis automatyczny palet" icon={<Wand2 size={20} color="var(--accent)" />} onClose={() => { if (!busy) onClose() }}
      footer={<><span className="left">{ile(plan.length, 'paleta', 'palety', 'palet')} ({pelnych} {odm(pelnych, 'pełna', 'pełne', 'pełnych')}) · {num(plan.reduce((a, p) => a + p.szt, 0))} szt. · {kg(plan.reduce((a, p) => a + p.kg, 0))}</span>
        <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
        <button className="btn primary" disabled={busy || !plan.length} onClick={() => onSave(plan)}>{busy ? 'Zapisywanie…' : `Utwórz ${ile(plan.length, 'paletę', 'palety', 'palet')}`}</button></>}>
      <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="label">Sztuk na pełną paletę</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{wagi.map(w => {
            const war = WARIANTY_SZTUK[w]
            return (
              <label key={w} className="chip" style={{ gap: 6, cursor: 'default' }}>
                {war
                  ? <select className="field" style={{ height: 26, width: 'auto', padding: '0 4px' }} value={sztuk[String(w)]} onChange={e => setSztuk(x => ({ ...x, [String(w)]: e.target.value }))} aria-label={`Sztuk na paletę, ${w} kg`}>
                      {war.map(n => <option key={n} value={n}>{n} ({num(n * w)} kg)</option>)}</select>
                  : <input className="field num" style={{ height: 26, width: 56 }} inputMode="numeric" autoComplete="off" value={sztuk[String(w)] ?? ''} onChange={e => setSztuk(x => ({ ...x, [String(w)]: e.target.value }))} aria-label={`Sztuk na paletę, ${w} kg`} />}
                <b>× {num(w)} kg</b>
                {!war && <span className="muted" data-tip={STANDARD_SZTUK[w] ? 'Standard biura' : 'Waga spoza standardu — ok. 900 kg na paletę'}>{num((Number(sztuk[String(w)]) || 0) * w)} kg</span>}
                {war && <span className="muted" data-tip={order.pallets.some(p => p.items.length === 1 && order.lines.find(l => l.id === p.items[0].lineId)?.kgPerUnit === w) ? 'Wykryte z palet już rozpisanych w tym zamówieniu' : 'Wykryte z ilości w zamówieniu (wariant bez reszty)'}>auto</span>}
              </label>
            )
          })}</div>
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="label">Paleta z resztek — maks.</span>
          <span><input className={`field num w-num${Number.isFinite(lim) && lim >= 100 && lim <= 1500 ? '' : ' invalid'}`} inputMode="numeric" value={maxKg} onChange={e => setMaxKg(e.target.value)} aria-label="Maksymalna masa palety z resztek w kg" /> <span className="sub">kg</span></span>
        </label>
        <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center', alignSelf: 'flex-end', height: 32 }}>
          <input type="checkbox" className="cbx" checked={mieszane} onChange={e => setMieszane(e.target.checked)} />Resztki różnych receptur razem, gdy inaczej się nie da
        </label>
      </div>
      {!ok && <div className="note crit">Sztuk na paletę: co najmniej 1; masa palety z resztek: 100–1500 kg.</div>}
      <div className="box" style={{ maxHeight: 320, overflow: 'auto' }}>
        <table className="tbl">
          <thead><tr><th>Nowa paleta</th><th>Zawartość</th><th className="num">Sztuk</th><th className="num">Masa</th><th /></tr></thead>
          <tbody>{plan.map((p, i) => {
            const pelna = p.items.length === 1 && p.szt === sztukNaPalete(lineOf(p.items[0].lineId)?.kgPerUnit ?? 0, nadpisz)
            return (
              <tr key={i} className="row"><td className="strong">{i + 1}.</td>
                <td style={{ whiteSpace: 'normal' }}>{p.items.map(it => { const l = lineOf(it.lineId); return <div key={it.lineId}><Rodzaj p={l?.product} /><b>{it.qty} × {l?.kgPerUnit ?? ''} kg {l?.recipe ?? ''}</b>{l?.packaging ? <span className="sub" style={{ display: 'inline', marginLeft: 6 }}>{l.packaging}</span> : null}</div> })}</td>
                <td className="num">{p.szt}</td><td className="num">{kg(p.kg)}</td>
                <td>{pelna ? <span className="tag ok">pełna</span> : p.mieszana ? <span className="tag warn">mieszana</span> : <span className="tag outline">z resztek</span>}</td></tr>
            )
          })}</tbody>
        </table>
      </div>
      <div className="note info"><FlagIcon level="info" size={15} /><div>Kolejność jak w biurze: pełne palety jednej pozycji, potem resztki tej samej receptury, rodzaju i tulei, potem tej samej receptury, na końcu mieszane. Sztuka nie jest dzielona. Numery i kartony zostaną nadane automatycznie; paletę można zmienić lub usunąć, dopóki nie zacznie się pakowanie.</div></div>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie zapisano:</b> {blad}</div></div>}
    </Dialog>
  )
}
