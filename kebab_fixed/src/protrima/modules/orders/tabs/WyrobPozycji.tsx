import React from 'react'
import { num, type Line } from '../../../data/model'
import { Rodzaj } from './KafelPalety'

/**
 * Początek wiersza pozycji — ten sam w „Pozycjach” i na „Pokryciu” (właściciel 24.12.2026):
 * receptura z rodzajem, ile sztuk, waga sztuki i tuleja, każde w swojej kolumnie.
 * W panelu z boku kolumna tulei znika (.sd), a tuleja schodzi pod wyrób (.so).
 */
export function WyrobNaglowki() {
  return <>
    <th className="num sd" style={{ width: 44 }}>Lp.</th><th>Wyrób</th><th className="num">Sztuk</th><th className="num">Waga sztuki</th><th className="sd">Tuleja</th>
  </>
}

export function WyrobKomorki({ l }: { l: Line }) {
  return <>
    <td className="num muted sd">{l.lp}</td>
    <td><span data-tip={l.product}><Rodzaj p={l.product} /><b>{l.recipe}</b></span>
      {l.usluga && <span className="tag info" style={{ marginLeft: 8 }} data-tip="Towar usługobiorcy: osobne HDI „usługa”, bez naszej WZ i faktury">usługa</span>}
      {l.packaging && <span className="sub so">{l.packaging}</span>}{l.note && <span className="sub so uwaga">Uwagi: {l.note}</span>}</td>
    <td className="num strong">{num(l.qty)}</td>
    <td className="num strong">{l.kgPerUnit.toLocaleString('pl-PL')} kg</td>
    <td className="sd">{l.packaging || <span className="faint">—</span>}</td>
  </>
}
