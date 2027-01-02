import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Search, ChevronDown, ChevronRight, ArrowUp, ArrowDown, Bell, MoreHorizontal, Truck, X, Printer, ClipboardList, ExternalLink, Pencil, Boxes, FileText, Copy, Ban, Split, Rows3, Calculator, ShoppingCart } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { wyjazdySztukApi } from '@/lib/api'
import { PowiadomMagazyn } from './sztuki/PowiadomMagazyn'
import { WyjazdySztuk } from './sztuki/WyjazdySztuk'
import { PriorytetZnak } from './priorytet'
import { useApp, Menu, useMenu, Dialog, CommandBar, wierszMenu, type Cmd, type ViewKey, type DetailTab, type OrdersCmd, type MenuItem } from '../../shell/context'
import { useOrders } from '../../data/store'
import { computeMetrics, etapZamowienia, isClosed, kg, num, relDay, fmtDate, fmtDay, BUCKET_LABEL, mixingByRecipe, weekday, DOC_NAME, type Bucket, type Metrics, type Order } from '../../data/model'
import { EtapLabel, FlagIcon, StageNode } from '../../ui/Glyphs'
import { CoverMeter, ProdMeter } from '../../ui/Meters'
import { OrderDetail, orderCommands, widoczneZakladki } from './OrderDetail'
import { useOrderActions, dozwolone } from './akcje'
import { useDock } from '../../shell/useDock'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { Pusto } from '../../ui/Pusto'
import { wariant } from '../../warianty'
import { etapyZamowienia, nastepnyKrok } from '../../data/krok'
import { porownajDaty } from './sortowanie'
import { KrokCell, MikroSzyna } from './warianty/kolumny'

/** Wariant układu listy do porównania (A — obecny, B — kolumna „Dalej”, C — szyna w wierszu). */
const W = wariant('zamowienia')

type Row = { o: Order; m: Metrics }
type SortCol = 'no' | 'client' | 'due' | 'shipped' | 'status' | 'kg' | 'prod' | 'cover' | 'missing' | 'pallets'
type GroupBy = 'due' | 'client' | 'none'

const VIEWS: Array<{ key: ViewKey; label: string; tip: string; test: (r: Row) => boolean }> = [
  { key: 'active', label: 'Aktywne', tip: 'Wszystkie niezamknięte zamówienia', test: r => !isClosed(r.o) },
  { key: 'urgent', label: 'Pilne', tip: 'Zaległe oraz z terminem dziś i jutro', test: r => !isClosed(r.o) && ['overdue', 'today', 'tomorrow'].includes(r.m.bucket) },
  { key: 'risk', label: 'Z problemem', tip: 'Zaległe, zagrożone terminem, brak surowca lub nierozpisane palety', test: r => !isClosed(r.o) && (r.m.level === 'crit' || r.m.level === 'warn') },
  { key: 'ready', label: 'Gotowe do wysyłki', tip: 'Cały wyrób jest w magazynie lub wydany — brak 0 kg', test: r => !isClosed(r.o) && r.o.status !== 'draft' && r.m.missingKg === 0 },
  { key: 'drafts', label: 'Szkice', tip: 'Niepotwierdzone — nie trafiają do planowania', test: r => r.o.status === 'draft' },
  { key: 'closed', label: 'Zamknięte', tip: 'Zrealizowane i anulowane', test: r => isClosed(r.o) },
]
const BUCKET_ORDER: Bucket[] = ['overdue', 'today', 'tomorrow', 'week', 'later', 'nodate', 'closed']


export function OrdersModule({ cmd, active, setCtx, setCmds }: { cmd: OrdersCmd; active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const app = useApp()
  const { orders, loading, stamp, error } = useOrders()
  const akcje = useOrderActions()
  const confirmOrder = useCallback((o: Order) => akcje.zapytaj('confirm', o), [akcje])
  const rows = useMemo<Row[]>(() => orders.map(o => ({ o, m: computeMetrics(o) })), [orders])

  const [view, setView] = useState<ViewKey>('active')
  const [bucket, setBucket] = useState<Bucket | null>(null)
  const [q, setQ] = useState('')
  const [clients, setClients] = useState<string[]>([])
  const [recipes, setRecipes] = useState<string[]>([])
  // Domyślnie płaska lista (uwaga właściciela 30.10.2026); grupowanie z przycisku „Grupuj”.
  const [groupBy, setGroupBy] = useState<GroupBy>('none')
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 } | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [tab, setTab] = useState<DetailTab>('overview')
  const [maxed, setMaxed] = useState(false)
  const [reqOpen, setReqOpen] = useState(false)
  const [powiadom, setPowiadom] = useState(false)
  // Wyjazdy sztuk mają własną listę: przed załadunkiem to jeszcze nie są zamówienia.
  const sztuki = useApi(() => wyjazdySztukApi.lista())
  const [wyjazdSel, setWyjazdSel] = useState<string | null>(null)
  useNaZywo(['wyjazdy'], () => void sztuki.refetch(), { aktywny: active })
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const workRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<string | null>(null)

  const sztukiRef = useRef(sztuki.refetch); sztukiRef.current = sztuki.refetch
  // Polecenia z Pulpitu i palety poleceń
  useEffect(() => {
    if (!cmd.n) return
    if (cmd.view) setView(cmd.view)
    setBucket((cmd.bucket as Bucket) ?? null)
    if (cmd.bucket) { setQ(''); setClients([]); setRecipes([]) }
    if (cmd.view === 'sztuki') { if (cmd.select) setWyjazdSel(cmd.select); void sztukiRef.current(); return }
    if (cmd.select) { setSel(cmd.select); setQ(''); setClients([]); setRecipes([]); setBucket(null) }
    if (cmd.tab) setTab(cmd.tab)
    if (cmd.q) setQ(cmd.q)
  }, [cmd])

  const counts = useMemo(() => Object.fromEntries(VIEWS.map(v => [v.key, rows.filter(v.test).length])), [rows])

  const visible = useMemo(() => {
    const t = q.trim().toLowerCase()
    const vt = VIEWS.find(v => v.key === view)?.test ?? (() => false)
    let list = rows.filter(vt)
    if (bucket) list = list.filter(r => r.m.bucket === bucket)
    if (clients.length) list = list.filter(r => clients.includes(r.o.client.id))
    if (recipes.length) list = list.filter(r => r.o.lines.some(l => recipes.includes(l.recipe)))
    if (t) list = list.filter(r => [r.o.no, r.o.client.name, r.o.client.city, r.o.notes ?? '', ...(r.o.wyslano ? [`${r.o.wyslano.getDate()}.${r.o.wyslano.getMonth() + 1}`, fmtDay(r.o.wyslano)] : []), ...r.o.lines.map(l => `${l.recipe} ${l.product} ${l.kgPerUnit} kg`)].join(' ').toLowerCase().includes(t))
    const termin = (r: Row) => r.o.delivery && new Date(r.o.delivery.getTime() + (r.o.deliveryTime ? Number(r.o.deliveryTime.replace(':', '')) : 0))
    const cmp = (a: Row, b: Row) => {
      if (!sort) return (view === 'closed' ? porownajDaty(a.o.wyslano ?? a.o.delivery, b.o.wyslano ?? b.o.delivery, -1) : porownajDaty(termin(a), termin(b), 1)) || a.o.no.localeCompare(b.o.no)
      const d = sort.dir
      switch (sort.col) {
        case 'no': return d * a.o.no.localeCompare(b.o.no)
        case 'client': return d * a.o.client.name.localeCompare(b.o.client.name)
        case 'due': return porownajDaty(termin(a), termin(b), d)
        case 'shipped': return porownajDaty(a.o.wyslano, b.o.wyslano, d)
        case 'status': return d * a.o.status.localeCompare(b.o.status)
        case 'kg': return d * (a.m.orderedKg - b.m.orderedKg)
        case 'prod': return d * (a.m.prodPct - b.m.prodPct)
        case 'cover': return d * (a.m.coverPct - b.m.coverPct)
        case 'missing': return d * (a.m.missingKg - b.m.missingKg)
        case 'pallets': return d * (a.m.palletsTotal - b.m.palletsTotal)
      }
    }
    return [...list].sort(cmp)
  }, [rows, view, bucket, clients, recipes, q, sort])

  const groups = useMemo(() => {
    if (groupBy === 'none' || view === 'closed') return [{ key: 'all', label: '', rows: visible }]
    if (groupBy === 'client') {
      const m = new Map<string, Row[]>()
      visible.forEach(r => m.set(r.o.client.name, [...(m.get(r.o.client.name) ?? []), r]))
      return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, rs]) => ({ key: k, label: k, rows: rs }))
    }
    return BUCKET_ORDER.map(b => ({ key: b, label: BUCKET_LABEL[b], rows: visible.filter(r => r.m.bucket === b) })).filter(g => g.rows.length)
  }, [visible, groupBy, view])

  const flat = useMemo(() => groups.flatMap(g => collapsed.has(g.key) ? [] : g.rows), [groups, collapsed])
  const selRow = rows.find(r => r.o.id === sel) ?? null

  // Zaznaczenie poza widokiem nie znika, ale panel pokazuje tylko istniejące
  useEffect(() => { if (sel && !rows.some(r => r.o.id === sel)) setSel(null) }, [rows, sel])

  // Pasek stanu
  const checkedRows = rows.filter(r => checked.has(r.o.id))
  useEffect(() => {
    if (!active) return
    const sum = (xs: Row[], f: (m: Metrics) => number) => xs.reduce((a, r) => a + f(r.m), 0)
    setCtx(<>
      {checkedRows.length > 0
        ? <span>Zaznaczono <b>{checkedRows.length}</b> · <b>{kg(sum(checkedRows, m => m.orderedKg))}</b> · brak <b className="crit-ink">{kg(sum(checkedRows, m => m.missingKg))}</b></span>
        : <span>Widoczne <b>{visible.length}</b> z {rows.length} · <b>{kg(sum(visible, m => m.orderedKg))}</b> · brak <b>{kg(sum(visible, m => m.missingKg))}</b></span>}
      <span className="hint hide-m"><span className="kbd">↑</span><span className="kbd">↓</span> wybór <span className="kbd">Spacja</span> zaznacz <span className="kbd">Enter</span> otwórz w karcie <span className="kbd">Alt+1…{widoczneZakladki(app.prosty).length}</span> zakładki</span>
    </>)
  }, [active, checkedRows.length, visible, rows.length, setCtx, app.prosty]) // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Wybór i zaznaczanie ────────────────────────────────────────────────
  const select = useCallback((id: string | null) => {
    setSel(id)
    if (id) requestAnimationFrame(() => listRef.current?.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' }))
  }, [])
  const toggleCheck = (id: string) => setChecked(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const onRowClick = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && anchorRef.current) {
      const a = flat.findIndex(r => r.o.id === anchorRef.current), b = flat.findIndex(r => r.o.id === id)
      const [x, y] = a < b ? [a, b] : [b, a]
      setChecked(s => { const n = new Set(s); flat.slice(x, y + 1).forEach(r => n.add(r.o.id)); return n })
    } else if (e.ctrlKey || e.metaKey) {
      toggleCheck(id); anchorRef.current = id
    } else { anchorRef.current = id }
    select(id)
  }
  const allChecked = flat.length > 0 && flat.every(r => checked.has(r.o.id))
  const someChecked = flat.some(r => checked.has(r.o.id))

  const onListKey = (e: React.KeyboardEvent) => {
    const i = flat.findIndex(r => r.o.id === sel)
    if (e.key === 'ArrowDown') { e.preventDefault(); const r = flat[Math.min(flat.length - 1, i + 1)]; if (r) select(r.o.id) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); const r = flat[Math.max(0, i - 1)]; if (r) select(r.o.id) }
    else if (e.key === 'Home') { e.preventDefault(); if (flat[0]) select(flat[0].o.id) }
    else if (e.key === 'End') { e.preventDefault(); if (flat.length) select(flat[flat.length - 1].o.id) }
    else if (e.key === ' ' && sel) { e.preventDefault(); toggleCheck(sel) }
    else if (e.key === 'Enter' && sel) { e.preventDefault(); app.openOrder(sel) }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); setChecked(new Set(flat.map(r => r.o.id))) }
    else if (e.key === 'F2' && sel) { e.preventDefault(); const o = rows.find(x => x.o.id === sel)?.o; if (o && dozwolone(o).delete) app.editOrder(sel) }
  }

  // Skróty modułu
  useEffect(() => {
    if (!active) return
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('.dialog-wrap, .overlay')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select() }
      else if (e.altKey && /^[1-9]$/.test(e.key) && sel) {
        const t = widoczneZakladki(app.prosty, tab)[Number(e.key) - 1]
        if (t) { e.preventDefault(); setTab(t.key) }
      }
      else if (e.key === 'Escape') {
        if (document.activeElement === searchRef.current && q) { setQ(''); return }
        if (checked.size) setChecked(new Set())
        else if (sel) setSel(null)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [active, sel, q, checked.size, app.prosty, tab])

  // ─── Rozdzielacz listy i panelu (na dole albo z boku) ───────────────────
  const dock = useDock(workRef, 'zamowienia')
  const startDrag = (e: React.MouseEvent) => { setMaxed(false); dock.startDrag(e) }

  // ─── Filtry: menu ───────────────────────────────────────────────────────
  const clientMenu = useMenu(), recipeMenu = useMenu(), groupMenu = useMenu(), rowMenu = useMenu()
  const [rowMenuId, setRowMenuId] = useState<string | null>(null)
  const clientOpts = useMemo(() => [...new Map(rows.map(r => [r.o.client.id, r.o.client])).values()].sort((a, b) => a.name.localeCompare(b.name)), [rows])
  const recipeOpts = useMemo(() => [...new Set(rows.flatMap(r => r.o.lines.map(l => l.recipe)))].sort(), [rows])
  const toggleIn = (arr: string[], v: string) => arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]
  const anyFilter = !!(q || clients.length || recipes.length || bucket)

  const rowActions = (id: string): MenuItem[] => {
    const r = rows.find(x => x.o.id === id)!
    return [
      { header: r.o.no },
      { label: 'Otwórz w osobnej karcie', icon: <ExternalLink size={15} />, kbd: 'Enter', onSelect: () => app.openOrder(id) },
      { label: 'Edytuj zamówienie', icon: <Pencil size={15} />, kbd: 'F2', disabled: !dozwolone(r.o).delete, onSelect: () => app.editOrder(id) },
      { label: 'Palety i kartony', icon: <Boxes size={15} />, onSelect: () => { select(id); setTab('pallets') } },
      { label: 'Dokumenty', icon: <FileText size={15} />, onSelect: () => { select(id); setTab('documents') } },
      { label: 'Drukuj zamówienie dla klienta…', icon: <Printer size={15} />, onSelect: () => app.printOrder(id) },
      { label: 'Lista kompletacji…', icon: <ClipboardList size={15} />, onSelect: () => app.printPicking([id]) },
      { label: 'Wystaw WZ…', icon: <FileText size={15} />, disabled: r.o.status !== 'confirmed' && r.o.status !== 'in_production', onSelect: () => app.issueWz(id) },
      { sep: true },
      { label: 'Wystaw dokumenty przed załadunkiem…', icon: <Split size={15} />, disabled: r.o.status !== 'confirmed' && r.o.status !== 'in_production', onSelect: () => app.splitOrder(id) },
      { label: 'Duplikuj jako nowe zamówienie', icon: <Copy size={15} />, onSelect: () => app.copyOrder(id) },
      { sep: true },
      { label: 'Potwierdź', icon: <Pencil size={15} />, disabled: !dozwolone(r.o).confirm, onSelect: () => akcje.zapytaj('confirm', r.o) },
      { label: 'Oznacz jako zrealizowane…', disabled: !dozwolone(r.o).done, onSelect: () => akcje.zapytaj('done', r.o) },
      ...(r.o.sztuki ? [{ label: 'Popraw wyjazd…', icon: <Pencil size={15} />, disabled: r.o.status !== 'done', onSelect: () => app.poprawWyjazd(id) }]
        : [{ label: 'Cofnij realizację…', disabled: !dozwolone(r.o).undo, onSelect: () => akcje.zapytaj('undo', r.o) }]),
      { sep: true },
      { label: 'Anuluj zamówienie…', icon: <Ban size={15} />, danger: true, disabled: !dozwolone(r.o).cancel, onSelect: () => akcje.zapytaj('cancel', r.o) },
      { label: 'Usuń zamówienie…', danger: true, disabled: !dozwolone(r.o).delete, onSelect: () => akcje.zapytaj('delete', r.o) },
    ]
  }

  const thSort = (col: SortCol, label: React.ReactNode, cls = '', tip?: string) => {
    const on = sort?.col === col
    return (
      <th className={`sortable ${cls}`} aria-sort={on ? (sort!.dir === 1 ? 'ascending' : 'descending') : undefined} data-tip={tip}
        onClick={() => setSort(s => s?.col === col ? (s.dir === 1 ? { col, dir: -1 } : null) : { col, dir: 1 })}>
        {label}<span className="sort">{on ? (sort!.dir === 1 ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : null}</span>
      </th>
    )
  }

  const COLS = W === 'A' ? 14 : W === 'B' ? 13 : 12
  const hasDock = !!selRow

  // ─── Pasek narzędzi: te same polecenia trafiają do menu „Zamówienia" ────
  const selOrder = selRow?.o ?? null
  const cmds = useMemo<Cmd[]>(() => [
    // Na pasku jako przycisk główny (zgłoszenie 31.10.2026: „nie widzę przycisku Nowe zamówienie” — był tylko w menu).
    { id: 'new', group: 1, label: 'Nowe zamówienie', icon: <Plus size={17} />, kbd: 'Ctrl+N', primary: true, run: app.newOrder },
    { id: 'sztuki', group: 1, label: 'Nowy wyjazd sztuk', icon: <Truck size={17} />, tip: 'Mała dostawa ze stanu: magazyn dostaje dzwonek, po załadunku WM i HDI', run: () => app.wyjazdSztuk() },
    { id: 'powiadom', group: 1, label: 'Powiadom magazyn', icon: <Bell size={17} />, tip: 'Podjechało auto: wybierz zamówienia i kolejność załadunku', run: () => setPowiadom(true) },
    ...orderCommands(view === 'sztuki' ? null : selOrder, app, t => setTab(t), akcje.zapytaj),
    { id: 'req', group: 5, label: 'Zapotrzebowanie', icon: <Calculator size={17} />, opt: true, tip: 'Zapotrzebowanie na masowanie — dla zaznaczonych albo wybranego', disabled: !checked.size && !selOrder, run: () => setReqOpen(true) },
  ], [app, selOrder, checked.size, akcje.zapytaj, view])
  useEffect(() => { setCmds(cmds) }, [cmds, setCmds])

  const tot = visible.reduce((a, r) => ({ kg: a.kg + r.m.orderedKg, prod: a.prod + r.m.producedKg, cov: a.cov + r.m.coveredKg, ship: a.ship + r.m.deliveredKg, miss: a.miss + (isClosed(r.o) ? 0 : r.m.missingKg), lines: a.lines + r.o.lines.length, pr: a.pr + r.m.palletsReady, pt: a.pt + r.m.palletsTotal }), { kg: 0, prod: 0, cov: 0, ship: 0, miss: 0, lines: 0, pr: 0, pt: 0 })

  return (
    <>
      <CommandBar title="Zamówienia" count={`${counts.active} aktywnych`} cmds={cmds} />

      {checked.size > 0 ? (
        <div className="bulkbar" role="toolbar" aria-label="Działania dla zaznaczonych">
          <input type="checkbox" className="cbx" checked readOnly onClick={() => setChecked(new Set())} aria-label="Odznacz wszystkie" />
          <span className="cnt">Zaznaczono {checked.size} {checked.size === 1 ? 'zamówienie' : checked.size < 5 ? 'zamówienia' : 'zamówień'}<span>{kg(checkedRows.reduce((a, r) => a + r.m.orderedKg, 0))}</span></span>
          <button className="btn" onClick={() => setReqOpen(true)}><Calculator size={15} />Zapotrzebowanie na masowanie</button>
          <button className="btn" onClick={() => app.printPicking(checkedRows.map(r => r.o.id))}><ClipboardList size={15} />Lista kompletacji</button>
          <span className="grow" style={{ flex: 1 }} />
          <button className="btn ghost" onClick={() => setChecked(new Set())}>Odznacz<span className="kbd">Esc</span></button>
        </div>
      ) : (
        <div className="toolbar" role="toolbar" aria-label="Widoki i filtry">
          <div className="seg" role="group" aria-label="Widoki zamówień">
            {VIEWS.map(v => (
              <button key={v.key} aria-pressed={view === v.key} data-tip={v.tip} onClick={() => { setView(v.key); setBucket(null) }}>
                {v.label}<span className={`count${v.key === 'risk' && counts[v.key] ? ' crit' : ''}`}>{counts[v.key]}</span>
              </button>
            ))}
            <button aria-pressed={view === 'sztuki'} data-tip="Małe dostawy ze stanu" onClick={() => { setView('sztuki'); setBucket(null) }}>
              Wyjazdy sztuk<span className="count">{(sztuki.data ?? []).filter(w => !w.dokumenty).length}</span></button>
          </div>
          {view !== 'sztuki' && <><span className="vsep" />
          <div className="field-wrap search">
            <Search size={15} />
            <input ref={searchRef} id="orders-search" className="field" placeholder="Numer, klient, receptura, gramatura…" value={q} onChange={e => setQ(e.target.value)} aria-label="Szukaj zamówień" />
            {!q && <span className="kbd">Ctrl F</span>}
          </div>
          <button className={`chip${clients.length ? ' on' : ''}`} onClick={clientMenu.open}>
            Klient{clients.length ? `: ${clients.length === 1 ? clientOpts.find(c => c.id === clients[0])?.name.split(' ')[0] : clients.length}` : ''}
            {clients.length ? <span className="x" role="button" aria-label="Wyczyść filtr klienta" onClick={e => { e.stopPropagation(); setClients([]) }}><X size={13} /></span> : <ChevronDown size={14} />}
          </button>
          <button className={`chip${recipes.length ? ' on' : ''}`} onClick={recipeMenu.open}>
            Receptura{recipes.length ? `: ${recipes.join(', ')}` : ''}
            {recipes.length ? <span className="x" role="button" aria-label="Wyczyść filtr receptury" onClick={e => { e.stopPropagation(); setRecipes([]) }}><X size={13} /></span> : <ChevronDown size={14} />}
          </button>
          {bucket && <span className="chip on">Termin: {BUCKET_LABEL[bucket]}<span className="x" role="button" aria-label="Wyczyść filtr terminu" onClick={() => setBucket(null)}><X size={13} /></span></span>}
          {anyFilter && <button className="btn sm ghost" onClick={() => { setQ(''); setClients([]); setRecipes([]); setBucket(null) }}>Wyczyść filtry</button>}
          <span className="grow" />
          <button className="btn sm ghost" onClick={groupMenu.open} disabled={view === 'closed'}><Rows3 size={15} />{groupBy === 'due' ? 'Grupuj: termin' : groupBy === 'client' ? 'Grupuj: klient' : 'Grupuj'}<ChevronDown size={14} /></button></>}
        </div>
      )}

      {powiadom && <PowiadomMagazyn zaznaczone={[...checked].filter(id => rows.some(r => r.o.id === id && !isClosed(r.o) && r.o.status !== 'draft'))} onClose={() => setPowiadom(false)} />}
      {view === 'sztuki' ? <WyjazdySztuk lista={sztuki.data} blad={sztuki.error} sel={wyjazdSel} onSel={setWyjazdSel} odswiez={() => void sztuki.refetch()} />
        : <div className={`workarea${dock.side && hasDock ? ' side' : ''}`} ref={workRef}>
        <div className="list-pane" style={dock.listStyle(hasDock, maxed)}>
          <div className="tbl-wrap" ref={listRef} tabIndex={0} onKeyDown={onListKey} aria-label="Lista zamówień"
            onContextMenu={e => { const w = wierszMenu(e); if (w) { select(w.id); setRowMenuId(w.id); rowMenu.open({ currentTarget: w.anchor }) } }}>
            <table className="tbl" role="grid" aria-rowcount={flat.length}>
              <thead>
                <tr>
                  <th className="cb"><input type="checkbox" className="cbx" checked={allChecked} ref={el => { if (el) el.indeterminate = !allChecked && someChecked }}
                    onChange={() => setChecked(allChecked ? new Set() : new Set(flat.map(r => r.o.id)))} aria-label="Zaznacz wszystkie widoczne" /></th>
                  <th className="al"><span className="sr">Alert</span></th>
                  {thSort('client', 'Klient')}
                  {thSort('no', 'Numer')}
                  {thSort('due', view === 'closed' ? 'Termin' : 'Wyjazd', '', 'Termin wyjazdu z zakładu')}
                  {view === 'closed' && thSort('shipped', 'Wysłano', '', 'Dzień załadunku, a na starszych zamówieniach data wydania z dokumentu')}
                  {W === 'C'
                    ? <th data-tip={'Etapy zamówienia: przyjęte · plan · produkcja · pokrycie · palety · załadunek · wydano.\n● zrobione · ▲ uwaga · ◆ krytyczne · ○ przed nami'}>Przebieg</th>
                    : thSort('status', 'Status', W === 'B' ? 'side-hide' : '')}
                  <th className="hide-m">Pozycje</th>
                  {thSort('kg', 'Zamówiono', 'num side-hide')}
                  {thSort('prod', 'Produkcja', 'opt-col', 'Zgłoszono z tabletów produkcyjnych ÷ zamówiono (kg).\nŹródło diagnostyczne — nie zmienia pokrycia.')}
                  {thSort('cover', 'Pokrycie', '', 'Wydano (ciemny) + w magazynie (jasny) ÷ zamówiono (kg).\nTylko wyrób fizycznie przydzielony temu zamówieniu.')}
                  {view !== 'closed' && thSort('missing', 'Brak, kg', 'num', 'Zamówiono − wydano − w magazynie (kg).\nCzerwony — wyjazd dziś, jutro lub po terminie; bursztynowy — za 2 dni.')}
                  {W === 'A' && thSort('pallets', 'Palety', 'r side-hide', 'Gotowe (spakowane lub dalej) z rozpisanych')}
                  {W === 'A' && <th className="hide-m" data-tip={'Wystawione (pełne) i gotowe do wystawienia (obrys).\nDokumenty jeszcze niedostępne nie są pokazywane.'}>Dokumenty</th>}
                  {W === 'B' && <th className="dalej" data-tip={'Następny krok: czynność biura (pogrubiona — kliknij, by przejść)\nalbo to, na co czekamy (szare).'}>Dalej</th>}
                  <th className="side-hide" style={{ width: 40 }}><span className="sr">Działania</span></th>
                </tr>
              </thead>
              <tbody>
                {!stamp && loading && !error && <SzkieletWierszy kolumny={COLS} />}
                {(stamp || error) && flat.length === 0 && (
                  <tr><td colSpan={COLS}><Pusto ikona={<ShoppingCart size={20} />} tytul={error && !stamp ? 'Nie udało się pobrać zamówień' : 'Brak zamówień w tym widoku'}
                    akcja={anyFilter
                      ? <button className="btn sm" onClick={() => { setQ(''); setClients([]); setRecipes([]); setBucket(null) }}>Wyczyść filtry</button>
                      : <button className="btn sm primary" onClick={() => app.newOrder()}>Nowe zamówienie</button>}>
                    {error && !stamp ? `${error} Sprawdź połączenie (pasek stanu na dole) i odśwież (F5).` : anyFilter ? 'Żadne zamówienie nie pasuje do filtrów.' : 'W tym widoku nie ma zamówień. Zmień widok u góry albo dodaj nowe (Ctrl+N).'}
                  </Pusto></td></tr>
                )}
                {groups.map(g => {
                  const isCol = collapsed.has(g.key)
                  const gm = g.rows.reduce((a, r) => ({ kg: a.kg + r.m.orderedKg, miss: a.miss + r.m.missingKg }), { kg: 0, miss: 0 })
                  return (
                    <React.Fragment key={g.key}>
                      {g.label && (
                        <tr className={`grp ${g.key}`}>
                          <td colSpan={COLS}>
                            <span className="gwrap">
                              <button onClick={() => setCollapsed(s => { const n = new Set(s); n.has(g.key) ? n.delete(g.key) : n.add(g.key); return n })} aria-expanded={!isCol}>
                                {isCol ? <ChevronRight size={15} /> : <ChevronDown size={15} />}{g.label}
                              </button>
                              <span className="gmeta">{g.rows.length} zam. · {kg(gm.kg)}</span>
                              {gm.miss > 0 ? <span className={`gmeta ${g.key === 'overdue' || g.key === 'today' ? 'crit-ink' : ''}`}>brak {kg(gm.miss)}</span> : <span className="gmeta ok-ink">komplet</span>}
                            </span>
                          </td>
                        </tr>
                      )}
                      {!isCol && g.rows.map((r, i) => <OrderRow key={r.o.id} r={r} zebra={i % 2 === 1} sel={sel === r.o.id} checked={checked.has(r.o.id)} zamkniete={view === 'closed'}
                        onClick={e => onRowClick(e, r.o.id)} onDouble={() => app.openOrder(r.o.id)} onCheck={() => toggleCheck(r.o.id)}
                        onMenu={(e) => { setRowMenuId(r.o.id); rowMenu.open(e) }} onKrok={t => { select(r.o.id); setTab(t) }} />)}
                    </React.Fragment>
                  )
                })}
              </tbody>
              {visible.length > 0 && (
                <tfoot><tr>
                  <td className="cb" /><td className="al" />
                  <td colSpan={2}>Razem — {visible.length} {visible.length === 1 ? 'zamówienie' : visible.length < 5 ? 'zamówienia' : 'zamówień'}</td>
                  <td />{view === 'closed' && <td />}<td className={W === 'B' ? 'side-hide' : undefined} />
                  <td className="num hide-m" style={{ textAlign: 'left' }}>{tot.lines} poz.</td>
                  <td className="num side-hide">{kg(tot.kg)}</td>
                  <td className="opt-col">{view !== 'closed' && <ProdMeter value={tot.kg ? tot.prod / tot.kg * 100 : 0} />}</td>
                  <td>{view !== 'closed' && <CoverMeter ship={tot.kg ? tot.ship / tot.kg * 100 : 0} stock={tot.kg ? (tot.cov - tot.ship) / tot.kg * 100 : 0} />}</td>
                  {view !== 'closed' && <td className="num">{tot.miss ? num(tot.miss) : '0'}</td>}
                  {W === 'A' && <td className="num side-hide">{tot.pr}<span className="faint"> z {tot.pt}</span></td>}
                  {W === 'A' && <td className="hide-m" />}
                  {W === 'B' && <td className="dalej" />}
                  <td className="side-hide" />
                </tr></tfoot>
              )}
            </table>
          </div>
        </div>

        {hasDock && <>
          <div className={`splitter${dock.drag ? ' drag' : ''}`} role="separator" aria-orientation={dock.side ? 'vertical' : 'horizontal'} aria-label="Zmień rozmiar panelu szczegółów"
            onMouseDown={startDrag} onDoubleClick={() => { dock.reset(); setMaxed(false) }} data-tip="Przeciągnij, aby zmienić rozmiar. Dwuklik — domyślnie." />
          <div className="dock" aria-label="Szczegóły zamówienia">
            <OrderDetail order={selRow!.o} tab={tab} onTab={setTab} mode="dock" maxed={maxed} onMax={() => setMaxed(m => !m)}
              onClose={() => setSel(null)} onConfirm={confirmOrder} onAkcja={akcje.zapytaj} />
          </div>
        </>}
      </div>}

      {clientMenu.anchor && <Menu anchor={clientMenu.anchor} onClose={clientMenu.close} items={[
        { header: 'Klient' },
        ...clientOpts.map(c => ({ label: c.name, checked: clients.includes(c.id), onSelect: () => setClients(a => toggleIn(a, c.id)) })),
      ]} />}
      {recipeMenu.anchor && <Menu anchor={recipeMenu.anchor} onClose={recipeMenu.close} items={[
        { header: 'Receptura w pozycjach' },
        ...recipeOpts.map(r => ({ label: r, checked: recipes.includes(r), onSelect: () => setRecipes(a => toggleIn(a, r)) })),
      ]} />}
      {groupMenu.anchor && <Menu anchor={groupMenu.anchor} align="right" onClose={groupMenu.close} items={[
        { header: 'Grupowanie listy' },
        { label: 'Według terminu wyjazdu', checked: groupBy === 'due', onSelect: () => setGroupBy('due') },
        { label: 'Według klienta', checked: groupBy === 'client', onSelect: () => setGroupBy('client') },
        { label: 'Bez grupowania', checked: groupBy === 'none', onSelect: () => setGroupBy('none') },
      ]} />}
      {rowMenu.anchor && rowMenuId && <Menu anchor={rowMenu.anchor} align="right" onClose={rowMenu.close} items={rowActions(rowMenuId)} />}

      {reqOpen && <RequirementsDialog rows={checkedRows.length ? checkedRows : selRow ? [selRow] : []} onClose={() => setReqOpen(false)} />}
      {akcje.dialog}
    </>
  )
}

// ─── Wiersz ───────────────────────────────────────────────────────────────
const OrderRow = React.memo(function OrderRow({ r, zebra, sel, checked, zamkniete, onClick, onDouble, onCheck, onMenu, onKrok }: {
  r: Row; zebra: boolean; sel: boolean; checked: boolean
  /** Widok „Zamknięte”: zamiast braku stoi dzień wysłania. */
  zamkniete: boolean
  onClick: (e: React.MouseEvent) => void; onDouble: () => void; onCheck: () => void; onMenu: (e: React.MouseEvent) => void
  onKrok: (t: DetailTab) => void
}) {
  const { o, m } = r
  const closed = isClosed(o)
  const due = m.dueDays
  const flagTip = m.flags.map(f => `${f.label}: ${f.detail}`).join('\n')
  // Norma cicha, wyjątek głośny: brak wyrobu krzyczy dopiero, gdy auto wyjeżdża (≤ 1 dzień) albo termin minął.
  const brakCls = due !== null && due <= 1 ? 'crit-ink strong' : due !== null && due <= 2 ? 'warn-ink' : ''
  // Procent „w realizacji” stoi w kolumnie Pokrycie — w statusie byłby drugi raz, inaczej zaokrąglony.
  const etapPelny = etapZamowienia(o, m)
  const etapListy = etapPelny.etap === 'realizacja' ? { ...etapPelny, szczegol: undefined } : etapPelny
  // Tylko dokumenty wystawione albo te, które można wystawić teraz — reszta to szum.
  const docs = o.docs.filter(d => (d.kind === 'WZ' || d.kind === 'CMR' || d.kind === 'HDI') && (d.state === 'issued' || d.state === 'partial' || d.state === 'frozen' || d.state === 'todo'))
  const docCls = (s: string) => s === 'issued' || s === 'frozen' ? 'issued' : s === 'partial' ? 'partial' : 'todo'
  const docWord = (s: string) => s === 'issued' ? 'wystawiony' : s === 'frozen' ? 'zamrożony' : s === 'partial' ? 'częściowo' : 'do wystawienia'
  return (
    <tr data-id={o.id} className={`row${zebra ? ' zebra' : ''}${sel ? ' sel' : ''}${checked ? ' checked' : ''}${closed ? ' closed' : ''}`}
      aria-selected={sel} onClick={onClick} onDoubleClick={onDouble}>
      <td className="cb" onClick={e => e.stopPropagation()}><input type="checkbox" className="cbx" checked={checked} onChange={onCheck} aria-label={`Zaznacz ${o.no}`} /></td>
      <td className="al">{m.level && <span className={`alert-ico ${m.level}`} data-tip={flagTip}><FlagIcon level={m.level} /></span>}</td>
      <td className="ell" style={{ maxWidth: 250 }} title={o.client.name}><b>{o.client.name}</b>{o.client.country && o.client.country !== 'PL' && <span className="cc">{o.client.country}</span>}<PriorytetZnak n={o.priorytet} />{o.doPrzodu && <span className="badge">do przodu</span>}</td>
      <td className="tnum">{o.no}</td>
      <td>
        {o.delivery ? (
          <span className={`due${!closed && due !== null && due < 0 ? ' over' : !closed && due === 0 ? ' today' : ''}`}>
            <span className="rel">{closed ? fmtDay(o.delivery) : due !== null && due < 0 ? `${-due} ${-due === 1 ? 'dzień' : 'dni'} po terminie` : due !== null && due <= 1 ? relDay(o.delivery) : fmtDay(o.delivery)}</span>
            {!closed && due !== null && due <= 1 && due >= 0 && <span className="abs">{o.deliveryTime ?? ''}</span>}
            {!closed && due !== null && due > 1 && <span className="abs">{weekday(o.delivery)}</span>}
          </span>
        ) : <span className="faint">bez terminu</span>}
      </td>
      {zamkniete && <td>{o.wyslano ? <b className="tnum" title={fmtDate(o.wyslano)}>{fmtDay(o.wyslano)}</b> : <span className="faint">—</span>}</td>}
      {W === 'C'
        ? <td><MikroSzyna etapy={etapyZamowienia(o, m)} e={etapListy} /></td>
        : <td className={W === 'B' ? 'side-hide' : undefined}><EtapLabel e={etapListy} /></td>}
      <td className="ell hide-m" style={{ maxWidth: 230 }}>
        <span className="num">{o.lines.length} poz.</span><span className="sub hide-m">{m.recipes.slice(0, 2).join(', ')}{m.recipes.length > 2 ? ` +${m.recipes.length - 2}` : ''}</span>
      </td>
      <td className="num side-hide">{kg(m.orderedKg)}</td>
      <td className="opt-col">{o.status === 'draft' || o.status === 'cancelled' ? <span className="faint">—</span> : <ProdMeter value={m.prodPct} />}</td>
      <td>{o.status === 'draft' || o.status === 'cancelled' ? <span className="faint">—</span> : <CoverMeter ship={m.shipPct} stock={m.stockPct} />}</td>
      {!zamkniete && <td className="num">{closed ? <span className="faint">—</span> : m.missingKg > 0 ? <span className={brakCls}>{num(m.missingKg)}</span> : <span className="muted">0</span>}</td>}
      {W === 'A' && <td className="num side-hide">
        {m.palletsTotal > 0 ? <span data-tip={`Gotowe ${m.palletsReady} z ${m.palletsTotal} rozpisanych palet${m.unassignedQty > 0 ? `\n${num(m.unassignedQty)} szt. jeszcze bez palety` : ''}`}>
            {m.unassignedQty > 0 && <span className="pal-warn" aria-label={`${m.unassignedQty} szt. bez palety`}><StageNode level="warn" size={10} /></span>}
            <b>{m.palletsReady}</b><span className="faint"> z {m.palletsTotal}</span></span>
          : o.status === 'draft' || closed ? <span className="faint">—</span>
          : m.dueDays !== null && m.dueDays <= 1 ? <span className="warn-ink strong" data-tip="Palety nierozpisane, a wyjazd dziś lub jutro"><StageNode level="warn" size={10} /> nierozpisane</span>
          : <span className="faint" data-tip="Palety jeszcze nierozpisane">—</span>}
      </td>}
      {W === 'A' && <td className="hide-m">{docs.length ? <span className="docs">{docs.map(d => <span key={d.kind} className={`doc ${docCls(d.state)}`} data-tip={`${DOC_NAME[d.kind]} — ${docWord(d.state)}${d.number ? `\n${d.number}` : ''}${d.note ? `\n${d.note}` : ''}`}>{d.kind}</span>)}</span> : <span className="faint">—</span>}</td>}
      {W === 'B' && (() => { const k = nastepnyKrok(o, m); return <td className="dalej"><KrokCell k={k} onGo={() => onKrok(k.tab)} /></td> })()}
      <td className="side-hide" onClick={e => e.stopPropagation()}><button className="btn ghost icon sm" style={{ width: 28, height: 26 }} aria-label={`Działania dla ${o.no}`} onClick={onMenu}><MoreHorizontal size={16} /></button></td>
    </tr>
  )
})

// ─── Zapotrzebowanie na masowanie (zaznaczone) ────────────────────────────
function RequirementsDialog({ rows, onClose }: { rows: Row[]; onClose: () => void }) {
  const open = rows.filter(r => !isClosed(r.o) && r.o.status !== 'draft')
  // Liczby z backendu (line.mixing) — ta sama zasada co w starym MES: zaokrąglenie po recepturze.
  const list = mixingByRecipe(open.flatMap(r => r.o.lines.map(line => ({ line, orderNo: r.o.no }))))
  const unknown = list.filter(r => !r.known)
  const total = list.reduce((a, r) => a + (r.meatKg ?? 0), 0)
  const remaining = list.reduce((a, r) => a + r.remainingKg, 0)
  const skipped = rows.length - open.length
  return (
    <Dialog wide title="Zapotrzebowanie na masowanie" icon={<Calculator size={20} color="var(--accent)" />} onClose={onClose}
      footer={<><span className="left">Dla {open.length} zamówień · brakującego wyrobu</span><button className="btn primary" onClick={onClose}>Zamknij</button></>}>
      <div className="req-sum">
        <div className="f"><span className="k">Mięso do masowania</span><span className="v">{kg(total)}{unknown.length > 0 && <small className="warn-ink"> + nieznane</small>}</span></div>
        <div className="f"><span className="k">Wyrób do zmasowania</span><span className="v">{kg(remaining)}</span></div>
        <div className="f"><span className="k">Receptury</span><span className="v">{list.length}</span></div>
      </div>
      <div className="box">
        <table className="tbl">
          <thead><tr><th>Receptura</th><th className="num">Wyrób do zmasowania</th><th className="num">Mięso (zaokr. w górę)</th><th className="num">Dodatki i przyrost</th><th>Zamówienia</th></tr></thead>
          <tbody>
            {list.map(r => <tr key={r.recipe} className="row"><td className="strong">{r.recipe}</td><td className="num">{r.known ? kg(r.remainingKg) : '—'}</td>
              <td className="num strong" data-tip={r.known ? `Dokładnie ${r.exactMeatKg.toFixed(2).replace('.', ',')} kg — z receptury (backend)` : 'Backend nie umie policzyć tej receptury (brak składu na 100 kg)'}>{r.meatKg === null ? <span className="warn-ink">nieznane</span> : kg(r.meatKg)}</td>
              <td className="num">{r.meatKg === null ? '—' : kg(Math.max(0, r.remainingKg - r.exactMeatKg))}</td><td className="ell muted" style={{ maxWidth: 220 }}>{r.orders.join(', ')}</td></tr>)}
            {!list.length && <tr><td colSpan={5}><div className="empty">Zaznaczone zamówienia mają komplet wyrobu.</div></td></tr>}
          </tbody>
          {list.length > 0 && <tfoot><tr><td>Razem</td><td className="num">{kg(remaining)}</td><td className="num">{kg(total)}</td><td className="num">—</td><td /></tr></tfoot>}
        </table>
      </div>
      <div className="note info">Mięso zaokrąglamy w górę po zsumowaniu pozycji każdej receptury. Suma to suma zaokrąglonych receptur — jak w obecnym KEBABMES20.{skipped > 0 && ` Pominięto ${skipped} szkice lub zamknięte zamówienia.`}</div>
    </Dialog>
  )
}
