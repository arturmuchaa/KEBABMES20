import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { MoonStar, RefreshCw, ChevronLeft, ChevronRight, CheckCircle2, AlertTriangle, ArrowRight } from 'lucide-react'
import { useApp, CommandBar, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { useNaZywo } from '@/hooks/useNaZywo'
import { zamkniecieDniaApi as api, type PartiaDnia, type PrzegladDnia } from '@/lib/api'
import { STATUS_MASOWANIA, dataPl, godzina, kgTekst, parseKg, przesunDzien, ubytekTekst } from './model'

type Props = { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }
const blad = (e: unknown) => (e instanceof Error ? e.message : String(e ?? ''))

/**
 * Zamknięcie dnia (20.12.2026). Wieczorem jedno miejsce: reszta przyprawionego per partia
 * („Skończona” / „Zostało X kg” → ubytek), plany z niezrobionymi sztukami, masowanie,
 * rozbiór i załadunki w toku, ostrzeżenia. Nic tu nie blokuje pracy następnego dnia.
 */
export function ZamkniecieDniaModule({ active, setCtx, setCmds }: Props) {
  const app = useApp()
  const [dzien, setDzien] = useState<string | undefined>(undefined)
  const [p, setP] = useState<PrzegladDnia | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const wczytaj = useCallback(() => {
    setErr(null)
    api.przeglad(dzien).then(r => { setP(r); if (!dzien) setDzien(r.dzien) }).catch(e => setErr(blad(e)))
  }, [dzien])
  useEffect(() => { wczytaj() }, [wczytaj])
  useNaZywo(['plan', 'wyrob'], wczytaj, { aktywny: active })

  const akcja = useCallback(async (tytul: string, fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    try { await fn(); wczytaj(); return true }
    catch (e) { app.toast({ kind: 'warn', title: tytul, detail: blad(e) }); return false }
    finally { setBusy(false) }
  }, [app, wczytaj])

  const zamknijDzien = useCallback(() => {
    if (p) void akcja('Nie udało się zamknąć dnia', () => api.zamknij(p.dzien))
  }, [p, akcja])

  const cmds = useMemo<Cmd[]>(() => [
    { id: 'close', group: 1, primary: true, label: 'Dzień zamknięty', icon: <CheckCircle2 size={17} />, run: zamknijDzien, disabled: !p || busy },
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj },
  ], [zamknijDzien, wczytaj, p, busy])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => {
    if (active) setCtx(<span>Do zrobienia: <b>{p?.doZrobienia ?? 0}</b></span>)
  }, [active, p, setCtx])

  const podmienPartie = (nowa: PartiaDnia) =>
    setP(s => (s ? { ...s, przyprawione: s.przyprawione.map(r => (r.seasonedId === nowa.seasonedId ? nowa : r)) } : s))

  const jutro = p ? przesunDzien(p.dzien, 1) : ''

  return (
    <>
      <CommandBar title="Zamknięcie dnia" count="reszta przyprawionego, plany, masowanie — co zostało otwarte" cmds={cmds} />
      <div className="workarea"><div className="list-pane" style={{ flex: 1, overflow: 'auto' }}>
        <div className="zd-naglowek" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', flexWrap: 'wrap' }}>
          <button className="btn sm" aria-label="Poprzedni dzień" disabled={!p} onClick={() => p && setDzien(przesunDzien(p.dzien, -1))}><ChevronLeft size={16} /></button>
          <input type="date" className="input sm" aria-label="Dzień" value={p?.dzien ?? ''} onChange={e => e.target.value && setDzien(e.target.value)} />
          <button className="btn sm" aria-label="Następny dzień" disabled={!p} onClick={() => p && setDzien(przesunDzien(p.dzien, 1))}><ChevronRight size={16} /></button>
          <b style={{ fontSize: 'var(--fs-lg)' }}>{p ? dataPl(p.dzien) : ''}</b>
          {p?.zamkniety
            ? <span className="tag ok">Zamknięty przez {p.zamkniety.kto} o {godzina(p.zamkniety.kiedy)} · {p.zamkniety.otwarte} otwarte</span>
            : p && <span className="tag">Do zrobienia: {p.doZrobienia}</span>}
        </div>

        {err && <Pusto ikona={<MoonStar size={20} />} tytul="Nie udało się pobrać dnia" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{err}</Pusto>}
        {!p && !err && <div style={{ padding: 16 }}>Wczytuję…</div>}

        {p && <>
          <Sekcja tytul="Przyprawione — reszta z dnia" ile={p.przyprawione.filter(r => !r.wpis).length} pusta={p.przyprawione.length === 0}
            opis="Przy każdej partii: „Skończona” albo ile kg zostało na wadze. Różnica to ubytek.">
            <table className="tbl" aria-label="Partie przyprawionego">
              <thead><tr><th>Partia</th><th>Receptura</th><th className="num">Zeszło dziś</th><th className="num">W programie</th><th>Reszta</th><th>Wynik</th></tr></thead>
              <tbody>{p.przyprawione.map(r => (
                <WierszPartii key={r.seasonedId} r={r} busy={busy}
                  onZapisz={(skonczona, kg) => akcja('Nie udało się zapisać reszty', async () => podmienPartie(await api.zapiszReszte(p.dzien, r.seasonedId, skonczona, kg)))} />
              ))}</tbody>
            </table>
          </Sekcja>

          <Sekcja tytul="Plany produkcji — niezrobione sztuki" ile={p.plany.length} pusta={p.plany.length === 0}
            akcja={p.plany.length > 1 ? <button className="btn sm" disabled={busy} onClick={() => akcja('Nie udało się przenieść planów', async () => {
              const w = await api.przeniesWszystkie(p.dzien)
              if (w.bledy.length) app.toast({ kind: 'warn', title: `Przeniesiono ${w.przeniesiono}, nie udało się ${w.bledy.length}`, detail: w.bledy.join('; ') })
            })}><ArrowRight size={14} />Przenieś wszystkie na jutro</button> : undefined}>
            <table className="tbl" aria-label="Plany z niezrobionymi sztukami">
              <thead><tr><th>Plan</th><th>Dzień</th><th>Receptury</th><th className="num">Zrobione</th><th /></tr></thead>
              <tbody>{p.plany.map(pl => (
                <tr key={pl.planId}>
                  <td className="strong code">{pl.planNo}</td><td className="tnum">{dataPl(pl.dzien)}</td><td>{pl.receptury}</td>
                  <td className="num">{pl.zrobione} z {pl.razem} szt.</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button className="btn sm" disabled={busy} onClick={() => akcja('Nie udało się przenieść', () => api.przeniesPlan(pl.planId))}>Przenieś na jutro</button>{' '}
                    <button className="btn sm" disabled={busy} onClick={() => akcja('Nie udało się zamknąć planu', () => api.zamknijPlan(pl.planId))}>Zamknij</button>{' '}
                    {pl.moznaUsunac && <button className="btn sm danger" disabled={busy} onClick={() => akcja('Nie udało się usunąć planu', () => api.usunPlan(pl.planId))}>Usuń</button>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </Sekcja>

          <Sekcja tytul="Masowanie — otwarte zlecenia" ile={p.masowanie.length} pusta={p.masowanie.length === 0}>
            <table className="tbl" aria-label="Otwarte zlecenia masowania">
              <thead><tr><th>Zlecenie</th><th>Dzień</th><th>Receptura</th><th>Stan</th><th /></tr></thead>
              <tbody>{p.masowanie.map(m => (
                <tr key={m.orderId}>
                  <td className="strong code">{m.orderNo}</td><td className="tnum">{dataPl(m.dzien)}</td><td>{m.receptura}</td>
                  <td>{STATUS_MASOWANIA[m.status] ?? m.status}{m.status === 'in_progress' && m.masownica ? ` na masownicy ${m.masownica}` : ''}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button className="btn sm" disabled={busy} onClick={() => akcja('Nie udało się przenieść zlecenia', () => api.przeniesMasowanie(m.orderId, jutro))}>Przenieś na jutro</button>{' '}
                    <button className="btn sm danger" disabled={busy} onClick={() => akcja('Nie udało się anulować zlecenia', () => api.anulujMasowanie(m.orderId))}>Anuluj</button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </Sekcja>

          <Sekcja tytul="Rozbiór w toku" ile={p.rozbior.length} pusta={p.rozbior.length === 0}
            akcja={p.rozbior.length ? <button className="btn sm" onClick={() => app.openModule('rozbior')}>Otwórz rozbiór</button> : undefined}>
            <ul className="zd-lista">{p.rozbior.map(r => <li key={r.id}>{r.opis}{r.od ? ` — od ${dataPl(r.od.slice(0, 10))} ${godzina(r.od)}` : ''}</li>)}</ul>
          </Sekcja>

          <Sekcja tytul="Załadunki w toku" ile={p.zaladunki.length} pusta={p.zaladunki.length === 0}
            akcja={p.zaladunki.length ? <button className="btn sm" onClick={() => app.openModule('wysylki')}>Otwórz wysyłki</button> : undefined}>
            <ul className="zd-lista">{p.zaladunki.map(z => <li key={z.vehicleId}>{z.opis}</li>)}</ul>
          </Sekcja>

          {p.ostrzezenia.length > 0 && (
            <Sekcja tytul="Ostrzeżenia z Planowania" ile={p.ostrzezenia.length} pusta={false} bezLicznika>
              <ul className="zd-lista">{p.ostrzezenia.map((o, i) => <li key={i}><AlertTriangle size={13} style={{ color: 'var(--warn, #b45309)', marginRight: 6 }} />{o.tekst}</li>)}</ul>
            </Sekcja>
          )}
        </>}
      </div></div>
    </>
  )
}

function Sekcja({ tytul, ile, pusta, opis, akcja, children, bezLicznika }: {
  tytul: string; ile: number; pusta: boolean; opis?: string; akcja?: React.ReactNode; children: React.ReactNode; bezLicznika?: boolean
}) {
  return (
    <section style={{ padding: '6px 16px 14px' }} aria-label={tytul}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '6px 0' }}>
        <h3 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>{tytul}</h3>
        {!bezLicznika && !pusta && <span className={`tag${ile ? ' warn' : ' ok'}`}>{ile ? `do zrobienia: ${ile}` : 'zrobione'}</span>}
        <span style={{ flex: 1 }} />
        {akcja}
      </div>
      {pusta
        ? <div style={{ color: 'var(--ok, #15803d)' }}><CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6 }} />nic otwartego</div>
        : <>{opis && <div style={{ color: 'var(--muted, #64748b)', fontSize: 13, marginBottom: 6 }}>{opis}</div>}{children}</>}
    </section>
  )
}

function WierszPartii({ r, busy, onZapisz }: { r: PartiaDnia; busy: boolean; onZapisz: (skonczona: boolean, kg: number | null) => Promise<boolean> }) {
  const [tekst, setTekst] = useState('')
  const kg = parseKg(tekst)
  const dobra = kg !== null && !Number.isNaN(kg)
  // Po udanym zapisie pole wraca do pustego — wynik stoi w kolumnie „Wynik”.
  const zapisz = (skonczona: boolean, v: number | null) => { void onZapisz(skonczona, v).then(ok => { if (ok) setTekst('') }) }
  return (
    <>
      <tr>
        <td className="strong code">{r.partia}</td>
        <td>{r.receptura}</td>
        <td className="num">{kgTekst(r.zeszloKg)} <span style={{ color: 'var(--muted, #64748b)' }}>({r.zeszloSzt} szt.)</span></td>
        <td className="num">{kgTekst(r.stanKg)}{r.brakKg > 0 && <div style={{ color: 'var(--warn, #b45309)', fontSize: 12 }}>brak przy skanie {kgTekst(r.brakKg)}</div>}</td>
        <td style={{ whiteSpace: 'nowrap' }}>
          <input className="input sm" style={{ width: 90 }} inputMode="decimal" placeholder="kg" aria-label={`Zostało kg partii ${r.partia}`}
            value={tekst} onChange={e => setTekst(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && dobra) zapisz(false, kg) }} />{' '}
          <button className="btn sm" disabled={busy || !dobra} onClick={() => { if (dobra) zapisz(false, kg) }}>Zostało</button>{' '}
          <button className="btn sm" disabled={busy} onClick={() => zapisz(true, null)}>Skończona</button>
        </td>
        <td>{r.wpis
          ? <span className={`tag${r.wpis.ubytekKg > 0 ? ' warn' : ' ok'}`}><span>{r.wpis.skonczona ? 'skończona' : `zostało ${kgTekst(r.wpis.kgWpisane)}`}</span> · <span>{ubytekTekst(r.wpis.ubytekKg, r.wpis.ubytekProc)}</span></span>
          : <span style={{ color: 'var(--muted, #64748b)' }}>brak wpisu</span>}</td>
      </tr>
      {r.ostrzezenia.map((o, i) => (
        <tr key={i}><td colSpan={6} style={{ color: 'var(--warn, #b45309)', fontSize: 13, paddingTop: 0 }}><AlertTriangle size={13} style={{ verticalAlign: -2, marginRight: 6 }} />{o}</td></tr>
      ))}
    </>
  )
}
