import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X, CheckCircle2, Info, AlertTriangle, Check } from 'lucide-react'

export type ViewKey = 'active' | 'urgent' | 'risk' | 'ready' | 'drafts' | 'closed' | 'sztuki'
export type DetailTab = 'overview' | 'lines' | 'production' | 'coverage' | 'pallets' | 'shipping' | 'documents' | 'history'

export interface OrdersCmd { n: number; view?: ViewKey; select?: string; tab?: DetailTab; bucket?: string; /** Tekst wyszukiwarki listy (np. z palety Ctrl+K). */ q?: string }

export interface Toast { id: number; title: string; detail?: string; kind?: 'ok' | 'info' | 'warn' }

export interface AppApi {
  openOrder(id: string): void
  gotoOrders(cmd?: Omit<OrdersCmd, 'n'>): void
  gotoStock(select?: string): void
  /** Dział Faktury z zaznaczonym tym jednym wyjazdem sztuk. */
  gotoFaktury(wyjazdId: string): void
  openModule(key: string): void
  newOrder(): void
  /** Karta wyjazdu sztuk: nowy albo zmiana istniejącego. */
  wyjazdSztuk(id?: string): void
  /** Okno „Popraw wyjazd” dla zamówienia, które powstało z wyjazdu sztuk. `po` = co odświeżyć po zapisie. */
  poprawWyjazd(orderId: string, po?: () => void): void
  /** Edycja zamówienia w karcie roboczej. */
  editOrder(id: string): void
  /** Nowe zamówienie z pozycjami skopiowanymi z istniejącego. */
  copyOrder(id: string): void
  /** Wydruk / PDF zamówienia dla klienta. */
  printOrder(id: string): void
  /** WZ z zamówienia (karta robocza). */
  issueWz(orderId: string): void
  /** Lista kompletacji (wewnętrzna) — jedno albo kilka zamówień. */
  printPicking(orderIds: string[]): void
  /** Okno CMR z zamówienia. */
  openCmr(orderId: string): void
  /** HDI z zamówienia → PDF. */
  /** `przedZaladunkiem` — HDI z rozpisu zamówienia, zanim towar zeskanowano na auto. */
  /** `usluga`: HDI na pozycje usługowe (towar usługobiorcy), osobny numer. */
  genHdi(orderId: string, przedZaladunkiem?: boolean, usluga?: boolean): void
  /** „Wystaw dokumenty przed załadunkiem” (karta robocza). */
  splitOrder(orderId: string): void
  /** Papiery kursu po załadunku (karta robocza). */
  openKurs(id: string, plate?: string): void
  /** WZ z zaznaczonych wierszy Wyrobu gotowego (bez zamówienia). */
  issueWzFromStock(wybor: Array<{ id: string; qty: number }>): void
  /** WZ z zaznaczonych partii Stanu surowca (id wpisów magazynu). */
  issueWzFromRaw(ids: string[]): void
  /** Kartki na palety zamówienia (wszystkie albo wskazane numery). */
  printPallets(orderId: string, palletNos?: number[]): void
  /** Nowe przyjęcie surowca (karta robocza). */
  newReception(): void
  /** Edycja przyjęcia surowca (karta robocza). */
  editReception(id: string, no?: string): void
  /** Przejdź do Przyjęć surowca i zaznacz dostawę. */
  /** `zawieszki` — po zapisie nowej dostawy od razu okno zawieszek palet (jak pytanie w starym MES). */
  gotoReceptions(select?: string, zawieszki?: boolean): void
  toast(t: Omit<Toast, 'id'>): void
  setStatusCtx(node: React.ReactNode): void
  appRef: React.RefObject<HTMLDivElement>
  scale: number
  /** Widok prosty: mniej przycisków, kolumn i zakładek (domyślny). */
  prosty: boolean
  /** Gdzie stoi panel szczegółów pod listą: na dole albo z boku (po rozstrzygnięciu „automatycznie”). */
  panel: 'dol' | 'bok'
  panelWybor: PanelWybor
  setPanel(p: PanelWybor): void
}
export type PanelWybor = 'auto' | 'dol' | 'bok'

export const AppCtx = createContext<AppApi>(null as unknown as AppApi)
/**
 * Czy nad aktywną kartą jest otwarte okno (Dialog, paleta poleceń) — wtedy skróty formularza należą do okna.
 * Okno z ukrytej karty (`<section hidden>`) się nie liczy: nie ma go na ekranie (brak prostokątów).
 */
export const oknoOtwarte = () => [...document.querySelectorAll('.dialog-wrap, .overlay')].some(d => d.getClientRects().length > 0)

export const useApp = () => useContext(AppCtx)

/** Pozycja względem okna aplikacji (działa też, gdy aplikacja jest skalowana). */
export function relRect(el: Element, app: HTMLElement | null, scale: number) {
  const r = el.getBoundingClientRect()
  const a = app?.getBoundingClientRect() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
  return {
    left: (r.left - a.left) / scale, top: (r.top - a.top) / scale,
    right: (r.right - a.left) / scale, bottom: (r.bottom - a.top) / scale,
    width: r.width / scale, height: r.height / scale,
    appW: a.width / scale, appH: a.height / scale,
  }
}

// ─── Menu kontekstowe / rozwijane ─────────────────────────────────────────
export interface MenuItem { label?: React.ReactNode; icon?: React.ReactNode; kbd?: string; danger?: boolean; /** Dymek — np. powód wyszarzenia. */ tip?: string; onSelect?: () => void; header?: string; sep?: boolean; disabled?: boolean; checked?: boolean }

export function Menu({ anchor, items, onClose, align = 'left', onLeft, onRight }: { anchor: Element; items: MenuItem[]; onClose: () => void; align?: 'left' | 'right' | 'bok'; onLeft?: () => void; onRight?: () => void }) {
  const { appRef, scale } = useApp()
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const r = relRect(anchor, appRef.current, scale)
    const w = ref.current?.offsetWidth ?? 240
    const h = ref.current?.offsetHeight ?? 200
    let left = align === 'right' ? r.right - w : r.left
    left = Math.max(8, Math.min(left, r.appW - w - 8))
    let top = r.bottom + 4
    if (top + h > r.appH - 8) top = Math.max(8, r.top - h - 4)
    // „bok”: obok zaczepu (zwinięta nawigacja), a nie pod nim — nie zasłania kolejnych pozycji.
    if (align === 'bok') { left = Math.min(r.right + 6, r.appW - w - 8); top = Math.max(8, Math.min(r.top, r.appH - h - 8)) }
    setPos({ left, top })
    ref.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus()
  }, [anchor, align, appRef, scale])
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
      if (e.key === 'ArrowLeft' && onLeft) { e.preventDefault(); e.stopPropagation(); onLeft() }
      if (e.key === 'ArrowRight' && onRight) { e.preventDefault(); e.stopPropagation(); onRight() }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const bs = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])]
        const i = bs.indexOf(document.activeElement as HTMLButtonElement)
        bs[(i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length]?.focus()
      }
    }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key, true) }
  }, [anchor, onClose, onLeft, onRight])
  return (
    <div ref={ref} className="menu" role="menu" style={{ left: pos?.left ?? -999, top: pos?.top ?? -999 }}>
      {items.map((it, i) => it.sep ? <hr key={i} /> : it.header ? <div key={i} className="mh">{it.header}</div> : (
        <button key={i} role={it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'} aria-checked={it.checked} disabled={it.disabled} className={it.danger ? 'danger' : ''} data-tip={it.tip} onClick={() => { onClose(); it.onSelect?.() }}>
          {it.checked !== undefined && <span className="ck">{it.checked ? <Check size={14} strokeWidth={2.4} /> : null}</span>}{it.icon}{it.label}{it.kbd && <span className="kbd">{it.kbd}</span>}
        </button>
      ))}
    </div>
  )
}

/** Prawy przycisk na wierszu listy: id wiersza (`data-id`) i komórka jako zaczep menu. */
export function wierszMenu(e: React.MouseEvent): { id: string; anchor: Element } | null {
  const tr = (e.target as Element).closest('tr[data-id]')
  if (!tr) return null
  e.preventDefault()
  return { id: tr.getAttribute('data-id') ?? '', anchor: (e.target as Element).closest('td') ?? tr }
}

/** Hook: przycisk + menu. */
export function useMenu() {
  const [anchor, setAnchor] = useState<Element | null>(null)
  return {
    anchor,
    open: (e: React.MouseEvent | { currentTarget: Element }) => { const t = e.currentTarget as Element; setAnchor(a => a === t ? null : t) },
    close: () => setAnchor(null),
  }
}

// ─── Okno dialogowe ───────────────────────────────────────────────────────
export function Dialog({ title, icon, children, footer, onClose, wide, xl, labelledBy }: {
  title: React.ReactNode; icon?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode; onClose: () => void; wide?: boolean; xl?: boolean; labelledBy?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  // onClose w ref: rodzic, który się przerysowuje (odświeżanie danych, nowa funkcja w propsach),
  // nie może restartować efektu — każdy restart przestawiał fokus na przycisk w trakcie pisania.
  const zamknij = useRef(onClose)
  zamknij.current = onClose
  // Element sprzed otwarcia okna — łapany przy pierwszym renderze, zanim fokus wejdzie do środka.
  const [prev] = useState(() => (typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null))
  useEffect(() => {
    // Pole z autoFocus już ma fokus — nie zabieramy go przyciskowi głównemu.
    if (!ref.current?.contains(document.activeElement)) {
      const first = ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current?.querySelector<HTMLElement>('.dialog-f .btn.primary, .dialog-f .btn')
      first?.focus()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); zamknij.current() }
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]')].filter(x => !x.hasAttribute('disabled'))
        if (!f.length) return
        const i = f.indexOf(document.activeElement as HTMLElement)
        if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus() }
        else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus() }
      }
    }
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('keydown', key, true); prev?.focus?.() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const id = labelledBy ?? 'dlg-title'
  return (
    <div className="dialog-wrap" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className={`dialog${wide ? ' wide' : ''}${xl ? ' xl' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id}>
        <div className="dialog-h">{icon}<h2 id={id}>{title}</h2><button className="btn ghost icon x" onClick={onClose} aria-label="Zamknij (Esc)"><X size={18} /></button></div>
        <div className="dialog-b">{children}</div>
        {footer && <div className="dialog-f">{footer}</div>}
      </div>
    </div>
  )
}

// ─── Powiadomienia ────────────────────────────────────────────────────────
export function Toasts({ items, dismiss }: { items: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map(t => (
        <div key={t.id} className="toast">
          {t.kind === 'warn' ? <AlertTriangle size={18} color="var(--warn)" /> : t.kind === 'info' ? <Info size={18} color="var(--accent)" /> : <CheckCircle2 size={18} color="var(--ok)" />}
          <div><div className="ti">{t.title}</div>{t.detail && <div className="td">{t.detail}</div>}</div>
          <button className="x" onClick={() => dismiss(t.id)} aria-label="Zamknij powiadomienie"><X size={16} /></button>
        </div>
      ))}
    </div>
  )
}

// ─── Podpowiedzi: atrybut data-tip na dowolnym elemencie ──────────────────
export function TooltipLayer() {
  const { appRef, scale } = useApp()
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let timer = 0
    const show = (e: Event) => {
      const el = (e.target as Element)?.closest?.('[data-tip]')
      window.clearTimeout(timer)
      if (!el) { setTip(null); return }
      timer = window.setTimeout(() => {
        const r = relRect(el, appRef.current, scale)
        setTip({ text: el.getAttribute('data-tip') ?? '', left: r.left, top: r.bottom + 6 })
      }, 380)
    }
    const hide = () => { window.clearTimeout(timer); setTip(null) }
    document.addEventListener('mouseover', show)
    document.addEventListener('focusin', show)
    document.addEventListener('mousedown', hide)
    document.addEventListener('keydown', hide)
    return () => { document.removeEventListener('mouseover', show); document.removeEventListener('focusin', show); document.removeEventListener('mousedown', hide); document.removeEventListener('keydown', hide) }
  }, [appRef, scale])
  useLayoutEffect(() => {
    if (!tip || !ref.current) return
    const w = ref.current.offsetWidth, h = ref.current.offsetHeight
    const appW = (appRef.current?.getBoundingClientRect().width ?? window.innerWidth) / scale
    const appH = (appRef.current?.getBoundingClientRect().height ?? window.innerHeight) / scale
    const left = Math.max(8, Math.min(tip.left, appW - w - 8))
    const top = tip.top + h > appH - 8 ? tip.top - h - 30 : tip.top
    if (left !== tip.left || top !== tip.top) setTip({ ...tip, left, top })
  }, [tip, appRef, scale])
  if (!tip?.text) return null
  return <div ref={ref} className="tip" role="tooltip" style={{ left: tip.left, top: tip.top, whiteSpace: 'pre-line' }}>{tip.text}</div>
}


// ─── Pasek narzędzi modułu ────────────────────────────────────────────────
/**
 * Polecenie istnieje raz: ten sam obiekt trafia na pasek narzędzi modułu,
 * do menu modułu w pasku menu i pod skrót klawiszowy.
 */
export interface Cmd {
  id: string
  label: string
  icon?: React.ReactNode
  kbd?: string
  run?: () => void
  disabled?: boolean
  tip?: string
  primary?: boolean
  /** Etykieta chowa się przy gęstości kompaktowej (zostaje ikona z podpowiedzią). */
  opt?: boolean
  menu?: MenuItem[]
  group: number
  /** Tylko w menu, nie na pasku. */
  menuOnly?: boolean
  danger?: boolean
  /** Klik w zablokowane polecenie — np. formularz przenosi kursor do pierwszego brakującego pola. */
  onDisabledClick?: () => void
}

/**
 * `showKbd` — skróty widoczne na przyciskach (formularze pisane z klawiatury);
 * pozostałe paski pokazują skrót tylko w dymku.
 */
export function CommandBar({ title, count, icon, cmds, right, showKbd, widoki }: { title: string; count?: React.ReactNode; icon?: React.ReactNode; cmds: Cmd[]; right?: React.ReactNode; showKbd?: boolean; /** Przełącznik widoków modułu, zaraz za tytułem. */ widoki?: React.ReactNode }) {
  const [open, setOpen] = useState<{ id: string; el: Element } | null>(null)
  const { prosty } = useApp()
  // Widok prosty: na pasku tylko główne polecenia; reszta zostaje w menu modułu i pod skrótami.
  const visible = cmds.filter(c => !c.menuOnly && !(prosty && c.opt))
  return (
    <div className="cmdbar" role="toolbar" aria-label={`Polecenia: ${title}`}>
      <div className="cmd-title">{icon}<h1>{title}</h1>{count !== undefined && <small>{count}</small>}</div>
      {widoki}
      {visible.map((c, i) => (
        <React.Fragment key={c.id}>
          {i > 0 && visible[i - 1].group !== c.group && <span className="cmd-sep" />}
          <button className={`cmd${c.primary ? ' primary' : ''}`} aria-disabled={c.disabled || undefined}
            data-tip={c.disabled ? `${c.label}: ${c.tip ?? 'wybierz pozycję na liście'}` : [c.opt ? c.label : null, c.tip, showKbd ? null : c.kbd].filter(Boolean).join(' · ') || undefined}
            aria-haspopup={c.menu ? 'menu' : undefined} aria-label={c.label}
            aria-keyshortcuts={showKbd && c.kbd ? c.kbd.replace(/Ctrl/g, 'Control') : undefined}
            onClick={e => { if (c.disabled) { c.onDisabledClick?.(); return } if (c.menu) { const el = e.currentTarget; setOpen(o => o?.id === c.id ? null : { id: c.id, el }) } else c.run?.() }}>
            {c.icon}<span className={`lbl${c.opt ? ' opt' : ''}`}>{c.label}</span>{showKbd && c.kbd && <span className="kbd" aria-hidden="true">{c.kbd}</span>}{c.menu && <ChevronDownSmall />}
          </button>
        </React.Fragment>
      ))}
      <span className="cmd-grow" />
      {right}
      {open && <Menu anchor={open.el} items={cmds.find(c => c.id === open.id)?.menu ?? []} onClose={() => setOpen(null)} />}
    </div>
  )
}
const ChevronDownSmall = () => <svg className="chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
