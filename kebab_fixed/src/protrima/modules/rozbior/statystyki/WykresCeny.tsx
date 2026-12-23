import React, { useEffect, useRef, useState } from 'react'
import type { RozbiorHistoria } from '@/lib/api'
import { krotkaData, zl } from './historia'

/** Cena 1 kg mięsa dzień po dniu. Jedna linia, przerywana = średnia z dni przed okresem. */
export function WykresCeny({ h }: { h: RozbiorHistoria }) {
  const box = useRef<HTMLDivElement>(null)
  const [szer, setSzer] = useState(640)
  useEffect(() => {
    if (!box.current || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(e => { const w = Math.round(e[0]?.contentRect.width ?? 0); if (w > 100) setSzer(w) })
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])
  const dni = h.dni.filter(d => d.meatCostPerKg != null) as (RozbiorHistoria['dni'][number] & { meatCostPerKg: number })[]
  if (dni.length < 3) return null
  const przed = dni.filter(d => d.data < h.od)
  const baza = przed.length ? przed : dni
  const srednia = baza.reduce((a, d) => a + d.meatCostPerKg * d.kgMeat, 0) / (baza.reduce((a, d) => a + d.kgMeat, 0) || 1)
  const W = szer, H = 112, pl = 44, pr = 58, pt = 8, pb = 20
  const vals = dni.map(d => d.meatCostPerKg)
  const lo = Math.min(...vals, srednia) - .15, hi = Math.max(...vals, srednia) + .15
  const x = (i: number) => pl + (W - pl - pr) * i / (dni.length - 1), y = (v: number) => pt + (H - pt - pb) * (1 - (v - lo) / (hi - lo))
  const krok = hi - lo > 3 ? 2 : hi - lo > 1.2 ? 1 : .5
  const osie: number[] = []
  for (let v = Math.ceil(lo / krok) * krok; v <= hi; v += krok) osie.push(v)
  const ost = dni[dni.length - 1]
  // Podpis co tydzień (poniedziałki), nie gęściej niż co 60 px.
  let poprz = -1e9
  const podpisy = dni.flatMap((d, i) => {
    if ((new Date(`${d.data}T12:00:00`).getDay() !== 1 && i > 0) || x(i) - poprz < 60) return []
    poprz = x(i)
    return [{ i, t: krotkaData(d.data) }]
  })
  const pol = (W - pl - pr) / (dni.length - 1)
  return (
    <section className="sr-p" aria-label="Cena 1 kg mięsa dzień po dniu">
      <div className="sr-ph"><h3>Cena 1 kg mięsa dzień po dniu</h3><span>przerywana linia to średnia {zl(srednia)} zł</span></div>
      <div className="sr-wyk" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} height={H} role="img" aria-label={`Od ${krotkaData(dni[0].data)} do ${krotkaData(ost.data)}: najtaniej ${zl(Math.min(...vals))} zł, najdrożej ${zl(Math.max(...vals))} zł, ostatnio ${zl(ost.meatCostPerKg)} zł`}>
          {osie.map(v => <g key={v}><line x1={pl} x2={W - pr} y1={y(v)} y2={y(v)} stroke="var(--line-soft)" /><text x={pl - 8} y={y(v) + 4} textAnchor="end">{zl(v)}</text></g>)}
          <line x1={pl} x2={W - pr} y1={y(srednia)} y2={y(srednia)} stroke="var(--ink-3)" strokeWidth="1.2" strokeDasharray="6 4" />
          <polygon fill="var(--accent-tint)" opacity=".6" points={`${x(0).toFixed(1)},${H - pb} ${vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} ${x(dni.length - 1).toFixed(1)},${H - pb}`} />
          <polyline fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinejoin="round" points={vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} />
          <circle cx={x(dni.length - 1)} cy={y(ost.meatCostPerKg)} r="5.5" fill="var(--accent)" stroke="var(--surface)" strokeWidth="2" />
          <text className="ost" x={x(dni.length - 1) + 9} y={y(ost.meatCostPerKg) + 4}>{zl(ost.meatCostPerKg)}</text>
          {podpisy.map(p => <text key={p.i} x={x(p.i)} y={H - 4} textAnchor={p.i === 0 ? 'start' : 'middle'}>{p.t}</text>)}
          {dni.map((d, i) => <rect key={d.data} className="cel" x={x(i) - pol / 2} y={0} width={pol} height={H - pb + 4} data-tip={`${krotkaData(d.data)}: 1 kg mięsa ${zl(d.meatCostPerKg)} zł, ćwiartka ${zl(d.pricePerKg)} zł`} />)}
        </svg>
      </div>
    </section>
  )
}
