import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Scale, RefreshCw, ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react'
import { CommandBar, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { useNaZywo } from '@/hooks/useNaZywo'
import { bilansDniaApi as api, type BilansDnia, type EtapBilansu } from '@/lib/api'
import { ETAP_TYTUL, ETAP_WEJSCIE, ETAP_WYJSCIE, dataPl, kgPelne, procTekst, przesunDzien, ubytekTekst, zeZnakiem } from './model'

type Props = { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }
const blad = (e: unknown) => (e instanceof Error ? e.message : String(e ?? ''))

/**
 * Bilans dnia (21.12.2026). Ile kg przeszło przez rozbiór, masowanie i produkcję i gdzie ubyło.
 * Ubytek na każdym etapie osobno; stan między etapami obok (mięso z/s przechodzi między dniami).
 * Tylko do odczytu.
 */
export function BilansDniaModule({ active, setCtx, setCmds }: Props) {
  const [dzien, setDzien] = useState<string | undefined>(undefined)
  const [b, setB] = useState<BilansDnia | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [otwarty, setOtwarty] = useState<string | null>(null)

  const wczytaj = useCallback(() => {
    setErr(null)
    api.pobierz(dzien).then(r => { setB(r); if (!dzien) setDzien(r.dzien) }).catch(e => setErr(blad(e)))
  }, [dzien])
  useEffect(() => { wczytaj() }, [wczytaj])
  useNaZywo(['rozbior', 'plan', 'wyrob'], wczytaj, { aktywny: active })

  const cmds = useMemo<Cmd[]>(() => [
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj },
  ], [wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => {
    if (active) setCtx(<span>Czerwone etapy: <b>{b?.etapy.filter(e => e.czerwony).length ?? 0}</b></span>)
  }, [active, b, setCtx])

  const [r, m, p] = b ? b.etapy : []
  return (
    <>
      <CommandBar title="Bilans dnia" count="ile kg przeszło przez każdy etap i gdzie ubyło" cmds={cmds} />
      <div className="workarea"><div className="list-pane" style={{ flex: 1, overflow: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', flexWrap: 'wrap' }}>
          <button className="btn sm" aria-label="Poprzedni dzień" disabled={!b} onClick={() => b && setDzien(przesunDzien(b.dzien, -1))}><ChevronLeft size={16} /></button>
          <input type="date" className="input sm" aria-label="Dzień" value={b?.dzien ?? ''} onChange={e => e.target.value && setDzien(e.target.value)} />
          <button className="btn sm" aria-label="Następny dzień" disabled={!b} onClick={() => b && setDzien(przesunDzien(b.dzien, 1))}><ChevronRight size={16} /></button>
          <b style={{ fontSize: 'var(--fs-lg)' }}>{b ? dataPl(b.dzien) : ''}</b>
        </div>

        {err && <Pusto ikona={<Scale size={20} />} tytul="Nie udało się pobrać bilansu" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{err}</Pusto>}
        {!b && !err && <div style={{ padding: 16 }}>Wczytuję…</div>}

        {b && <div style={{ padding: '0 16px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Etap e={r} otwarty={otwarty === 'rozbior'} onToggle={() => setOtwarty(o => (o === 'rozbior' ? null : 'rozbior'))} />
          <Stan>{r.miesoZsKg != null && <>mięso z/s {kgPelne(r.miesoZsKg)}</>}
            {b.stany.doMagazynuZs != null && <> · do magazynu {zeZnakiem(b.stany.doMagazynuZs)}</>}</Stan>
          <Etap e={m} otwarty={otwarty === 'masowanie'} onToggle={() => setOtwarty(o => (o === 'masowanie' ? null : 'masowanie'))} />
          <Stan>{b.stany.przyprawioneZostalo != null && <>przyprawione zostało na jutro {kgPelne(b.stany.przyprawioneZostalo)}</>}</Stan>
          <Etap e={p} otwarty={otwarty === 'produkcja'} onToggle={() => setOtwarty(o => (o === 'produkcja' ? null : 'produkcja'))} />

          <section aria-label="Strata receptur" style={{ marginTop: 12 }}>
            <h3 style={{ margin: '6px 0', fontSize: 'var(--fs-lg)' }}>Strata receptur (30 dni)</h3>
            {b.stratyReceptur.length === 0
              ? <div style={{ color: 'var(--muted, #64748b)' }}>Brak wieczornych wpisów z ostatnich 30 dni.</div>
              : <table className="tbl"><thead><tr><th>Receptura</th><th className="num">Strata</th><th className="num">Dni z wpisami</th></tr></thead>
                <tbody>{b.stratyReceptur.map(s => (
                  <tr key={s.recipeId} data-testid={`strata-${s.recipeId}`}>
                    <td>{s.recipeName}</td>
                    <td className="num">{s.zaMaloDanych ? `za mało danych (${s.dni} dni)` : procTekst(s.proc)}</td>
                    <td className="num">{s.dni}</td>
                  </tr>))}</tbody></table>}
          </section>
        </div>}
      </div></div>
    </>
  )
}

function Stan({ children }: { children: React.ReactNode }) {
  return <div style={{ paddingLeft: 28, color: 'var(--muted, #64748b)', fontSize: 13, borderLeft: '2px solid var(--line, #e2e8f0)', marginLeft: 10 }}>{children}</div>
}

function Etap({ e, otwarty, onToggle }: { e: EtapBilansu; otwarty: boolean; onToggle: () => void }) {
  const tytul = ETAP_TYTUL[e.klucz]
  const kolor = e.czerwony ? 'var(--danger, #b91c1c)' : undefined
  return (
    <div data-testid={`etap-${e.klucz}`} data-czerwony={String(e.czerwony)}
      style={{ border: `1px solid ${e.czerwony ? 'var(--danger, #b91c1c)' : 'var(--line, #e2e8f0)'}`, borderRadius: 8, padding: '10px 12px' }}>
      <button className="btn ghost" aria-expanded={otwarty} onClick={onToggle} disabled={e.brakDanych || e.partie.length === 0}
        style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', justifyContent: 'flex-start', flexWrap: 'wrap' }}>
        <ChevronDown size={16} style={{ transform: otwarty ? 'none' : 'rotate(-90deg)' }} />
        <b style={{ minWidth: 100, textAlign: 'left' }}>{tytul}</b>
        {e.brakDanych
          ? <span style={{ color: 'var(--muted, #64748b)' }}>brak danych z hali</span>
          : e.staraDroga
            ? <span>{kgPelne(e.wyjscieKg)} wyrobu · <i>stara droga, bez skanów: bez bilansu</i></span>
            : <>
              <span>{kgPelne(e.wejscieKg)} {ETAP_WEJSCIE[e.klucz]} → {kgPelne(e.wyjscieKg)} {ETAP_WYJSCIE[e.klucz]}</span>
              <span style={{ marginLeft: 'auto', fontWeight: 600, color: kolor }}>{ubytekTekst(e.ubytekKg, e.ubytekProc ?? 0)}</span>
            </>}
      </button>
      {otwarty && (
        <table className="tbl" data-testid={`partie-${e.klucz}`} style={{ marginTop: 8 }}>
          <thead><tr><th>Partia</th><th className="num">Wejście</th><th className="num">Wyjście</th><th className="num">Ubytek</th></tr></thead>
          <tbody>{e.partie.map(pa => (
            <tr key={pa.batchNo}>
              <td>{pa.batchNo}</td><td className="num">{kgPelne(pa.wejscieKg)}</td>
              <td className="num">{pa.wyjscieKg == null ? '—' : kgPelne(pa.wyjscieKg)}</td>
              <td className="num">{ubytekTekst(pa.ubytekKg, pa.ubytekProc ?? 0)}</td>
            </tr>))}</tbody>
        </table>
      )}
    </div>
  )
}
