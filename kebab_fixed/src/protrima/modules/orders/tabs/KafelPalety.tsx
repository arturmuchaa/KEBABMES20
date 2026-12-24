import React from 'react'
import { scalPozycje } from '@/lib/scalPozycje'
import { kg } from '../../../data/model'
import { rodzajKrotko } from '../palety/model'

/** Rodzaj (MIX / UDO…) — bez niego dwie pozycje „KIRMIZI 25 kg” były nie do odróżnienia. */
export function Rodzaj({ p }: { p?: string }) {
  const r = rodzajKrotko(p)
  return r ? <span className="rodz" data-tip="Rodzaj wyrobu">{r}</span> : null
}

/** Tuleja przy pozycji — ten sam kebab z inną tuleją to inna pozycja na palecie (właściciel 31.10.2026). */
export function Tuleja({ n }: { n?: string }) {
  return n ? <span className="tul" data-tip="Tuleja / opakowanie">{n}</span> : null
}

/** Pozycja na kafelku; bez `wyrob` = pozycja usunięta z zamówienia. */
export interface PozycjaKafla { qty: number; wyrob?: { kgPerUnit: number; receptura: string; rodzaj?: string; tuleja?: string } }

/**
 * Zawartość kafelka palety — ta sama w zamówieniu otwartym i historycznym.
 * Nic nie ucinamy (właściciel 24.12.2026): ilość i receptura w pierwszej linii,
 * rodzaj i tuleja pod nią, długie nazwy się zawijają.
 */
export function PozycjePalety({ pozycje }: { pozycje: PozycjaKafla[] }) {
  return (
    <ul>
      {scalPozycje(pozycje, p => p.wyrob, w => `${w.kgPerUnit}|${w.rodzaj ?? ''}|${w.receptura}|${w.tuleja ?? ''}`).map(({ qty, linia: w, id }) => (
        <li key={id}>
          <div className="pal-l1"><b>{w ? `${qty} × ${w.kgPerUnit} kg` : `${qty} ×`}</b> <span className="pal-rec">{w ? w.receptura : 'pozycja usunięta'}</span>
            <span className="pal-kg">{w ? kg(qty * w.kgPerUnit) : '—'}</span></div>
          {w && (w.rodzaj || w.tuleja) && <div className="pal-l2"><Rodzaj p={w.rodzaj} /><Tuleja n={w.tuleja} /></div>}
        </li>))}
    </ul>
  )
}
