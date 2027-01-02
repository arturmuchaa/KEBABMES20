import { num } from '../../../data/model'

export interface PozycjaZawartosci { klucz: string; ile: number; jm: string; kg: number; nazwa: string; /** Dopisek pod nazwą, np. „własność klienta”. */ uwaga?: string }

/** Co jest w wyjeździe: każda rzecz w swojej linijce, liczby jedna pod drugą. */
export function Zawartosc({ pozycje }: { pozycje: PozycjaZawartosci[] }) {
  return <ul className="ws-zaw">{pozycje.map(p => <li key={p.klucz}><b className="tnum">{num(p.ile)} {p.jm}</b><span className="tnum">{p.kg ? `po ${num(p.kg)} kg` : ''}</span><span>{p.nazwa}{p.uwaga && <span className="muted">, {p.uwaga}</span>}</span></li>)}</ul>
}
