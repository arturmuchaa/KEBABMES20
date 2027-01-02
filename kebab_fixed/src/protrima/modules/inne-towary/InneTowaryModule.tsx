import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ClipboardCheck, PackagePlus, Pencil, Plus, RefreshCw, Search, ShoppingBasket, X } from 'lucide-react'
import { useApp, CommandBar, Dialog, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { num } from '../../data/model'
import { towaryApi, type RuchTowaru, type Towar } from '@/lib/api'
import { doPolaCeny } from '../kontrahenci/Cennik'
import { ponizejZakupu } from './marza'
import { TowarDialog } from './TowarDialog'

const dzisIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const dataPl = (iso: string) => iso.slice(0, 10).split('-').reverse().join('.')
const zeZnakiem = (n: number) => (n > 0 ? `+${num(n)}` : n < 0 ? `−${num(-n)}` : '0')
const cena = (n: number | null, w: string) => (n == null ? <span className="faint">—</span> : `${doPolaCeny(n)} ${w}`)
const COLS = 7

/**
 * Inne towary — jogurt, tortilla i podobne (właściciel 24.12.2026). Osobno od
 * magazynu mięsa: przyjęcie to ilość, dostawca i numer, bez kontroli HACCP i partii.
 */
export function InneTowaryModule({ active, setCtx, setCmds, zakladki }: { /** Przełącznik kartoteki: inne towary albo kebab. */ zakladki?: React.ReactNode; active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const app = useApp()
  const [lista, setLista] = useState<Towar[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [szukaj, setSzukaj] = useState('')
  const [id, setId] = useState<string | null>(null)
  const [okno, setOkno] = useState<'nowy' | 'edycja' | 'przyjecie' | 'spis' | null>(null)
  const [wersja, setWersja] = useState(0)
  const wczytaj = useCallback(() => {
    setBlad(null); setWersja(v => v + 1)
    towaryApi.list().then(setLista).catch(e => setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać towarów'))
  }, [])
  useEffect(() => { if (active) wczytaj() }, [active, wczytaj])
  const widoczne = useMemo(() => { const q = szukaj.trim().toLowerCase(); return (lista ?? []).filter(t => !q || t.nazwa.toLowerCase().includes(q)) }, [lista, szukaj])
  const wybrany = (lista ?? []).find(t => t.id === id) ?? null
  const cmds = useMemo<Cmd[]>(() => [
    { id: 'nowy', group: 1, label: 'Dodaj towar', icon: <Plus size={17} />, primary: true, run: () => setOkno('nowy') },
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj },
  ], [wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => { if (active) setCtx(<span>Towarów: <b>{lista?.length ?? 0}</b></span>) }, [active, lista, setCtx])
  const zapisany = (tytul: string) => (t: Towar) => { setId(t.id); wczytaj(); app.toast({ kind: 'ok', title: `${tytul}: ${t.nazwa}` }) }
  return (
    <>
      <CommandBar title="Kartoteka towarów" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Filtry">
        {zakladki}
        <div className="field-wrap search"><Search size={15} /><input className="field" placeholder="Nazwa towaru…" value={szukaj} onChange={e => setSzukaj(e.target.value)} aria-label="Szukaj towaru" /></div>
      </div>
      <div className="workarea side">
        <div className="list-pane" style={{ flex: wybrany ? '1 1 55%' : 1 }}>
          <div className="tbl-wrap"><table className="tbl" role="grid" aria-label="Inne towary">
            <thead><tr><th>Towar</th><th className="num">Na stanie</th><th className="num">W zamówieniach</th><th className="num">Zostanie</th><th className="num">Zakup zł</th><th className="num">Cena zł</th><th className="num">Cena €</th></tr></thead>
            <tbody>
              {!lista && !blad && <SzkieletWierszy kolumny={COLS} wiersze={5} />}
              {blad && <tr><td colSpan={COLS}><Pusto ikona={<ShoppingBasket size={20} />} tytul="Nie udało się pobrać towarów" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{blad}</Pusto></td></tr>}
              {lista && !blad && !widoczne.length && <tr><td colSpan={COLS}><Pusto ikona={<ShoppingBasket size={20} />} tytul={szukaj ? 'Żaden towar nie pasuje' : 'Nie ma jeszcze innych towarów'}
                akcja={szukaj ? undefined : <button className="btn sm" onClick={() => setOkno('nowy')}><Plus size={14} />Dodaj towar</button>}>{szukaj ? 'Zmień wyszukiwanie.' : 'Dodaj jogurt albo tortillę, a potem wybierzesz je w zamówieniu.'}</Pusto></td></tr>}
              {widoczne.map((t, i) => { const zostanie = t.stan - t.zamowione; return (
                <tr key={t.id} className={`row${i % 2 ? ' zebra' : ''}${wybrany?.id === t.id ? ' sel' : ''}`} aria-selected={wybrany?.id === t.id} onClick={() => setId(t.id)}>
                  <td className="strong">{t.nazwa}{!t.aktywny && <span className="tag outline" style={{ marginLeft: 8 }}>wycofany</span>}{t.wlasciciel && <span className="tag info" style={{ marginLeft: 8 }}>własność: {t.wlascicielNazwa}</span>}{t.nazwaFaktury && t.nazwaFaktury !== t.nazwa && <div className="sub">na fakturze: {t.nazwaFaktury}</div>}</td>
                  <td className="num">{t.liczony ? `${num(t.stan)} ${t.jednostka}` : <span className="muted">bez stanu</span>}</td>
                  <td className="num">{t.zamowione ? `${num(t.zamowione)} ${t.jednostka}` : <span className="faint">—</span>}</td>
                  <td className="num">{!t.liczony ? <span className="faint">—</span> : zostanie < 0 ? <span className="tag warn">brakuje {num(-zostanie)} {t.jednostka}</span> : `${num(zostanie)} ${t.jednostka}`}</td>
                  <td className="num">{cena(t.cenaZakupu, 'zł')}</td><td className="num">{ponizejZakupu(t.cenaPln, t.cenaZakupu) ? <span className="tag crit" data-tip="poniżej ceny zakupu">{doPolaCeny(t.cenaPln)} zł</span> : cena(t.cenaPln, 'zł')}</td><td className="num">{cena(t.cenaEur, '€')}</td>
                </tr>) })}
            </tbody>
          </table></div>
        </div>
        {wybrany && <div className="dock" aria-label={`Towar ${wybrany.nazwa}`} style={{ flex: '1 1 45%', minWidth: 420 }}>
          <div className="dock-head">
            <div className="dock-id"><div className="l1"><h2>{wybrany.nazwa}</h2></div>
              <div className="l2">{wybrany.liczony ? <>na stanie <b>{num(wybrany.stan)} {wybrany.jednostka}</b></> : 'Stan zacznie się liczyć od pierwszego przyjęcia.'}</div></div>
            <div className="dock-actions"><button className="btn ghost icon" onClick={() => setId(null)} aria-label="Zamknij panel"><X size={17} /></button></div>
          </div>
          <div className="dk-akcje" role="toolbar" aria-label="Działania na towarze">
            <button className="btn sm primary" onClick={() => setOkno('przyjecie')}><PackagePlus size={14} />Przyjmij…</button>
            <button className="btn sm" onClick={() => setOkno('spis')}><ClipboardCheck size={14} />Popraw stan…</button>
            <button className="btn sm" onClick={() => setOkno('edycja')}><Pencil size={14} />Edytuj…</button>
          </div>
          <div className="dock-body"><Historia key={`${wybrany.id}-${wersja}`} t={wybrany} /></div>
        </div>}
      </div>
      {okno === 'nowy' && <TowarDialog onClose={() => setOkno(null)} onZapis={zapisany('Dodano')} />}
      {okno === 'edycja' && wybrany && <TowarDialog towar={wybrany} onClose={() => setOkno(null)} onZapis={zapisany('Zapisano')} />}
      {okno === 'przyjecie' && wybrany && <PrzyjecieDialog t={wybrany} onClose={() => setOkno(null)} onZapis={zapisany('Przyjęto')} />}
      {okno === 'spis' && wybrany && <SpisDialog t={wybrany} onClose={() => setOkno(null)} onZapis={zapisany('Poprawiono stan')} />}
    </>
  )
}

function Historia({ t }: { t: Towar }) {
  const [ruchy, setRuchy] = useState<RuchTowaru[] | null>(null)
  const [blad, setBlad] = useState(false)
  useEffect(() => {
    let zywe = true
    towaryApi.historia(t.id).then(r => { if (zywe) setRuchy(r) }).catch(() => { if (zywe) setBlad(true) })
    return () => { zywe = false }
  }, [t.id])
  const opis = (r: RuchTowaru) => r.rodzaj === 'wydanie' ? ['Wyjechało', `${r.clientName} ${r.orderNo}`.trim()]
    : r.rodzaj === 'przyjecie' ? ['Przyjęcie', [r.dostawca, r.dokument, r.cenaZakupu != null && `po ${doPolaCeny(r.cenaZakupu)} zł`].filter(Boolean).join(', ')] : ['Poprawka stanu', r.uwagi]
  return (
    <table className="tbl" aria-label="Historia towaru">
      <thead><tr><th>Data</th><th>Co</th><th className="num">Ilość</th></tr></thead>
      <tbody>
        {!ruchy && !blad && <SzkieletWierszy kolumny={3} wiersze={4} />}
        {blad && <tr><td colSpan={3} className="crit-ink">Nie udało się pobrać historii.</td></tr>}
        {ruchy?.length === 0 && <tr><td colSpan={3} className="faint">Nie było jeszcze żadnego ruchu.</td></tr>}
        {ruchy?.map(r => { const [co, szczegol] = opis(r); return (
          <tr key={r.id}><td className="tnum">{dataPl(r.data)}</td><td style={{ whiteSpace: 'normal' }}><b>{co}</b>{szczegol && <div className="muted">{szczegol}</div>}</td>
            <td className="num strong">{zeZnakiem(r.ilosc)} {t.jednostka}</td></tr>) })}
      </tbody>
    </table>
  )
}

/** Wspólny zapis okienek magazynowych: jedno kliknięcie, błąd zostaje w oknie. */
function useZapis(wyslij: () => Promise<Towar>, onZapis: (t: Towar) => void, onClose: () => void) {
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const zapisz = async () => {
    if (busy) return
    setBusy(true); setBlad(null)
    try { onZapis(await wyslij()); onClose() } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać'); setBusy(false) }
  }
  return { zapisz, busy, nota: blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div> }
}

function PrzyjecieDialog({ t, onClose, onZapis }: { t: Towar; onClose: () => void; onZapis: (t: Towar) => void }) {
  const [d, setD] = useState({ ilosc: '', data: dzisIso(), dostawca: '', dokument: '', cenaZakupu: doPolaCeny(t.cenaZakupu) })
  const { zapisz, busy, nota } = useZapis(() => towaryApi.przyjecie(t.id, d), onZapis, onClose)
  return (
    <Dialog title={`Przyjęcie: ${t.nazwa}`} icon={<PackagePlus size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={busy || !d.ilosc.trim() || !d.data} onClick={() => void zapisz()}>Przyjmij</button></>}>
      {nota}
      <form className="it-form" onSubmit={e => { e.preventDefault(); if (d.ilosc.trim()) void zapisz() }}>
        <label className="fld"><span className="label">Ilość</span><span className="it-in"><input className="field num" inputMode="decimal" value={d.ilosc} onChange={e => setD({ ...d, ilosc: e.target.value })} data-autofocus aria-label="Ilość" /><span className="muted">{t.jednostka}</span></span></label>
        <label className="fld"><span className="label">Data</span><input type="date" className="field" value={d.data} max={dzisIso()} onChange={e => setD({ ...d, data: e.target.value })} aria-label="Data przyjęcia" /></label>
        <label className="fld"><span className="label">Cena zakupu netto</span><span className="it-in"><input className="field num" inputMode="decimal" value={d.cenaZakupu} onChange={e => setD({ ...d, cenaZakupu: e.target.value })} aria-label="Cena zakupu" /><span className="muted">zł/{t.jednostka}</span></span></label>
        <span />
        <label className="fld"><span className="label">Dostawca</span><input className="field" value={d.dostawca} onChange={e => setD({ ...d, dostawca: e.target.value })} aria-label="Dostawca" /></label>
        <label className="fld"><span className="label">Numer dokumentu</span><input className="field" value={d.dokument} onChange={e => setD({ ...d, dokument: e.target.value })} aria-label="Numer dokumentu" /></label>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

function SpisDialog({ t, onClose, onZapis }: { t: Towar; onClose: () => void; onZapis: (t: Towar) => void }) {
  const [ile, setIle] = useState('')
  const [uwagi, setUwagi] = useState('')
  const { zapisz, busy, nota } = useZapis(() => towaryApi.spis(t.id, ile, uwagi), onZapis, onClose)
  return (
    <Dialog title={`Popraw stan: ${t.nazwa}`} icon={<ClipboardCheck size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={busy || !ile.trim()} onClick={() => void zapisz()}>Zapisz stan</button></>}>
      {nota}
      <p className="muted">W programie jest {num(t.stan)} {t.jednostka}. Wpisz, ile naprawdę stoi w magazynie.</p>
      <form className="it-form" onSubmit={e => { e.preventDefault(); if (ile.trim()) void zapisz() }}>
        <label className="fld"><span className="label">Policzone</span><span className="it-in"><input className="field num" inputMode="decimal" value={ile} onChange={e => setIle(e.target.value)} data-autofocus aria-label="Policzone" /><span className="muted">{t.jednostka}</span></span></label>
        <label className="fld"><span className="label">Powód</span><input className="field" value={uwagi} onChange={e => setUwagi(e.target.value)} placeholder="np. stłuczone" aria-label="Powód" /></label>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
