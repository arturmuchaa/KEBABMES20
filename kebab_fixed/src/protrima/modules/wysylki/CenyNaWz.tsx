import { kg } from '../../data/model'
import { cenaNaWz, cenyNaWz, pozycjeNaWz, towaryNaWz, walutaNaWz, type Decyzja, type PozycjaKursu } from './kurs'

const kwota = (n: number, w: string) => `${new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ${w === 'EUR' ? '€' : 'zł'}`

/**
 * Ceny na WZ klienta przy wystawianiu papierów (właściciel 28.12.2026: „tak jak tworzenie faktury
 * i zapamiętuj ceny dla danego klienta”). WM zostaje bez cen: ma ilości i zdejmuje stan.
 */
export function CenyNaWz({ p, d, zmien, zablokowane }: { p: PozycjaKursu; d: Decyzja; zmien: (d: Decyzja) => void; zablokowane?: boolean }) {
  const pozycje = pozycjeNaWz(p, d)
  if (!p.cennik || !pozycje.length) return null
  const kto = p.client_name ?? '', waluta = walutaNaWz(p, d), znak = waluta === 'EUR' ? '€' : 'zł'
  const ceny = pozycje.map(g => cenaNaWz(p, d, g.rodzaj))
  const razem = ceny.every(c => typeof c === 'number') ? pozycje.reduce((s, g, i) => s + Math.round(g.kg * (ceny[i] as number) * 100) / 100, 0) : null
  // Inne towary na tym samym WZ mają ceny w walucie klienta: jeden dokument, jedna waluta.
  const stalaWaluta = towaryNaWz(p, d).length > 0
  return (
    <fieldset className="ko-fs wzc" disabled={zablokowane} aria-label={`Ceny na WZ, ${kto}`}>
      <div className="wzc-h"><span className="label">Ceny na WZ</span>
        {stalaWaluta ? <span className="muted">{waluta}</span> : <span className="seg" role="group" aria-label={`Waluta WZ, ${kto}`}>{(['EUR', 'PLN'] as const).map(w =>
          <button key={w} type="button" aria-pressed={waluta === w} onClick={() => { if (w !== waluta) zmien({ ...d, walutaWz: w, cenyWz: undefined }) }}>{w}</button>)}</span>}</div>
      {pozycje.map((g, i) => <label key={g.rodzaj} className="wzc-w"><b>{g.nazwa}</b><span className="tnum">{kg(g.kg)}</span>
        <span className="wz-p-in"><input className={`field num${ceny[i] === undefined ? ' invalid' : ''}`} inputMode="decimal" placeholder="wpisz" value={cenyNaWz(p, d)[g.rodzaj] ?? ''} aria-label={`Cena na WZ: ${g.nazwa}, ${kto}`}
          onFocus={e => e.currentTarget.select()} onChange={e => zmien({ ...d, cenyWz: { ...d.cenyWz, [g.rodzaj]: e.target.value } })} /><span>{znak}/kg</span></span>
        <span className="tnum wzc-s">{typeof ceny[i] === 'number' ? kwota(g.kg * (ceny[i] as number), waluta) : ceny[i] === null ? <span className="tag warn">brak ceny</span> : <span className="tag warn">popraw cenę</span>}</span></label>)}
      <div className="wzc-r"><span className="muted">Ceny zapamiętają się dla tego klienta.</span>{razem !== null && pozycje.length > 1 && <b className="tnum">{kwota(razem, waluta)}</b>}</div>
    </fieldset>
  )
}
