import React, { useCallback, useEffect, useState } from 'react'
import { Search, X, LayoutGrid, Minus, Square, ChevronDown, PanelLeftClose, PanelLeftOpen, ExternalLink, type LucideIcon } from 'lucide-react'
import { NAV_DZIALY, dzialModulu, moduleDef, wProtrima, type NavDzial } from './modules'
import { Menu, useApp, type MenuItem } from './context'
import { useAuth } from '@/features/auth/AuthContext'
import { useOrders } from '../data/store'
import { ProbaZnacznik } from '../kopia'
import { jestTauri, okno } from '../okno'
import { Logo } from '../brand/Logo'
import { PROBA } from '../proba'
import { useFirma } from '../zaklad/firma'

export interface WTab { id: string; kind: 'module' | 'order' | 'new-order' | 'edit-order' | 'wz' | 'split' | 'new-reception' | 'edit-reception' | 'wz-stock' | 'kurs' | 'wyjazd-sztuk'; key: string; title: string; icon?: LucideIcon }
export interface MenuDef { key: string; label: string; access: string; items: MenuItem[] }


// ─── Pas 1: pasek tytułu — znak, szukaj, konto, przyciski okna ──────────────
// Menu stoi w osobnym pasku POD znakiem (właściciel 30.10.2026: „tak jak było”).
export function TitleBar({ onPalette, onLogout, onZmienHaslo }: { onPalette: () => void; onLogout: () => void; onZmienHaslo?: () => void }) {
  const { user } = useAuth()
  const [menu, setMenu] = useState<Element | null>(null)
  const name = user?.name ?? '—'
  const initials = name.split(/\s+/).map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()
  // data-tauri-drag-region: pas tytułu przesuwa okno bez ramki; przyciski i pola go nie dziedziczą.
  return (
    <header className="titlebar" data-tauri-drag-region onDoubleClick={e => { if (e.target === e.currentTarget) okno('toggleMaximize') }}>
      <div className="tb-brand" data-tauri-drag-region data-tip="PROTRIMA — Production under control">
        <Logo height={26} />
        <span className="mes" data-tauri-drag-region>MES</span>
        <ProbaZnacznik compact />
      </div>
      <div className="tb-center" data-tauri-drag-region>
        <button className="search-trigger" onClick={onPalette} aria-label="Szukaj lub wykonaj polecenie (Ctrl+K)">
          <Search size={15} /><span>Szukaj zamówienia, klienta, partii wyrobu, polecenia…</span><span className="kbd">Ctrl K</span>
        </button>
      </div>
      <div className="tb-right">
        <button className="tb-btn" data-tip={`Zalogowano: ${name}`} aria-label="Konto użytkownika" aria-haspopup="menu" onClick={e => { const t = e.currentTarget; setMenu(m => m === t ? null : t) }}>
          <span className="avatar">{initials || '?'}</span><span className="who hide-m"><b>{name}</b><small>{user?.role === 'admin' ? 'Administrator' : 'Biuro'}</small></span><ChevronDown size={14} />
        </button>
        {menu && <Menu anchor={menu} align="right" onClose={() => setMenu(null)} items={[{ header: name }, ...(onZmienHaslo ? [{ label: 'Zmień hasło…', onSelect: onZmienHaslo }] : []), { sep: true }, { label: 'Wyloguj', onSelect: onLogout }]} />}
        {jestTauri() && <div className="win" aria-label="Przyciski okna">
          <button onClick={() => okno('minimize')} aria-label="Minimalizuj" data-tip="Minimalizuj"><Minus size={16} /></button>
          <button onClick={() => okno('toggleMaximize')} aria-label="Maksymalizuj" data-tip="Maksymalizuj"><Square size={13} /></button>
          <button className="x" onClick={() => okno('close')} aria-label="Zamknij" data-tip="Zamknij"><X size={17} /></button>
        </div>}
      </div>
    </header>
  )
}

/** Podkreśla literę skrótu Alt w etykiecie menu (widoczne po wciśnięciu Alt). */
function accessLabel(label: string, access: string) {
  const i = label.toLowerCase().indexOf(access.toLowerCase())
  if (i < 0) return label
  return <>{label.slice(0, i)}<u>{label[i]}</u>{label.slice(i + 1)}</>
}

// ─── Pas 2: menu ──────────────────────────────────────────────────────────
export function MenuBar({ menus }: { menus: MenuDef[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const [altHeld, setAltHeld] = useState(false)
  const btns = React.useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    let altAlone = false
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && !e.ctrlKey) { altAlone = true; setAltHeld(true); return }
      altAlone = false
      // Alt + litera otwiera menu (AltGr = Ctrl+Alt zostaje dla polskich znaków)
      if (e.altKey && !e.ctrlKey && /^[a-z]$/i.test(e.key)) {
        const i = menus.findIndex(m => m.access.toLowerCase() === e.key.toLowerCase())
        if (i >= 0) { e.preventDefault(); setOpen(i) }
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        setAltHeld(false)
        if (altAlone && !document.querySelector('.dialog-wrap, .overlay')) { e.preventDefault(); btns.current[0]?.focus() }
        altAlone = false
      }
    }
    const blur = () => setAltHeld(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur) }
  }, [menus])

  const move = useCallback((d: number) => setOpen(o => o === null ? null : (o + d + menus.length) % menus.length), [menus.length])

  return (
    <nav className={`menubar${altHeld ? ' alt-held' : ''}`} role="menubar" aria-label="Menu główne">
      {menus.map((m, i) => (
        <button key={m.key} ref={el => { btns.current[i] = el }} role="menuitem" className="mb-item" aria-haspopup="menu" aria-expanded={open === i}
          onClick={() => setOpen(o => o === i ? null : i)} onMouseEnter={() => { if (open !== null && open !== i) setOpen(i) }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(i) }
            if (e.key === 'ArrowRight') { e.preventDefault(); btns.current[(i + 1) % menus.length]?.focus() }
            if (e.key === 'ArrowLeft') { e.preventDefault(); btns.current[(i - 1 + menus.length) % menus.length]?.focus() }
          }}>
          {accessLabel(m.label, m.access)}
        </button>
      ))}
      {open !== null && btns.current[open] && (
        <Menu key={open} anchor={btns.current[open]!} items={menus[open].items} onClose={() => setOpen(null)} onLeft={() => move(-1)} onRight={() => move(1)} />
      )}
    </nav>
  )
}

// ─── Pas 3: klasyczny pasek narzędzi ──────────────────────────────────────
export interface ToolItem {
  id: string
  label?: string
  icon?: React.ReactNode
  kbd?: string
  tip?: string
  run?: () => void
  /** Menu rozwijane; z `split` główny przycisk wykonuje `run`, strzałka otwiera menu. */
  menu?: MenuItem[]
  split?: boolean
  primary?: boolean
  disabled?: boolean
  sep?: boolean
  grow?: boolean
}

export function MainToolbar({ items }: { items: ToolItem[] }) {
  const [open, setOpen] = useState<{ id: string; el: Element } | null>(null)
  const toggle = (id: string, el: Element) => setOpen(o => o?.id === id ? null : { id, el })
  return (
    <div className="toolbar-main" role="toolbar" aria-label="Pasek narzędzi">
      {items.map(it => {
        if (it.sep) return <span key={it.id} className="tool-sep" />
        if (it.grow) return <span key={it.id} className="tool-grow" />
        const tip = [it.tip ?? it.label, it.kbd].filter(Boolean).join(' · ')
        const cls = `tbtn${it.primary ? ' primary' : ''}`
        if (it.split && it.menu) return (
          <span key={it.id} className="tsplit">
            <button className={cls} onClick={it.run} data-tip={tip} aria-label={it.label}>{it.icon}<span className="lbl">{it.label}</span></button>
            <button className={`${cls} arrow`} aria-label={`${it.label}: więcej`} aria-haspopup="menu" onClick={e => toggle(it.id, e.currentTarget)} data-tip="Więcej opcji"><ChevronDown size={14} /></button>
          </span>
        )
        return (
          <button key={it.id} className={cls} aria-disabled={it.disabled || undefined} data-tip={tip} aria-label={it.label} aria-haspopup={it.menu ? 'menu' : undefined}
            onClick={e => { if (it.disabled) return; if (it.menu) toggle(it.id, e.currentTarget); else it.run?.() }}>
            {it.icon}{it.label && <span className="lbl">{it.label}</span>}{it.menu && <ChevronDown size={14} className="chev" />}
          </button>
        )
      })}
      {open && <Menu anchor={open.el} align={items.findIndex(i => i.id === open.id) > items.findIndex(i => i.grow) && items.some(i => i.grow) ? 'right' : 'left'}
        items={items.find(i => i.id === open.id)?.menu ?? []} onClose={() => setOpen(null)} />}
    </div>
  )
}

// ─── Karty okien ──────────────────────────────────────────────────────────
export function TabStrip({ tabs, active, onActivate, onClose, onMenu }: { tabs: WTab[]; active: string; onActivate: (id: string) => void; onClose: (id: string) => void; onMenu?: (id: string, el: Element) => void }) {
  return (
    <div className="tabstrip" role="tablist" aria-label="Otwarte okna">
      {tabs.map((t, i) => {
        const Icon = t.icon
        const closable = t.id !== 'pulpit'
        return (
          <div key={t.id} role="tab" tabIndex={0} aria-selected={t.id === active} className={`wtab${closable ? '' : ' pinned'}`}
            onClick={() => onActivate(t.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') onActivate(t.id) }}
            onAuxClick={e => { if (e.button === 1 && closable) onClose(t.id) }}
            onContextMenu={e => { if (!onMenu) return; e.preventDefault(); onMenu(t.id, e.currentTarget) }}
            data-tip={`${t.title}${i < 9 ? `  ·  Ctrl+${i + 1}` : ''}${closable ? '\nZamknij: Ctrl+W lub środkowy przycisk' : ''}\nPrawy przycisk: zamknij pozostałe / wszystkie`}>
            {Icon && <Icon size={15} />}
            <span className="t">{t.title}</span>
            {closable && <button className="close" aria-label={`Zamknij ${t.title}`} onClick={e => { e.stopPropagation(); onClose(t.id) }}><X size={13} /></button>}
          </div>
        )
      })}
    </div>
  )
}

// ─── Nawigacja ────────────────────────────────────────────────────────────
export function Nav({ current, onOpen, badges, collapsed, onToggle }: {
  current: string; onOpen: (key: string) => void; badges: Record<string, { n: number; level: 'crit' | 'warn' }>; collapsed: boolean; onToggle: () => void
}) {
  const biezacy = dzialModulu(current)?.label ?? null
  // Rozwinięty jest jeden dział: ten, w którym się pracuje, albo ten kliknięty. Przejście do innego działu przestawia.
  const [otwarty, setOtwarty] = useState<string | null>(biezacy)
  useEffect(() => { if (biezacy) setOtwarty(biezacy) }, [biezacy, current])
  const [wysuwka, setWysuwka] = useState<{ d: NavDzial; el: Element } | null>(null)
  const zamknijWysuwke = useCallback(() => setWysuwka(null), [])
  useEffect(() => { if (!collapsed) setWysuwka(null) }, [collapsed])

  const licznik = (keys: string[]) => {
    const b = keys.map(k => badges[k]).filter(Boolean)
    return b.length ? <span className={`badge ${b.some(x => x.level === 'crit') ? 'crit' : 'warn'}`}>{b.reduce((s, x) => s + x.n, 0)}</span> : null
  }
  const stary = 'Na razie w starym MES — PROTRIMA przejmie później'
  const znakStary = <ExternalLink className="ext-ico" size={12} aria-label="w starym MES" />

  const dzial = (d: NavDzial) => {
    const Icon = d.icon
    const tu = d.label === biezacy
    if (d.keys.length === 1) {
      const k = d.keys[0], jest = wProtrima(k)
      return (
        <button key={d.label} className={`nav-item${jest ? '' : ' ext'}`} aria-label={collapsed ? d.label : undefined} aria-current={current === k ? 'page' : undefined} onClick={() => onOpen(k)}
          data-tip={[collapsed && d.label, !jest && stary].filter(Boolean).join('\n') || undefined}>
          <Icon size={17} /><span className="t">{d.label}</span>{licznik(d.keys) ?? (!jest && znakStary)}
        </button>
      )
    }
    const rozwiniety = !collapsed && otwarty === d.label
    return (
      <div key={d.label} className={`nav-dzial${rozwiniety ? ' otw' : ''}`}>
        <button className={`nav-item${tu ? ' tu' : ''}`} aria-label={collapsed ? d.label : undefined} aria-expanded={collapsed ? wysuwka?.d === d : rozwiniety} aria-haspopup={collapsed ? 'menu' : undefined}
          data-tip={collapsed && !wysuwka ? d.label : undefined}
          onClick={e => { const el = e.currentTarget; if (collapsed) setWysuwka(w => w?.d === d ? null : { d, el }); else setOtwarty(o => o === d.label ? null : d.label) }}>
          <Icon size={17} /><span className="t">{d.label}</span>{!rozwiniety && licznik(d.keys)}<ChevronDown className="nav-strz" size={14} aria-hidden="true" />
        </button>
        {rozwiniety && <div className="nav-pod" role="group" aria-label={d.label}>
          {d.keys.map(k => {
            const jest = wProtrima(k)
            return (
              <button key={k} className={`nav-item${jest ? '' : ' ext'}`} aria-current={current === k ? 'page' : undefined} onClick={() => onOpen(k)} data-tip={jest ? undefined : stary}>
                <span className="t">{moduleDef(k)!.label}</span>{licznik([k]) ?? (!jest && znakStary)}
              </button>
            )
          })}
        </div>}
      </div>
    )
  }
  return (
    <aside className="nav" aria-label="Moduły">
      <div className="nav-scroll">
        <button className="nav-item" aria-label={collapsed ? 'Pulpit zakładu' : undefined} aria-current={current === 'pulpit' ? 'page' : undefined} onClick={() => onOpen('pulpit')} data-tip={collapsed ? 'Pulpit zakładu' : undefined}>
          <LayoutGrid size={17} /><span className="t">Pulpit zakładu</span>
        </button>
        {NAV_DZIALY.map(dzial)}
      </div>
      {wysuwka && <Menu key={wysuwka.d.label} anchor={wysuwka.el} align="bok" onClose={zamknijWysuwke} items={[{ header: wysuwka.d.label },
        ...wysuwka.d.keys.map((k): MenuItem => { const m = moduleDef(k)!, Icon = m.icon; return { label: m.label, icon: <Icon size={15} />, tip: wProtrima(k) ? undefined : stary, onSelect: () => onOpen(k) } })]} />}
      {PROBA
        ? <div className="nav-plant" data-tip="Dane z KOPII bazy produkcji — zmiany nie trafiają do prawdziwego MES">
            <div className="l1"><i /><span>Serwer próby</span></div>
            <div className="l2">kopia bazy, :8090</div>
          </div>
        : <ZakladNav />}
      <button className="nav-toggle" onClick={onToggle} data-tip={collapsed ? 'Rozwiń panel (Ctrl+B)' : 'Zwiń panel (Ctrl+B)'} aria-label={collapsed ? 'Rozwiń panel nawigacji' : 'Zwiń panel nawigacji'}>
        {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}<span className="t">Zwiń panel</span>
      </button>
    </aside>
  )
}

// ─── Pasek stanu ──────────────────────────────────────────────────────────
export function StatusBar({ ctx, density, onDensity, nowaWersja, onNowaWersja }: {
  ctx: React.ReactNode; density: 'comfortable' | 'compact'; onDensity: () => void
  /** Wersja PROTRIMA czekająca na serwerze — instalacja na żądanie (restart). */
  nowaWersja?: string | null; onNowaWersja?: () => void
}) {
  return (
    <footer className="statusbar">
      <ProbaZnacznik />
      <Polaczenie />
      <span className="sep" />
      <span className="ctx">{ctx}</span>
      <span className="right">
        <Stamp />
        <button className="hint" onClick={onDensity} data-tip="Gęstość dobierana do rozdzielczości. Kliknij, aby przełączyć ręcznie.">Gęstość: <b style={{ color: 'var(--ink-2)', fontWeight: 600 }}>{density === 'compact' ? 'kompaktowa' : 'komfortowa'}</b></button>
        {nowaWersja && <button className="hint sb-nowa" onClick={onNowaWersja} data-tip="Kliknij, aby zainstalować teraz. Bez tego zainstaluje się przy następnym uruchomieniu.">Nowa wersja <b>{nowaWersja}</b></button>}
        <span className="hide-m">PROTRIMA {__PROTRIMA_VERSION__}{PROBA ? ' · próba' : ''}</span>
      </span>
    </footer>
  )
}

declare const __PROTRIMA_VERSION__: string

/** Produkcja: nazwa zakładu z serwera (ustawienia firmy) zamiast „serwer próby”. */
function ZakladNav() {
  const firma = useFirma()
  const { error } = useOrders()
  return (
    <div className="nav-plant" data-tip={error ? `Brak połączenia z serwerem: ${error}` : 'Serwer zakładu — ta sama baza co stary MES'}>
      <div className="l1"><i style={error ? { background: 'var(--crit)' } : undefined} /><span>{firma?.name ? firma.name.split(/\s+/).slice(0, 3).join(' ') : 'Serwer zakładu'}</span></div>
      <div className="l2">{firma?.city || 'baza wspólna ze starym MES'}</div>
    </div>
  )
}

function Polaczenie() {
  const { error, loading, stamp } = useOrders()
  const stan = error ? 'err' : loading && !stamp ? 'wait' : 'ok'
  return (
    <span className={`conn hide-s ${stan}`} data-tip={error ? `Ostatnie pobranie się nie udało: ${error}` : `Dane z ${PROBA ? 'kopii bazy' : 'serwera zakładu'}, na żywo (F5 odświeża ręcznie)`}>
      <i />{error ? `Brak połączenia z serwerem${PROBA ? ' próby' : ''}` : loading && !stamp ? 'Łączenie…' : `Połączono z serwerem${PROBA ? ' próby' : ''}`}
    </span>
  )
}

function Stamp() {
  const { stamp, refresh } = useOrders()
  return <button className="hint" onClick={() => { refresh() }} data-tip="Odśwież teraz (F5). Dane odświeżają się same, na żywo.">{stamp ? `Stan na ${stamp.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : 'Pobieranie…'} ⟳</button>
}
