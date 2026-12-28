import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Printer, ShoppingBasket, Trash2 } from 'lucide-react'
import { Dialog, useApp } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { wzApi, type CenyPracownicze, type OsobaPlacy } from '@/lib/api'
import { drukujPdfZSerwera } from '@/lib/druk/pdfZSerwera'
import { nazwaPliku } from '../wysylki/kurs'
import { dzisIso, krotko, liczba, zl } from './model'

export interface TowarStanu { klucz: string; typ: 'fg' | 'raw' | 'meat' | 'byproduct'; id: string; nazwa: string; partia: string; termin: string | null; dostepne: number; szt: boolean; kgSzt: number }
interface Pozycja { t: TowarStanu; ile: string; cena: string }
const ileZ = (t: string) => { const n = Number(t.replace(/\s/g, '').replace(',', '.')); return t.trim() && Number.isFinite(n) ? n : NaN }
const gr = (n: number) => Math.round(n * 100 + 1e-7) / 100
const MAKS = 60
const BEZ_CEN: CenyPracownicze = { partie: {}, ostatnie: {} }

/** Surowiec, mięso, uboczne i wyrób gotowy na jednej liście; to, czego nie ma na stanie, się nie pokazuje. */
export function towary(surowiec: any[], wyrob: any[]): TowarStanu[] {
  return [
    ...surowiec.map(r => ({ klucz: `${r.stock_type}|${r.id}`, typ: r.stock_type, id: r.id, nazwa: r.name ?? '', partia: String(r.internal_batch_no ?? ''), termin: r.expiry_date ?? null, dostepne: Number(r.kg_available) || 0, szt: false, kgSzt: 0 })),
    ...wyrob.map(r => ({ klucz: `fg|${r.id}`, typ: 'fg' as const, id: r.id, nazwa: r.name || [r.product_type_name, r.recipe_name].filter(Boolean).join(' '), partia: String(r.batch_no ?? ''), termin: null, dostepne: Number(r.qty_available) || 0, szt: true, kgSzt: Number(r.kg_per_unit) || 0 })),
  ].filter(t => t.dostepne > 0)
}

/**
 * Zakup pracownika (właściciel 28.12.2026): towar schodzi ze stanu na WM, a kwota z wypłaty.
 * Nie zajmuje numeru WZ i nie trafia do Rozrachunków.
 */
export function ZakupPracownika({ osoby, start, onClose, onZapis }: { osoby: OsobaPlacy[]; start?: string; onClose: () => void; onZapis: () => void }) {
  const app = useApp()
  const lista = useMemo(() => osoby.filter(o => o.aktywny).sort((a, b) => a.nazwa.localeCompare(b.nazwa, 'pl')), [osoby])
  const [kto, setKto] = useState(start ?? '')
  const [data, setData] = useState(dzisIso)
  const [stan, setStan] = useState<TowarStanu[] | null>(null)
  const [ceny, setCeny] = useState<CenyPracownicze>(BEZ_CEN)
  const [szukaj, setSzukaj] = useState('')
  const [poz, setPoz] = useState<Pozycja[]>([])
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    let zywe = true
    Promise.all([wzApi.stockRaw(), wzApi.stockFg(), wzApi.cenyPracownicze().catch(() => BEZ_CEN)])
      .then(([s, w, c]) => { if (zywe) { setStan(towary(s, w)); setCeny(c) } })
      .catch(e => { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać stanu magazynu') })
    return () => { zywe = false }
  }, [])
  const q = szukaj.trim().toLowerCase()
  const wolne = (stan ?? []).filter(t => !poz.some(p => p.t.klucz === t.klucz) && (!q || `${t.nazwa} ${t.partia}`.toLowerCase().includes(q)))
  const dodaj = (t: TowarStanu) => { const c = ceny.partie[t.klucz]?.cena ?? ceny.ostatnie[t.nazwa]; setPoz(l => [...l, { t, ile: '', cena: c ? c.toFixed(2).replace('.', ',') : '' }]) }
  const zmien = (i: number, x: Partial<Pozycja>) => setPoz(l => l.map((p, j) => (j === i ? { ...p, ...x } : p)))
  const kgPoz = (p: Pozycja) => ileZ(p.ile) * (p.t.szt && p.t.kgSzt > 0 ? p.t.kgSzt : 1)
  const wartosc = (p: Pozycja) => { const v = gr(kgPoz(p) * ileZ(p.cena)); return Number.isFinite(v) ? v : 0 }
  const uwaga = (p: Pozycja) => { const n = ileZ(p.ile); return n > p.t.dostepne ? `na stanie ${liczba(p.t.dostepne)}` : p.t.szt && n % 1 ? 'całe sztuki' : null }
  const razem = gr(poz.reduce((s, p) => s + wartosc(p), 0))
  const osoba = lista.find(o => o.id === kto)
  const ok = !!osoba && !!data && poz.length > 0 && poz.every(p => ileZ(p.ile) > 0 && ileZ(p.cena) > 0 && Math.abs(ileZ(p.cena) * 100 - Math.round(ileZ(p.cena) * 100)) < 1e-6 && !uwaga(p))
  const zapisz = async (druk: boolean) => {
    if (!ok || !osoba || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      const wm = await wzApi.createManual({
        buyer: { name: osoba.nazwa }, valued: true, issuedDate: data, releaseDate: data, containersTotal: 0, notes: 'Zakup pracownika',
        items: poz.map(p => ({ stockType: p.t.typ, stockId: p.t.id, name: p.t.nazwa, unit: p.t.szt ? 'szt' : 'kg', qty: ileZ(p.ile), price: ileZ(p.cena), batchNo: p.t.partia, ...(p.t.szt ? { kgPerUnit: p.t.kgSzt } : {}) })),
        payrollDeduction: { workerId: osoba.id, amount: razem },
      })
      app.toast({ kind: 'ok', title: `${wm.number}: ${osoba.nazwa}`, detail: `z wypłaty odejmie się ${zl(razem)}` })
      onZapis(); onClose()
      if (druk) await drukujPdfZSerwera({ url: wzApi.pdfUrl(wm.id), nazwa: nazwaPliku(osoba.nazwa, 'WM', wm.number), rodzaj: 'wm', dokumentId: wm.id }).catch(e => app.toast({ kind: 'warn', title: `${wm.number} jest zapisany, ale nie otworzył się wydruk`, detail: e instanceof Error ? e.message : '' }))
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać'); lock.current = false; setBusy(false) }
  }
  return (
    <Dialog wide title="Zakup pracownika" icon={<ShoppingBasket size={20} />} onClose={() => { if (!busy) onClose() }}
      footer={<><button className="btn" disabled={busy} onClick={onClose}>Anuluj</button><button className="btn" disabled={!ok || busy} onClick={() => void zapisz(false)}>Zapisz</button>
        <button className="btn primary" disabled={!ok || busy} onClick={() => void zapisz(true)}><Printer size={15} />{busy ? 'Zapisuję…' : 'Zapisz i drukuj WM'}</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      <div className="it-form">
        <label className="fld"><span className="label">Pracownik</span><select className="field" value={kto} onChange={e => setKto(e.target.value)} aria-label="Pracownik" data-autofocus><option value="">wybierz…</option>{lista.map(o => <option key={o.id} value={o.id}>{o.nazwa}</option>)}</select></label>
        <label className="fld"><span className="label">Data</span><input type="date" className="field" value={data} max={dzisIso()} onChange={e => setData(e.target.value)} aria-label="Data" /></label>
      </div>
      {poz.length > 0 && <table className="tbl zp-poz" aria-label="Co kupuje"><thead><tr><th>Towar</th><th className="num">Ilość</th><th className="num">Cena za kg</th><th className="num">Wartość</th><th style={{ width: 44 }} /></tr></thead>
        <tbody>{poz.map((p, i) => { const u = uwaga(p); return <tr key={p.t.klucz}>
          <td style={{ whiteSpace: 'normal' }}><b>{p.t.nazwa}</b><div className="muted">partia {p.t.partia}{ceny.partie[p.t.klucz] && `, zakup ${zl(ceny.partie[p.t.klucz].zakup)}/kg`}{u && <span className="tag warn" style={{ marginLeft: 8 }}>{u}</span>}</div></td>
          <td className="num"><span className="zp-in"><input className="field num" inputMode="decimal" autoFocus={i === poz.length - 1} value={p.ile} onChange={e => zmien(i, { ile: e.target.value })} aria-label={`Ilość: ${p.t.nazwa}`} /><span>{p.t.szt ? 'szt.' : 'kg'}</span></span></td>
          <td className="num"><span className="zp-in"><input className="field num" inputMode="decimal" value={p.cena} onChange={e => zmien(i, { cena: e.target.value })} aria-label={`Cena: ${p.t.nazwa}`} /><span>zł</span></span></td>
          <td className="num strong">{wartosc(p) ? zl(wartosc(p)) : ''}</td>
          <td className="num"><button className="btn ghost icon sm" aria-label={`Usuń: ${p.t.nazwa}`} data-tip="Usuń" onClick={() => setPoz(l => l.filter((_, j) => j !== i))}><Trash2 size={14} /></button></td></tr> })}</tbody>
        <tfoot><tr><td colSpan={3}><b>Odejmie się z wypłaty</b></td><td className="num strong">{zl(razem)}</td><td /></tr></tfoot></table>}
      <div className="zp-stan"><input className="field" type="search" placeholder="Szukaj towaru albo partii" aria-label="Szukaj towaru" value={szukaj} onChange={e => setSzukaj(e.target.value)} />
        <div className="zp-lista"><table className="tbl" aria-label="Na stanie"><tbody>
          {!stan ? <tr><td className="muted">{blad ? 'Brak danych' : 'Wczytuję stan magazynu…'}</td></tr> : !wolne.length ? <tr><td className="muted">Nic nie pasuje</td></tr>
            : wolne.slice(0, MAKS).map(t => <tr key={t.klucz} className="row" onClick={() => dodaj(t)}><td className="strong">{t.nazwa}</td><td className="muted">partia {t.partia}</td><td className="muted">{t.termin ? `termin ${krotko(t.termin)}` : ''}</td><td className="num">{liczba(t.dostepne)} {t.szt ? 'szt.' : 'kg'}</td>
              <td className="num" style={{ width: 96 }}><button type="button" className="btn sm" aria-label={`Dodaj: ${t.nazwa}, partia ${t.partia}`} onClick={e => { e.stopPropagation(); dodaj(t) }}><Plus size={14} />Dodaj</button></td></tr>)}</tbody></table></div>
        {wolne.length > MAKS && <p className="muted">Pokazuję {MAKS} z {wolne.length}. Wpisz nazwę albo partię.</p>}</div>
    </Dialog>
  )
}
