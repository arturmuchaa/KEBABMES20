import React, { useMemo, useRef, useState } from 'react'
import { PackagePlus, Plus, X } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { Wybor } from '../../ui/Wybor'
import { ile } from '../../data/tekst'
import { ingredientReceptionsApi, opakowaniaApi, suppliersApi, type IngredientReception, type RodzajPozycjiDf, type StanOpakowan } from '@/lib/api'
import { bledy, dataPl, decyzja, doApi, dzisIso, ilosc, jestPrzyprawa, liczba, nazwaDostawcy, nowaLinia, pustaDostawa, zDokumentu, type Dostawa, type Linia, type Pozycja } from './model'

const tekst = (e: unknown) => (e instanceof Error ? e.message : 'Nie udało się zapisać')
const Blad = ({ children }: { children: React.ReactNode }) => <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{children}</div></div>

function Ocena({ label, opis, value, onChange }: { label: string; opis: string; value: string; onChange: (v: 'bz' | 'N') => void }) {
  return <div className="op-ocena"><div><b>{label}</b><span className="muted">{opis}</span></div>
    <div className="seg" role="group" aria-label={label}>
      <button type="button" aria-pressed={value === 'bz'} onClick={() => onChange('bz')}>Bez zastrzeżeń</button>
      <button type="button" aria-pressed={value === 'N'} onClick={() => onChange('N')}>Niezgodne</button></div></div>
}

/**
 * Dostawa opakowań i przypraw — jeden wiersz karty 1.3.1 (instrukcja 1.3 oPRP).
 * Ten sam ekran służy do poprawki zapisanej dostawy; wtedy pozycji nie dokłada się, tylko poprawia.
 */
export function DostawaDialog({ stan, dokument, onOdswiez, onClose, onZapis }: {
  stan: StanOpakowan; dokument?: IngredientReception; onOdswiez: () => Promise<void>; onClose: () => void; onZapis: (r: IngredientReception) => void
}) {
  const [d, setD] = useState<Dostawa>(() => (dokument ? zDokumentu(dokument) : pustaDostawa()))
  const [okno, setOkno] = useState<'pozycja' | 'dostawca' | null>(null)
  const [proba, setProba] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const ust = (p: Partial<Dostawa>) => setD(x => ({ ...x, ...p }))
  const ustLinia = (key: string, p: Partial<Linia>) => setD(x => ({ ...x, linie: x.linie.map(l => (l.key === key ? { ...l, ...p } : l)) }))
  const wszystkie = useMemo<Pozycja[]>(() => [...stan.opakowania, ...stan.przyprawy.filter(p => p.aktywna)], [stan])
  const poz = (id: string) => wszystkie.find(p => p.id === id)
  const dodaj = (id: string) => { const p = poz(id); if (!p) return; const l = nowaLinia(p); setD(x => ({ ...x, linie: [...x.linie, l] })); requestAnimationFrame(() => document.getElementById(`op-il-${l.key}`)?.focus()) }
  const dostawca = stan.dostawcy.find(s => s.id === d.dostawca)
  const zwykle = (dostawca?.pozycje ?? []).map(poz).filter((p): p is Pozycja => !!p && !d.linie.some(l => l.pozId === p.id))
  const przyprawy = d.linie.some(l => l.kind === 'ingredient')
  const lista = bledy(d, !!dokument)
  const dec = decyzja(d)

  const zapisz = async () => {
    setProba(true)
    if (lista.length || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      onZapis(dokument ? await ingredientReceptionsApi.popraw(dokument.id, doApi(d)) : await ingredientReceptionsApi.create(doApi(d)))
      onClose()
    } catch (e) { setBlad(tekst(e)); lock.current = false; setBusy(false) }
  }

  if (okno === 'pozycja') return <NowaPozycja onClose={() => setOkno(null)} onZapis={async () => { await onOdswiez(); setOkno(null) }} />
  if (okno === 'dostawca') return <NowyDostawca onClose={() => setOkno(null)} onZapis={async id => { await onOdswiez(); ust({ dostawca: id }); setOkno(null) }} />
  return (
    <Dialog xl title={dokument ? `Poprawka dostawy ${dokument.receptionNo}` : 'Przyjęcie dostawy'} icon={<PackagePlus size={20} />} onClose={onClose}
      footer={<><span className="left">{proba && lista.length > 0 ? <span className="crit-ink" role="alert">{lista[0]}{lista.length > 1 && ` (i jeszcze ${lista.length - 1})`}</span>
        : d.linie.length > 0 && ile(d.linie.length, 'pozycja', 'pozycje', 'pozycji')}</span>
        <button className="btn" onClick={onClose}>Anuluj</button>
        <button className="btn primary" disabled={busy} onClick={() => void zapisz()}>{busy ? 'Zapisuję…' : dokument ? 'Zapisz poprawkę' : dec === 'N' ? 'Zapisz odmowę' : 'Przyjmij na magazyn'}</button></>}>
      {blad && <Blad>{blad}</Blad>}
      {dokument && Object.keys(dokument.signatures).length > 0 && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Ta dostawa jest podpisana. Po zmianie danych trzeba ją podpisać jeszcze raz.</div></div>}
      <section className="op-naglowek">
        <div className="fld"><span className="label">Dostawca</span>
          <Wybor id="op-dostawca" label="Dostawca" autoFocus={!dokument} value={d.dostawca} placeholder="Wpisz albo wybierz" invalid={proba && !d.dostawca}
            items={stan.dostawcy.map(s => ({ id: s.id, label: nazwaDostawcy(s), sub: s.dostaw ? ile(s.dostaw, 'dostawa', 'dostawy', 'dostaw') : s.zakres }))} onChange={dostawca => ust({ dostawca })} />
          <button type="button" className="link-quiet" onClick={() => setOkno('dostawca')}>Nowy dostawca</button></div>
        <label className="fld"><span className="label">Data przyjęcia</span><input type="date" className="field" value={d.data} max={dzisIso()} onChange={e => ust({ data: e.target.value })} aria-label="Data przyjęcia" /></label>
        <label className="fld"><span className="label">Numer dokumentu (faktura, WZ, atest)</span><input className="field" value={d.dokument} onChange={e => ust({ dokument: e.target.value })} aria-label="Numer dokumentu" /></label>
      </section>

      <section className="op-sek">
        <h3>Co przyjechało</h3>{dokument && dec === 'N' && <p>{dokument.assortment} (odmowa, towar nie wszedł na magazyn)</p>}
        {!dokument && zwykle.length > 0 && <div className="op-zwykle"><span className="muted">Zwykle od tego dostawcy:</span>
          {zwykle.map(p => <button key={p.id} type="button" className="btn sm" onClick={() => dodaj(p.id)}><Plus size={13} />{p.nazwa}</button>)}</div>}
        {d.linie.length > 0 && !(dokument && dec === 'N') && <table className="tbl op-linie" aria-label="Pozycje dostawy">
          <thead><tr><th>Towar</th><th>Ilość</th>{przyprawy && <><th>Partia dostawcy</th><th>Termin przydatności</th></>}<th>Cena netto</th>{!dokument && <th />}</tr></thead>
          <tbody>{d.linie.map(l => { const p = poz(l.pozId); const zla = proba && !((liczba(l.qty) ?? 0) > 0); return (
            <tr key={l.key}>
              <td><b>{l.nazwa}</b>{p && <div className="muted">na stanie {ilosc(p.stan, l.jm)}</div>}</td>
              <td><span className="it-in"><input id={`op-il-${l.key}`} className={`field num${zla ? ' invalid' : ''}`} inputMode="decimal" value={l.qty} onChange={e => ustLinia(l.key, { qty: e.target.value })} aria-label={`Ilość, ${l.nazwa}`} /><span className="muted">{l.jm}</span></span>
                {!dokument && !l.qty && p?.ostatnia && <button type="button" className="link-quiet" onClick={() => ustLinia(l.key, { qty: String(p.ostatnia!.ilosc).replace('.', ',') })}>jak ostatnio: {ilosc(p.ostatnia.ilosc, l.jm)}</button>}</td>
              {przyprawy && (l.kind === 'ingredient' ? <>
                <td><input className={`field op-partia${proba && !dokument && dec !== 'N' && !l.partia.trim() ? ' invalid' : ''}`} value={l.partia} placeholder="z opakowania" onChange={e => ustLinia(l.key, { partia: e.target.value })} aria-label={`Partia dostawcy, ${l.nazwa}`} /></td>
                <td><input type="date" className="field op-termin" value={l.termin} disabled={l.bezTerminu} onChange={e => ustLinia(l.key, { termin: e.target.value })} aria-label={`Termin przydatności, ${l.nazwa}`} />
                  <label className="ko-chk"><input type="checkbox" className="cbx" checked={l.bezTerminu} onChange={e => ustLinia(l.key, { bezTerminu: e.target.checked, termin: '' })} /> bez terminu</label></td></>
                : <><td className="faint">nie dotyczy</td><td className="faint">nie dotyczy</td></>)}
              <td><span className="it-in"><input className="field num" inputMode="decimal" value={l.cena} onChange={e => ustLinia(l.key, { cena: e.target.value })} aria-label={`Cena, ${l.nazwa}`} /><span className="muted">zł/{l.jm}</span></span></td>
              {!dokument && <td><button type="button" className="btn ghost icon sm" onClick={() => ust({ linie: d.linie.filter(x => x.key !== l.key) })} aria-label={`Usuń ${l.nazwa}`}><X size={15} /></button></td>}
            </tr>) })}</tbody></table>}
        {!dokument && <div className="op-dodaj">
          <Wybor id="op-towar" label="Dodaj towar" value="" placeholder={d.linie.length ? 'Dodaj następny towar…' : 'Wpisz nazwę: tuleja, karton, folia, przyprawa…'} items={wszystkie.map(p => ({ id: p.id, label: p.nazwa, sub: jestPrzyprawa(p) ? 'przyprawa' : p.grupa === 'tuleje' ? 'tuleja' : 'opakowanie' }))} onChange={dodaj} />
          <button type="button" className="link-quiet" onClick={() => setOkno('pozycja')}>Nie ma na liście? Dodaj nowy towar</button></div>}
      </section>

      <section className="op-sek">
        <h3>Ocena dostawy</h3>
        <Ocena label="Ocena wizualna" opis="auto czyste, opakowania całe, suche i czyste" value={d.wizualna} onChange={wizualna => ust({ wizualna })} />
        <Ocena label="Zgodność z zamówieniem i termin" opis="ilość zgadza się z dokumentem, termin jest wystarczająco długi" value={d.zgodnosc} onChange={zgodnosc => ust({ zgodnosc })} />
        {!dokument && <div className="op-ocena"><div><b>Decyzja</b><span className="muted">{dec === 'N' ? 'odmowa zostanie na karcie, a towar nie wejdzie na magazyn' : 'towar wejdzie na magazyn'}</span></div>
          <div className="seg" role="group" aria-label="Decyzja"><button type="button" aria-pressed={dec === 'K'} onClick={() => ust({ decyzja: 'K' })}>Przyjmuję</button><button type="button" aria-pressed={dec === 'N'} onClick={() => ust({ decyzja: 'N' })}>Odmawiam</button></div></div>}
        <label className="fld"><span className="label">Uwagi</span><input className="field" value={d.uwagi} onChange={e => ust({ uwagi: e.target.value })} aria-label="Uwagi" placeholder={d.wizualna === 'N' || d.zgodnosc === 'N' || dec === 'N' ? 'Co było nie tak?' : ''} /></label>
      </section>
      {dokument && <p className="muted">Datę można zmienić tylko w tym samym miesiącu ({dataPl(dokument.receivedDate).slice(3)}), bo numer należy do miesiąca.</p>}
    </Dialog>
  )
}

const RODZAJE: Array<{ v: RodzajPozycjiDf; t: string; jm: string }> = [
  { v: 'tuleja', t: 'Tuleja', jm: 'szt' }, { v: 'opakowanie', t: 'Karton, folia', jm: 'szt' }, { v: 'przyprawa', t: 'Przyprawa', jm: 'kg' }, { v: 'dodatek', t: 'Dodatek', jm: 'kg' }]

export function NowaPozycja({ rodzaj = 'tuleja', onClose, onZapis }: { rodzaj?: RodzajPozycjiDf; onClose: () => void; onZapis: () => void | Promise<void> }) {
  const [f, setF] = useState({ rodzaj, nazwa: '', jednostka: RODZAJE.find(r => r.v === rodzaj)!.jm })
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const zapisz = async () => {
    if (busy || !f.nazwa.trim()) return
    setBusy(true); setBlad(null)
    try { await opakowaniaApi.dodaj({ ...f, nazwa: f.nazwa.trim() }); await onZapis() } catch (e) { setBlad(tekst(e)); setBusy(false) }
  }
  return <Dialog title="Nowy towar na liście" icon={<Plus size={20} />} onClose={onClose}
    footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={busy || !f.nazwa.trim()} onClick={() => void zapisz()}>Dodaj</button></>}>
    {blad && <Blad>{blad}</Blad>}
    <form className="it-form" onSubmit={e => { e.preventDefault(); void zapisz() }}>
      <div className="fld it-szer"><span className="label">Rodzaj</span><div className="seg" role="group" aria-label="Rodzaj">{RODZAJE.map(r => <button key={r.v} type="button" aria-pressed={f.rodzaj === r.v} onClick={() => setF({ ...f, rodzaj: r.v, jednostka: r.jm })}>{r.t}</button>)}</div></div>
      <label className="fld"><span className="label">Nazwa</span><input className="field" maxLength={80} value={f.nazwa} onChange={e => setF({ ...f, nazwa: e.target.value })} data-autofocus aria-label="Nazwa" /></label>
      <div className="fld"><span className="label">Jednostka</span><div className="seg" role="group" aria-label="Jednostka">{['szt', 'kg', 'rolka', 'L'].map(j => <button key={j} type="button" aria-pressed={f.jednostka === j} onClick={() => setF({ ...f, jednostka: j })}>{j}</button>)}</div></div>
      <button type="submit" hidden />
    </form></Dialog>
}

function NowyDostawca({ onClose, onZapis }: { onClose: () => void; onZapis: (id: string) => void | Promise<void> }) {
  const [f, setF] = useState({ name: '', nip: '', address: '', supplyScope: '' })
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const gotowe = f.name.trim() && f.supplyScope.trim()
  const zapisz = async () => {
    if (busy || !gotowe) return
    setBusy(true); setBlad(null)
    try { const s = await suppliersApi.create({ ...f, name: f.name.trim().toUpperCase() } as Parameters<typeof suppliersApi.create>[0]); await onZapis(s.id) } catch (e) { setBlad(tekst(e)); setBusy(false) }
  }
  const pole = (k: keyof typeof f, label: string, ph = '') => <label className="fld"><span className="label">{label}</span><input className="field" value={f[k]} placeholder={ph} onChange={e => setF({ ...f, [k]: e.target.value })} aria-label={label} {...(k === 'name' ? { 'data-autofocus': true } : {})} /></label>
  return <Dialog title="Nowy dostawca" icon={<Plus size={20} />} onClose={onClose}
    footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={busy || !gotowe} onClick={() => void zapisz()}>Dodaj dostawcę</button></>}>
    {blad && <Blad>{blad}</Blad>}
    <p className="muted">Trafi do kontrahentów i na wykaz dostawców opakowań i przypraw (karta 1.3.2).</p>
    <form className="it-form" onSubmit={e => { e.preventDefault(); void zapisz() }}>{pole('name', 'Nazwa')}{pole('nip', 'NIP')}{pole('address', 'Adres')}{pole('supplyScope', 'Co dostarcza', 'np. tuleje, folie')}<button type="submit" hidden /></form></Dialog>
}
