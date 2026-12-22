import React, { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { kg, num } from '../../data/model'
import { grupyPozycji, stronaGrupy, wskazGrupe, wskazSztuki, type Decyzja, type GrupaPozycji, type LiniaKursu, type PozycjaKursu } from './kurs'

const STRONY = [['fv', 'Faktura'], ['dziel', 'Dzielone'], ['wz', 'WZ']] as const
const szt = (n: number) => `${num(n)} szt.`

/**
 * Które kebaby idą na fakturę, a które na WZ (właściciel 22.12.2026: „tavuk hindi przeważnie
 * daję na WZ”). Rodzaj „Dzielone” sam dobiera resztę do wpisanych kilogramów.
 */
export function PodzialPozycji({ p, d, zmien, sztuki, zamkniete }: { p: PozycjaKursu; d: Decyzja; zmien: (d: Decyzja) => void; /** Ostatni policzony rozkład, żeby tabela nie migała. */ sztuki?: Record<string, number>; zamkniete: boolean }) {
  const [otwarte, setOtwarte] = useState<Record<string, boolean>>({})
  const suma = (linie: LiniaKursu[], na: 'fv' | 'wz') => linie.reduce((s, l) => s + (na === 'fv' ? sztuki?.[l.id] ?? 0 : l.qty - (sztuki?.[l.id] ?? 0)) * l.kg_per_unit, 0)
  const ile = (linie: LiniaKursu[], na: 'fv' | 'wz') => (sztuki ? kg(suma(linie, na)) : '…')
  const wiersz = (g: GrupaPozycji) => {
    const strona = stronaGrupy(g, d), rozwin = !!otwarte[g.rodzaj]
    return (
      <React.Fragment key={g.rodzaj}>
        <tr className="row dzp-g">
          <td><button type="button" className="linkish dzp-nazwa" aria-expanded={rozwin} onClick={() => setOtwarte(s => ({ ...s, [g.rodzaj]: !rozwin }))}>
            {rozwin ? <ChevronDown size={15} /> : <ChevronRight size={15} />}<b>{g.nazwa}</b><span className="muted">{szt(g.linie.reduce((s, l) => s + l.qty, 0))}</span></button></td>
          <td><div className="seg" role="group" aria-label={`Gdzie idzie ${g.nazwa}`}>{STRONY.map(([s, n]) =>
            <button key={s} type="button" disabled={zamkniete} aria-pressed={strona === s} onClick={() => { if (strona !== s || s === 'dziel') zmien(wskazGrupe(d, g, s)) }}>{n}</button>)}</div></td>
          <td className={`num dzp-fv${strona === 'wz' ? ' zero' : ''}`}>{ile(g.linie, 'fv')}</td>
          <td className={`num dzp-wz${strona === 'fv' ? ' zero' : ''}`}>{ile(g.linie, 'wz')}</td>
        </tr>
        {rozwin && g.linie.map(l => (
          <tr key={l.id} className="row dzp-l">
            <td>{kg(l.kg_per_unit)} <span className="muted">× {szt(l.qty)}</span></td>
            <td />
            <td className="num"><SztukiNaFv l={l} opis={`${g.nazwa} ${l.kg_per_unit} kg`} n={sztuki?.[l.id]} reczne={d.stale?.[l.id] !== undefined} zamkniete={zamkniete} zmien={n => zmien(wskazSztuki(d, l, n))} /></td>
            <td className="num">{sztuki ? szt(l.qty - (sztuki[l.id] ?? 0)) : '…'}</td>
          </tr>))}
      </React.Fragment>
    )
  }
  return (
    <div className="dzp">
      <p className="muted dzp-opis">Wskaż, co w całości idzie na fakturę albo na WZ. „Dzielone” dobiera resztę do wpisanych kilogramów. Kliknij nazwę, żeby ustawić sztuki.</p>
      <table className="tbl dzp-tbl" aria-label={`Podział pozycji, ${p.client_name ?? ''}`}>
        <thead><tr><th>Kebab</th><th>Gdzie idzie</th><th className="num">Na fakturę</th><th className="num">Na WZ</th></tr></thead>
        <tbody>{grupyPozycji(p).map(wiersz)}</tbody>
      </table>
    </div>
  )
}

/** Sztuki jednego rozmiaru: zatwierdza wyjście z pola albo Enter, żeby reszta nie skakała przy pisaniu. */
function SztukiNaFv({ l, n, opis, reczne, zamkniete, zmien }: { l: LiniaKursu; n?: number; opis: string; reczne: boolean; zamkniete: boolean; zmien: (n: number) => void }) {
  const [tekst, setTekst] = useState<string | null>(null)
  const zatwierdz = () => {
    const v = tekst?.trim() ?? ''
    setTekst(null)
    if (/^\d+$/.test(v) && Number(v) !== n) zmien(Math.min(Number(v), l.qty))
  }
  return <span className="wz-p-in"><input className={`field num${reczne ? ' reczne' : ''}`} inputMode="numeric" disabled={zamkniete} value={tekst ?? (n === undefined ? '' : String(n))} aria-label={`Sztuki na fakturę: ${opis}`}
    onFocus={e => e.currentTarget.select()} onChange={e => setTekst(e.target.value)} onBlur={zatwierdz} onKeyDown={e => { if (e.key === 'Enter') zatwierdz() }} /><span>szt.</span></span>
}
