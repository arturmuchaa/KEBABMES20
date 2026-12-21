import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ZrodloKarty } from './ZrodloKarty'
import { AlertTriangle, CheckCircle2, Lock, PackagePlus, Pencil, Printer, Save, X } from 'lucide-react'
import { Dialog, useApp, type Cmd } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import {
  odmowaZatwierdzenia, packagingApi, productionCardsApi,
  type KartaPk as Karta, type OdmowaZatwierdzenia, type PolaKarty, type RozpisKarty, type SzkicKartyDto, type WierszKarty,
} from '@/lib/api'
import { WyborDostawy } from './WyborDostawy'
import { brakujaceWiersze, dataPl, fmtIle, fmtKg, sumaRozpisu } from './model'

function doDto(k: Karta): SzkicKartyDto {
  const meatSplit: Record<string, Record<string, number>> = {}
  const grupy = new Map<string, number>()
  k.mieso.forEach(m => grupy.set(m.grupa, (grupy.get(m.grupa) ?? 0) + 1))
  k.mieso.filter(m => (grupy.get(m.grupa) ?? 0) > 1).forEach(m => { (meatSplit[m.grupa] ??= {})[m.wsad] = m.kg })
  return {
    pola: k.pola, meatSplit,
    wiersze: [...k.skladniki, ...k.opakowania].map(w => ({
      kind: w.kind, itemRef: w.itemRef, name: w.name, unit: w.unit, qty: w.qty, source: w.source, rozpis: w.rozpis,
    })),
  }
}

const liczbaZPola = (v: string): number | null => {
  const t = v.replace(/\s/g, '').replace(',', '.')
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

/** Pole liczbowe z przecinkiem; pusty tekst = brak wartości. */
function PoleLiczby({ label, value, onChange, suffix, disabled, width = 90 }: {
  label: string; value: number | null; onChange: (n: number | null) => void; suffix?: string; disabled?: boolean; width?: number
}) {
  const [txt, setTxt] = useState(value == null ? '' : String(value).replace('.', ','))
  useEffect(() => { setTxt(value == null ? '' : String(value).replace('.', ',')) }, [value])
  return (
    <label className="kp-pole">
      <span className="k">{label}</span>
      <span className="kp-pole-w">
        <input className="field sm num" style={{ width }} aria-label={label} value={txt} disabled={disabled} inputMode="decimal"
          onChange={e => { setTxt(e.target.value); onChange(liczbaZPola(e.target.value)) }} />
        {suffix && <span className="sub">{suffix}</span>}
      </span>
    </label>
  )
}

export function KartaPkEdytor({ karta, active, setCmds, onZmiana, onOtworzKarte, onDrukuj }: {
  karta: Karta; active: boolean; setCmds: (c: Cmd[]) => void
  onZmiana: (k: Karta) => void; onOtworzKarte?: (cardNo: string) => void; onDrukuj?: (k: Karta) => void
}) {
  const app = useApp()
  const [k, setK] = useState<Karta>(karta)
  const [zmieniona, setZmieniona] = useState(false)
  const [praca, setPraca] = useState<null | 'zapis' | 'zatwierdzanie' | 'poprawka'>(null)
  const [odmowa, setOdmowa] = useState<OdmowaZatwierdzenia | null>(null)
  const [uwagi, setUwagi] = useState('')
  const [poprawka, setPoprawka] = useState<{ powod: string; blad?: string } | null>(null)
  const [dodaj, setDodaj] = useState(false)
  const pierwszyBrakRef = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setK(karta); setZmieniona(false) }, [karta])
  const zatwierdzona = k.status === 'zatwierdzona'
  const braki = useMemo(() => brakujaceWiersze(k), [k])
  const pierwszyBrak = braki[0]

  useEffect(() => {
    if (!zatwierdzona && pierwszyBrakRef.current) pierwszyBrakRef.current.focus()
  }, [karta.cardId]) // eslint-disable-line react-hooks/exhaustive-deps

  const zmien = (f: (x: Karta) => Karta) => { setK(x => f(x)); setZmieniona(true) }
  const ustawPole = <K extends keyof PolaKarty>(p: K, v: PolaKarty[K]) => zmien(x => ({ ...x, pola: { ...x.pola, [p]: v } }))
  const ustawRozpis = (w: WierszKarty, rozpis: RozpisKarty[]) => zmien(x => {
    const pod = (l: WierszKarty[]) => l.map(y => (y === w ? { ...y, rozpis, brak: 0, tryb: 'zapisany' as const } : y))
    return { ...x, skladniki: pod(x.skladniki), opakowania: pod(x.opakowania) }
  })

  const zapisz = useCallback(async (cicho = false): Promise<Karta | null> => {
    setPraca('zapis')
    try {
      const nowa = await productionCardsApi.saveDraft(k.cardId, doDto(k))
      setK(nowa); setZmieniona(false)
      if (!cicho) app.toast({ title: `Zapisano szkic ${k.cardNo}`, kind: 'ok' })
      return nowa
    } catch (e) {
      app.toast({ title: 'Nie udało się zapisać szkicu', detail: String((e as Error).message || e), kind: 'warn' })
      return null
    } finally { setPraca(null) }
  }, [k, app])

  const zatwierdz = useCallback(async (wyjasnienie?: string) => {
    if (zatwierdzona || braki.length) return
    const zapisana = await zapisz(true)
    if (!zapisana) return
    setPraca('zatwierdzanie')
    try {
      const gotowa = await productionCardsApi.confirm(zapisana.cardId, wyjasnienie)
      setOdmowa(null); setUwagi('')
      setK(gotowa); onZmiana(gotowa)
      app.toast({ title: `Zatwierdzono ${gotowa.cardNo}`, kind: 'ok' })
    } catch (e) {
      const o = odmowaZatwierdzenia(e)
      if (o) setOdmowa(o)
      else app.toast({ title: 'Nie udało się zatwierdzić karty', detail: String((e as Error).message || e), kind: 'warn' })
    } finally { setPraca(null) }
  }, [zatwierdzona, braki.length, zapisz, onZmiana, app])

  const popraw = async () => {
    if (!poprawka) return
    if (poprawka.powod.trim().length < 3) { setPoprawka({ ...poprawka, blad: 'Podaj powód poprawki' }); return }
    setPraca('poprawka')
    try {
      const nowa = await productionCardsApi.reopen(k.cardId, poprawka.powod.trim())
      setPoprawka(null); setK(nowa); onZmiana(nowa)
      app.toast({ title: `${k.cardNo} wróciła do szkicu`, detail: 'Po zmianach zatwierdź ją ponownie.', kind: 'info' })
    } catch (e) {
      setPoprawka({ ...poprawka, blad: String((e as Error).message || e) })
    } finally { setPraca(null) }
  }

  const cmds = useMemo<Cmd[]>(() => [
    { id: 'save', label: 'Zapisz szkic', icon: <Save size={16} />, group: 1, disabled: zatwierdzona || !!praca, run: () => { void zapisz() } },
    { id: 'confirm', label: 'Zatwierdź kartę', icon: <CheckCircle2 size={16} />, kbd: 'Ctrl+Enter', primary: true, group: 1,
      disabled: zatwierdzona || braki.length > 0 || !!praca, tip: braki.length ? `Brak numeru dostawy: ${braki.map(b => b.name).join(', ')}` : undefined,
      run: () => { void zatwierdz() } },
    { id: 'reopen', label: 'Popraw kartę', icon: <Pencil size={16} />, group: 2, disabled: !zatwierdzona || !!praca, run: () => setPoprawka({ powod: '' }) },
    { id: 'print', label: 'Drukuj', icon: <Printer size={16} />, kbd: 'Ctrl+P', group: 3, disabled: !onDrukuj, run: () => onDrukuj?.(k) },
  ], [zatwierdzona, praca, braki, zapisz, zatwierdz, onDrukuj, k])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])

  const naKlawiszu = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void zatwierdz() }
    if (e.key.toLowerCase() === 's' && (e.ctrlKey || e.metaKey) && !zatwierdzona) { e.preventDefault(); void zapisz() }
  }

  const grupyMiesa = useMemo(() => {
    const m = new Map<string, number>()
    k.mieso.forEach(x => m.set(x.grupa, (m.get(x.grupa) ?? 0) + 1))
    return m
  }, [k.mieso])

  const wierszeTabeli = (lista: WierszKarty[], tytul: string, jedn: string) => (
    <section className="kp-sekcja">
      <h3>{tytul}</h3>
      <table className="tbl kp-tbl">
        <thead><tr><th>Nazwa</th><th className="hide-s">Skąd ilość</th><th>Dostawa</th><th className="num">{jedn}</th></tr></thead>
        <tbody>
          {lista.length === 0 && <tr><td colSpan={4} className="faint">Brak pozycji</td></tr>}
          {lista.map(w => {
            const suma = sumaRozpisu(w)
            const niezgodna = !w.bezDostawy && w.rozpis.length > 0 && Math.abs(suma - w.qty) > 0.001
            return (
              <tr key={`${w.kind}-${w.itemRef}`} className={braki.includes(w) ? 'kp-wiersz-brak' : ''}>
                <td><b>{w.name}</b></td>
                <td className="hide-s faint">{w.source === 'receptura' ? 'z receptury' : w.source === 'sztuki' ? 'ze sztuk' : 'dopisane'}</td>
                <td>
                  <WyborDostawy wiersz={w} dzien={k.date} cardId={k.cardId} zablokowane={zatwierdzona}
                    poleRef={w === pierwszyBrak ? pierwszyBrakRef : undefined} onWybierz={r => ustawRozpis(w, r)} />
                  {niezgodna && <div className="kp-uwaga warn-ink">rozpisano {fmtIle(suma)} z {fmtIle(w.qty)} {w.unit}</div>}
                </td>
                <td className="num"><b>{fmtKg(w.qty, w.unit === 'szt' ? 0 : 2)}</b> <span className="sub">{w.unit}</span></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )

  return (
    <div className="kp-karta" ref={rootRef} aria-label="Karta realizacji produkcji" onKeyDown={naKlawiszu} tabIndex={-1}>
      <header className="kp-naglowek">
        <div>
          <div className="kp-form">oPRP 2.5.1 · Karta realizacji produkcji</div>
          <h2>{k.cardNo} <span className="kp-receptura">{k.recipe.name}</span></h2>
          <div className="kp-meta">Data produkcji <b>{dataPl(k.date)}</b> · realizowana ilość <b>{fmtKg(k.kgWyrobu)} kg</b> wyrobu · mięsa <b>{fmtKg(k.kgMiesa)} kg</b>
            <span className="faint" data-tip="Udział mięsa w wyrobie wyliczony z receptury: 100 / (100 + dodatki na 100 kg mięsa)"> ({fmtIle(Math.round(k.udzialMiesa * 1000) / 10)} % mięsa)</span>
            {' '}<ZrodloKarty zrodlo={k.zrodlo} czescBezSkanu={k.czescBezSkanu} ubytekProdukcjiKg={k.ubytekProdukcjiKg} /></div>
        </div>
        <div className="kp-stan">
          {zatwierdzona
            ? <span className="kp-status ok"><Lock size={14} />Zatwierdzona{k.confirmedBy ? ` · ${k.confirmedBy}` : ''}{k.confirmedAt ? ` · ${dataPl(k.confirmedAt)} ${k.confirmedAt.slice(11, 16)}` : ''}{k.revision > 1 ? ` · rew. ${k.revision}` : ''}</span>
            : <span className="kp-status">{braki.length ? `Brak dostawy (${braki.length})` : 'Do zatwierdzenia'}{zmieniona ? ' · niezapisane zmiany' : ''}</span>}
        </div>
      </header>

      {k.zmianyOdZatwierdzenia && <div className="note warn" role="status"><FlagIcon level="warn" size={15} />
        <div><b>Zmieniły się dane hali od zatwierdzenia</b> (wyroby tej receptury z tego dnia). Karta pokazuje stan z chwili zatwierdzenia — jeśli trzeba, użyj „Popraw kartę”.</div></div>}
      {!zatwierdzona && k.blokuja.length > 0 && <div className="note info" role="status"><FlagIcon level="info" size={15} />
        <div>Najpierw zatwierdź {k.blokuja.slice(0, 3).map((b, i) => <React.Fragment key={b}>{i ? ', ' : ''}<button type="button" className="linkish" onClick={() => onOtworzKarte?.(b)}>{b}</button></React.Fragment>)}
          {k.blokuja.length > 3 && <span data-tip={k.blokuja.slice(3).join(', ')}> i jeszcze {k.blokuja.length - 3}</span>} — wcześniejsze karty biorą z tych samych dostaw (FIFO).</div></div>}
      {k.ostrzezenia.length > 0 && <div className="note warn" role="status"><AlertTriangle size={15} />
        <div><b>Do sprawdzenia:</b><ul className="kp-ostrz">{k.ostrzezenia.map(o => <li key={o}>{o}</li>)}</ul></div></div>}
      {zatwierdzona && k.confirmNote && <div className="note" role="status"><div><b>Wyjaśnienie przy zatwierdzeniu:</b> {k.confirmNote}</div></div>}

      <section className="kp-sekcja">
        <h3>Mięso</h3>
        <table className="tbl kp-tbl">
          <thead><tr><th>Partia surowca</th><th>Przyjęcie</th><th className="hide-s">Dostawca</th><th className="hide-m">Partie dostawcy</th><th className="num">kg mięsa</th></tr></thead>
          <tbody>
            {k.mieso.map(m => (
              <tr key={`${m.grupa}-${m.wsad}`} className={m.znaleziona ? '' : 'kp-wiersz-brak'}>
                <td><b>{m.wsad}</b> <span className="faint">{m.materialName ?? ''}</span>{(grupyMiesa.get(m.grupa) ?? 0) > 1 && <div className="sub">z partii wyrobu {m.grupa}</div>}</td>
                <td>{m.znaleziona ? <><b>{m.receptionNo ?? '—'}</b> <span className="sub">{dataPl(m.receivedDate)}</span></> : <span className="crit-ink">nie ma w przyjęciach</span>}</td>
                <td className="hide-s ell" style={{ maxWidth: 260 }} title={m.supplierName ?? ''}>{m.supplierName ?? '—'}</td>
                <td className="hide-m">{m.supplierBatches.length ? m.supplierBatches.map(b => b.no).join(', ') : <span className="faint">—</span>}</td>
                <td className="num">
                  {(grupyMiesa.get(m.grupa) ?? 0) > 1 && !zatwierdzona
                    ? <PoleLiczby label={`kg mięsa z partii ${m.wsad}`} value={m.kg} width={100}
                        onChange={n => zmien(x => ({ ...x, mieso: x.mieso.map(y => (y === m ? { ...y, kg: n ?? 0 } : y)) }))} />
                    : <b>{fmtKg(m.kg)}</b>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="kp-przypis faint">Mięso odtworzone z numeru partii wyrobu (wsad = partia surowca), kg wyliczone z receptury.</div>
      </section>

      {wierszeTabeli(k.skladniki, 'Przyprawy i dodatki', 'Ilość')}
      {wierszeTabeli(k.opakowania, 'Opakowania', 'Ilość')}
      {!zatwierdzona && <div className="kp-dodaj"><button type="button" className="btn sm ghost" onClick={() => setDodaj(true)}><PackagePlus size={14} />Dodaj opakowanie</button></div>}

      <section className="kp-sekcja">
        <h3>Wyroby</h3>
        <table className="tbl kp-tbl">
          <thead><tr><th>Partia</th><th>Wyrób</th><th className="hide-s">Klient</th><th className="num">szt</th><th className="num">kg</th><th>Termin przydatności</th></tr></thead>
          <tbody>
            {k.wyroby.map((w, i) => (
              <tr key={i}>
                <td className="tnum"><b>{w.batchNo}</b></td>
                <td>{w.productTypeName ?? '—'} <span className="sub">{fmtIle(w.kgPerUnit)} kg</span></td>
                <td className="hide-s">{w.clientName ?? <span className="faint">magazyn</span>}</td>
                <td className="num">{fmtIle(w.szt)}</td>
                <td className="num"><b>{fmtKg(w.kg)}</b></td>
                <td className="tnum">{dataPl(w.tps)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={3}>Razem</td><td className="num">{fmtIle(k.wyroby.reduce((s, w) => s + w.szt, 0))}</td><td className="num"><b>{fmtKg(k.kgWyrobu)}</b></td><td /></tr></tfoot>
        </table>
      </section>

      <section className="kp-sekcja kp-pola">
        <h3>Mrożenie, ocena, strata</h3>
        <div className="kp-pola-siatka">
          <PoleLiczby label="Temperatura na koniec mrożenia" suffix="°C" value={k.pola.freezeTempC} disabled={zatwierdzona} onChange={n => ustawPole('freezeTempC', n)} />
          <PoleLiczby label="Czas zamrażania" suffix="h" value={k.pola.freezeHours} disabled={zatwierdzona} onChange={n => ustawPole('freezeHours', n)} />
          <label className="kp-pole"><span className="k">Ocena organoleptyczna</span>
            <select className="field sm" aria-label="Ocena organoleptyczna" disabled={zatwierdzona} value={k.pola.organoleptic ?? ''}
              onChange={e => ustawPole('organoleptic', e.target.value || null)}>
              <option value="">— wybierz —</option><option value="zgodna">zgodna</option><option value="niezgodna">niezgodna</option>
            </select></label>
          <PoleLiczby label="Strata produkcyjna" suffix="kg" value={k.pola.lossKg} disabled={zatwierdzona} onChange={n => ustawPole('lossKg', n)} />
          {k.pola.organoleptic === 'niezgodna' && <label className="kp-pole kp-szeroke"><span className="k">Opis niezgodności</span>
            <input className="field sm" aria-label="Opis niezgodności" disabled={zatwierdzona} value={k.pola.organolepticNote ?? ''} onChange={e => ustawPole('organolepticNote', e.target.value)} /></label>}
          <label className="kp-pole kp-szeroke"><span className="k">Uwagi</span>
            <input className="field sm" aria-label="Uwagi" disabled={zatwierdzona} value={k.pola.notes} onChange={e => ustawPole('notes', e.target.value)} /></label>
        </div>
      </section>

      <footer className="kp-stopka">
        {zatwierdzona
          ? <button type="button" className="btn" onClick={() => setPoprawka({ powod: '' })}><Pencil size={15} />Popraw kartę</button>
          : <>
            <button type="button" className="btn" disabled={!!praca} onClick={() => { void zapisz() }}><Save size={15} />Zapisz szkic</button>
            <button type="button" className="btn primary" disabled={!!praca || braki.length > 0} onClick={() => { void zatwierdz() }}
              data-tip={braki.length ? 'Uzupełnij numery dostaw' : 'Ctrl+Enter'}><CheckCircle2 size={15} />Zatwierdź kartę</button>
          </>}
        {onDrukuj && <button type="button" className="btn ghost" onClick={() => onDrukuj(k)}><Printer size={15} />Drukuj</button>}
      </footer>

      {odmowa && (
        <Dialog title="Karta ma rozbieżności" icon={<AlertTriangle size={18} />} onClose={() => setOdmowa(null)}
          footer={<>
            <button type="button" className="btn" onClick={() => setOdmowa(null)}>Wróć do karty</button>
            {odmowa.blokady.length === 0 && <button type="button" className="btn primary" disabled={uwagi.trim().length < 3 || !!praca}
              onClick={() => { void zatwierdz(uwagi.trim()) }}><CheckCircle2 size={15} />Zatwierdź z wyjaśnieniem</button>}
          </>}>
          {odmowa.blokady.length > 0 && <><p><b>Tego nie da się zatwierdzić:</b></p><ul className="kp-ostrz">{odmowa.blokady.map(b => <li key={b} className="crit-ink">{b}</li>)}</ul></>}
          {odmowa.ostrzezenia.length > 0 && <><p>Program znalazł rozbieżności. Możesz zatwierdzić kartę, jeśli wpiszesz krótkie wyjaśnienie — zapisze się w historii karty i na wydruku.</p>
            <ul className="kp-ostrz">{odmowa.ostrzezenia.map(o => <li key={o}>{o}</li>)}</ul></>}
          {odmowa.blokady.length === 0 && <label className="kp-pole kp-szeroke"><span className="k">Wyjaśnienie</span>
            <textarea className="field" rows={3} data-autofocus aria-label="Wyjaśnienie" value={uwagi} onChange={e => setUwagi(e.target.value)}
              placeholder="np. przyprawa z worka przyjętego bez DF" /></label>}
        </Dialog>
      )}

      {poprawka && (
        <Dialog title={`Popraw kartę ${k.cardNo}`} icon={<Pencil size={18} />} onClose={() => setPoprawka(null)}
          footer={<>
            <button type="button" className="btn" onClick={() => setPoprawka(null)}>Anuluj</button>
            <button type="button" className="btn primary" disabled={!!praca} onClick={() => { void popraw() }}><Pencil size={15} />Popraw kartę</button>
          </>}>
          <p>Karta wróci do szkicu. Poprzednia wersja zostaje w historii razem z powodem poprawki.</p>
          <label className="kp-pole kp-szeroke"><span className="k">Powód poprawki</span>
            <textarea className="field" rows={3} data-autofocus aria-label="Powód poprawki" value={poprawka.powod}
              onChange={e => setPoprawka({ powod: e.target.value })} /></label>
          {poprawka.blad && <div className="kp-blad crit-ink">{poprawka.blad}</div>}
        </Dialog>
      )}

      {dodaj && <DodajOpakowanie onClose={() => setDodaj(false)} onDodaj={w => { zmien(x => ({ ...x, opakowania: [...x.opakowania, w] })); setDodaj(false) }} />}
    </div>
  )
}

function DodajOpakowanie({ onClose, onDodaj }: { onClose: () => void; onDodaj: (w: WierszKarty) => void }) {
  const [lista, setLista] = useState<{ id: string; name: string; unit: string }[] | null>(null)
  const [id, setId] = useState('')
  const [ile, setIle] = useState('')
  const [blad, setBlad] = useState<string | null>(null)
  useEffect(() => { packagingApi.list().then(l => setLista((l as any[]).map(p => ({ id: p.id, name: p.name, unit: p.unit || 'szt' })))).catch(() => setLista([])) }, [])
  const dodaj = () => {
    const p = lista?.find(x => x.id === id)
    const n = liczbaZPola(ile)
    if (!p) { setBlad('Wybierz opakowanie'); return }
    if (n == null || n <= 0) { setBlad('Podaj ilość większą od zera'); return }
    onDodaj({ itemId: null, kind: 'opakowanie', itemRef: p.id, name: p.name, unit: p.unit, qty: n, source: 'reczne', bezDostawy: false, rozpis: [], tryb: 'fifo', brak: 0 })
  }
  return (
    <Dialog title="Dodaj opakowanie" icon={<PackagePlus size={18} />} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}><X size={15} />Anuluj</button><button type="button" className="btn primary" onClick={dodaj}>Dodaj</button></>}>
      <p className="faint">Np. folia stretch albo etykiety. Dostawę program podpowie po zapisaniu szkicu.</p>
      <div className="kp-pola-siatka">
        <label className="kp-pole kp-szeroke"><span className="k">Opakowanie</span>
          <select className="field sm" aria-label="Opakowanie" data-autofocus value={id} onChange={e => { setId(e.target.value); setBlad(null) }}>
            <option value="">{lista ? '— wybierz —' : 'Wczytuję…'}</option>
            {(lista ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        <label className="kp-pole"><span className="k">Ilość</span>
          <input className="field sm num" aria-label="Ilość" value={ile} inputMode="decimal" onChange={e => { setIle(e.target.value); setBlad(null) }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); dodaj() } }} /></label>
      </div>
      {blad && <div className="kp-blad crit-ink">{blad}</div>}
    </Dialog>
  )
}
