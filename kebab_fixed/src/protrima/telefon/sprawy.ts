import type { StanOpakowan, StanSurowca, ZaladunekDoWydruku } from '@/lib/api'
import { computeMetrics, isClosed, kg, type Order } from '../data/model'
import { ile, krotkaNazwa } from '../data/tekst'
import { dniDo } from '../modules/surowce/model'

export interface Sprawa { id: string; pilne: boolean; tytul: string; opis: string; cel: string }
interface Dane { orders: Order[]; kursy?: ZaladunekDoWydruku[] | null; surowiec?: StanSurowca | null; opakowania?: StanOpakowan | null; haccp?: number }

/** Co na zakładzie wymaga decyzji: najpierw pilne, potem reszta w kolejności dnia. Bez pieniędzy. */
export function sprawy({ orders, kursy, surowiec, opakowania, haccp = 0 }: Dane): Sprawa[] {
  const w: Sprawa[] = []
  const otwarte = orders.filter(o => !isClosed(o) && o.status !== 'draft').map(o => ({ o, m: computeMetrics(o) }))
  for (const [b, kiedy, zbiorczo, pilne] of [['overdue', 'termin minął', 'po terminie', true], ['today', 'wyjazd dziś', 'na dziś', true], ['tomorrow', 'wyjazd jutro', 'na jutro', false]] as const) {
    const x = otwarte.filter(({ m }) => m.bucket === b && (b === 'overdue' || m.missingKg > 0))
    // Do dwóch zamówień z nazwy; więcej w jednym wierszu, żeby nie zasłoniły mięsa, opakowań i aut.
    if (x.length > 2) {
      const brak = x.reduce((a, { m }) => a + m.missingKg, 0), kto = [...new Set(x.map(({ o }) => krotkaNazwa(o.client.name)))]
      w.push({ id: b, pilne, tytul: `${ile(x.length, 'zamówienie', 'zamówienia', 'zamówień')} ${zbiorczo}${brak > 0 ? `, brakuje ${kg(brak)}` : ''}`, opis: `${kto.slice(0, 3).join(', ')}${kto.length > 3 ? ` i jeszcze ${kto.length - 3}` : ''}`, cel: '#/zamowienia' })
    } else for (const { o, m } of x) w.push({ id: o.id, pilne, tytul: o.client.name, opis: m.missingKg > 0 ? `${kiedy}, brakuje ${kg(m.missingKg)}` : `${kiedy}, wyrób kompletny`, cel: `#/zamowienie/${encodeURIComponent(o.id)}` })
  }
  for (const k of kursy ?? []) if (k.rozjazd || k.doWystawienia) w.push({ id: `kurs-${k.id}`, pilne: !!k.rozjazd, tytul: k.plate || 'Auto bez numeru',
    opis: k.rozjazd ? 'dokumenty nie zgadzają się z załadunkiem' : 'załadowane, wystaw dokumenty', cel: `#/wyjazd/${encodeURIComponent(k.id)}` })
  if (surowiec) {
    const p = surowiec.pozycje.filter(x => x.typ !== 'byproduct' && !x.mrozone && x.stanKg > 0.05 && x.termin)
    const grupa = (id: string, pilne: boolean, tytul: string, f: (n: number) => boolean) => {
      const x = p.filter(y => f(dniDo(y.termin!, surowiec.dzis)))
      if (x.length) w.push({ id, pilne, tytul, opis: `${ile(x.length, 'partia', 'partie', 'partii')}, ${kg(x.reduce((a, y) => a + y.stanKg, 0))}`, cel: '#/surowiec' })
    }
    grupa('po-terminie', true, 'Mięso po terminie', n => n < 0); grupa('krotki', false, 'Mięso z terminem do jutra', n => n === 0 || n === 1)
  }
  if (opakowania) {
    const malo = [...opakowania.opakowania, ...opakowania.przyprawy].filter(p => p.poziom && p.naDni != null).sort((a, b) => a.naDni! - b.naDni!)
    if (malo.length) w.push({ id: 'zapas', pilne: malo[0].naDni! <= 3, tytul: 'Zamów opakowania i przyprawy', cel: '#/opakowania',
      opis: `${malo.slice(0, 2).map(p => `${p.nazwa} ${p.naDni! < 1 ? 'skończone' : `na ${p.naDni === 1 ? '1 dzień' : `${p.naDni} dni`}`}`).join(', ')}${malo.length > 2 ? ` i jeszcze ${malo.length - 2}` : ''}` })
  }
  if (haccp > 0) w.push({ id: 'haccp', pilne: false, tytul: 'Kontrola HACCP przyjęć', opis: `${ile(haccp, 'dostawa', 'dostawy', 'dostaw')} bez kompletu z 14 dni`, cel: '#/przyjecia' })
  return [...w.filter(s => s.pilne), ...w.filter(s => !s.pilne)]
}
