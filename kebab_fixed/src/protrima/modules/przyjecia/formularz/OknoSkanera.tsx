import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, RefreshCw, ScanLine, Search } from 'lucide-react'
import { Dialog } from '../../../shell/context'
import { FlagIcon } from '../../../ui/Glyphs'
import { Kolko } from '../../../ui/Praca'
import { errorText } from '@/lib/desktopScanner'
import { skaner, type Skaner, type UstawieniaSkanera } from '@/lib/skaner'

/** Kopiuje przebieg ostatniego skanu — jedyny ślad, z którego widać przyczynę na odległość. */
export function KopiujPrzebieg() {
  const [ok, setOk] = useState(false)
  const kopiuj = async () => {
    try { await navigator.clipboard.writeText(await skaner.dziennik()); setOk(true) } catch { setOk(false) }
  }
  return <button className="btn sm ghost" onClick={() => void kopiuj()}>{ok ? <Check size={14} /> : <Copy size={14} />}{ok ? 'Skopiowano' : 'Kopiuj opis błędu'}</button>
}

/** Kroki na ekranie bizhuba C458 (instrukcja Konica Minolta). Nie przez przeglądarkę: strona drukarki używa XSLT, które Chrome usunął. */
function JakWlaczyc() {
  return (
    <ol>
      <li>Na ekranie drukarki naciśnij <b>Narzędzia</b> (Utility), potem <b>Ustawienia administratora</b> (Administrator Settings) i podaj hasło administratora.</li>
      <li>Wejdź w <b>Ustawienia sieci</b> (Network Settings), <b>Ustawienia DPWS</b> (DPWS Settings), <b>Ustawienia skanera</b> (Scanner Settings).</li>
      <li>Wybierz <b>WŁ.</b> (ON) i zatwierdź <b>OK</b>. Jeśli drukarka o to poprosi, wyłącz ją i włącz.</li>
      <li>Wróć tutaj i naciśnij „Szukaj ponownie”.</li>
    </ol>
  )
}

/**
 * Wybór skanera na tym komputerze. Szuka od razu po otwarciu. Drukarka, która
 * odpowiada, ale ma wyłączone skanowanie z komputera, też jest na liście —
 * z instrukcją, co w niej włączyć; samo „nie znaleziono” byłoby zgadywanką.
 */
export function OknoSkanera({ ustawienia, zaraz, onWybrano, onClose }: {
  ustawienia: UstawieniaSkanera
  /** Okno otwarte przyciskiem „Skanuj HDI” — po wyborze skan rusza od razu. */
  zaraz: boolean
  onWybrano: (u: UstawieniaSkanera) => void
  onClose: () => void
}) {
  const [szuka, setSzuka] = useState(false)
  const [lista, setLista] = useState<Skaner[] | null>(null)
  const [ip, setIp] = useState('')
  const [blad, setBlad] = useState<string | null>(null)
  const zyje = useRef(true)
  const wToku = useRef(false)

  const szukaj = useCallback(async (adres?: string) => {
    wToku.current = true; setSzuka(true); setBlad(null)
    try { const l = await skaner.szukaj(adres); if (zyje.current) setLista(l) }
    catch (e) { if (zyje.current) { setLista(null); setBlad(errorText(e)) } }
    finally { wToku.current = false; if (zyje.current) setSzuka(false) }
  }, [])
  useEffect(() => { zyje.current = true; void szukaj(); return () => {
    zyje.current = false
    // Tylko trwające szukanie: „przerwij” po wyborze skanera zatrzymałoby skan, który właśnie rusza.
    if (wToku.current) void skaner.przerwij()
  } }, [szukaj])

  const zapisz = async (u: UstawieniaSkanera) => {
    try { await skaner.zapisz(u); onWybrano(u) } catch (e) { setBlad(errorText(e)) }
  }
  const obecny = ustawienia.sposob === 'siec' ? ustawienia.skaner : null
  const wylaczone = lista?.filter(s => !s.adres) ?? []
  const gotowe = lista?.filter(s => s.adres) ?? []

  return (
    <Dialog title="Skaner w biurze" icon={<ScanLine size={20} />} onClose={onClose}
      footer={<>
        <button className="btn ghost" style={{ marginRight: 'auto' }} onClick={() => void zapisz({ ...ustawienia, sposob: 'naps' })}>{zaraz ? 'Skanuj przez NAPS2' : 'Używaj NAPS2'}</button>
        <button className="btn" onClick={onClose}>Zamknij</button>
      </>}>
      {(obecny || ustawienia.sposob === 'naps') && <p className="muted sk-teraz">Teraz: <b>{obecny ? `${obecny.nazwa} (${obecny.ip})` : 'NAPS2'}</b></p>}
      {szuka && <div className="sk-stan" role="status"><Kolko maly />Szukam skanera w sieci…</div>}
      {!szuka && gotowe.length > 0 && <ul className="sk-lista">{gotowe.map(s => (
        <li key={s.id || s.adres}><span><b>{s.nazwa}</b><span className="sub">{s.ip}</span></span>
          <button className="btn primary" onClick={() => void zapisz({ sposob: 'siec', skaner: s })}>{zaraz ? 'Wybierz i skanuj' : 'Wybierz'}</button></li>
      ))}</ul>}
      {!szuka && gotowe.length === 0 && wylaczone.map(s => (
        <div key={s.id || s.ip} className="sk-wlacz">
          <p><b>{s.nazwa}</b> ({s.ip}) odpowiada, ale ma wyłączone skanowanie z komputera. Włącza się je raz:</p>
          <JakWlaczyc />
        </div>
      ))}
      {!szuka && lista?.length === 0 && <div className="sk-wlacz">
        <p><b>Drukarka nie odpowiada na pytanie o skanowanie.</b> Jeśli jest włączona i drukuje, to najpewniej ma wyłączone skanowanie z komputera (fabrycznie jest wyłączone). Włącza się je raz, na ekranie drukarki:</p>
        <JakWlaczyc />
        <p className="muted">Zanim to zrobisz, skanuj przez NAPS2: przycisk na dole po lewej.</p>
      </div>}
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      <form className="sk-ip" onSubmit={e => { e.preventDefault(); void szukaj(ip) }}>
        <label className="fld"><span className="label">Adres IP drukarki</span>
          <input className="field code" value={ip} onChange={e => setIp(e.target.value)} placeholder="np. 192.168.1.50" inputMode="decimal" /></label>
        <button className="btn" type="submit" disabled={szuka}>{ip.trim() ? <Search size={15} /> : <RefreshCw size={15} />}{ip.trim() ? 'Sprawdź adres' : 'Szukaj ponownie'}</button>
        {!szuka && gotowe.length === 0 && <KopiujPrzebieg />}
      </form>
    </Dialog>
  )
}
