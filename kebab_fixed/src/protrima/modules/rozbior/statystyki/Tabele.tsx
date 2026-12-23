import React from 'react'
import type { RozbiorHistoria } from '@/lib/api'
import {
  etykietaOkresu, jedenDzien, kgC, nazwaWybranego, okresKlucz, proc1, procPola, roznicaCeny, rozrzut, tonCeny, zdanieCeny, zl, ocena, miesiacSlownie, krotkaData,
  type KluczRozrzutu,
} from './historia'

/** Trójkąt ostrzeżenia — zawsze obok słowa, nigdy sam kolor. */
export const Trojkat = () => <svg className="sr-wi" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.2 11.3 10.6H.7z" /></svg>

/** Różnica w groszach z kolorem: taniej zielono, drożej czerwono — zawsze ze słowem. */
export const Roznica = ({ a, b }: { a: number | null | undefined; b: number | null | undefined }) =>
  <span className={`sr-ton ${tonCeny(a, b)}`}>{roznicaCeny(a, b)}</span>

/** Najważniejsza liczba ekranu: cena 1 kg mięsa i jednym zdaniem dlaczego taka. */
export function BlokCeny({ h, dzis }: { h: RozbiorHistoria; dzis: Date }) {
  const z = zdanieCeny(h, dzis), cena = zl(h.okres.meatCostPerKg)
  const i = h.okres.meatCostPerKg == null ? -1 : z.naglowek.lastIndexOf(cena)
  return (
    <div className="sr-blok">
      <h2>{i < 0 ? z.naglowek || 'Cena 1 kg mięsa' : <>{z.naglowek.slice(0, i)}<strong data-testid="cena-miesa">{z.naglowek.slice(i)}</strong></>}</h2>
      {(z.opis || !z.naglowek) && <p>{z.ton && z.ton !== 'zwykle' && <i className={z.ton} aria-hidden="true">{z.ton === 'dobrze' ? '▼' : '▲'}</i>}{z.opis || 'Poprzednie dni i miesiące.'}</p>}
    </div>
  )
}

/** Cena ćwiartki i 1 kg mięsa: wybrany okres na tle poprzednich. */
export function TabelaCen({ h, dzis }: { h: RozbiorHistoria; dzis: Date }) {
  const naz = nazwaWybranego(h, dzis)
  return (
    <table className="sr-t" aria-label="Cena 1 kg mięsa w porównaniu do historii">
      <thead><tr><th>Okres</th><th className="r">Ćwiartka zł/kg</th><th className="r">Mięso %</th><th className="r">1 kg mięsa zł</th><th className="r">{naz === 'Dziś' ? 'Dziś jest' : 'Różnica'}</th></tr></thead>
      <tbody>
        <tr className="wyb"><td>{naz}</td><td className="r">{zl(h.okres.pricePerKg)}</td><td className="r">{proc1(h.okres.avgYield)}</td><td className="r">{zl(h.okres.meatCostPerKg)}</td><td /></tr>
        {h.okresy.filter(o => o.kgQuarter > 0).map(o => (
          <tr key={o.klucz}><td>{etykietaOkresu(o, h, dzis)}</td><td className="r">{zl(o.pricePerKg)}</td><td className="r">{proc1(o.avgYield)}</td>
            <td className="r"><b>{zl(o.meatCostPerKg)}</b></td><td className="r"><Roznica a={h.okres.meatCostPerKg} b={o.meatCostPerKg} /></td></tr>
        ))}
      </tbody>
    </table>
  )
}

/** Ta sama cena w poziomie — na pulpit. */
export function CenaPulpit({ h, dzis }: { h: RozbiorHistoria; dzis: Date }) {
  const kol = [['poprzedni', 'wczoraj'], ['tydzien', 'tydzień'], ['miesiac0', ''], ['miesiac1', '']].flatMap(([k, n]) => {
    const o = okresKlucz(h, k)
    return o ? [{ o, n: k === 'poprzedni' ? n : n || miesiacSlownie(o.od) }] : []
  })
  const poprz = okresKlucz(h, 'poprzedni')
  const wczoraj = poprz && Math.round((Date.parse(h.od) - Date.parse(poprz.do)) / 86_400_000) === 1
  return (
    <div className="sr-cena">
      <BlokCeny h={h} dzis={dzis} />
      <table className="sr-t duza" aria-label="Cena 1 kg mięsa">
        <thead><tr><th>Cena w zł</th><th className="r">dziś</th>{kol.map(({ o, n }) => <th key={o.klucz} className="r">{o.klucz === 'poprzedni' && !wczoraj ? krotkaData(o.do) : n}</th>)}</tr></thead>
        <tbody>
          <tr><td><b>1 kg mięsa</b></td><td className="r duz" data-testid="cena-miesa-dzis">{zl(h.okres.meatCostPerKg)}</td>{kol.map(({ o }) => <td key={o.klucz} className="r"><b>{zl(o.meatCostPerKg)}</b></td>)}</tr>
          {h.okres.meatCostPerKg != null && <tr><td>Dziś jest</td><td />{kol.map(({ o }) => <td key={o.klucz} className="r"><Roznica a={h.okres.meatCostPerKg} b={o.meatCostPerKg} /></td>)}</tr>}
          <tr><td>1 kg ćwiartki</td><td className="r"><b>{zl(h.okres.pricePerKg)}</b></td>{kol.map(({ o }) => <td key={o.klucz} className="r">{zl(o.pricePerKg)}</td>)}</tr>
        </tbody>
      </table>
    </div>
  )
}

const WIERSZE: [KluczRozrzutu, string][] = [['kgQuarter', 'Ćwiartka pobrana'], ['kgMeat', 'Mięso'], ['kgBacks', 'Grzbiety'], ['kgBones', 'Kości'], ['nadwyzka', 'Nadwyżka na wadze']]

/** Ćwiartka → mięso, grzbiety, kości: kg, % z ćwiartki, ile bywa zwykle i ocena słowami. */
export function TabelaBilansu({ h, dzis, pelna = false, wTrakcie = false }: { h: RozbiorHistoria; dzis: Date; pelna?: boolean; wTrakcie?: boolean }) {
  const jeden = jedenDzien(h), w = h.okres
  const poprz = jeden && pelna ? okresKlucz(h, 'poprzedni') : undefined
  const pr = (v: number | null, k: KluczRozrzutu) => v == null ? '–' : `${k === 'nadwyzka' && v > .05 ? '+' : ''}${proc1(v)}%`
  const uwagaDnia = poprz && Math.round((Date.parse(h.od) - Date.parse(poprz.do)) / 86_400_000) === 1 && nazwaWybranego(h, dzis) === 'Dziś' ? 'wczoraj' : poprz ? krotkaData(poprz.do) : ''
  return (
    <table className={`sr-t duza${pelna ? ' pelna' : ''}`} aria-label="Ile wyszło z ćwiartki">
      <thead><tr><th>{nazwaWybranego(h, dzis)}</th><th className="r">kg</th><th colSpan={2}>z ćwiartki</th>{poprz && <th className="r">{uwagaDnia}</th>}<th className="r">zwykle</th><th>wynik</th></tr></thead>
      <tbody>{WIERSZE.map(([k, nazwa]) => {
        const r = rozrzut(h, k), cw = k === 'kgQuarter'
        const kg = k === 'nadwyzka' ? -w.missingKg : w[k]
        const brakuje = k === 'nadwyzka' && kg < -.5
        const v = cw ? w.kgQuarter : procPola(w, k)
        const f = (n: number) => cw ? `${kgC(n)} kg` : pr(n, k)
        // Pobrana ćwiartka z dnia w toku albo z kilku dni nie porównuje się z całym zwykłym dniem.
        const oc = r && (!cw || (jeden && !wTrakcie)) && !(brakuje && wTrakcie) ? ocena(k, v, r.srednio) : null
        return (
          <tr key={k} className={k === 'kgMeat' ? 'glowny' : undefined}><td><b>{brakuje ? (wTrakcie ? 'Jeszcze niezważone' : 'Brakuje na wadze') : nazwa}</b></td>
            <td className="r duz">{kgC(brakuje ? -kg : kg)}</td>
            <td className="r duz">{cw ? '' : brakuje ? `${proc1(-(v ?? 0))}%` : pr(v, k)}</td>
            <td className="sr-udz">{v != null && k !== 'nadwyzka' && <span className={`sr-udzial ${k}`} aria-hidden="true"><i style={{ width: `${cw ? 100 : Math.min(100, Math.max(0, v))}%` }} /></span>}</td>
            {poprz && <td className="r">{cw ? `${kgC(poprz.kgQuarter)} kg` : pr(procPola(poprz, k), k)}</td>}
            <td className="r" data-tip={r && (jeden || !cw) ? `Z ${r.dni} ${r.dni === 1 ? 'dnia' : 'dni'} pracy: najniżej ${f(r.min)}, najwyżej ${f(r.max)}` : undefined}>{r ? `${f(r.srednio)}${cw && !jeden ? ' /dzień' : ''}` : ''}</td>
            <td>{oc && <span className={`sr-ton ${oc.ton}`}>{oc.tekst}</span>}</td></tr>
        )
      })}</tbody>
    </table>
  )
}
