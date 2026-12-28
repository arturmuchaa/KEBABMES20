import React, { useCallback, useEffect, useState } from 'react'
import { CalendarDays, ChevronLeft, Home, LogOut, Menu as MenuIkona, Package, ShoppingCart, Truck } from 'lucide-react'
import { useAuth } from '@/features/auth/AuthContext'
import { Logo } from '../brand/Logo'
import { OrdersProvider, useOrders } from '../data/store'
import { Dzis } from './Dzis'
import { Kontekst, moznaWyjsc } from './Kontekst'
import { Masowanie } from './Masowanie'
import { DzienPlanu, Plan } from './Plan'
import { Produkcja } from './Produkcja'
import { OKRES_W_ADRESIE, Rozbior } from './Rozbior'
import { Dokumenty } from './Dokumenty'
import { Klienci } from './Klienci'
import { Magazyn, type EkranMagazynu } from './Magazyn'
import { EKRANY_MENU, Menu, otworzMenu } from './Menu'
import { Pracownicy } from './Pracownicy'
import { Przyjecia } from './Przyjecia'
import { Rozrachunki } from './Rozrachunki'
import { Sprzedaz } from './Sprzedaz'
import { SaldoKlienta } from './SaldoKlienta'
import { Sledzenie } from './Sledzenie'
import { ListaZamowien, Zamowienie } from './Zamowienia'
import { Wyjazd } from './Wyjazd'
import { Start } from './Start'
import { Wyjazdy } from './Wyjazdy'

/**
 * PROTRIMA na telefon (właściciel 24–25.12.2026): pulpit zakładu, menu wszystkich działów, planowanie i dokumenty do wyjazdu.
 * Zapisują ekrany `Wyjazd`, `Masowanie`, `Produkcja` i `DzienPlanu`, tą samą logiką co biuro.
 * Ekran wynika z adresu (#/…), więc „wstecz” w telefonie działa jak w każdej aplikacji.
 */
const ZAKLADKI = [
  { id: 'dzis', nazwa: 'Pulpit', Ikona: Home },
  { id: 'zamowienia', nazwa: 'Zamówienia', Ikona: ShoppingCart },
  { id: 'plan', nazwa: 'Plan', Ikona: CalendarDays },
  { id: 'wyjazdy', nazwa: 'Wyjazdy', Ikona: Truck },
  { id: 'magazyn', nazwa: 'Magazyn', Ikona: Package },
] as const
/** Ekrany otwierane z innych: dokąd wraca strzałka i tytuł. Reszta ekranów jest w menu. */
const PODEKRANY: Record<string, { z: string; t: string }> = { saldo: { z: 'rozrachunki', t: 'Klient' }, zamowienie: { z: 'zamowienia', t: 'Zamówienie' }, wyjazd: { z: 'wyjazdy', t: 'Dokumenty wyjazdu' },
  dzien: { z: 'plan', t: 'Plan dnia' }, masowanie: { z: 'plan', t: 'Plan masowania' }, produkcja: { z: 'plan', t: 'Plan produkcji' } }
/** Która zakładka świeci się przy ekranie z menu. */
const POD_ZAKLADKA: Record<string, string> = { surowiec: 'magazyn', opakowania: 'magazyn', przyjecia: 'magazyn', dokumenty: 'wyjazdy' }
/** Ekrany z przyciskiem zapisu na dole: bez zakładek, żeby dwa paski się nie dublowały. */
const BEZ_ZAKLADEK = ['wyjazd', 'masowanie', 'produkcja']

export function czytajAdres(hash: string): { ekran: string; id?: string } {
  const [ekran, id] = hash.replace(/^#\/?/, '').split('/')
  if ((ekran === 'zamowienie' || ekran === 'wyjazd' || ekran === 'saldo') && id) return { ekran, id: decodeURIComponent(id) }
  if (ekran === 'rozbior') return OKRES_W_ADRESIE.test(id ?? '') ? { ekran, id } : { ekran }
  if (['dzien', 'masowanie', 'produkcja'].includes(ekran)) return /^\d{4}-\d\d-\d\d$/.test(id ?? '') ? { ekran, id } : { ekran: 'plan' }
  return { ekran: Object.prototype.hasOwnProperty.call(EKRANY_MENU, ekran) ? ekran : 'dzis' }
}

function useAdres() {
  const [a, setA] = useState(() => czytajAdres(location.hash))
  useEffect(() => {
    const f = (e: HashChangeEvent) => {
      if (!moznaWyjsc()) { history.pushState(null, '', e.oldURL); return }
      setA(czytajAdres(location.hash)); window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  return a
}

export function Telefon() {
  const { loading } = useAuth()
  return <><Program /><Start laczy={loading} /></>
}

function Program() {
  const { user, loading } = useAuth()
  if (loading) return null
  if (!user || user.kind !== 'office') return <Logowanie blad={user ? 'To konto hali. Zaloguj się kontem biurowym.' : undefined} />
  if (user.must_change_password) return <div className="t-log"><Logo height={26} /><p>To konto czeka na własne hasło. Ustaw je najpierw w PROTRIMIE na komputerze.</p><Wyloguj /></div>
  return <OrdersProvider><Kontekst><Ekrany /></Kontekst></OrdersProvider>
}

function Wyloguj() {
  const { logout } = useAuth()
  return <button type="button" className="t-ikona" aria-label="Wyloguj" onClick={() => void logout()}><LogOut size={20} /></button>
}

function Ekrany() {
  const { ekran, id } = useAdres()
  const { error, stamp, byId } = useOrders()
  const [menu, setMenu] = useState(false), zamknijMenu = useCallback(() => setMenu(false), [])
  const pod = PODEKRANY[ekran], zakladka = POD_ZAKLADKA[ekran] ?? pod?.z ?? ekran
  const tytul = (ekran === 'zamowienie' && byId(id!)?.no) || pod?.t || EKRANY_MENU[ekran]
  return (
    <div className={`t-app${BEZ_ZAKLADEK.includes(ekran) ? ' bez-zakladek' : ''}`}>
      <header className="t-gora">
        {!pod && <button type="button" className="t-ikona" aria-label="Menu" aria-haspopup="dialog" aria-expanded={menu} onClick={() => { otworzMenu(); setMenu(true) }}><MenuIkona size={22} /></button>}
        {pod && <button type="button" className="t-ikona" aria-label="Wróć" onClick={() => { if (history.length > 1) history.back(); else location.hash = `#/${pod.z}` }}><ChevronLeft size={24} /></button>}
        {ekran === 'dzis' ? <h1 className="t-znak"><Logo height={21} /></h1> : <h1>{tytul}</h1>}
      </header>
      {error && <div className="t-blad" role="alert">Brak połączenia z serwerem.{stamp ? ` Widać stan z ${stamp.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}.` : ''}</div>}
      <main>
        {ekran === 'dzis' && <Dzis />}
        {ekran === 'zamowienia' && <ListaZamowien />}
        {ekran === 'zamowienie' && <Zamowienie id={id!} />}
        {ekran === 'wyjazdy' && <Wyjazdy />}
        {ekran === 'wyjazd' && <Wyjazd kursId={id!} />}
        {ekran === 'plan' && <Plan />}
        {ekran === 'rozbior' && <Rozbior id={id} />}
        {ekran === 'dzien' && <DzienPlanu dzien={id!} />}
        {ekran === 'masowanie' && <Masowanie key={id} dzien={id!} />}
        {ekran === 'produkcja' && <Produkcja key={id} dzien={id!} />}
        {(ekran === 'magazyn' || ekran === 'surowiec' || ekran === 'opakowania') && <Magazyn co={ekran as EkranMagazynu} />}
        {ekran === 'sprzedaz' && <Sprzedaz />}
        {ekran === 'przyjecia' && <Przyjecia />}
        {ekran === 'klienci' && <Klienci />}
        {ekran === 'pracownicy' && <Pracownicy />}
        {ekran === 'sledzenie' && <Sledzenie />}
        {ekran === 'rozrachunki' && <Rozrachunki />}
        {ekran === 'saldo' && <SaldoKlienta key={id} id={id!} />}
        {ekran === 'dokumenty' && <Dokumenty />}
      </main>
      {!BEZ_ZAKLADEK.includes(ekran) && <nav className="t-dol" aria-label="Ekrany">
        {ZAKLADKI.map(({ id: z, nazwa, Ikona }) => <a key={z} href={`#/${z}`} aria-current={z === zakladka ? 'page' : undefined}><Ikona size={20} aria-hidden="true" />{nazwa}</a>)}
      </nav>}
      {menu && <Menu ekran={ekran} onClose={zamknijMenu} />}
    </div>
  )
}

function Logowanie({ blad: start }: { blad?: string }) {
  const { loginOffice, logout, user } = useAuth()
  const [login, setLogin] = useState(''), [haslo, setHaslo] = useState('')
  const [blad, setBlad] = useState(start ?? ''), [busy, setBusy] = useState(false)
  const wyslij = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!login.trim() || !haslo) { setBlad('Wpisz login i hasło.'); return }
    setBusy(true); setBlad('')
    try {
      if (user) await logout()
      await loginOffice(login.trim(), haslo)
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      setBlad(/fetch|network|load failed/i.test(m) ? 'Brak połączenia z serwerem. Sprawdź internet w telefonie.' : /nieprawidłowe dane|401|unauthori/i.test(m) ? 'Zły login lub hasło.' : m)
    } finally { setBusy(false) }
  }
  return (
    <form className="t-log" onSubmit={wyslij}>
      <div className="t-log-karta"><div className="t-log-znak"><Logo height={26} /></div>
      <label>Login<input id="login" autoComplete="username" autoCapitalize="none" autoCorrect="off" value={login} onChange={e => setLogin(e.target.value)} /></label>
      <label>Hasło<input id="haslo" type="password" autoComplete="current-password" value={haslo} onChange={e => setHaslo(e.target.value)} /></label>
      {blad && <div className="t-blad" role="alert">{blad}</div>}
      <button type="submit" className="t-glowny" disabled={busy}>{busy ? 'Logowanie…' : 'Zaloguj'}</button></div>
    </form>
  )
}
