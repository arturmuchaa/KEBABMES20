import React, { useEffect, useState } from 'react'

/** Sekundy od pokazania — dowód, że program żyje, także gdy Windows ma wyłączone animacje. */
export function useSekundy() {
  const [s, setS] = useState(0)
  useEffect(() => { const t = setInterval(() => setS(x => x + 1), 1000); return () => clearInterval(t) }, [])
  return s
}

/** Kółko z kartką, na której „pisze się” dokument. */
export function Kolko({ maly }: { maly?: boolean }) {
  return (
    <span className={`praca-kolko${maly ? ' maly' : ''}`} aria-hidden>
      <svg viewBox="0 0 48 48"><circle className="tor" cx="24" cy="24" r="21" /><circle className="luk" cx="24" cy="24" r="21" /></svg>
      {!maly && <svg className="kartka" viewBox="0 0 20 24"><path className="papier" d="M2 1h11l5 5v17H2z" /><path className="rog" d="M13 1v5h5" /><path className="linia l1" d="M5 11h10" /><path className="linia l2" d="M5 15h10" /><path className="linia l3" d="M5 19h6" /></svg>}
    </span>
  )
}

/** Kółko skanera: ta sama kartka, a po niej jedzie światło — jak pod klapą kopiarki. */
export function KolkoSkanera() {
  return (
    <span className="praca-kolko skaner" aria-hidden>
      <svg viewBox="0 0 48 48"><circle className="tor" cx="24" cy="24" r="21" /><circle className="luk" cx="24" cy="24" r="21" /></svg>
      <svg className="kartka" viewBox="0 0 20 24"><path className="papier" d="M2 1h16v22H2z" /><path className="tekst" d="M5 6h10M5 10h10M5 14h10M5 18h6" /><path className="swiatlo" d="M-1 3h22" /></svg>
    </span>
  )
}

/**
 * „Program pracuje, poczekaj” (właściciel 22.12.2026). `nakladka` zasłania ekran, na którym
 * nic nie wolno teraz zmienić; bez niej to karta na dole, a resztą programu można się posługiwać.
 */
export function Praca({ tytul, opis, postep, nakladka, kolko, akcja }: {
  tytul: string; opis?: string; postep?: { n: number; z: number } | null; nakladka?: boolean
  /** Inne kółko niż kartka z pismem (np. skaner). */
  kolko?: React.ReactNode
  /** Przycisk obok tekstu, np. „Przerwij”. */
  akcja?: React.ReactNode
}) {
  const s = useSekundy()
  const karta = (
    <div className={`praca${nakladka ? '' : ' praca-dol'}`} role="status">
      {kolko ?? <Kolko />}
      <div className="praca-t"><b>{tytul}</b>
        {opis && <span>{opis}</span>}
        {postep && postep.z > 1 && <><span className="praca-pasek" aria-hidden><i style={{ transform: `scaleX(${postep.n / postep.z})` }} /></span><span>Gotowe {postep.n} z {postep.z}</span></>}
        <span className="praca-s" aria-hidden>{s < 2 ? 'Poczekaj chwilę' : s < 20 ? `Poczekaj, pracuję od ${s} s` : `Trwa dłużej niż zwykle (${s} s), ale program pracuje`}</span>
      </div>
      {akcja}
    </div>
  )
  return nakladka ? <div className="praca-nakladka">{karta}</div> : karta
}
