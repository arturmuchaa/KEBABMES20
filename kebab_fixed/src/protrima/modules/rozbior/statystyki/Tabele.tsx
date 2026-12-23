import React from 'react'
import type { RozbiorHistoria } from '@/lib/api'
import {
  etykietaOkresu, jedenDzien, kgC, nazwaWybranego, okresKlucz, proc1, procPola, roznicaCeny, rozrzut, skala, zl, miesiacSlownie, krotkaData,
  type KluczRozrzutu,
} from './historia'

/** Trójkąt ostrzeżenia — zawsze obok słowa, nigdy sam kolor. */
export const Trojkat = () => <svg className="sr-wi" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.2 11.3 10.6H.7z" /></svg>

export function Pasek({ min, max, srednio, v, a, b, szer = 150, opis }: { min: number; max: number; srednio: number; v: number; a: number; b: number; szer?: number; opis: string }) {
  const x = (n: number) => `${skala(n, a, b).toFixed(1)}%`
  const poza = v < min - .05 || v > max + .05
  return (
    <span className="sr-pasek" style={{ width: szer }} role="img" aria-label={opis} data-tip={opis}>
      <i className="z" style={{ left: x(min), width: `${(skala(max, a, b) - skala(min, a, b)).toFixed(1)}%` }} /><i className="s" style={{ left: x(srednio) }} /><i className={`t${poza ? ' poza' : ''}`} style={{ left: x(v) }} />
    </span>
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
            <td className="r"><b>{zl(o.meatCostPerKg)}</b></td><td className="r">{roznicaCeny(h.okres.meatCostPerKg, o.meatCostPerKg)}</td></tr>
        ))}
      </tbody>
    </table>
  )
}

/** Ta sama cena w poziomie — na pulpit. */
export function CenaPulpit({ h }: { h: RozbiorHistoria }) {
  const kol = [['poprzedni', 'wczoraj'], ['tydzien', 'tydzień'], ['miesiac0', ''], ['miesiac1', '']].flatMap(([k, n]) => {
    const o = okresKlucz(h, k)
    return o ? [{ o, n: k === 'poprzedni' ? n : n || miesiacSlownie(o.od) }] : []
  })
  const poprz = okresKlucz(h, 'poprzedni')
  const wczoraj = poprz && Math.round((Date.parse(h.od) - Date.parse(poprz.do)) / 86_400_000) === 1
  return (
    <table className="sr-t duza" aria-label="Cena 1 kg mięsa">
      <thead><tr><th>Cena</th><th className="r">dziś</th>{kol.map(({ o, n }) => <th key={o.klucz} className="r">{o.klucz === 'poprzedni' && !wczoraj ? krotkaData(o.do) : n}</th>)}</tr></thead>
      <tbody>
        <tr><td><b>1 kg mięsa, zł</b></td><td className="r duz naj" data-testid="cena-miesa-dzis">{zl(h.okres.meatCostPerKg)}</td>{kol.map(({ o }) => <td key={o.klucz} className="r"><b>{zl(o.meatCostPerKg)}</b></td>)}</tr>
        <tr><td><b>1 kg ćwiartki, zł</b></td><td className="r duz">{zl(h.okres.pricePerKg)}</td>{kol.map(({ o }) => <td key={o.klucz} className="r">{zl(o.pricePerKg)}</td>)}</tr>
      </tbody>
    </table>
  )
}

const WIERSZE: [KluczRozrzutu, string][] = [['kgQuarter', 'Ćwiartka pobrana'], ['kgMeat', 'Mięso'], ['kgBacks', 'Grzbiety'], ['kgBones', 'Kości'], ['nadwyzka', 'Nadwyżka na wadze']]

/** Ćwiartka → mięso, grzbiety, kości: kg, % z ćwiartki i miejsce na tle ostatnich dni pracy. */
export function TabelaBilansu({ h, dzis, pelna = false, wTrakcie = false }: { h: RozbiorHistoria; dzis: Date; pelna?: boolean; wTrakcie?: boolean }) {
  const jeden = jedenDzien(h), w = h.okres
  const poprz = jeden && pelna ? okresKlucz(h, 'poprzedni') : undefined
  const rr = WIERSZE.map(([k]) => rozrzut(h, k))
  const dni = rr[0]?.dni ?? 0
  // Jedna szerokość skali dla wszystkich procentów, żeby paski dało się porównać między sobą.
  const pol = Math.max(2.8, ...WIERSZE.slice(1).map((_, i) => { const r = rr[i + 1]; return r ? Math.max(r.max - r.srednio, r.srednio - r.min) * 1.1 : 0 }))
  const kgPlus = (kg: number, k: KluczRozrzutu) => `${k === 'nadwyzka' && kg > .5 ? '+' : ''}${kgC(kg)} kg`
  const pr = (v: number | null, k: KluczRozrzutu) => v == null ? '–' : `${k === 'nadwyzka' && v > .05 ? '+' : ''}${proc1(v)}%`
  const uwagaDnia = poprz && Math.round((Date.parse(h.od) - Date.parse(poprz.do)) / 86_400_000) === 1 && nazwaWybranego(h, dzis) === 'Dziś' ? 'wczoraj' : poprz ? krotkaData(poprz.do) : ''
  return (
    <table className={`sr-t duza${pelna ? ' pelna' : ''}`} aria-label="Ile wyszło z ćwiartki">
      <thead><tr><th>{nazwaWybranego(h, dzis)}</th><th /><th className="r">z ćwiartki</th>
        <th className="c" colSpan={3}>{dni ? `najniżej i najwyżej z ${dni} ${dni === 1 ? 'dnia' : 'dni'}` : ''}</th><th className="r">średnio</th>{poprz && <th className="r">{uwagaDnia}</th>}</tr></thead>
      <tbody>{WIERSZE.map(([k, nazwa], i) => {
        const r = rr[i], cw = k === 'kgQuarter'
        const kg = k === 'nadwyzka' ? -w.missingKg : w[k]
        const brakuje = k === 'nadwyzka' && kg < -.5
        const v = cw ? w.kgQuarter : procPola(w, k)
        const f = (n: number) => cw ? kgC(n) : proc1(n)
        const pokazPasek = r && v != null && (jeden || !cw)
        return (
          <tr key={k}><td><b>{brakuje ? (wTrakcie ? 'Jeszcze niezważone' : 'Brakuje na wadze') : nazwa}</b></td>
            <td className="r duz">{brakuje ? `${kgC(-kg)} kg` : kgPlus(kg, k)}</td><td className="r duz">{cw ? '' : brakuje ? `${proc1(-(v ?? 0))}%` : pr(v, k)}</td>
            <td className="r slaby">{pokazPasek ? f(r.min) : ''}</td>
            <td className="c">{pokazPasek && <Pasek min={r.min} max={r.max} srednio={r.srednio} v={v} a={cw ? r.min * .85 : r.srednio - pol} b={cw ? r.max * 1.1 : r.srednio + pol}
              opis={`${nazwa}: ${f(v)}${cw ? ' kg' : '%'}. Najniżej ${f(r.min)}, najwyżej ${f(r.max)}, średnio ${f(r.srednio)}`} />}</td>
            <td className="slaby">{pokazPasek ? f(r.max) : ''}</td>
            <td className="r">{r ? cw ? `${kgC(r.srednio)}${jeden ? '' : ' /dzień'}` : pr(r.srednio, k) : ''}</td>
            {poprz && <td className="r slaby">{cw ? kgC(poprz.kgQuarter) : pr(procPola(poprz, k), k)}</td>}</tr>
        )
      })}</tbody>
    </table>
  )
}
