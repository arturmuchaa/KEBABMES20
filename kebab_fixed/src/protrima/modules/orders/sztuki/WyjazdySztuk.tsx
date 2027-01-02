import { useEffect, useRef, useState } from 'react'
import { Ban, Bell, FileText, Pencil, Plus, ReceiptText, Truck, X } from 'lucide-react'
import { Dialog, useApp } from '../../../shell/context'
import { wyjazdySztukApi, type PozycjaSztuk, type WyjazdSztuk } from '@/lib/api'
import { kg, num } from '../../../data/model'
import { FlagIcon } from '../../../ui/Glyphs'
import { Pusto } from '../../../ui/Pusto'
import { SzkieletWierszy } from '../../../ui/Szkielet'
import { stanWyjazdu } from './model'
import { PoprawWyjazd } from './PoprawWyjazd'
import { Zawartosc, type PozycjaZawartosci } from './Zawartosc'

const dzien = (iso: string) => iso.slice(5, 10).split('-').reverse().join('.')
const godzina = (iso: string) => new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const zawartosc = (w: WyjazdSztuk): PozycjaZawartosci[] => [
  ...w.pozycje.filter(p => p.qty).map(p => ({ klucz: p.id, ile: p.qty, jm: 'szt.', kg: p.kg_per_unit, nazwa: p.receptura })),
  ...w.towary.filter(t => t.ilosc).map(t => ({ klucz: t.id, ile: t.ilosc, jm: t.jednostka, kg: 0, nazwa: t.nazwa }))]

/** Lista wyjazdów sztuk w Zamówieniach: co przygotowuje magazyn, co wyjechało, gdzie brakuje partii. */
export function WyjazdySztuk({ lista, blad, sel, onSel, odswiez }: { lista: WyjazdSztuk[] | null; blad: string | null; sel: string | null; onSel: (id: string | null) => void; odswiez: () => void }) {
  const app = useApp()
  const wybrany = lista?.find(w => w.id === sel)
  return (
    <div className={`workarea${wybrany ? ' side' : ''}`}>
      <div className="list-pane" style={{ flex: '1 1 55%' }}><div className="tbl-wrap"><table className="tbl ws-lista" aria-label="Wyjazdy sztuk">
        <thead><tr><th>Wyjazd</th><th>Klient</th><th>Stan</th><th>Co jedzie</th><th className="num">Razem</th><th className="hide-m">Auto</th><th className="hide-m">Dokumenty</th></tr></thead>
        <tbody>
          {!lista && !blad && <SzkieletWierszy kolumny={7} />}
          {!lista && blad && <tr><td colSpan={7}><Pusto ikona={<Truck size={20} />} tytul="Nie udało się pobrać wyjazdów">{blad}</Pusto></td></tr>}
          {lista?.length === 0 && <tr><td colSpan={7}><Pusto ikona={<Truck size={20} />} tytul="Nie ma jeszcze wyjazdów sztuk" akcja={<button className="btn sm primary" onClick={() => app.wyjazdSztuk()}><Plus size={14} />Nowy wyjazd sztuk</button>}>
            Małe dostawy ze stanu: magazyn dostaje dzwonek, a po załadunku powstaje WM i HDI.</Pusto></td></tr>}
          {lista?.map((w, i) => { const s = stanWyjazdu(w); return (
            <tr key={w.id} className={`row${i % 2 ? ' zebra' : ''}${w.id === sel ? ' sel' : ''}`} aria-selected={w.id === sel} onClick={() => onSel(w.id)} onDoubleClick={() => { if (w.status === 'szkic' || w.status === 'wyslany') app.wyjazdSztuk(w.id) }}>
              <td className="tnum">{dzien(w.data)}</td><td className="strong">{w.klient}</td>
              <td><span className={`tag ${s.ton}`}>{s.opis}</span></td>
              <td><Zawartosc pozycje={zawartosc(w)} /></td><td className="num"><b>{w.szt} szt.</b><div className="sub">{kg(w.kg)}</div></td><td className="hide-m">{w.plate}</td>
              <td className="hide-m">{w.dokumenty && <>{w.dokumenty.wm}{w.dokumenty.hdi && <div>HDI {w.dokumenty.hdi}</div>}</>}{w.faktury?.map(f => <div key={f}>{f === 'w trakcie' ? 'faktura w trakcie' : f}</div>)}</td>
            </tr>) })}
        </tbody></table></div></div>
      {wybrany && <Panel key={wybrany.id} w={wybrany} onClose={() => onSel(null)} odswiez={odswiez} />}
    </div>
  )
}

function Panel({ w: skrot, onClose, odswiez }: { w: WyjazdSztuk; onClose: () => void; odswiez: () => void }) {
  const app = useApp()
  const [pelny, setPelny] = useState<WyjazdSztuk | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [okno, setOkno] = useState<'anuluj' | 'cudze' | 'popraw' | null>(null)
  const lock = useRef(false)
  // Lista przyjeżdża bez partii do wyboru; pełny wyjazd bierzemy tylko dla otwartego panelu.
  const wersja = JSON.stringify([skrot.status, skrot.dzwonek, skrot.zmiany.length, skrot.faktury, skrot.pozycje.map(p => p.gotowe), skrot.cudze])
  useEffect(() => {
    let zywe = true
    wyjazdySztukApi.jeden(skrot.id).then(x => { if (zywe) setPelny(x) }).catch(e => { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać wyjazdu') })
    return () => { zywe = false }
  }, [skrot.id, wersja])
  const w = pelny ?? skrot
  const rob = async (f: () => Promise<WyjazdSztuk | { ok: boolean }>, po?: (x: WyjazdSztuk) => void) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try { const x = await f(); if ('id' in x) { setPelny(x); po?.(x) } odswiez(); setOkno(null) }
    catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać'); setOkno(null) } finally { lock.current = false; setBusy(false) }
  }
  const otwarty = w.status === 'szkic' || w.status === 'wyslany'
  const s = stanWyjazdu(w)
  const komplet = w.pozycje.every(p => p.gotowe - p.bez_partii >= p.qty)
  return (
    <div className="dock" style={{ flex: '1 1 45%', minWidth: 460 }} aria-label={`Wyjazd ${w.klient}`}>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{w.klient}</h2><span className={`tag ${s.ton}`}>{s.opis}</span></div>
        <div className="l2">{[`wyjazd ${dzien(w.data)}`, w.plate && `auto ${w.plate}`, `${w.szt} szt., ${kg(w.kg)}`, w.faktura === 'od_razu' ? 'faktura od razu' : 'faktura później'].filter(Boolean).join(', ')}</div>
        {!!w.faktury?.length && <div className="l2">faktura <b>{w.faktury.join(', ')}</b></div>}
        {w.uwagi && <div className="l2">{w.uwagi}</div>}</div>
        <div className="dock-actions"><button className="btn ghost icon" onClick={onClose} aria-label="Zamknij panel"><X size={17} /></button></div></div>
      <div className="dk-akcje" role="toolbar" aria-label="Działania na wyjeździe">
        {w.status === 'szkic' && <button className="btn sm primary" disabled={busy} onClick={() => void rob(() => wyjazdySztukApi.wyslij(w.id))}><Bell size={14} />Wyślij na magazyn</button>}
        {otwarty && <button className="btn sm" onClick={() => app.wyjazdSztuk(w.id)}><Pencil size={14} />Zmień…</button>}
        {otwarty && <button className="btn sm" disabled={busy} onClick={() => setOkno('cudze')}>{w.cudze ? 'Cofnij zgodę na towar innych klientów' : 'Zezwól na towar innych klientów…'}</button>}
        {otwarty && <button className="btn sm" disabled={busy} onClick={() => setOkno('anuluj')}><Ban size={14} />Anuluj…</button>}
        {w.czeka_na_partie && <button className="btn sm primary" disabled={busy || !komplet} data-tip={komplet ? undefined : 'Najpierw wybierz partię dla każdej sztuki'} onClick={() => void rob(() => wyjazdySztukApi.dokumenty(w.id), x => app.toast({ kind: x.dokumenty ? 'ok' : 'warn', title: x.dokumenty ? 'Wystawiono WM i HDI' : 'Dokumenty czekają', detail: x.dokumenty?.wm ?? x.powod }))}><FileText size={14} />Wystaw WM i HDI</button>}
        {w.dokumenty && !w.faktury?.length && <button className="btn sm primary" onClick={() => app.gotoFaktury(w.id)}><ReceiptText size={14} />Wystaw fakturę…</button>}
        {w.order_id && w.dokumenty && <button className="btn sm" onClick={() => app.gotoOrders({ select: w.order_id!, tab: 'documents', view: 'closed' })}><FileText size={14} />Dokumenty do druku</button>}
        {w.order_id && !w.faktury?.length && <button className="btn sm" onClick={() => setOkno('popraw')}><Pencil size={14} />Popraw wyjazd…</button>}
        {w.loading_id && !w.dokumenty && <button className="btn sm primary" onClick={() => app.openKurs(w.loading_id!, w.plate)}><FileText size={14} />Wystaw dokumenty…</button>}
      </div>
      <div className="dock-body"><div className="dock-pad">
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
        {w.powod && !w.dokumenty && <div className="note warn"><FlagIcon level="warn" size={15} /><div>{w.powod}</div></div>}
        {w.czeka_na_partie && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Auto pojechało, a magazyn nie znał partii. Wybierz ją poniżej, wtedy powstanie WM i HDI.</div></div>}
        <div className="box"><table className="tbl" aria-label="Sztuki w wyjeździe"><thead><tr><th>Kebab</th><th className="num">Sztuki</th><th>Partia</th></tr></thead><tbody>
          {w.pozycje.filter(p => p.qty || !w.order_id).map(p => <tr key={p.id} className="row"><td><b>{num(p.kg_per_unit)} kg</b><div className="sub">{p.rodzaj} {p.receptura}</div></td><td className="num">{p.qty}</td>
            <td style={{ whiteSpace: 'normal' }}><Partie p={p} wybor={w.czeka_na_partie} busy={busy} onWybor={(z, ile) => void rob(() => wyjazdySztukApi.partia(w.id, p.id, z, ile))} /></td></tr>)}
          {w.towary.filter(t => t.ilosc || !w.order_id).map(t => <tr key={t.id} className="row"><td>{t.nazwa}{t.klienta && <div className="sub">własność klienta</div>}</td><td className="num">{num(t.ilosc)} {t.jednostka}</td>
            <td>{w.status === 'szkic' ? '' : t.jest ? 'przygotowane' : <span className="muted">{otwarty ? 'jeszcze nie' : 'nie pojechało'}</span>}</td></tr>)}
        </tbody></table></div>
        {w.zmiany.length > 0 && <><div className="sect-h"><h3>Zmiany</h3></div>
          <div className="box"><table className="tbl"><tbody>{w.zmiany.map(z => <tr key={z.id} className="row"><td className="tnum" style={{ width: 110 }}>{godzina(z.kiedy)}</td>
            <td style={{ width: 130 }}>{z.skad === 'magazyn' ? <span className="tag warn">Magazyn</span> : 'Biuro'}{z.kto && <div className="sub">{z.kto}</div>}</td><td style={{ whiteSpace: 'normal' }}>{z.opis}</td></tr>)}</tbody></table></div></>}
      </div></div>
      {okno === 'popraw' && <PoprawWyjazd w={w} onClose={() => setOkno(null)} onZapis={x => {
        setPelny(x); setOkno(null); odswiez()
        app.toast({ kind: 'ok', title: 'Poprawiono wyjazd i stan magazynu', detail: x.dokumenty ? `Wydrukuj jeszcze raz: ${[x.dokumenty.wm, x.dokumenty.hdi && `HDI ${x.dokumenty.hdi}`].filter(Boolean).join(', ')}` : undefined }) }} />}
      {okno === 'anuluj' && <Dialog title="Anulować wyjazd?" onClose={() => setOkno(null)}
        footer={<><button className="btn" onClick={() => setOkno(null)} data-autofocus>Wróć</button><button className="btn primary" style={{ background: 'var(--crit)', borderColor: 'var(--crit)' }} disabled={busy} onClick={() => void rob(() => wyjazdySztukApi.anuluj(w.id))}>Anuluj wyjazd</button></>}>
        <p>Wyjazd zniknie z HMI magazynu. Stan się nie zmieni, bo nic jeszcze nie wyjechało.</p></Dialog>}
      {okno === 'cudze' && <Dialog title={w.cudze ? 'Cofnąć zgodę?' : 'Zezwolić na towar innych klientów?'} onClose={() => setOkno(null)}
        footer={<><button className="btn" onClick={() => setOkno(null)} data-autofocus>Wróć</button><button className="btn primary" disabled={busy} onClick={() => void rob(() => wyjazdySztukApi.cudze(w.id, !w.cudze))}>{w.cudze ? 'Cofnij zgodę' : 'Zezwól w tym wyjeździe'}</button></>}>
        <p>{w.cudze ? 'Magazyn znów wybierze tylko sztuki tego klienta i wolny towar.' : 'Magazyn będzie mógł wziąć do tego wyjazdu sztuki zrobione dla innego klienta. W jego zamówieniu pojawi się brak do dorobienia.'}</p></Dialog>}
    </div>
  )
}

function Partie({ p, wybor, busy, onWybor }: { p: PozycjaSztuk; wybor: boolean; busy: boolean; onWybor: (z: { goods_id: string; pallet_id: string | null }, ile: number) => void }) {
  const wybrane = Object.values(p.wybrane.reduce<Record<string, { partia: string; karton: string; qty: number }>>((a, x) => {
    const k = `${x.partia}|${x.karton}`; a[k] = { ...x, qty: (a[k]?.qty ?? 0) + x.qty }; return a }, {}))
  if (!wybor) return <>{wybrane.map(x => <div key={x.partia + x.karton}>{x.partia}{x.qty !== p.qty && ` (${x.qty} szt.)`}{x.karton && <span className="muted"> z kartonu {x.karton}</span>}</div>)}{!wybrane.length && <span className="faint">—</span>}</>
  const brak = p.qty - (p.gotowe - p.bez_partii)
  return <div style={{ display: 'grid', gap: 6 }}>
    {(p.zrodla ?? []).map(z => {
      const ile = p.wybrane.find(x => !x.unit_id && x.goods_id === z.goods_id && x.pallet_id === z.pallet_id)?.qty ?? 0
      return <label key={z.goods_id + z.pallet_id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <select className="field" style={{ width: 74 }} value={ile} disabled={busy} aria-label={`Sztuki z partii ${z.partia}${z.karton && ` z kartonu ${z.karton}`}`} onChange={e => onWybor(z, Number(e.target.value))}>
          {Array.from({ length: Math.min(z.szt, ile + brak) + 1 }, (_, n) => <option key={n} value={n}>{n} szt.</option>)}</select>
        <span><b>{z.partia}</b> <span className="muted">{z.karton ? `karton ${z.karton}` : 'luzem'}, jest {z.szt} szt.{z.obcy && `, zrobione dla: ${z.obcy}`}</span></span></label>
    })}
    {!p.zrodla?.length && <span className="muted">Na stanie nie ma takiego kebabu tego klienta.</span>}
    {brak > 0 && <span className="tag warn" style={{ justifySelf: 'start' }}>brakuje partii dla {brak} szt.</span>}
  </div>
}
