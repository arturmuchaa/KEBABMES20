import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, FileDown, PackagePlus, Plus, RefreshCw, Search, X } from 'lucide-react'
import { useApp, CommandBar, Dialog, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { useNaZywo } from '@/hooks/useNaZywo'
import { downloadDocPdf, haccpFormsApi, ingredientReceptionsApi, opakowaniaApi, type IngredientReception, type StanOpakowan } from '@/lib/api'
import { receptionCards } from '@/lib/haccpCardHistory'
import { shortSupplier } from '@/lib/receptionRegisterRows'
import { DostawaDialog, NowaPozycja } from './DostawaDialog'
import { PanelDostawy } from './PanelDostawy'
import { braki, dataPl, dni, dniDo, GRUPY, ilosc, jestPrzyprawa, kolejnosc, pozycjeGrupy, type Grupa, type Pozycja } from './model'

type Zakladka = Grupa | 'dostawy'
type Okno = 'dostawa' | 'poprawka' | 'pozycja' | 'karta' | null
const PUSTY = 'Nie udało się pobrać danych'

function Zapas({ p }: { p: Pozycja }) {
  if (p.poziom === 'brak') return <span className="tag crit">brak, zamów</span>
  if (p.naDni == null) return <span className="faint">nieużywane</span>
  if (p.poziom === 'malo') return <span className="tag warn">na {dni(p.naDni)}, zamów</span>
  return <>{p.naDni > 180 ? 'ponad pół roku' : `na ${dni(p.naDni)}`}</>
}
function Termin({ iso }: { iso: string | null }) {
  if (!iso) return <span className="faint">brak</span>
  const n = dniDo(iso)
  return n < 0 ? <span className="tag crit">{dataPl(iso)}, po terminie</span> : n <= 30 ? <span className="tag warn">{dataPl(iso)}, za {dni(n)}</span> : <>{dataPl(iso)}</>
}

/** Opakowania i przyprawy (24.12.2026): stan, na ile starczy i przyjęcie dostawy wg instrukcji 1.3 (karta 1.3.1). */
export function OpakowaniaModule({ active, setCtx, setCmds }: { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const app = useApp()
  const [stan, setStan] = useState<StanOpakowan | null>(null)
  const [dostawy, setDostawy] = useState<IngredientReception[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [tab, setTab] = useState<Zakladka>('tuleje')
  const [szukaj, setSzukaj] = useState('')
  const [tylkoBraki, setTylkoBraki] = useState(false)
  const [id, setId] = useState<string | null>(null)
  const [okno, setOkno] = useState<Okno>(null)
  const nr = useRef(0)
  const wczytaj = useCallback(async () => {
    const n = ++nr.current
    try {
      const [s, d] = await Promise.all([opakowaniaApi.stan(), ingredientReceptionsApi.list({ cofniete: true })])
      if (n === nr.current) { setStan(s); setDostawy(d); setBlad(null) }
    } catch (e) { if (n === nr.current) setBlad(e instanceof Error ? e.message : PUSTY) }
  }, [])
  useEffect(() => { void wczytaj() }, [wczytaj])
  useNaZywo(['opakowania'], () => void wczytaj(), { aktywny: active, minOdstepMs: 3000 })

  const cmds = useMemo<Cmd[]>(() => [
    { id: 'przyjmij', group: 1, label: 'Przyjmij dostawę', icon: <PackagePlus size={17} />, primary: true, run: () => setOkno('dostawa') },
    { id: 'nowy', group: 2, label: 'Nowy towar', icon: <Plus size={17} />, run: () => setOkno('pozycja') },
    { id: 'karta', group: 3, label: 'Karta 1.3.1', icon: <FileDown size={17} />, run: () => setOkno('karta') },
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: () => void wczytaj() },
  ], [wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  const konczySie = (g: Grupa) => (stan ? pozycjeGrupy(stan, g).filter(p => p.poziom).length : 0)
  const doUzupelnienia = (dostawy ?? []).filter(d => braki(d).length).length
  const doZamowienia = GRUPY.reduce((s, g) => s + konczySie(g.key), 0)
  useEffect(() => { if (active) setCtx(<span>Do zamówienia: <b>{doZamowienia}</b></span>) }, [active, doZamowienia, setCtx])

  const zmienTab = (t: Zakladka) => { setTab(t); setId(null); setSzukaj('') }
  const q = szukaj.trim().toLowerCase()
  const pozycje = stan && tab !== 'dostawy' ? pozycjeGrupy(stan, tab).filter(p => !q || p.nazwa.toLowerCase().includes(q)).sort(kolejnosc) : []
  const dokumenty = (dostawy ?? []).filter(d => (!tylkoBraki || braki(d).length) && (!q || `${d.receptionNo} ${d.supplierName} ${d.assortment} ${d.documentNo}`.toLowerCase().includes(q)))
  const poz = pozycje.find(p => p.id === id), dok = (dostawy ?? []).find(d => d.id === id)
  const przypr = tab === 'przyprawy'
  // Przy otwartym panelu zostają kolumny, które się mieszczą; reszta jest w panelu.
  const waska = !!(poz || dok)
  const kol = tab === 'dostawy' ? (waska ? 5 : 6) : (przypr ? 6 : 5) - (waska ? 1 : 0)
  const pusto = (tytul: string, opis: string) => <tr><td colSpan={kol}><Pusto ikona={<Archive size={20} />} tytul={tytul}>{opis}</Pusto></td></tr>
  const laduje = (tab === 'dostawy' ? !dostawy : !stan) && !blad
  const kliknij = (k: string) => ({ onClick: () => setId(k), 'aria-selected': id === k })

  return (
    <>
      <CommandBar title="Opakowania i przyprawy" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Widok">
        <div className="seg" role="group" aria-label="Grupa">
          {GRUPY.map(g => <button key={g.key} aria-pressed={tab === g.key} onClick={() => zmienTab(g.key)}>{g.label}{konczySie(g.key) > 0 && <span className="count warn" data-tip="kończy się">{konczySie(g.key)}</span>}</button>)}
          <button aria-pressed={tab === 'dostawy'} onClick={() => zmienTab('dostawy')}>Dostawy</button>
        </div>
        <div className="field-wrap search"><Search size={15} /><input className="field" placeholder={tab === 'dostawy' ? 'Numer, dostawca, towar…' : 'Nazwa…'} value={szukaj} onChange={e => setSzukaj(e.target.value)} aria-label="Szukaj" /></div>
        {tab === 'dostawy' && doUzupelnienia > 0 && <label className="ko-chk"><input type="checkbox" className="cbx" checked={tylkoBraki} onChange={e => setTylkoBraki(e.target.checked)} /> Tylko do uzupełnienia ({doUzupelnienia})</label>}
      </div>
      <div className="workarea side">
        <div className="list-pane" style={{ flex: poz || dok ? '1 1 60%' : 1 }}><div className="tbl-wrap">
          {tab === 'dostawy' ? <table className="tbl" role="grid" aria-label="Dostawy">
            <thead><tr><th>Numer</th><th>Data</th><th>Dostawca</th><th>Co przyjechało</th>{!waska && <th>Dokument</th>}<th>Stan karty 1.3.1</th></tr></thead>
            <tbody>
              {laduje && <SzkieletWierszy kolumny={kol} wiersze={6} />}{blad && pusto(PUSTY, blad)}
              {dostawy && !blad && !dokumenty.length && pusto(q || tylkoBraki ? 'Żadna dostawa nie pasuje' : 'Nie ma jeszcze dostaw', q ? 'Zmień wyszukiwanie.' : 'Kliknij „Przyjmij dostawę”.')}
              {!blad && dokumenty.map(d => { const b = braki(d); return <tr key={d.id} className={`row${id === d.id ? ' sel' : ''}${d.cancelledAt ? ' op-cofnieta' : ''}`} {...kliknij(d.id)}>
                <td className="strong">{d.receptionNo}</td><td className="tnum">{dataPl(d.receivedDate)}</td><td>{shortSupplier(d.supplierName)}</td>
                <td className="op-co">{d.lines.length ? <>{d.lines.slice(0, d.lines.length > 4 ? 3 : 4).map(l => <div key={l.id} className="op-poz"><span>{l.ingredientName}</span><b className="tnum">{ilosc(l.qty, l.unit)}</b></div>)}{d.lines.length > 4 && <div className="muted">i jeszcze {d.lines.length - 3}</div>}</> : d.assortment}</td>
                {!waska && <td>{d.documentNo || <span className="faint">brak</span>}</td>}
                <td className="op-co">{d.cancelledAt ? <span className="muted">cofnięta</span> : <>{d.decision === 'N' && <span className="tag crit">odmowa</span>} {b.length ? <span className="warn-ink">brakuje: {b.join('; ')}</span> : d.decision !== 'N' && 'kompletna'}</>}</td></tr> })}
            </tbody></table>
          : <table className="tbl" role="grid" aria-label={GRUPY.find(g => g.key === tab)!.label}>
            <thead><tr><th>Nazwa</th><th className="num">Na stanie</th><th>Wystarczy</th><th className="num">Zużycie w 4 tygodnie</th>{przypr && <th>Najbliższy termin</th>}{!waska && <th>Ostatnia dostawa</th>}</tr></thead>
            <tbody>
              {laduje && <SzkieletWierszy kolumny={kol} wiersze={6} />}{blad && pusto(PUSTY, blad)}
              {stan && !blad && !pozycje.length && pusto(q ? 'Nic nie pasuje' : 'Lista jest pusta', q ? 'Zmień wyszukiwanie.' : 'Dodaj towar przyciskiem „Nowy towar”.')}
              {!blad && pozycje.map(p => <tr key={p.id} className={`row${id === p.id ? ' sel' : ''}`} {...kliknij(p.id)}>
                <td className="strong">{p.nazwa}</td><td className="num strong">{ilosc(p.stan, p.jednostka)}</td><td><Zapas p={p} /></td>
                <td className="num">{p.zuzycie28 ? ilosc(p.zuzycie28, p.jednostka) : <span className="faint">0</span>}</td>
                {jestPrzyprawa(p) && <td>{p.stan > 0 ? <Termin iso={p.termin} /> : ''}</td>}
                {!waska && <td>{p.ostatnia ? <>{dataPl(p.ostatnia.data)}, {ilosc(p.ostatnia.ilosc, p.jednostka)}</> : <span className="faint">brak</span>}</td>}</tr>)}
            </tbody></table>}
        </div></div>
        {tab === 'dostawy' && dok && <PanelDostawy key={dok.id} d={dok} onClose={() => setId(null)} onPopraw={() => setOkno('poprawka')} onZmiana={() => void wczytaj()} />}
        {tab !== 'dostawy' && poz && <PanelPozycji p={poz} dostawy={dostawy ?? []} onClose={() => setId(null)} onDostawa={k => { setTab('dostawy'); setSzukaj(''); setTylkoBraki(false); setId(k) }} />}
      </div>
      {stan && (okno === 'dostawa' || (okno === 'poprawka' && dok)) && <DostawaDialog stan={stan} dokument={okno === 'poprawka' ? dok : undefined} onOdswiez={wczytaj} onClose={() => setOkno(null)}
        onZapis={r => { setTab('dostawy'); setSzukaj(''); setTylkoBraki(false); setId(r.id); void wczytaj()
          app.toast({ kind: 'ok', title: okno === 'poprawka' ? `Poprawiono ${r.receptionNo}` : r.decision === 'N' ? `Zapisano odmowę ${r.receptionNo}` : `Przyjęto ${r.receptionNo}`, detail: okno === 'poprawka' ? undefined : 'Teraz podpisy: wykonał i sprawdził' }) }} />}
      {okno === 'pozycja' && <NowaPozycja rodzaj={tab === 'opakowania' ? 'opakowanie' : tab === 'przyprawy' ? 'przyprawa' : 'tuleja'} onClose={() => setOkno(null)} onZapis={() => { setOkno(null); void wczytaj() }} />}
      {okno === 'karta' && <KartaDialog onClose={() => setOkno(null)} />}
    </>
  )
}

function PanelPozycji({ p, dostawy, onClose, onDostawa }: { p: Pozycja; dostawy: IngredientReception[]; onClose: () => void; onDostawa: (id: string) => void }) {
  const historia = dostawy.filter(d => !d.cancelledAt).flatMap(d => d.lines.filter(l => (l.kind === 'ingredient' ? l.ingredientId : l.packagingId) === p.id).map(l => ({ d, l })))
  return (
    <div className="dock" aria-label={p.nazwa} style={{ flex: '1 1 40%', minWidth: 400 }}>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{p.nazwa}</h2></div><div className="l2">na stanie <b>{ilosc(p.stan, p.jednostka)}</b></div></div>
        <div className="dock-actions"><button className="btn ghost icon" onClick={onClose} aria-label="Zamknij panel"><X size={17} /></button></div></div>
      <div className="dock-body op-panel">
        {jestPrzyprawa(p) && p.partie.length > 0 && <><h3>Partie na stanie</h3><table className="tbl" aria-label="Partie na stanie"><thead><tr><th>Partia dostawcy</th><th>Termin</th><th className="num">Zostało</th></tr></thead>
          <tbody>{p.partie.map(x => <tr key={x.id}><td>{x.partia || <span className="warn-ink">brak numeru</span>}<div className="muted">{[x.numer, dataPl(x.data)].filter(Boolean).join(', ')}</div></td><td><Termin iso={x.termin} /></td><td className="num strong">{ilosc(x.ilosc, p.jednostka)}</td></tr>)}</tbody></table></>}
        <h3>Dostawy</h3>
        {historia.length ? <table className="tbl" aria-label="Dostawy towaru"><tbody>{historia.slice(0, 30).map(({ d, l }) => <tr key={l.id} className="row" onClick={() => onDostawa(d.id)}><td className="tnum">{dataPl(d.receivedDate)}</td><td><b>{d.receptionNo}</b><div className="muted">{shortSupplier(d.supplierName)}</div></td><td className="num strong">{ilosc(l.qty, l.unit)}</td></tr>)}</tbody></table>
          : <p className="muted">Nie było jeszcze dostawy z dokumentem.</p>}
      </div>
    </div>
  )
}

function KartaDialog({ onClose }: { onClose: () => void }) {
  const app = useApp()
  const [busy, setBusy] = useState<string | null>(null)
  const karty = useMemo(() => receptionCards(12), [])
  const pobierz = async (day: string, no: string, dane: boolean) => {
    setBusy(day)
    try { await downloadDocPdf(`${haccpFormsApi.ddfipPdfUrl(day)}${dane ? '&dane=1' : ''}`, `Karta-1.3.1-${no.replace(/[\\/]/g, '-')}${dane ? '' : '-pusta'}.pdf`) }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się pobrać karty', detail: e instanceof Error ? e.message : '' }) }
    setBusy(null)
  }
  return <Dialog title="Karta 1.3.1: rejestr przyjęcia opakowań i przypraw" icon={<FileDown size={20} />} wide onClose={onClose} footer={<button className="btn" onClick={onClose} data-autofocus>Zamknij</button>}>
    <table className="tbl"><thead><tr><th>Miesiąc</th><th>Numer karty</th><th /></tr></thead><tbody>{karty.map(k => <tr key={k.day}><td className="strong">{k.when}</td><td>{k.no}</td>
      <td className="num"><button className="btn sm" disabled={!!busy} onClick={() => void pobierz(k.day, k.no, true)} aria-label={`Wypełniona, ${k.when}`}><FileDown size={14} />{busy === k.day ? 'Pobieranie…' : 'Wypełniona'}</button>{' '}
        <button className="btn sm ghost" disabled={!!busy} onClick={() => void pobierz(k.day, k.no, false)} aria-label={`Pusta, ${k.when}`}>Pusta</button></td></tr>)}</tbody></table></Dialog>
}
