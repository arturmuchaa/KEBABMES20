import React from 'react'
import type { WyrobRuch } from '@/lib/api'
import { kgT, liczba, procent } from './model'

/** Cztery liczby: wyprodukowano, na faktury, na WZ i co leży teraz. Ten sam wygląd co statystyki rozbioru. */
export function Liczby({ d }: { d: WyrobRuch }) {
  const r = d.razem, szt = (n: number) => `${liczba(n)} szt.`
  const pola: Array<[string, number, string]> = [
    ['Wyprodukowano', r.produkcja.kg, szt(r.produkcja.szt)],
    ['Na faktury', r.faktury.kg, [procent(r, 'faktury'), szt(r.faktury.szt)].filter(Boolean).join(', ')],
    ['Na WZ', r.wz.kg, [procent(r, 'wz'), szt(r.wz.szt)].filter(Boolean).join(', ')],
    ['W magazynie teraz', d.stan.kg, szt(d.stan.szt)],
  ]
  return <dl className="sr-liczby" aria-label="Najważniejsze liczby">{pola.map(([n, v, o]) => <div key={n}><dt>{n}</dt><dd><strong>{kgT(v)}</strong><span>{o}</span></dd></div>)}</dl>
}
