import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Boxes, RefreshCw, Search, X, FileDown, Undo2 } from 'lucide-react'
import { useApp, CommandBar, Dialog, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { containersApi, downloadDocPdf, type ContainerBalanceRow, type ContainerMovement } from '@/lib/api'
import { ASSET_SHORT, type AssetType } from '@/lib/containers'

/** Rodzaje palet zwrotnych w księdze (europalety i plastikowe z ważenia, H1 ze starego MES). */
export const PALETY: AssetType[] = ['pallet_euro', 'pallet_plastic', 'pallet_h1', 'pallet_wood', 'pallet_other']
const dzisIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const dataPl = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '—')
const saldo = (r: ContainerBalanceRow, a: AssetType) => Number((r as unknown as Record<string, number>)[a] ?? 0)
/** Ile palet jest u klienta (minus w księdze = wyjechało od nas). */
const uKlienta = (r: ContainerBalanceRow) => PALETY.reduce((s, a) => s - saldo(r, a), 0)
const zeZnakiem = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0')

/**
 * Saldo palet zwrotnych — kto ile naszych palet ma u siebie (19.12.2026).
 * Księga ta sama co „Saldo pojemników” w starym panelu; tu tylko palety,
 * z historią, wpisem zwrotu i zestawieniem PDF dla klienta.
 */
// Tu tylko palety klientów. Dostawców (pojemniki, palety z przyjęć) obsłuży osobny dział.
const tylkoDostawca = (r: ContainerBalanceRow) => (r.roles ?? []).includes('supplier') && !(r.roles ?? []).includes('client')

export function SaldoPaletModule({ active, setCtx, setCmds }: { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const app = useApp()
  const [salda, setSalda] = useState<ContainerBalanceRow[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [szukaj, setSzukaj] = useState('')
  const [wybranyId, setWybranyId] = useState<string | null>(null)
  const [zwrot, setZwrot] = useState(false)
  const [wersja, setWersja] = useState(0)

  const wczytaj = useCallback(() => {
    setBlad(null)
    containersApi.balances({ nonzero: true })
      .then(r => setSalda(r ?? []))
      .catch(e => setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać sald'))
    setWersja(v => v + 1)
  }, [])
  useEffect(() => { wczytaj() }, [wczytaj])

  const zPaletami = useMemo(() => (salda ?? []).filter(r => !tylkoDostawca(r) && PALETY.some(a => saldo(r, a) !== 0))
    .sort((a, b) => uKlienta(b) - uKlienta(a) || a.name.localeCompare(b.name, 'pl')), [salda])
  const widoczne = useMemo(() => {
    const q = szukaj.trim().toLowerCase()
    return q ? zPaletami.filter(r => `${r.name} ${r.nip}`.toLowerCase().includes(q)) : zPaletami
  }, [zPaletami, szukaj])
  const kolumny = useMemo(() => PALETY.filter(a => zPaletami.some(r => saldo(r, a) !== 0)), [zPaletami])
  const wybrany = zPaletami.find(r => r.id === wybranyId) ?? null
  const razem = zPaletami.reduce((s, r) => s + Math.max(0, uKlienta(r)), 0)

  const cmds = useMemo<Cmd[]>(() => [
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj },
  ], [wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => {
    if (active) setCtx(<span>Klientów z paletami: <b>{zPaletami.length}</b> · razem u klientów <b>{razem}</b> palet</span>)
  }, [active, zPaletami.length, razem, setCtx])

  const COLS = kolumny.length + 4
  return (
    <>
      <CommandBar title="Saldo palet" count="palety zwrotne u klientów — z ważenia, wydań i zwrotów" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Filtry">
        <div className="field-wrap search">
          <Search size={15} />
          <input className="field" placeholder="Klient, NIP…" value={szukaj} onChange={e => setSzukaj(e.target.value)} aria-label="Szukaj klienta"
            onKeyDown={e => { if (e.key === 'Escape' && szukaj) { e.stopPropagation(); setSzukaj('') } }} />
        </div>
        {szukaj && <button className="btn sm ghost" onClick={() => setSzukaj('')}><X size={14} />Wyczyść</button>}
      </div>
      <div className="workarea side">
        <div className="list-pane" style={wybrany ? { flex: '1 1 50%' } : { flex: 1 }}>
          <div className="tbl-wrap">
            <table className="tbl" role="grid" aria-label="Saldo palet klientów">
              <thead><tr>
                <th>Klient</th><th>NIP</th>
                {kolumny.map(a => <th key={a} className="num">{ASSET_SHORT[a]}</th>)}
                <th className="num">Razem u klienta</th><th>Ostatni ruch</th>
              </tr></thead>
              <tbody>
                {!salda && !blad && <SzkieletWierszy kolumny={COLS} wiersze={6} />}
                {blad && <tr><td colSpan={COLS}><Pusto ikona={<Boxes size={20} />} tytul="Nie udało się pobrać sald" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{blad}</Pusto></td></tr>}
                {salda && !blad && widoczne.length === 0 && <tr><td colSpan={COLS}>
                  <Pusto ikona={<Boxes size={20} />} tytul={szukaj ? 'Żaden klient nie pasuje' : 'Żaden klient nie ma naszych palet'}>
                    {szukaj ? 'Zmień wyszukiwanie.' : 'Saldo pojawi się po pierwszym załadunku kartonów na paletach zwrotnych.'}</Pusto></td></tr>}
                {widoczne.map((r, i) => (
                  <tr key={r.id} className={`row${i % 2 ? ' zebra' : ''}${wybrany?.id === r.id ? ' sel' : ''}`} aria-selected={wybrany?.id === r.id} onClick={() => setWybranyId(r.id)}>
                    <td className="strong" data-testid="klient">{r.name}</td>
                    <td className="code">{r.nip || <span className="faint">—</span>}</td>
                    {kolumny.map(a => { const n = -saldo(r, a); return <td key={a} className="num" data-testid={a}>{n === 0 ? <span className="faint">0</span> : n < 0 ? <span data-tip="nadwyżka — więcej oddał, niż wziął">{zeZnakiem(n)}</span> : n}</td> })}
                    <td className="num strong" data-testid="razem">{uKlienta(r)}</td>
                    <td className="tnum">{dataPl(r.last_movement)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        {wybrany && <div className="dock" aria-label={`Saldo palet ${wybrany.name}`} style={{ flex: '1 1 50%', minWidth: 460 }}>
          <PanelKlienta key={`${wybrany.id}-${wersja}`} k={wybrany} onZamknij={() => setWybranyId(null)} onZwrot={() => setZwrot(true)} />
        </div>}
      </div>
      {zwrot && wybrany && <ZwrotDialog k={wybrany} onClose={() => setZwrot(false)} onZapis={() => { app.toast({ kind: 'ok', title: `Zapisano zwrot palet — ${wybrany.name}` }); wczytaj() }} />}
    </>
  )
}

function PanelKlienta({ k, onZamknij, onZwrot }: { k: ContainerBalanceRow; onZamknij: () => void; onZwrot: () => void }) {
  const app = useApp()
  const [ruchy, setRuchy] = useState<ContainerMovement[] | null>(null)
  const dzis = dzisIso()
  const [od, setOd] = useState(`${dzis.slice(0, 4)}-01-01`)
  const [doD, setDoD] = useState(dzis)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let zywe = true
    containersApi.movements({ partnerId: k.id }).then(r => { if (zywe) setRuchy((r ?? []).filter(m => PALETY.includes(m.assetType as AssetType))) })
      .catch(() => { if (zywe) setRuchy([]) })
    return () => { zywe = false }
  }, [k.id])
  const pdf = async () => {
    setBusy(true)
    try { await downloadDocPdf(containersApi.statementPdfUrl(k.id, od, doD), `SALDO-PALET-${k.name}-${od}_${doD}.pdf`) }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się przygotować zestawienia', detail: e instanceof Error ? e.message : '' }) }
    finally { setBusy(false) }
  }
  return (
    <>
      <div className="dock-head">
        <div className="dock-id">
          <div className="l1"><h2>{k.name}</h2></div>
          <div className="l2">u klienta: <b>{PALETY.filter(a => saldo(k, a) !== 0).map(a => `${-saldo(k, a)} × ${ASSET_SHORT[a].toLowerCase()}`).join(', ')}</b></div>
        </div>
        <div className="dock-actions">
          <button className="btn ghost icon" onClick={onZamknij} aria-label="Zamknij panel" data-tip="Zamknij panel"><X size={17} /></button>
        </div>
      </div>
      <div className="dk-akcje" role="toolbar" aria-label="Działania na saldzie">
        <button className="btn sm primary" onClick={onZwrot}><Undo2 size={14} />Wpisz zwrot…</button>
        <span className="vsep" />
        <label className="muted" htmlFor={`od-${k.id}`}>od</label>
        <input id={`od-${k.id}`} type="date" className="field sm" value={od} max={doD} onChange={e => setOd(e.target.value)} aria-label="Zestawienie od" />
        <label className="muted" htmlFor={`do-${k.id}`}>do</label>
        <input id={`do-${k.id}`} type="date" className="field sm" value={doD} min={od} onChange={e => setDoD(e.target.value)} aria-label="Zestawienie do" />
        <button className="btn sm" disabled={busy || !od || !doD || od > doD} onClick={() => void pdf()} data-tip="Saldo otwarcia, wydania i zwroty w okresie, saldo końcowe — do wysłania klientowi"><FileDown size={14} />Zestawienie PDF</button>
      </div>
      <div className="dock-body">
        <table className="tbl" aria-label="Historia palet">
          <thead><tr><th>Data</th><th>Co</th><th className="num">Palety</th></tr></thead>
          <tbody>
            {!ruchy && <SzkieletWierszy kolumny={3} wiersze={4} />}
            {ruchy && ruchy.length === 0 && <tr><td colSpan={3} className="faint">Brak ruchów palet.</td></tr>}
            {ruchy?.map(m => (
              <tr key={m.id}>
                <td className="tnum">{dataPl(m.movementDate)}</td>
                <td>{m.sourceLabel}{m.docNumber ? <> · <b className="code">{m.docNumber}</b></> : null}{m.note && m.note !== m.sourceLabel ? <span className="faint"> · {m.note}</span> : null}</td>
                <td className="num" style={{ whiteSpace: 'nowrap' }} data-tip={m.qty < 0 ? 'wyjechało do klienta' : 'wróciło do nas'}>
                  <b>{zeZnakiem(m.qty)}</b> <span className="muted">{(ASSET_SHORT[m.assetType as AssetType] ?? m.assetType).toLowerCase()}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function ZwrotDialog({ k, onClose, onZapis }: { k: ContainerBalanceRow; onClose: () => void; onZapis: () => void }) {
  const app = useApp()
  const rodzaje = PALETY.filter(a => saldo(k, a) !== 0)
  const [liczby, setLiczby] = useState<Record<string, string>>({})
  const [data, setData] = useState(dzisIso())
  const [uwaga, setUwaga] = useState('')
  const [busy, setBusy] = useState(false)
  const wpisane = rodzaje.filter(a => (liczby[a] ?? '').trim() !== '')
  const zle = wpisane.some(a => !/^\d+$/.test(liczby[a].trim()) || Number(liczby[a]) === 0)
  const zapisz = async () => {
    setBusy(true)
    try {
      for (const a of wpisane) await containersApi.createMovement({ partnerId: k.id, assetType: a, qty: Number(liczby[a]), movementDate: data, note: uwaga.trim() || 'Zwrot palet' })
      onZapis(); onClose()
    } catch (e) {
      app.toast({ kind: 'warn', title: 'Nie udało się zapisać zwrotu', detail: e instanceof Error ? e.message : '' })
    } finally { setBusy(false) }
  }
  return (
    <Dialog title={`Zwrot palet — ${k.name}`} icon={<Undo2 size={20} color="var(--ink-2)" />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button>
        <button className="btn primary" disabled={busy || zle || wpisane.length === 0} onClick={() => void zapisz()}>Zapisz zwrot</button></>}>
      <p className="muted">Ile pustych palet klient oddał. Saldo zmniejszy się o tę liczbę.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, auto) 120px 1fr', gap: '10px 16px', alignItems: 'center', marginTop: 8 }}>
        {rodzaje.map(a => (
          <React.Fragment key={a}>
            <label htmlFor={`zw-${a}`} className="strong">{ASSET_SHORT[a]}</label>
            <input id={`zw-${a}`} className="field num tnum" inputMode="numeric" placeholder="ile oddał" value={liczby[a] ?? ''} autoFocus={a === rodzaje[0]}
              onChange={e => setLiczby(l => ({ ...l, [a]: e.target.value }))} />
            <span className="faint">u klienta {-saldo(k, a)}</span>
          </React.Fragment>
        ))}
        <label htmlFor="zw-data" className="strong">Data zwrotu</label>
        <input id="zw-data" type="date" className="field" value={data} max={dzisIso()} onChange={e => setData(e.target.value)} />
        <span />
        <label htmlFor="zw-uwaga" className="strong">Uwaga</label>
        <input id="zw-uwaga" className="field" placeholder="np. kierowca, numer auta" value={uwaga} onChange={e => setUwaga(e.target.value)} style={{ gridColumn: 'span 2' }} />
      </div>
    </Dialog>
  )
}
