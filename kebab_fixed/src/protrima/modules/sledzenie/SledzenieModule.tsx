import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeft, FileText, FolderDown, Printer, Search, ShieldAlert, Timer, Truck } from 'lucide-react'
import { useApp, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletBloku } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { kartaDostawyApi, sledzenieApi, wycofanieApi, type KartaDostawy, type SledzenieTrafienie, type SledzenieWynik } from '@/lib/api'
import { KartaDostawyDialog } from './karta-dostawy/KartaDostawy'
import { Braki } from './Braki'
import { Wynik } from './Wynik'
import { RaportDialog } from './Raport'
import { TeczkaDialog } from './teczka/Teczka'
import './sledzenie.css'

export function SledzenieModule({ active, setCtx, setCmds }: { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const [q, setQ] = useState('')
  const [szukane, setSzukane] = useState('')
  const [trafienia, setTrafienia] = useState<SledzenieTrafienie[] | null>(null)
  const [wynik, setWynik] = useState<SledzenieWynik | null>(null)
  const [laduje, setLaduje] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const [raport, setRaport] = useState(false)
  const [teczka, setTeczka] = useState(false)
  const app = useApp()
  const [zakladam, setZakladam] = useState(false)
  const [karty, setKarty] = useState<KartaDostawy[] | null>(null)
  const [kartyLaduje, setKartyLaduje] = useState(false)
  /** Karta identyfikowalności dostawy: pełny przepływ każdego przyjęcia mięsa w śledzonej partii. */
  const kartaDostawy = async () => {
    if (!wynik) return
    setKartyLaduje(true)
    try {
      const ids = await kartaDostawyApi.dostawy(wynik.start.typ, wynik.start.klucz)
      if (!ids.length) { app.toast({ kind: 'warn', title: 'Brak przyjęcia mięsa dla tej partii', detail: 'Karta dostawy powstaje z przyjęcia surowca — tu nie ma czego pokazać.' }); return }
      setKarty(await Promise.all(ids.map(id => kartaDostawyApi.karta(id))))
    } catch (e) { setBlad(String((e as Error).message || e)) } finally { setKartyLaduje(false) }
  }
  const wycofaj = async (kind: 'wycofanie' | 'test') => {
    if (!wynik) return
    setZakladam(true)
    try {
      const s = await wycofanieApi.zaloz(wynik.start.typ, wynik.start.klucz, kind)
      sessionStorage.setItem('wycofanie:otworz', s.id)
      app.toast({ title: `Założono ${s.number}`, detail: kind === 'test' ? 'Licznik 4 h ruszył.' : 'Przejdź przez komunikat do odbiorców i potwierdzenia.', kind: 'info' })
      app.openModule('wycofanie')
    } catch (e) { setBlad(String((e as Error).message || e)) } finally { setZakladam(false) }
  }
  const poleRef = useRef<HTMLInputElement>(null)

  useEffect(() => { if (active) { setCmds(wynik ? [{ id: 'print', label: 'Raport do druku', icon: <Printer size={16} />, kbd: 'Ctrl+P', group: 1, run: () => setRaport(true) }] : []); setCtx(<span>Śledzenie partii{wynik ? <> · <b>{wynik.start.klucz}</b></> : null}</span>) } }, [active, wynik, setCmds, setCtx])
  useEffect(() => { if (active) poleRef.current?.focus() }, [active])

  const otworz = async (t: SledzenieTrafienie) => {
    setTrafienia(null); setLaduje(true); setBlad(null)
    try { setWynik(await sledzenieApi.wynik(t.typ, t.klucz)) } catch (e) { setBlad(String((e as Error).message || e)) } finally { setLaduje(false) }
  }
  const szukaj = async () => {
    const s = q.trim(); if (!s) return
    setSzukane(s); setWynik(null); setBlad(null); setLaduje(true)
    try {
      const t = await sledzenieApi.szukaj(s)
      if (t.length === 1) { await otworz(t[0]); return }
      setTrafienia(t); setLaduje(false)
    } catch (e) { setBlad(String((e as Error).message || e)); setLaduje(false) }
  }
  // „Karta partii” w Stanie surowca: numer czeka w pamięci sesji, moduł otwiera go od razu.
  useEffect(() => {
    if (!active) return
    const p = sessionStorage.getItem('sledzenie:partia')
    if (!p) return
    sessionStorage.removeItem('sledzenie:partia')
    setQ(p); setSzukane(p); setWynik(null)
    void otworz({ typ: 'wsad', klucz: p, opis: '' })
  }, [active]) // eslint-disable-line react-hooks/exhaustive-deps
  const naKlawiszu = (e: React.KeyboardEvent) => {
    if (e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); poleRef.current?.focus(); poleRef.current?.select() }
  }

  return (
    <div className="work sl-modul" onKeyDown={naKlawiszu}>
      <div className="sl-szukaj">
        <div className="field-wrap search sl-pole">
          <Search size={16} />
          <input ref={poleRef} className="field" value={q} onChange={e => setQ(e.target.value)} aria-label="Szukaj partii lub dokumentu"
            placeholder="Partia wyrobu (271126 743), partia surowca, przyjęcie 42/11, partia dostawcy, DF/3/11, PK/2/11/26, HDI, WM/WZ…"
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void szukaj() } }} />
          {!q && <span className="kbd">Ctrl F</span>}
        </div>
        <button type="button" className="btn primary" onClick={() => { void szukaj() }} disabled={laduje}>Śledź</button>
        {wynik && !laduje && <>
          <button type="button" className="btn" onClick={() => setTeczka(true)}
            data-tip="Wszystkie dokumenty tej partii w jednym PDF, od przyjęcia po wydanie"><FolderDown size={15} />Komplet dla weterynarii</button>
          <button type="button" className="btn" onClick={() => setRaport(true)}><FileText size={15} />Raport do druku</button>
          <button type="button" className="btn" disabled={kartyLaduje} onClick={() => { void kartaDostawy() }}
            data-tip="Pełny przebieg dostawy: rozbiór, masowanie, produkcja, odbiorcy — do segregatora HACCP"><Truck size={15} />Karta dostawy</button>
          <span className="vsep" />
          <button type="button" className="btn" disabled={zakladam} onClick={() => { void wycofaj('test') }}><Timer size={15} />Test wycofania</button>
          <button type="button" className="btn danger" disabled={zakladam} onClick={() => { void wycofaj('wycofanie') }}><ShieldAlert size={15} />Wycofanie z rynku</button>
        </>}
      </div>
      <div className="sl-tresc" aria-label="Wynik śledzenia albo pusty stan">
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
        {!laduje && (wynik || trafienia || blad) && <button type="button" className="btn ghost sl-wroc"
          onClick={() => { setQ(''); setWynik(null); setTrafienia(null); setBlad(null); poleRef.current?.focus() }}><ArrowLeft size={15} />Partie bez pełnego śladu</button>}
        {laduje && <SzkieletBloku linie={8} opis="Śledzę partię…" />}
        {!laduje && trafienia && trafienia.length === 0 && <Pusto ikona={<Search size={20} />} tytul={`Nic nie znaleziono dla „${szukane}”`}>
          Sprawdzono partie wyrobu i surowca, przyjęcia, partie dostawców, dostawy DF, karty PK, HDI i dokumenty wydania.</Pusto>}
        {!laduje && trafienia && trafienia.length > 1 && (
          <div className="sl-wybor"><p>Ten numer pasuje do kilku pozycji. Sprawdź datę i wybierz właściwą:</p>
            {trafienia.map(t => <button key={`${t.typ}-${t.klucz}`} type="button" className="sl-trafienie" onClick={() => { void otworz(t) }}>{t.opis}</button>)}
          </div>)}
        {!laduje && !trafienia && !wynik && !blad && active && <Braki onOtworz={t => { setQ(t.klucz); setSzukane(t.klucz); void otworz(t) }} />}
        {!laduje && wynik && <Wynik w={wynik} />}
      </div>
      {raport && wynik && <RaportDialog w={wynik} onClose={() => setRaport(false)} />}
      {teczka && wynik && <TeczkaDialog start={wynik.start} onClose={() => setTeczka(false)} />}
      {karty && <KartaDostawyDialog karty={karty} onClose={() => setKarty(null)} />}
    </div>
  )
}
