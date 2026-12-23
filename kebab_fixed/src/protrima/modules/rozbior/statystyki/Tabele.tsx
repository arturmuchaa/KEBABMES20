import React from 'react'
import type { RozbiorHistoria } from '@/lib/api'
import {
  etykietaOkresu, jedenDzien, kgC, nazwaWybranego, okresKlucz, proc1, procPola, roznicaCeny, rozrzut, zdanieCeny, zl, ocena, miesiacSlownie, krotkaData,
  type KluczRozrzutu,
} from './historia'

/** Trójkąt ostrzeżenia — zawsze obok słowa, nigdy sam kolor. */
export const Trojkat = () => <svg className="sr-wi" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.2 11.3 10.6H.7z" /></svg>

/** Cztery liczby dnia w kolejności właściciela: ćwiartka pobrana, mięso, procent mięsa, cena 1 kg mięsa. */
export function Liczby({ h, dzis, powod = false }: { h: RozbiorHistoria; dzis: Date; /** Przy cenie także, z czego wynika zmiana. */ powod?: boolean }) {
  const w = h.okres, p = procPola(w, 'kgMeat'), r = rozrzut(h, 'kgMeat'), z = zdanieCeny(h, dzis)
  const kg = p != null && r ? Math.round((p - r.srednio) / 100 * w.kgQuarter) : null
  const [zmiana, ...reszta] = z.opis.split(', bo ')
  const pola: [string, string, React.ReactNode][] = [
    ['Ćwiartka pobrana', `${kgC(w.kgQuarter)} kg`, w.pricePerKg == null ? 'bez ceny' : `po ${zl(w.pricePerKg)} zł za kg`],
    ['Mięso', `${kgC(w.kgMeat)} kg`, kg == null ? '' : kg === 0 ? 'tyle co zwykle' : `${kgC(Math.abs(kg))} kg ${kg < 0 ? 'mniej' : 'więcej'} niż zwykle`],
    ['Mięso z ćwiartki', p == null ? '–' : `${proc1(p)}%`, r ? `zwykle ${proc1(r.srednio)}%` : ''],
    ['1 kg mięsa', w.meatCostPerKg == null ? '–' : `${zl(w.meatCostPerKg)} zł`, w.meatCostPerKg == null ? 'brak ceny ćwiartki'
      : <><em className={z.ton}>{zmiana.replace(/\.$/, '')}</em>{powod && reszta.length > 0 && <>, bo {reszta.join(', bo ').replace(/\.$/, '')}</>}</>],
  ]
  return <dl className="sr-liczby" aria-label="Najważniejsze liczby">{pola.map(([n, v, o]) => <div key={n}><dt>{n}</dt><dd><strong>{v}</strong><span>{o}</span></dd></div>)}</dl>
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

const wielka = (t: string) => t[0].toUpperCase() + t.slice(1)

/** Ta sama cena w poziomie — na pulpit. */
export function CenaPulpit({ h, dzis }: { h: RozbiorHistoria; dzis: Date }) {
  const kol = [['poprzedni', 'Wczoraj'], ['tydzien', 'Ostatni tydzień'], ['miesiac0', ''], ['miesiac1', '']].flatMap(([k, n]) => {
    const o = okresKlucz(h, k)
    return o ? [{ o, n: k === 'poprzedni' ? n : n || wielka(miesiacSlownie(o.od)) }] : []
  })
  const poprz = okresKlucz(h, 'poprzedni')
  const wczoraj = poprz && Math.round((Date.parse(h.od) - Date.parse(poprz.do)) / 86_400_000) === 1
  return (
      <table className="sr-t duza" aria-label="Cena 1 kg mięsa">
        <thead><tr><th>Cena w zł</th><th className="r">Dziś</th>{kol.map(({ o, n }) => <th key={o.klucz} className="r">{o.klucz === 'poprzedni' && !wczoraj ? krotkaData(o.do) : n}</th>)}</tr></thead>
        <tbody>
          <tr><td>1 kg mięsa</td><td className="r duz" data-testid="cena-miesa-dzis">{zl(h.okres.meatCostPerKg)}</td>{kol.map(({ o }) => <td key={o.klucz} className="r">{zl(o.meatCostPerKg)}</td>)}</tr>
          <tr><td>1 kg ćwiartki</td><td className="r"><b>{zl(h.okres.pricePerKg)}</b></td>{kol.map(({ o }) => <td key={o.klucz} className="r">{zl(o.pricePerKg)}</td>)}</tr>
        </tbody>
      </table>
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
      <thead><tr><th>{pelna ? nazwaWybranego(h, dzis) : 'Wyszło z ćwiartki'}</th><th className="r">kg</th><th className="r">z ćwiartki</th>{poprz && <th className="r">{uwagaDnia}</th>}<th className="r">zwykle</th>{pelna && <th>wynik</th>}</tr></thead>
      <tbody>{WIERSZE.filter(([k]) => pelna || k !== 'kgQuarter').map(([k, nazwa]) => {
        const r = rozrzut(h, k), cw = k === 'kgQuarter'
        const kg = k === 'nadwyzka' ? -w.missingKg : w[k]
        const brakuje = k === 'nadwyzka' && kg < -.5
        const v = cw ? w.kgQuarter : procPola(w, k)
        const f = (n: number) => cw ? `${kgC(n)} kg` : pr(n, k)
        // Pobrana ćwiartka z dnia w toku albo z kilku dni nie porównuje się z całym zwykłym dniem.
        const oc = r && (!cw || (jeden && !wTrakcie)) && !(brakuje && wTrakcie) ? ocena(k, v, r.srednio) : null
        return (
          <tr key={k}><td>{brakuje ? (wTrakcie ? 'Jeszcze niezważone' : 'Brakuje na wadze') : nazwa}</td>
            <td className="r duz">{kgC(brakuje ? -kg : kg)}</td>
            <td className="r duz">{cw ? '' : brakuje ? `${proc1(-(v ?? 0))}%` : pr(v, k)}</td>
            {poprz && <td className="r">{cw ? `${kgC(poprz.kgQuarter)} kg` : pr(procPola(poprz, k), k)}</td>}
            <td className="r slaby" data-tip={r && (jeden || !cw) ? `Z ${r.dni} ${r.dni === 1 ? 'dnia' : 'dni'} pracy: najniżej ${f(r.min)}, najwyżej ${f(r.max)}` : undefined}>{r ? `${f(r.srednio)}${cw && !jeden ? ' /dzień' : ''}` : ''}</td>
            {pelna && <td>{oc && <span className={`sr-ton ${oc.ton}`}>{oc.tekst}</span>}</td>}</tr>
        )
      })}</tbody>
    </table>
  )
}
