import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, ReceiptText } from 'lucide-react'
import { fakturySubiektApi, type KlientDoFaktury, type PropozycjaFirmy, type StanSubiekta } from '@/lib/api'
import { kg, num } from '../../data/model'
import { useApp } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { cenaZPola } from '../kontrahenci/Cennik'
import { Marza } from '../inne-towary/marza'
import { dataZa, komunikat, kwota, wartosc } from '../wysylki/FakturaSubiekt'
import { cenaKlucz, dniTerminu, doWyslania, ilosc, ilosciFirmy, inneCeny, ostatniaWm, podzialZDostaw, poleCeny, rozneMiesiace, waluta, wiersze, zostaje, type Podzial, type Ustalenia } from './model'

const dzien = (iso: string) => iso.slice(5, 10).split('-').reverse().join('.')
const suma = (k: KlientDoFaktury) => k.dostawy.reduce((s, d) => s + d.pozycje.reduce((a, p) => a + (p.jm ? 0 : p.zostalo), 0), 0)

export function DoWystawienia({ klienci, blad, stan, odswiez, onWystawione }: { klienci: KlientDoFaktury[] | null; blad: string | null; stan: StanSubiekta | null; odswiez: () => Promise<void>; onWystawione: () => void }) {
  const [sel, setSel] = useState<string | null>(null)
  const wybrany = klienci?.find(k => k.id === sel) ?? klienci?.[0]
  if (klienci?.length === 0) return <div className="workarea"><Pusto ikona={<ReceiptText size={20} />} tytul="Nic nie czeka na fakturę">Dostawa sztuk pojawi się tutaj zaraz po załadunku.</Pusto></div>
  if (!klienci && blad) return <div className="workarea"><Pusto ikona={<ReceiptText size={20} />} tytul="Nie udało się pobrać dostaw" akcja={<button className="btn sm" onClick={() => void odswiez()}>Spróbuj ponownie</button>}>{blad}</Pusto></div>
  return (
    <div className="workarea side">
      <div className="list-pane" style={{ flex: '0 0 360px' }}><div className="tbl-wrap"><table className="tbl" aria-label="Klienci do wyfakturowania">
        <thead><tr><th>Klient</th><th className="num">Dostawy</th><th className="num">Sztuki</th></tr></thead>
        <tbody>{!klienci && <SzkieletWierszy kolumny={3} />}
          {klienci?.map((k, i) => <tr key={k.id} className={`row${i % 2 ? ' zebra' : ''}${k === wybrany ? ' sel' : ''}`} aria-selected={k === wybrany} onClick={() => setSel(k.id)}>
            <td className="strong" style={{ whiteSpace: 'normal' }}>{k.nazwa}</td><td className="num">{k.dostawy.length}</td><td className="num">{num(suma(k))}</td></tr>)}</tbody>
      </table></div></div>
      {wybrany && <Klient key={wybrany.id} k={wybrany} stan={stan} odswiez={odswiez} onWystawione={onWystawione} />}
    </div>
  )
}

function Klient({ k, stan, odswiez, onWystawione }: { k: KlientDoFaktury; stan: StanSubiekta | null; odswiez: () => Promise<void>; onWystawione: () => void }) {
  const app = useApp()
  const [odznaczone, setOdznaczone] = useState<string[]>([])
  const [firmy, setFirmy] = useState<string[]>([])
  const [wpisy, setWpisy] = useState<Podzial | null>(null)
  const [ust, setUst] = useState<Record<string, Ustalenia>>({})
  const [prop, setProp] = useState<{ dla: string; lista: PropozycjaFirmy[] } | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const wybrane = k.dostawy.filter(d => !d.blokada && !odznaczone.includes(d.wyjazd_id))
  // Zmieniły się dostawy (zaznaczenie albo załadunek w tle): stary podział już do nich nie pasuje.
  const odcisk = JSON.stringify(wybrane.map(d => [d.order_id, d.pozycje.map(p => p.zostalo)]))
  useEffect(() => { setWpisy(null) }, [odcisk])
  const w = useMemo(() => wiersze(wybrane), [odcisk]) // eslint-disable-line react-hooks/exhaustive-deps
  const podzial = wpisy ?? podzialZDostaw(wybrane)
  const kolumny = k.firmy.filter(f => firmy.includes(f.id) || wybrane.some(d => d.client_id === f.id))
  const ids = kolumny.map(f => f.id)
  const reszta = w.map(x => zostaje(x, podzial, ids))
  const zle = reszta.some(r => r === null || r < 0)
  const faktury = zle ? [] : kolumny.map(f => ({ f, ilosci: ilosciFirmy(w, podzial, f.id) })).filter(x => x.ilosci.length)

  const orderIds = wybrane.map(d => d.order_id!)
  const pytanie = JSON.stringify([orderIds, faktury.map(x => [x.f.id, x.ilosci])])
  useEffect(() => {
    if (!faktury.length) return
    let zywe = true
    const t = setTimeout(() => {
      fakturySubiektApi.dostawyPropozycja(orderIds, faktury.map(x => ({ client_id: x.f.id, currency: 'PLN', gotowka: false, termin_dni: null, ilosci: x.ilosci, lines: [] })))
        .then(lista => { if (zywe) { setProp({ dla: pytanie, lista }); setBlad(null) } }).catch(e => { if (zywe) setBlad(komunikat(e, 'Nie udało się przygotować faktury')) })
    }, 250)
    return () => { zywe = false; clearTimeout(t) }
  }, [pytanie]) // eslint-disable-line react-hooks/exhaustive-deps
  const swieze = prop?.dla === pytanie
  const gotowe = faktury.map(x => doWyslania(x.f.id, x.ilosci, prop?.lista.find(p => p.clientId === x.f.id), ust[x.f.id]))
  const mozna = !!stan?.polaczony && swieze && faktury.length > 0 && gotowe.every(Boolean) && !busy
  const wystaw = async () => {
    if (!mozna || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      const f = await fakturySubiektApi.zlecDostawy(orderIds, gotowe.map(g => g!))
      app.toast({ kind: 'ok', title: f.length > 1 ? `Subiekt wystawia ${f.length} faktury` : 'Subiekt wystawia fakturę', detail: k.nazwa })
      onWystawione()
    } catch (e) { setBlad(komunikat(e, 'Nie udało się zlecić faktury')); void odswiez() } finally { lock.current = false; setBusy(false) }
  }
  const ustaw = (id: string, z: Partial<Ustalenia>) => setUst(s => ({ ...s, [id]: { ...s[id], ...z } }))
  const szt = w.reduce((s, x) => s + (x.jm ? 0 : x.zostalo), 0)
  const inneFirmy = k.firmy.filter(f => !ids.includes(f.id))
  return (
    <div className="dock" style={{ flex: 1 }} aria-label={`Do wyfakturowania ${k.nazwa}`}>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{k.nazwa}</h2></div>
        <div className="l2">zaznaczone dostawy: <b>{wybrane.length}</b>, {num(szt)} szt., {kg(w.reduce((s, x) => s + x.zostalo * x.kg_per_unit, 0))}</div></div>
        <div className="dock-actions"><button type="button" className="btn primary" disabled={!mozna} onClick={() => void wystaw()}><FileText size={15} />{busy ? 'Wysyłam…' : faktury.length > 1 ? `Wystaw ${faktury.length} faktury w Subiekcie` : 'Wystaw fakturę w Subiekcie'}</button></div></div>
      <div className="dock-body"><div className="dock-pad">
        {stan && !stan.polaczony && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Subiekt nie jest połączony. Włącz PROTRIMĘ na komputerze z Subiektem.</div></div>}
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
        <div className="box"><table className="tbl" aria-label="Dostawy"><thead><tr><th style={{ width: 36 }} /><th>Dostawa</th><th>Dokument</th><th>Auto</th><th>Firma</th><th>Do faktury</th></tr></thead>
          <tbody>{k.dostawy.map(d => <tr key={d.wyjazd_id} className="row">
            <td><input type="checkbox" className="cbx" disabled={!!d.blokada} checked={wybrane.includes(d)} aria-label={`Dostawa ${dzien(d.data)}${d.wm ? `, ${d.wm}` : ''}`}
              onChange={e => { const jest = e.target.checked; setOdznaczone(s => (jest ? s.filter(x => x !== d.wyjazd_id) : [...s, d.wyjazd_id])) }} /></td>
            <td className="tnum">{dzien(d.data)}</td><td>{d.wm ?? ''}</td><td>{d.plate}</td><td style={{ whiteSpace: 'normal' }}>{d.klient}{d.od_razu && <div className="sub">faktura od razu</div>}</td>
            <td style={{ whiteSpace: 'normal' }}>{d.blokada
              ? <button type="button" className="btn sm" onClick={() => (d.loading_id && d.order_id ? app.openKurs(d.loading_id, d.plate) : app.gotoOrders({ view: 'sztuki', select: d.wyjazd_id }))}>{d.blokada}…</button>
              : d.pozycje.map(p => <div key={p.product_type_id + p.recipe_id + p.kg_per_unit}>{p.nazwa}{p.kg_per_unit ? ` ${num(p.kg_per_unit)} kg` : ''}, <b>{num(p.zostalo)} {p.jm || 'szt.'}</b></div>)}</td></tr>)}</tbody></table></div>
        {rozneMiesiace(wybrane) && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Zaznaczone dostawy są z różnych miesięcy. Jeśli księgowość chce je osobno, odznacz część i wystaw dwie faktury.</div></div>}
        {w.length > 0 && <>
          <div className="sect-h"><h3>{k.firmy.length > 1 ? 'Podział na firmy' : 'Ile na fakturę'}</h3>
            {inneFirmy.length > 0 && <div className="tools"><select className="field" value="" aria-label="Dodaj firmę do podziału" onChange={e => setFirmy(s => [...s, e.target.value])}>
              <option value="">Dodaj firmę…</option>{inneFirmy.map(f => <option key={f.id} value={f.id}>{f.nazwa}</option>)}</select></div>}</div>
          <div className="box" style={{ overflowX: 'auto' }}><table className="tbl" aria-label="Ilości na fakturach"><thead><tr><th>Towar</th><th className="num">Wydane</th>{kolumny.map(f => <th key={f.id} className="num" style={{ whiteSpace: 'normal' }}>{f.nazwa}</th>)}<th className="num">Zostaje</th></tr></thead>
            <tbody>{w.map((x, i) => <tr key={x.klucz} className="row"><td style={{ whiteSpace: 'normal' }}>{x.nazwa}{x.kg_per_unit ? <b> {num(x.kg_per_unit)} kg</b> : ''}</td><td className="num">{num(x.zostalo)} {x.jm || 'szt.'}</td>
              {kolumny.map(f => { const zly = ilosc(podzial[x.klucz]?.[f.id], x.jm) === null || (reszta[i] ?? 0) < 0; return <td key={f.id} className="num"><span className="wz-p-in fv-ile"><input className={`field num${zly ? ' invalid' : ''}`} inputMode="decimal" aria-invalid={zly}
                aria-label={`${x.nazwa}${x.kg_per_unit ? ` ${num(x.kg_per_unit)} kg` : ''}: ${f.nazwa}`} value={podzial[x.klucz]?.[f.id] ?? ''} placeholder="0" onFocus={e => e.currentTarget.select()}
                onChange={e => { const v = e.target.value; setWpisy({ ...podzial, [x.klucz]: { ...podzial[x.klucz], [f.id]: v } }) }} /><span>{x.jm || 'szt.'}</span></span></td> })}
              <td className="num">{reszta[i] === null ? '' : reszta[i]! < 0 ? <span className="tag crit">za dużo o {num(-reszta[i]!)}</span> : num(reszta[i]!)}</td></tr>)}</tbody></table></div>
          {faktury.map(x => <Firma key={x.f.id} nazwa={x.f.nazwa} nip={x.f.nip} p={prop?.lista.find(p => p.clientId === x.f.id)} u={ust[x.f.id]} ustaw={z => ustaw(x.f.id, z)} />)}
          <p className="muted">{faktury.length > 1 ? 'Data wystawienia: dzisiaj. Data zakończenia dostawy: ostatnia WM każdej faktury. W uwagach będą numery jej WM.' : <>Data wystawienia: dzisiaj. Data zakończenia dostawy: <b>{ostatniaWm(wybrane).split('-').reverse().join('.')}</b> (ostatnia WM). W uwagach faktury będą numery WM: <b>{wybrane.map(d => d.wm).join(', ')}</b>.</>} Towar klienta (np. jego bułki) nie wchodzi na fakturę.</p>
        </>}
      </div></div>
    </div>
  )
}

function Firma({ nazwa, nip, p, u, ustaw }: { nazwa: string; nip: string; p: PropozycjaFirmy | undefined; u: Ustalenia | undefined; ustaw: (z: Partial<Ustalenia>) => void }) {
  if (!p) return <div className="box fv-firma"><h3>{nazwa}</h3><p className="muted" role="status">Przygotowuję ceny…</p></div>
  if (p.blad) return <div className="box fv-firma"><h3>{nazwa}</h3><div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{p.blad}</div></div></div>
  const wal = waluta(u, p), ceny = p.lines.map((_, i) => cenaZPola(poleCeny(u, p, i))), dni = dniTerminu(u, p), zlyTermin = !u?.gotowka && dni === null
  const netto = p.lines.reduce((s, l, i) => s + (typeof ceny[i] === 'number' ? wartosc(l.ilosc ?? l.kg, ceny[i] as number) : 0), 0)
  return (
    <section className="box fv-firma" aria-label={`Faktura ${nazwa}`}>
      <div className="row-wrap"><h3>{nazwa}</h3>{nip && <span className="muted">NIP {nip}</span>}
        <div className="seg" role="group" aria-label={`Waluta: ${nazwa}`}>{(['PLN', 'EUR'] as const).map(x => <button key={x} type="button" aria-pressed={wal === x} onClick={() => { if (x !== wal) ustaw({ waluta: x, ceny: {} }) }}>{x}</button>)}</div>
        <span className={p.wdt ? 'tag info' : 'tag outline'}>{p.wdt ? 'WDT, VAT 0 %' : 'z VAT'}</span>{p.powod && <span className="tag warn">{p.powod}</span>}</div>
      <table className="tbl fs-tbl" aria-label={`Pozycje faktury ${nazwa}`}><thead><tr><th>Pozycja na fakturze</th><th className="num">Ilość</th><th className="num">Cena netto</th><th className="num">Wartość netto</th></tr></thead>
        <tbody>{p.lines.map((l, i) => { const c = ceny[i]; return <tr key={cenaKlucz(l)} className="row">
          <td><b>{l.invoiceName || l.name}</b>{l.invoiceName && <div className="fs-nazwa">{l.name}</div>}{l.zakup && typeof c === 'number' && <div className="fs-marza"><Marza cena={c} zakup={l.zakup[wal]} waluta={wal} /></div>}</td>
          <td className="num">{l.jm ? `${num(l.ilosc!)} ${l.jm}` : kg(l.kg)}</td>
          <td className="num"><span className="wz-p-in"><input className={`field num${typeof c === 'number' ? '' : ' invalid'}`} inputMode="decimal" value={poleCeny(u, p, i)} placeholder="wpisz" aria-invalid={typeof c !== 'number'} aria-label={`Cena za ${l.jm ?? 'kg'}: ${l.name}, ${nazwa}`}
            onFocus={e => e.currentTarget.select()} onChange={e => ustaw({ ceny: { ...u?.ceny, [cenaKlucz(l)]: e.target.value } })} /><span>{wal === 'EUR' ? '€' : 'zł'}/{l.jm ?? 'kg'}</span></span></td>
          <td className="num">{typeof c === 'number' ? kwota(wartosc(l.ilosc ?? l.kg, c), wal) : ''}</td></tr> })}</tbody></table>
      <div className="row-wrap fs-plat"><span className="label">Płatność</span>
        <div className="seg" role="group" aria-label={`Płatność: ${nazwa}`}>{([[false, 'Przelew'], [true, 'Gotówka']] as const).map(([g, n]) => <button key={n} type="button" aria-pressed={!!u?.gotowka === g} onClick={() => ustaw({ gotowka: g })}>{n}</button>)}</div>
        {u?.gotowka ? <span className="muted">zapłacona dzisiaj</span> : <><span className="wz-p-in"><input className={`field num${zlyTermin ? ' invalid' : ''}`} inputMode="numeric" value={u?.dni ?? String(p.terminDni)} aria-invalid={zlyTermin} aria-label={`Termin płatności w dniach: ${nazwa}`}
          onFocus={e => e.currentTarget.select()} onChange={e => ustaw({ dni: e.target.value })} /><span>dni</span></span><span className="muted">{zlyTermin ? 'wpisz od 0 do 365' : `termin ${dataZa(dni!)}`}</span></>}
        <span className="fs-suma" style={{ marginLeft: 'auto' }}><span className="muted">netto</span><b>{kwota(netto, wal)}</b></span></div>
      {inneCeny(u, p) && <label className="ko-chk"><input type="checkbox" className="cbx" checked={!u?.bezCennika} onChange={e => ustaw({ bezCennika: !e.target.checked })} /> Zapisz te ceny w cenniku klienta</label>}
    </section>
  )
}
