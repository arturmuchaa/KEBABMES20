import React, { useEffect, useRef } from 'react'
import { BarChart3, Boxes, Building2, CalendarDays, ClipboardList, FileText, Home, LogOut, Package, Scale, Search, ShoppingCart, Truck, Users, Wallet, Warehouse, X } from 'lucide-react'
import { useAuth } from '@/features/auth/AuthContext'
import { Logo } from '../brand/Logo'

/** Menu telefonu (właściciel 25.12.2026): te same działy co po lewej w biurze, wszystko w jednym miejscu. */
export const MENU = [
  { dzial: '', poz: [{ ekran: 'dzis', nazwa: 'Pulpit zakładu', Ikona: Home }] },
  { dzial: 'Sprzedaż', poz: [
    { ekran: 'zamowienia', nazwa: 'Zamówienia', Ikona: ShoppingCart }, { ekran: 'wyjazdy', nazwa: 'Wyjazdy', Ikona: Truck },
    { ekran: 'dokumenty', nazwa: 'Dokumenty', Ikona: FileText }, { ekran: 'klienci', nazwa: 'Klienci', Ikona: Building2 },
    { ekran: 'rozrachunki', nazwa: 'Rozrachunki', Ikona: Wallet }] },
  { dzial: 'Produkcja', poz: [{ ekran: 'plan', nazwa: 'Planowanie', Ikona: CalendarDays }, { ekran: 'rozbior', nazwa: 'Rozbiór', Ikona: Scale }] },
  { dzial: 'Magazyn', poz: [
    { ekran: 'magazyn', nazwa: 'Wyrób gotowy', Ikona: Package }, { ekran: 'surowiec', nazwa: 'Surowiec', Ikona: Warehouse },
    { ekran: 'opakowania', nazwa: 'Opakowania i przyprawy', Ikona: Boxes }, { ekran: 'przyjecia', nazwa: 'Przyjęcia dostaw', Ikona: ClipboardList }] },
  { dzial: 'Zakład', poz: [{ ekran: 'pracownicy', nazwa: 'Pracownicy', Ikona: Users }, { ekran: 'sledzenie', nazwa: 'Śledzenie partii', Ikona: Search }] },
  { dzial: 'Raporty', poz: [{ ekran: 'sprzedaz', nazwa: 'Produkcja i sprzedaż', Ikona: BarChart3 }] },
] as const
export const EKRANY_MENU: Record<string, string> = Object.fromEntries(MENU.flatMap(d => d.poz.map(p => [p.ekran, p.nazwa])))

/** Wejście w menu dokłada krok do historii, więc „wstecz” w telefonie tylko je zamyka. */
export const otworzMenu = () => history.pushState({ menu: 1 }, '')

export function Menu({ ekran, onClose }: { ekran: string; onClose: () => void }) {
  const { user, logout } = useAuth()
  const panel = useRef<HTMLDivElement>(null), dotyk = useRef<{ x: number; y: number } | null>(null)
  const zamknij = () => history.back()
  useEffect(() => {
    const wroc = document.activeElement as HTMLElement | null, tlo = document.body.style.overflow
    panel.current?.focus(); document.body.style.overflow = 'hidden'
    const klaw = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { history.back(); return }
      if (e.key !== 'Tab') return
      const f = [...panel.current!.querySelectorAll<HTMLElement>('a, button')], a = document.activeElement
      if (e.shiftKey && (a === f[0] || a === panel.current)) { e.preventDefault(); f[f.length - 1].focus() } else if (!e.shiftKey && a === f[f.length - 1]) { e.preventDefault(); f[0].focus() }
    }
    window.addEventListener('popstate', onClose); document.addEventListener('keydown', klaw)
    return () => { window.removeEventListener('popstate', onClose); document.removeEventListener('keydown', klaw); document.body.style.overflow = tlo; wroc?.focus?.() }
  }, [onClose])
  // Wybór podmienia krok menu, żeby „wstecz” wracało do poprzedniego ekranu, a nie do otwartego menu.
  const idz = (e: React.MouseEvent, cel: string) => {
    e.preventDefault()
    if (cel === ekran && location.hash === `#/${cel}`) { zamknij(); return }
    onClose(); location.replace(`#/${cel}`)
  }
  return <div className="t-menu-tlo" onClick={e => { if (e.target === e.currentTarget) zamknij() }}
    onTouchStart={e => { dotyk.current = { x: e.touches[0].clientX, y: e.touches[0].clientY } }}
    onTouchEnd={e => { const s = dotyk.current, k = e.changedTouches[0]; dotyk.current = null; if (s && s.x - k.clientX > 60 && Math.abs(s.y - k.clientY) < 50) zamknij() }}>
    <div ref={panel} className="t-menu" role="dialog" aria-modal="true" aria-label="Menu" tabIndex={-1}>
      <div className="t-menu-g"><Logo height={22} /><button type="button" className="t-ikona" aria-label="Zamknij menu" onClick={zamknij}><X size={20} /></button></div>
      <nav aria-label="Działy">{MENU.map(d => <section key={d.dzial || 'start'} aria-label={d.dzial || undefined}>{d.dzial && <h2>{d.dzial}</h2>}
        {d.poz.map(({ ekran: cel, nazwa, Ikona }) => <a key={cel} href={`#/${cel}`} aria-current={cel === ekran ? 'page' : undefined} onClick={e => idz(e, cel)}><Ikona size={18} aria-hidden="true" />{nazwa}</a>)}</section>)}</nav>
      <div className="t-menu-d"><span>{user?.name || 'Konto biura'}</span>
        <button type="button" onClick={() => void logout()}><LogOut size={17} aria-hidden="true" />Wyloguj</button></div>
    </div></div>
}
