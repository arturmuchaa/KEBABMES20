import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, FileText, ReceiptText } from 'lucide-react'
import { fakturySubiektApi, type KlientDoFaktury, type PropozycjaFirmy, type StanSubiekta } from '@/lib/api'
import { kg, num } from '../../data/model'
import { useApp } from '../../shell/context'
import { Zawartosc } from '../orders/sztuki/Zawartosc'
import { FlagIcon } from '../../ui/Glyphs'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { cenaZPola } from '../kontrahenci/Cennik'
import { Marza } from '../inne-towary/marza'
import { dataZa, komunikat, kwota, wartosc } from '../wysylki/FakturaSubiekt'
import { calosc, cenaKlucz, dniTerminu, doWyslania, ilosc, ilosciFirmy, inneCeny, podzialZDostaw, poleCeny, rozneMiesiace, waluta, wiersze, zostaje, type Podzial, type Ustalenia } from './model'

const dzien = (iso: string) => iso.slice(5, 10).split('-').reverse().join('.')
const pelna = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00`).toLocaleDateString('pl-PL')
const suma = (k: KlientDoFaktury) => k.dostawy.reduce((s, d) => s + d.pozycje.reduce((a, p) => a + (p.jm ? 0 : p.zostalo), 0), 0)

export function DoWystawienia({ cel, klienci, blad, stan, odswiez, onWystawione }: { cel?: { n: number; wyjazd?: string }; klienci: KlientDoFaktury[] | null; blad: string | null; stan: StanSubiekta | null; odswiez: () => Promise<void>; onWystawione: () => void }) {
  const [sel, setSel] = useState<string | null>(null)
  // Wejście z wyjazdu sztuk: jego klient i zaznaczona tylko ta dostawa. Obowiązuje do wybrania kogoś z listy.
  const [zWyjazdu, setZWyjazdu] = useState<{ n: number; wyjazd?: string } | undefined>(cel)
  useEffect(() => { setZWyjazdu(cel); setSel(null) }, [cel])
  const szukany = zWyjazdu?.wyjazd, zCelu = szukany ? klienci?.find(k => k.dostawy.some(d => d.wyjazd_id === szukany)) : undefined
  const wybrany = klienci?.find(k => k.id === sel) ?? zCelu ?? klienci?.[0]
  const tylko = sel === null && wybrany === zCelu ? szukany : undefined
  if (klienci?.length === 0) return <div className="workarea"><Pusto ikona={<ReceiptText size={20} />} tytul="Nic nie czeka na fakturę">Dostawa sztuk pojawi się tutaj zaraz po załadunku.</Pusto></div>
  if (!klienci && blad) return <div className="workarea"><Pusto ikona={<ReceiptText size={20} />} tytul="Nie udało się pobrać dostaw" akcja={<button className="btn sm" onClick={() => void odswiez()}>Spróbuj ponownie</button>}>{blad}</Pusto></div>
  return (
    <div className="workarea side">
      <div className="list-pane" style={{ flex: '0 0 360px' }}><div className="tbl-wrap"><table className="tbl" aria-label="Klienci do wyfakturowania">
        <thead><tr><th>Klient</th><th className="num">Dostawy</th><th className="num">Kebab</th></tr></thead>
        <tbody>{!klienci && <SzkieletWierszy kolumny={3} />}
          {klienci?.map((k, i) => <tr key={k.id} className={`row${i % 2 ? ' zebra' : ''}${k === wybrany ? ' sel' : ''}`} aria-selected={k === wybrany} onClick={() => setSel(k.id)}>
            <td className="strong" style={{ whiteSpace: 'normal' }}>{k.nazwa}</td><td className="num">{k.dostawy.length}</td><td className="num">{num(suma(k))} szt.</td></tr>)}</tbody>
      </table></div></div>
      {wybrany && <Klient key={`${wybrany.id}|${tylko ? zWyjazdu!.n : ''}`} k={wybrany} tylko={tylko} stan={stan} odswiez={odswiez} onWystawione={onWystawione} />}
    </div>
  )
}

function Klient({ k, tylko, stan, odswiez, onWystawione }: { k: KlientDoFaktury; /** Na start zaznacz tylko ten wyjazd. */ tylko?: string; stan: StanSubiekta | null; odswiez: () => Promise<void>; onWystawione: () => void }) {
  const app = useApp()
  const [odznaczone, setOdznaczone] = useState<string[]>(() => (tylko ? k.dostawy.filter(d => d.wyjazd_id !== tylko).map(d => d.wyjazd_id) : []))
  const [firmy, setFirmy] = useState<string[]>([])
  /** Jedna firma bierze wszystko, albo biuro dzieli; null = jeszcze nie wybrano, czyli tak jak wyjechało. */
  const [jedna, setJedna] = useState<string | 'podzial' | null>(null)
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
  const zDostaw = [...new Set(wybrane.map(d => d.client_id))]
  const tryb = jedna ?? (zDostaw.length === 1 ? zDostaw[0] : 'podzial')
  const podzial = wpisy ?? (tryb === 'podzial' ? podzialZDostaw(wybrane) : calosc(w, tryb))
  // Trzy firmy mieszczą się obok siebie; z większej grupy biuro dobiera te, które są potrzebne.
  const wPodziale = k.firmy.length <= 3 ? k.firmy : k.firmy.filter(f => firmy.includes(f.id) || zDostaw.includes(f.id))
  const kolumny = tryb === 'podzial' ? wPodziale : k.firmy.filter(f => f.id === tryb)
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
  const inneFirmy = k.firmy.filter(f => !wPodziale.includes(f))
  const wybierz = (x: string) => { setJedna(x); setWpisy(x === 'podzial' ? podzial : null) }
  const pole = (x: string, f: string, v: string) => { setJedna('podzial'); setWpisy({ ...podzial, [x]: { ...podzial[x], [f]: v } }) }
  const naFirme = (f: string) => w.reduce((s, x) => { const n = ilosc(podzial[x.klucz]?.[f], x.jm) ?? 0; return x.jm ? s : { szt: s.szt + n, kg: s.kg + n * x.kg_per_unit } }, { szt: 0, kg: 0 })
  const bezCeny = swieze && faktury.length > 0 ? prop!.lista.filter((p, i) => !p.blad && !gotowe[i]).length > 0 : false
  const czemu = !wybrane.length ? 'Zaznacz dostawę' : zle ? 'Popraw podział: wpisano za dużo' : !faktury.length ? 'Wpisz, ile idzie na fakturę' : bezCeny ? 'Uzupełnij ceny albo termin' : ''
  return (
    <div className="dock" style={{ flex: 1 }} aria-label={`Do wyfakturowania ${k.nazwa}`}>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{k.nazwa}</h2></div>
        <div className="l2">zaznaczone dostawy: <b>{wybrane.length}</b>, {num(szt)} szt., {kg(w.reduce((s, x) => s + x.zostalo * x.kg_per_unit, 0))}</div></div>
        <div className="dock-actions">{czemu && <span className="muted">{czemu}</span>}<button type="button" className="btn primary" disabled={!mozna} onClick={() => void wystaw()}><FileText size={15} />{busy ? 'Wysyłam…' : faktury.length > 1 ? `Wystaw ${faktury.length} faktury w Subiekcie` : 'Wystaw fakturę w Subiekcie'}</button></div></div>
      <div className="dock-body"><div className="dock-pad">
        {stan && !stan.polaczony && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Subiekt nie jest połączony. Włącz PROTRIMĘ na komputerze z Subiektem.</div></div>}
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
        <div className="sect-h"><h3>Dostawy</h3></div>
        <div className="box"><table className="tbl ws-lista" aria-label="Dostawy"><thead><tr><th style={{ width: 36 }} /><th>Wyjechało</th><th>Co jest do faktury</th><th>Firma na WM</th></tr></thead>
          <tbody>{k.dostawy.map(d => <tr key={d.wyjazd_id} className={`row${wybrane.includes(d) ? '' : ' fv-poza'}`}>
            <td><input type="checkbox" className="cbx" disabled={!!d.blokada} checked={wybrane.includes(d)} aria-label={`Dostawa ${dzien(d.data)}${d.wm ? `, ${d.wm}` : ''}`}
              onChange={e => { const jest = e.target.checked; setOdznaczone(s => (jest ? s.filter(x => x !== d.wyjazd_id) : [...s, d.wyjazd_id])) }} /></td>
            <td><b className="tnum">{dzien(d.data)}</b>{d.wm && <div>{d.wm}</div>}{d.plate && <div className="sub">{d.plate}</div>}</td>
            <td>{d.blokada
              ? <button type="button" className="btn sm" onClick={() => (d.loading_id && d.order_id ? app.openKurs(d.loading_id, d.plate) : app.gotoOrders({ view: 'sztuki', select: d.wyjazd_id }))}>{d.blokada}…</button>
              : <Zawartosc pozycje={d.pozycje.map(p => ({ klucz: p.product_type_id + p.recipe_id + p.kg_per_unit, ile: p.zostalo, jm: p.jm || 'szt.', kg: p.kg_per_unit, nazwa: p.nazwa }))} />}</td>
            <td style={{ whiteSpace: 'normal' }}>{d.klient}{d.od_razu && <div className="sub">faktura od razu</div>}</td></tr>)}</tbody></table></div>
        {rozneMiesiace(wybrane) && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Zaznaczone dostawy są z różnych miesięcy. Jeśli księgowość chce je osobno, odznacz część i wystaw dwie faktury.</div></div>}
        {w.length > 0 && <>
          <div className="sect-h"><h3>Na kogo faktura</h3></div>
          <div className="fv-kto" role="group" aria-label="Na kogo faktura">
            {k.firmy.map(f => <button key={f.id} type="button" aria-pressed={tryb === f.id} onClick={() => wybierz(f.id)}><b>{f.nazwa}</b><span>wszystko na jedną fakturę</span></button>)}
            <button type="button" aria-pressed={tryb === 'podzial'} onClick={() => wybierz('podzial')}><b>{k.firmy.length > 1 ? 'Podziel' : 'Tylko część'}</b><span>{k.firmy.length > 1 ? 'osobna faktura dla każdej firmy' : 'reszta zostanie na później'}</span></button>
          </div>
          {tryb === 'podzial' && <div className="box" style={{ overflowX: 'auto' }}><table className="tbl fv-podzial" aria-label="Ilości na fakturach">
            <thead><tr><th>Do podziału</th>{kolumny.map(f => { const s = naFirme(f.id); return <th key={f.id} className="num">{f.nazwa}<div className="sub">{num(s.szt)} szt., {kg(s.kg)}</div></th> })}<th>{inneFirmy.length > 0
              && <select className="field" value="" aria-label="Dodaj firmę do podziału" onChange={e => { const id = e.target.value; setFirmy(s => [...s, id]) }}>
                <option value="">Dodaj firmę…</option>{inneFirmy.map(f => <option key={f.id} value={f.id}>{f.nazwa}</option>)}</select>}</th></tr></thead>
            <tbody>{w.map((x, i) => { const r = reszta[i]; return <tr key={x.klucz} className="row"><td><b>{num(x.zostalo)} {x.jm || 'szt.'}{x.kg_per_unit ? ` po ${num(x.kg_per_unit)} kg` : ''}</b><div className="sub">{x.nazwa}</div></td>
              {kolumny.map(f => { const n = ilosc(podzial[x.klucz]?.[f.id], x.jm), zly = n === null || (r ?? 0) < 0, opis = `${x.nazwa}${x.kg_per_unit ? ` ${num(x.kg_per_unit)} kg` : ''}: ${f.nazwa}`
                return <td key={f.id} className="num"><span className="wz-p-in fv-ile"><input className={`field num${zly ? ' invalid' : ''}`} inputMode="decimal" aria-invalid={zly} aria-label={opis}
                  value={podzial[x.klucz]?.[f.id] ?? ''} placeholder="0" onFocus={e => e.currentTarget.select()} onChange={e => pole(x.klucz, f.id, e.target.value)} /><span>{x.jm || 'szt.'}</span></span>
                  {n !== null && !!r && n + r >= 0 && <button type="button" className="btn ghost sm" aria-label={`Reszta tutaj: ${opis}`} onClick={() => pole(x.klucz, f.id, String(Math.round((n + r) * 1000) / 1000).replace('.', ','))}>reszta tutaj</button>}</td> })}
              <td>{r === null ? <span className="tag crit">wpisz liczbę</span> : r < 0 ? <span className="tag crit">za dużo o {num(-r)}</span> : r > 0 ? <span className="tag warn">zostaje {num(r)} {x.jm || 'szt.'}</span> : <span className="tag ok"><Check size={13} />podzielone</span>}</td></tr> })}</tbody></table></div>}
          {faktury.map((x, i) => <Firma key={x.f.id} tytul={faktury.length > 1 ? `Faktura ${i + 1} z ${faktury.length}` : 'Faktura'} nazwa={x.f.nazwa} nip={x.f.nip} p={prop?.lista.find(p => p.clientId === x.f.id)} u={ust[x.f.id]} ustaw={z => ustaw(x.f.id, z)} />)}
          <p className="muted">Towar klienta (np. jego bułki) nie wchodzi na fakturę.</p>
        </>}
      </div></div>
    </div>
  )
}

function Firma({ tytul, nazwa, nip, p, u, ustaw }: { tytul: string; nazwa: string; nip: string; p: PropozycjaFirmy | undefined; u: Ustalenia | undefined; ustaw: (z: Partial<Ustalenia>) => void }) {
  if (!p) return <div className="box fv-firma"><h3>{nazwa}</h3><p className="muted" role="status">Przygotowuję ceny…</p></div>
  if (p.blad) return <div className="box fv-firma"><h3>{nazwa}</h3><div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{p.blad}</div></div></div>
  const wal = waluta(u, p), ceny = p.lines.map((_, i) => cenaZPola(poleCeny(u, p, i))), dni = dniTerminu(u, p), zlyTermin = !u?.gotowka && dni === null
  const netto = p.lines.reduce((s, l, i) => s + (typeof ceny[i] === 'number' ? wartosc(l.ilosc ?? l.kg, ceny[i] as number) : 0), 0)
  return (
    <section className="box fv-firma" aria-label={`Faktura ${nazwa}`}>
      <div className="fv-glowa"><div><span className="muted">{tytul}</span><h3>{nazwa}</h3>{nip && <span className="muted">NIP {nip}</span>}</div>
        <div className="fv-netto"><span className="muted">netto</span><b>{kwota(netto, wal)}</b><span className="muted">{p.wdt ? 'WDT, VAT 0 %' : '+ VAT'}</span></div></div>
      {p.powod && <div className="note warn"><FlagIcon level="warn" size={15} /><div>{p.powod}</div></div>}
      <dl className="fv-daty"><div><dt>Data wystawienia</dt><dd>{dataZa(0)}</dd></div><div><dt>Data zakończenia dostawy</dt><dd>{p.dataDostawy ? pelna(p.dataDostawy) : 'brak'}</dd></div>
        <div><dt>W uwagach faktury</dt><dd>{p.wm.join(', ')}</dd></div></dl>
      <table className="tbl fs-tbl" aria-label={`Pozycje faktury ${nazwa}`}><thead><tr><th>Pozycja na fakturze</th><th className="num">Ilość</th><th className="num">Cena netto</th><th className="num">Wartość netto</th></tr></thead>
        <tbody>{p.lines.map((l, i) => { const c = ceny[i]; return <tr key={cenaKlucz(l)} className="row">
          <td><b>{l.invoiceName || l.name}</b>{l.invoiceName && <div className="fs-nazwa">{l.name}</div>}{l.zakup && typeof c === 'number' && <div className="fs-marza"><Marza cena={c} zakup={l.zakup[wal]} waluta={wal} /></div>}</td>
          <td className="num">{l.jm ? `${num(l.ilosc!)} ${l.jm}` : kg(l.kg)}</td>
          <td className="num"><span className="wz-p-in"><input className={`field num${typeof c === 'number' ? '' : ' invalid'}`} inputMode="decimal" value={poleCeny(u, p, i)} placeholder="wpisz" aria-invalid={typeof c !== 'number'} aria-label={`Cena za ${l.jm ?? 'kg'}: ${l.name}, ${nazwa}`}
            onFocus={e => e.currentTarget.select()} onChange={e => ustaw({ ceny: { ...u?.ceny, [cenaKlucz(l)]: e.target.value } })} /><span>{wal === 'EUR' ? '€' : 'zł'}/{l.jm ?? 'kg'}</span></span></td>
          <td className="num">{typeof c === 'number' ? kwota(wartosc(l.ilosc ?? l.kg, c), wal) : ''}</td></tr> })}</tbody></table>
      <div className="row-wrap fs-plat">
        <div className="seg" role="group" aria-label={`Płatność: ${nazwa}`}>{([[false, 'Przelew'], [true, 'Gotówka']] as const).map(([g, n]) => <button key={n} type="button" aria-pressed={!!u?.gotowka === g} onClick={() => ustaw({ gotowka: g })}>{n}</button>)}</div>
        {u?.gotowka ? <span className="muted">zapłacona dzisiaj</span> : <><span className="wz-p-in"><input className={`field num${zlyTermin ? ' invalid' : ''}`} inputMode="numeric" value={u?.dni ?? String(p.terminDni)} aria-invalid={zlyTermin} aria-label={`Termin płatności w dniach: ${nazwa}`}
          onFocus={e => e.currentTarget.select()} onChange={e => ustaw({ dni: e.target.value })} /><span>dni</span></span><span className="muted">{zlyTermin ? 'wpisz od 0 do 365' : `termin ${dataZa(dni!)}`}</span></>}
        <div className="seg" style={{ marginLeft: 'auto' }} role="group" aria-label={`Waluta: ${nazwa}`}>{(['PLN', 'EUR'] as const).map(x => <button key={x} type="button" aria-pressed={wal === x} onClick={() => { if (x !== wal) ustaw({ waluta: x, ceny: {} }) }}>{x}</button>)}</div></div>
      {inneCeny(u, p) && <label className="ko-chk"><input type="checkbox" className="cbx" checked={!u?.bezCennika} onChange={e => ustaw({ bezCennika: !e.target.checked })} /> Zapisz te ceny w cenniku klienta</label>}
    </section>
  )
}
