import React, { useEffect, useMemo, useRef } from 'react'
import { ArrowRight, CheckCircle2, Check } from 'lucide-react'
import { useApp, CommandBar, type Cmd, type DetailTab } from '../../shell/context'
import { useOrders } from '../../data/store'
import { computeMetrics, isClosed, kg, num, pct, longDate, TODAY, BUCKET_LABEL, fmtDay, fmtDate, weekday, addDays, mixingByRecipe, type Bucket, type Order, type Level } from '../../data/model'
import { dataZApi } from '../../data/mapuj'
import { posKg } from '../../data/stock'
import { FlagIcon, StageNode, LEVEL_WORD } from '../../ui/Glyphs'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { biuroApi, productionPlansApi, productionSessionsApi, receptionChecksApi, seasonedMeatApi, zaladunkiApi, type StatusyDnia, type ZaladunekDoWydruku } from '@/lib/api'
import { opisStatusu, STAN_DZIALU } from './statusyDnia'
import { wProtrima } from '../../shell/modules'
import { odm, ile } from '../../data/tekst'
import { wariant } from '../../warianty'
import { DoZrobieniaPanel } from './warianty/DoZrobienia'
import { wierszeMiesa, type SeasonedLite } from './miesoPrzyprawione'
import { ETAP } from '../../shell/etapy'
import { ZatwierdzeniaPanel } from './zatwierdzenia/Zatwierdzenia'
import type { PlanZ, SesjaLite } from './zatwierdzenia/model'
import { KursyNiezakonczone } from '../wysylki/KursyNiezakonczone'
import { ZaladunekNaZywo } from './ZaladunekNaZywo'
import { SurowiecPulpit } from './SurowiecPulpit'

/** Wariant Pulpitu do porównania: A — „Wymaga uwagi”, B — „Do zrobienia teraz” (te same słowa co kolumna „Dalej”). */
const W = wariant('pulpit')

type Open = Array<{ o: Order; m: ReturnType<typeof computeMetrics> }>
interface PlanLite { id: string; planNo: string; planDate: string; status: string; lines: Array<{ qty: number; kgPerUnit: number; qtyDone: number; recipeName: string }> }

/**
 * Pulpit zakładu — te same źródła co stary pulpit (DashboardPage): zamówienia,
 * wyrób gotowy, plany produkcji, mięso przyprawione, sesje i kontrole HACCP
 * do potwierdzenia, kursy do wydruku. Zatwierdzenia pracy hali — panel „Do zatwierdzenia przez biuro”.
 */
export function Dashboard({ active, setCtx, setCmds }: { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const app = useApp()
  const { orders, stock, stamp } = useOrders()
  const open = useMemo(() => orders.filter(o => !isClosed(o)).map(o => ({ o, m: computeMetrics(o) })), [orders])

  const plansRes = useApi(() => productionPlansApi.list() as Promise<PlanLite[]>)
  const seasonedRes = useApi(() => seasonedMeatApi.list() as Promise<SeasonedLite[]>)
  const pendingRes = useApi(() => productionSessionsApi.pending())
  const haccpRes = useApi(() => receptionChecksApi.pending(14))
  const kursyRes = useApi(() => zaladunkiApi.doWydruku())
  const statusyRes = useApi(() => biuroApi.statusyDnia())
  const zrodla = { plansRes, seasonedRes, pendingRes, haccpRes, kursyRes, statusyRes }
  const zrodlaRef = useRef(zrodla); zrodlaRef.current = zrodla
  useNaZywo(['plan', 'przyjecia', 'rozbior', 'zamowienia', 'zaladunek'], () => Object.values(zrodlaRef.current).forEach(r => r.refetch()),
    { aktywny: active, minOdstepMs: 2000 })

  const ext: Ext = {
    plans: plansRes.data ?? [], seasoned: seasonedRes.data ?? [],
    pending: pendingRes.data?.length ?? 0, haccp: haccpRes.data?.length ?? 0, kursy: kursyRes.data ?? [], statusy: statusyRes.data ?? null,
    stockKg: stock.reduce((a, p) => a + posKg(p), 0), allocKg: stock.reduce((a, p) => a + (p.orderNo ? posKg(p) : 0), 0),
  }

  const cmds = useMemo<Cmd[]>(() => [
  ], [app])
  useEffect(() => { setCmds(cmds) }, [cmds, setCmds])

  useEffect(() => {
    if (!active) return
    const kgSum = open.reduce((a, x) => a + x.m.orderedKg, 0)
    const prob = open.filter(x => x.m.level === 'crit' || x.m.level === 'warn').length
    setCtx(<><span>Otwarte zamówienia: <b>{open.length}</b> · <b>{kg(kgSum)}</b></span><span>Z problemem: <b className="crit-ink">{prob}</b></span><span className="hide-m">Pulpit na żywo</span></>)
  }, [active, open, setCtx])

  return (
    <>
      <CommandBar title="Pulpit zakładu" count={`${longDate(TODAY)}${stamp ? ` · stan na ${stamp.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` : ''}`} cmds={cmds} />
      {/* Kolejność = pytania biura rano: co się dzieje → ile kosztuje mięso i co leży w magazynie → co się pali i na kiedy → co wyjeżdża. */}
      <div className="dash">
        <ZaladunekNaZywo active={active} />
        <ProcessPanel open={open} ext={ext} />
        <SurowiecPulpit active={active} />
        <ZatwierdzeniaPanel sesje={(pendingRes.data ?? []) as SesjaLite[]} plany={(plansRes.data ?? []) as unknown as PlanZ[]} dzis={`${TODAY.getFullYear()}-${String(TODAY.getMonth() + 1).padStart(2, '0')}-${String(TODAY.getDate()).padStart(2, '0')}`}
          onZmiana={() => { void pendingRes.refetch(); void plansRes.refetch(); void seasonedRes.refetch() }} />
        {W === 'B' ? <DoZrobieniaPanel open={open} pending={ext.pending} haccp={ext.haccp} kursy={ext.kursy} /> : <AttentionPanel open={open} ext={ext} />}
        <DuePanel open={open} />
        <ShipmentsPanel kursy={ext.kursy} active={active} />
        <ProductionPanel plans={ext.plans} />
        <MaterialsPanel open={open} seasoned={ext.seasoned} />
      </div>
    </>
  )
}

interface Ext {
  plans: PlanLite[]; seasoned: SeasonedLite[]; pending: number; haccp: number; kursy: ZaladunekDoWydruku[]
  stockKg: number; allocKg: number; statusy: StatusyDnia | null
}

const planKg = (p: PlanLite) => p.lines.reduce((a, l) => a + l.qty * l.kgPerUnit, 0)
const planDoneKg = (p: PlanLite) => p.lines.reduce((a, l) => a + Math.min(l.qtyDone, l.qty) * l.kgPerUnit, 0)
/** Plany „w toku”: aktywne, nie zakończone; od najnowszej daty. */
const activePlans = (plans: PlanLite[]) => plans.filter(p => p.status === 'active').sort((a, b) => b.planDate.localeCompare(a.planDate))

// ─── Linia procesu ────────────────────────────────────────────────────────
function ProcessPanel({ open, ext }: { open: Open; ext: Ext }) {
  const app = useApp()
  const plans = activePlans(ext.plans)
  const pk = plans.reduce((a, p) => a + planKg(p), 0), pd = plans.reduce((a, p) => a + planDoneKg(p), 0)
  const seasonedFree = ext.seasoned.reduce((a, s) => a + Math.max(0, s.kgAvailable - s.kgReserved), 0)
  const seasonedAll = ext.seasoned.reduce((a, s) => a + s.kgAvailable, 0)
  const toMix = mixingByRecipe(open.filter(x => x.o.status !== 'draft').flatMap(x => x.o.lines.map(line => ({ line, orderNo: x.o.no }))))
  const meat = toMix.reduce((a, r) => a + (r.meatKg ?? 0), 0)
  const missing = open.filter(x => x.o.status !== 'draft').reduce((a, x) => a + x.m.missingKg, 0)
  const zBrakiem = open.filter(x => x.m.missingKg > 0 && x.o.status !== 'draft').length
  const doWyst = ext.kursy.filter(k => k.doWystawienia).length
  const dostaw = ext.statusy?.przyjecia.dostaw ?? 0, wys = ext.statusy?.wysylki
  // Każdy etap: liczba + DWA fakty w dwóch liniach (pierwszy mówi, co znaczy liczba; przy uwadze — powód).
  // `zero` = licznik zaległości: zero to dobra wiadomość, więc przygaszone (nie dotyczy postępu produkcji).
  const stages: Array<{ key: string; name: string; value: string; unit?: string; sub: [string, string?]; level: 'ok' | 'warn' | 'crit' | 'idle'; progress?: number; zero?: boolean; tip?: string }> = [
    { key: 'przyjecia', name: ETAP['przyjecia'], value: String(dostaw), unit: `${odm(dostaw, 'dostawa', 'dostawy', 'dostaw')} dziś`, sub: ext.haccp ? [`${ext.haccp} bez kontroli HACCP`, 'ostatnie 14 dni'] : ['kontrole HACCP kompletne', 'ostatnie 14 dni'], level: ext.haccp ? 'warn' : 'ok', zero: dostaw === 0 },
    { key: 'rozbior', name: 'Rozbiór', value: num(ext.statusy?.rozbior.miesoKg ?? 0), unit: 'kg', sub: ['mięsa dziś', `z ${num(ext.statusy?.rozbior.cwiartkaKg ?? 0)} kg ćwiartki`], level: 'ok', zero: !ext.statusy?.rozbior.miesoKg },
    { key: 'masowanie', name: ETAP['masowanie'], value: num(meat), unit: 'kg', sub: ['mięsa do zmasowania', `przyprawione ${num(seasonedFree)} kg`], tip: `Mięso przyprawione: wolne ${num(seasonedFree)} z ${num(seasonedAll)} kg w magazynie`, level: meat > 0 ? 'warn' : 'ok', zero: meat === 0 },
    { key: 'realizacja', name: ETAP['realizacja'], value: num(pd), unit: 'kg', sub: plans.length ? [`z ${num(pk)} kg w planach`, ext.pending ? `${ext.pending} ${odm(ext.pending, 'sesja', 'sesje', 'sesji')} do potwierdzenia` : 'sesje potwierdzone'] : ['brak planów w toku'], level: ext.pending ? 'warn' : plans.length ? 'ok' : 'idle', progress: pk ? pd / pk : undefined },
    { key: 'magazyn-wg', name: ETAP['magazyn-wg'], value: num(ext.stockKg), unit: 'kg', sub: [`przydzielone ${num(ext.allocKg)} kg`, `wolne ${num(ext.stockKg - ext.allocKg)} kg`], level: 'ok' },
    { key: 'zamowienia', name: ETAP['zamowienia'], value: num(missing), unit: 'kg', sub: missing > 0 ? ['wyrobu brakuje', `w ${zBrakiem} ${odm(zBrakiem, 'zamówieniu', 'zamówieniach', 'zamówieniach')}`] : ['nic nie brakuje', 'komplet wyrobu'], tip: 'Liczone z otwartych zamówień, bez szkiców', level: missing > 0 ? 'warn' : 'ok', zero: missing === 0 },
    { key: 'wysylki', name: ETAP['wysylki'], value: num(wys?.zaladowaneKg ?? 0), unit: 'kg', sub: [wys?.autaDoZaladunku ? `${ile(wys.autaDoZaladunku, 'auto', 'auta', 'aut')} do załadunku` : 'załadowane dziś', doWyst ? `${ile(doWyst, 'kurs', 'kursy', 'kursów')} bez papierów` : 'papiery wystawione'], level: ext.kursy.some(k => k.rozjazd) ? 'crit' : doWyst ? 'warn' : 'ok', zero: !wys?.zaladowaneKg },
  ]
  // Dokąd prowadzi etap: własny ekran PROTRIMA, a Wysyłka — panel kursów niżej na Pulpicie.
  // Etap bez ekranu w PROTRIMA nie udaje przycisku (bez najechania, dymek mówi, gdzie to jest).
  const cel = (key: string): (() => void) | null => key === 'zamowienia' ? () => app.gotoOrders({ view: 'active' })
    : key === 'wysylki' ? () => document.querySelector('.dash .p-ship')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    : wProtrima(key) ? () => app.openModule(key) : null
  return (
    <section className="panel p-line" aria-label="Przebieg dnia">
      <div className="panel-h">
        <h2>Przebieg dnia</h2>
        <span className="sub">od przyjęcia surowca do wysyłki — kliknij etap, aby przejść do modułu</span>
        <span className="tools legend">
          {(['trwa', 'przerwa', 'koniec', 'czeka'] as const).map(k => <span key={k}><i className={`stan-k ${k}`} aria-hidden="true" /> {STAN_DZIALU[k]}</span>)}
        </span>
      </div>
      <div className="pline">
        {stages.map(s => {
          const go = cel(s.key)
          const st = ext.statusy?.[s.key as keyof StatusyDnia]
          const stan = opisStatusu(s.key, st)
          const label = `${s.name}${stan ? `, ${stan}` : ''}: ${s.value} ${s.unit ?? ''}, ${LEVEL_WORD[s.level]}. ${s.sub.filter(Boolean).join(', ')}`
          const dymek = `${s.sub.filter(Boolean).join(' · ')}${s.tip ? `\n${s.tip}` : ''}${s.key === 'realizacja' && ext.statusy?.realizacja.zrodlo === 'mroznia' && st?.od ? '\nGodziny z kartonów wstawianych do mroźni — hala nie skanuje sztuk' : ''}`
          const tresc = <>
            <span className="rail" />
            <span className="ph"><span className="node"><i className={`stan-k ${st?.stan ?? 'stan'}`} /></span><span className="pn">{s.name}</span></span>
            <span className={`pst-dnia ${st?.stan ?? ''}`}>{stan}</span>
            <span className={`pv num${s.zero ? ' zero' : ''}`}>{s.value}<small>{s.unit}</small></span>
            <span className="ps"><span>{s.sub[0]}</span>{s.sub[1] && <span>{s.sub[1]}</span>}</span>
            {s.progress !== undefined && <span className="pb"><i style={{ width: `${Math.min(100, s.progress * 100)}%` }} /></span>}
          </>
          return go
            ? <button key={s.key} className={`pstage ${s.level}`} onClick={go} aria-label={label} data-tip={dymek}>{tresc}</button>
            : <div key={s.key} className={`pstage ${s.level}`} aria-label={label} data-tip={`${dymek}\n${s.name} — na razie w starym MES`}>{tresc}</div>
        })}
      </div>
    </section>
  )
}

// ─── Wymaga uwagi ─────────────────────────────────────────────────────────
interface AttnAct { label: string; run: () => void }
interface AttnItem { key: string; level: Level; title: React.ReactNode; detail: string; tags: React.ReactNode[]; acts: AttnAct[] }

function AttentionPanel({ open, ext }: { open: Open; ext: Ext }) {
  const app = useApp()
  const items: AttnItem[] = []
  const rank: Record<Level, number> = { crit: 0, warn: 1, info: 2 }

  for (const { o, m } of open) {
    const serious = m.flags.filter(f => f.level !== 'info')
    if (!serious.length) continue
    // Każdy problem ma własne działanie; najpierw to, które biuro zrobi od ręki w PROTRIMA (palety).
    const dzialania: AttnAct[] = []
    const idz = (tab: DetailTab) => () => app.gotoOrders({ select: o.id, tab, view: 'active' })
    if (serious.some(f => f.code === 'pallets')) dzialania.push({ label: 'Rozpisz palety', run: idz('pallets') })
    if (m.missingKg > 0) dzialania.push({ label: 'Pokaż braki', run: idz('coverage') })
    if (serious.some(f => f.code === 'material')) dzialania.push({ label: 'Sprawdź produkcję', run: idz('production') })
    if (!dzialania.length) dzialania.push({ label: 'Otwórz zamówienie', run: idz('overview') })
    items.push({
      key: o.id, level: serious.some(f => f.level === 'crit') ? 'crit' : 'warn',
      title: <><span className="num">{o.no}</span> · {o.client.name}</>,
      detail: serious.map(f => f.detail).join(' '),
      tags: serious.map(f => <span key={f.code} className={`tag ${f.level}`}>{f.label}</span>),
      acts: dzialania.slice(0, 2),
    })
  }
  if (ext.haccp > 0) items.push({ key: 'haccp', level: 'warn', title: `${ext.haccp} ${odm(ext.haccp, 'dostawa', 'dostawy', 'dostaw')} bez kompletu kontroli HACCP`, detail: 'Ostatnie 14 dni. Uzupełnij w Przyjęciach surowca — widok „Bez HACCP”, zakładka Kontrola HACCP.', tags: [], acts: [{ label: 'Uzupełnij kontrolę', run: () => app.openModule('przyjecia') }] })
  for (const k of ext.kursy.filter(k => k.rozjazd || k.doWystawienia)) {
    items.push({ key: `kurs-${k.id}`, level: k.rozjazd ? 'crit' : 'info', title: `Kurs ${k.plate || '—'} · ${k.klienci.join(', ')}`, detail: k.rozjazd ? 'Rozjazd między dokumentem a załadunkiem — sprawdź przed wydrukiem.' : 'Załadunek zakończony, papiery do wystawienia.', tags: [], acts: [{ label: 'Papiery kursu', run: () => app.openKurs(k.id, k.plate) }] })
  }
  items.sort((a, b) => rank[a.level] - rank[b.level])
  const crit = items.filter(i => i.level === 'crit').length

  return (
    <section className="panel p-attn" aria-label="Wymaga uwagi">
      <div className="panel-h">
        <h2>Wymaga uwagi</h2>
        <span className="sub">{items.length ? `${items.length} ${odm(items.length, 'sprawa', 'sprawy', 'spraw')} · ${crit} ${odm(crit, 'krytyczna', 'krytyczne', 'krytycznych')}` : 'nic pilnego'}</span>
      </div>
      <div className="panel-b">
        {items.length === 0 ? (
          <div className="attn-ok"><CheckCircle2 size={22} /><div><b>Nic pilnego.</b><span>Zamówienia na dziś i jutro mają komplet wyrobu i rozpisane palety, kontrole HACCP są kompletne.</span></div></div>
        ) : (
          <ul className="attn">
            {items.map(it => (
              <li key={it.key} className={it.level}>
                <span className={`ai alert-ico ${it.level}`}><FlagIcon level={it.level} size={17} /></span>
                <span className="at">{it.title}</span>
                <span className="ad">{it.detail}</span>
                {it.tags.length > 0 && <span className="am">{it.tags}</span>}
                <span className="act">{it.acts.map(a => <button key={a.label} className="btn sm" onClick={a.run}>{a.label}<ArrowRight size={14} /></button>)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

// ─── Produkcja: plany w toku ──────────────────────────────────────────────
function ProductionPanel({ plans }: { plans: PlanLite[] }) {
  const act = activePlans(plans)
  const byRecipe = new Map<string, { plannedKg: number; reportedKg: number; plans: Set<string> }>()
  for (const p of act) for (const l of p.lines) {
    const x = byRecipe.get(l.recipeName) ?? { plannedKg: 0, reportedKg: 0, plans: new Set<string>() }
    x.plannedKg += l.qty * l.kgPerUnit; x.reportedKg += Math.min(l.qtyDone, l.qty) * l.kgPerUnit; x.plans.add(p.planNo)
    byRecipe.set(l.recipeName, x)
  }
  const rows = [...byRecipe.entries()].map(([recipe, x]) => ({ recipe, ...x })).sort((a, b) => b.plannedKg - a.plannedKg)
  const plan = rows.reduce((a, r) => a + r.plannedKg, 0)
  const rep = rows.reduce((a, r) => a + r.reportedKg, 0)
  const max = Math.max(1, ...rows.map(r => r.plannedKg))
  const newest = act[0]
  return (
    <section className="panel" aria-label="Produkcja — plany w toku">
      <div className="panel-h">
        <h2>Produkcja</h2>
        <span className="sub">plany w toku · zgłoszono / zaplanowano</span>
      </div>
      <div className="panel-b" style={{ display: 'flex', flexDirection: 'column' }}>
        {rows.length === 0 ? <div className="empty">Brak aktywnych planów produkcji.</div> : <>
          <div style={{ padding: '12px 14px 2px', display: 'flex', alignItems: 'baseline', gap: 14, flexWrap: 'wrap' }}>
            <div className="hero-fig"><span className="v">{num(rep)}</span><span className="of">z {kg(plan)}</span></div>
            <span className="tag neutral">{pct(plan ? (rep / plan) * 100 : 0)} zgłoszono</span>
            <span className="tag outline" data-tip={act.map(p => `${p.planNo} (${fmtDate(dataZApi(p.planDate))})`).join('\n')}>{act.length} {odm(act.length, 'plan', 'plany', 'planów')} · najnowszy {newest ? fmtDay(dataZApi(newest.planDate)) : '—'}</span>
          </div>
          <div className="bullets">
            {rows.map(r => (
              <div key={r.recipe} className={`bullet${r.reportedKg === 0 ? ' idle' : ''}`}>
                <span className="bn" data-tip={[...r.plans].join('\n')}>{r.recipe}<small>{r.plans.size} {odm(r.plans.size, 'plan', 'plany', 'planów')}</small></span>
                <span className="bt" data-tip={`${r.recipe}: zgłoszono ${kg(r.reportedKg)} z ${kg(r.plannedKg)} (${pct(r.plannedKg ? r.reportedKg / r.plannedKg * 100 : 0)})`}>
                  <i className="plan" style={{ width: `${(r.plannedKg / max) * 100}%` }} />
                  {r.reportedKg > 0 && <i className="rep" style={{ width: `${(r.reportedKg / max) * 100}%` }} />}
                </span>
                <span className="bv">{r.reportedKg === 0 ? <span className="muted">nie rozpoczęto</span> : <><b>{num(r.reportedKg)}</b> / {num(r.plannedKg)} kg</>}</span>
              </div>
            ))}
          </div>
        </>}
      </div>
    </section>
  )
}

// ─── Terminy ──────────────────────────────────────────────────────────────
function DuePanel({ open }: { open: Open }) {
  const app = useApp()
  const buckets: Bucket[] = ['overdue', 'today', 'tomorrow', 'week', 'later', 'nodate']
  const sub: Partial<Record<Bucket, string>> = {
    today: `${weekday(TODAY)} ${fmtDay(TODAY)}`, tomorrow: `${weekday(addDays(TODAY, 1))} ${fmtDay(addDays(TODAY, 1))}`,
    week: `do ${fmtDay(addDays(TODAY, 7))}`, later: `od ${fmtDay(addDays(TODAY, 8))}`, nodate: 'bez daty wyjazdu', overdue: 'termin minął',
  }
  const rows = buckets.map(b => {
    const xs = open.filter(x => x.m.bucket === b)
    return { b, n: xs.length, ordered: xs.reduce((a, x) => a + x.m.orderedKg, 0), missing: xs.reduce((a, x) => a + x.m.missingKg, 0) }
  })
  const tot = rows.reduce((a, r) => ({ n: a.n + r.n, ordered: a.ordered + r.ordered, missing: a.missing + r.missing }), { n: 0, ordered: 0, missing: 0 })
  return (
    <section className="panel" aria-label="Terminy zamówień">
      <div className="panel-h"><h2>Terminy zamówień</h2><span className="sub">otwarte, wg terminu wyjazdu</span></div>
      <div className="panel-b">
        <table className="ladder">
          <thead><tr><th>Termin</th><th className="num" style={{ textAlign: 'right' }} data-tip="Liczba zamówień">Zam.</th><th className="num" style={{ textAlign: 'right' }}>Zamówiono</th><th className="num" style={{ textAlign: 'right' }} data-tip="Brak wyrobu (kg)">Brak</th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.b} className={`click ${r.b}`} tabIndex={0} onClick={() => app.gotoOrders({ view: 'active', bucket: r.b })}
                onKeyDown={e => { if (e.key === 'Enter') app.gotoOrders({ view: 'active', bucket: r.b }) }}
                data-tip={`Pokaż zamówienia: ${BUCKET_LABEL[r.b].toLowerCase()}`}>
                <td><span className="lb">{r.b === 'nodate' ? 'Bez terminu' : BUCKET_LABEL[r.b]}<small>{sub[r.b]}</small></span></td>
                <td className="num strong">{r.n}</td>
                <td className="num">{kg(r.ordered)}</td>
                <td className="num">{r.missing > 0
                  ? r.b === 'overdue' || r.b === 'today' ? <span className="crit-ink strong"><StageNode level="crit" size={10} /> {kg(r.missing)}</span>
                    : r.b === 'tomorrow' ? <span className="warn-ink strong"><StageNode level="warn" size={10} /> {kg(r.missing)}</span>
                    : <span>{kg(r.missing)}</span>
                  : r.n > 0 ? <span className="ok-ink"><Check size={13} strokeWidth={2.4} className="ico-inl" /> komplet</span> : <span className="muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td className="strong" style={{ height: 34 }}>Razem</td><td className="num strong">{tot.n}</td><td className="num strong">{kg(tot.ordered)}</td><td className="num strong">{kg(tot.missing)}</td></tr></tfoot>
        </table>
      </div>
    </section>
  )
}

// ─── Wysyłki: kursy po załadunku ──────────────────────────────────────────
function ShipmentsPanel({ kursy, active }: { kursy: ZaladunekDoWydruku[]; active: boolean }) {
  const app = useApp()
  return (
    <section className="panel p-ship" aria-label="Kursy po załadunku">
      <div className="panel-h"><h2>Kursy po załadunku</h2><span className="sub">dokumenty dla kierowcy do wydruku</span>
        <span className="tools"><button className="btn sm ghost" onClick={() => app.openModule('wysylki')}>Wszystkie kursy<ArrowRight size={14} /></button></span>
      </div>
      <KursyNiezakonczone active={active} />
      <div className="panel-b">
        <table className="tbl">
          <thead><tr><th>Załadunek</th><th>Pojazd</th><th>Odbiorcy</th><th className="r">Dokumenty</th><th>Stan</th></tr></thead>
          <tbody>
            {kursy.length === 0 && <tr><td colSpan={5}><div className="empty">Brak kursów czekających na wydruk dokumentów.</div></td></tr>}
            {kursy.map(k => {
              const d = k.finishedAt ? new Date(k.finishedAt) : null
              return (
                <tr key={k.id} className="row click" onClick={() => app.openKurs(k.id, k.plate)} data-tip="Otwórz papiery kursu">
                  <td className="tnum strong">{d && !Number.isNaN(d.getTime()) ? d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                  <td className="tnum">{k.plate || '—'}</td>
                  <td className="ell" style={{ maxWidth: 320 }}>{k.klienci.join(', ') || '—'}</td>
                  <td className="num">{k.dokumentow}</td>
                  <td>{k.rozjazd ? <span className="tag crit">Rozjazd</span> : k.doWystawienia ? <span className="tag warn">Do wystawienia</span> : <span className="tag ok">Wystawione</span>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

// ─── Półprodukty: mięso przyprawione a potrzeby zamówień ─────────────────
function MaterialsPanel({ open, seasoned }: { open: Open; seasoned: SeasonedLite[] }) {
  // Wyrób do zmasowania liczy backend z POKRYCIA zamówień; porównujemy go z wolnym mięsem przyprawionym tej receptury.
  const rows = wierszeMiesa(open.filter(x => x.o.status !== 'draft').flatMap(x => x.o.lines.map(line => ({ line, orderNo: x.o.no }))), seasoned)
  return (
    <section className="panel p-mat" aria-label="Mięso przyprawione">
      <div className="panel-h"><h2>Mięso przyprawione</h2><span className="sub">wolne w magazynie a wyrób do zrobienia z zamówień</span></div>
      <div className="panel-b">
        <table className="tbl">
          <thead><tr><th>Receptura</th><th className="r">Wolne</th><th className="r hide-m" data-tip="Wyrób do zmasowania z otwartych zamówień (backend, z pokrycia)">Potrzeba</th><th>Pokrycie</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={4}><div className="empty">Brak mięsa przyprawionego i potrzeb.</div></td></tr>}
            {rows.map(r => (
              <tr key={r.name} className="row" data-tip={`${r.name}\nW magazynie ${num(r.all)} kg, wolne (bez rezerwacji) ${num(r.free)} kg\nPotrzeba z zamówień: ${r.known ? `${num(r.req)} kg` : 'nieznana (receptura bez składu)'}`}>
                <td className="ell" style={{ width: '100%' }}><span className={r.level === 'crit' ? 'strong' : ''}>{r.name}</span></td>
                <td className="num">{num(r.free)} kg</td>
                <td className="num hide-m">{r.known ? `${num(r.req)} kg` : '—'}</td>
                <td>
                  {r.req > 0 ? <span className={`reach ${r.level}`}>
                    <span className="rt" aria-hidden="true"><i style={{ width: `${Math.min(100, (r.free / r.req) * 100)}%` }} /></span>
                    <span className="rv">{pct(Math.min(999, (r.free / r.req) * 100))}</span>
                  </span> : r.known ? <span className="faint">bez potrzeb</span> : <span className="warn-ink" data-tip="Receptura bez składu — nie da się policzyć mięsa do zmasowania">nieznana</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel-f"><span>Rezerwacje pod plany produkcji nie są „wolne”.</span></div>
    </section>
  )
}
