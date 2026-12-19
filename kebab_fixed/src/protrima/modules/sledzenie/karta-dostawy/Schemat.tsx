import React from 'react'
import type { KartaDostawy, KdPartia } from '@/lib/api'
import { fmtKg, fmtIle, dataPl } from '../../karty-pk/model'

const POM = '#d4562a', INK = '#1d1412', SZ = '#6b7077', CZ = '#b00020'
const W = 740
const K = { d: [0, 100], p: [118, 206], r: [222, 318], m: [334, 440], w: [456, 566], o: [582, 740] } as const
const kg0 = (n: number) => fmtKg(n, 0)
const dm = (iso?: string | null) => (iso ? dataPl(iso).slice(0, 5) : '')

function Skrzynka({ x, y, h, linie, mocny, przer }: { x: readonly [number, number]; y: number; h: number; linie: (string | undefined)[]; mocny?: boolean; przer?: boolean }) {
  const kl = ['t1', 't2', 't3', 't3']; const dy = [12, 26, 37, 47]
  return (
    <g>
      <rect x={x[0]} y={y} width={x[1] - x[0]} height={h} fill="#fff" stroke={INK} strokeWidth={mocny ? 1.3 : 0.8} strokeDasharray={przer ? '3 2' : undefined} />
      {linie.map((t, i) => (t ? <text key={i} x={x[0] + 5} y={y + dy[i]} className={`kd-${kl[i]}`}>{t}</text> : null))}
    </g>
  )
}
function Strzalka({ x0, y0, x1, y1, kolor, przer }: { x0: number; y0: number; x1: number; y1: number; kolor: string; przer?: boolean }) {
  const mx = (x0 + x1) / 2
  return (
    <g>
      <path d={`M${x0},${y0} L${mx},${y0} L${mx},${y1} L${x1 - 5},${y1}`} fill="none" stroke={kolor} strokeWidth={1.1} strokeDasharray={przer ? '3 2' : undefined} />
      <path d={`M${x1 - 5},${y1 - 3} L${x1},${y1} L${x1 - 5},${y1 + 3} Z`} fill={kolor} />
    </g>
  )
}

interface Odb { wyrob: string; etykieta: string; czer: boolean; przer: boolean }
function odbiorcyPartii(p: KdPartia): Odb[] {
  const grupy = new Map<string, { szt: number; doki: string[]; bez: boolean; wyrob: string }>()
  for (const o of p.odbiorcy) {
    const klucz = `${o.odbiorca}|${o.partia}`
    const g = grupy.get(klucz) ?? { szt: 0, doki: [], bez: false, wyrob: o.partia }
    g.szt += o.szt; if (!g.doki.includes(o.dokument)) g.doki.push(o.dokument); g.bez = g.bez || o.bezHdi
    grupy.set(klucz, g)
  }
  const out: Odb[] = [...grupy.entries()].map(([k, g]) => ({ wyrob: g.wyrob, czer: g.bez, przer: false,
    etykieta: `${k.split('|')[0]} · ${fmtIle(g.szt)} szt · ${g.doki[0]}${g.doki.length > 1 ? ` +${g.doki.length - 1}` : ''}${g.bez ? ' · bez HDI' : ''}` }))
  if (p.wMrozniSzt > 0) out.push({ wyrob: p.produkcja[p.produkcja.length - 1]?.partia ?? '', etykieta: `w mroźni zakładu · ${fmtIle(p.wMrozniSzt)} szt`, czer: false, przer: true })
  return out
}

/** Schemat przebiegu dostawy w stylu diagramu HACCP: kolumny etapów, jeden pas na partię. */
export function Schemat({ k }: { k: KartaDostawy }) {
  const pasy = k.partie.map(p => Math.max(110, 26 * Math.max(odbiorcyPartii(p).length, p.produkcja.length) + 36))
  const total = pasy.reduce((a, b) => a + b, 0) + 16 * Math.max(0, k.partie.length - 1) + 16
  const dmid = total / 2 - 2
  const el: React.ReactNode[] = []
  el.push(<Skrzynka key="d" x={K.d} y={dmid - 37} h={74} mocny linie={[`Dostawa ${k.dostawa.nr}`, `${kg0(k.dostawa.kgDok ?? k.sumy.przyjeto)} kg`, dataPl(k.dostawa.data), k.dostawa.dostawca?.split(' SPÓŁKA')[0]]} />)
  let yy = 8
  k.partie.forEach((p, pi) => {
    const lh = pasy[pi]; const mid = yy + lh / 2; const bh = 50
    el.push(<Strzalka key={`dp${pi}`} x0={K.d[1]} y0={dmid} x1={K.p[0]} y1={mid} kolor={INK} />)
    el.push(<Skrzynka key={`p${pi}`} x={K.p} y={mid - bh / 2} h={bh} linie={[`Partia ${p.nr}`, `${kg0(p.kg)} kg`, `${fmtKg(p.kg / (k.dostawa.kgDok || k.sumy.przyjeto) * 100)} % dostawy`]} />)
    el.push(<Strzalka key={`pr${pi}`} x0={K.p[1]} y0={mid} x1={K.r[0]} y1={mid} kolor={INK} />)
    const dni = p.rozbior.dni
    el.push(<Skrzynka key={`r${pi}`} x={K.r} y={mid - bh / 2} h={bh} linie={[`Rozbiór ${dm(dni[0]?.data)}${dni.length > 1 ? `–${dm(dni[dni.length - 1].data)}` : ''}`, `${kg0(p.rozbior.mieso)} kg`, 'mięso z/s',
      p.rozbior.zwazono ? `wydajność ${fmtKg(p.rozbior.mieso / p.rozbior.zwazono * 100)} %` : undefined]} />)
    el.push(<text key={`rg${pi}`} x={K.r[0]} y={mid + bh / 2 + 10} className="kd-t3">grzbiety {fmtKg(p.rozbior.grzbiety)} kg</text>)
    el.push(<text key={`rk${pi}`} x={K.r[0]} y={mid + bh / 2 + 19} className="kd-t3">kości {fmtKg(p.rozbior.kosci)} kg</text>)
    const m = p.masowanie[0]
    if (m) {
      el.push(<Strzalka key={`rm${pi}`} x0={K.r[1]} y0={mid} x1={K.m[0]} y1={mid} kolor={POM} />)
      el.push(<Skrzynka key={`m${pi}`} x={K.m} y={mid - bh / 2} h={bh} linie={[m.zlecenie + (p.masowanie.length > 1 ? ` +${p.masowanie.length - 1}` : ''), `${kg0(p.masowanie.reduce((a, x) => a + x.kgM, 0))} kg`,
        `${m.receptura ?? ''} · ${dm(m.data)}`, `z ${kg0(p.masowanie.reduce((a, x) => a + x.kgZPartii, 0))} kg mięsa`]} />)
    } else {
      el.push(<Strzalka key={`rm${pi}`} x0={K.r[1]} y0={mid} x1={K.m[0]} y1={mid} kolor={SZ} przer />)
      el.push(<Skrzynka key={`m${pi}`} x={K.m} y={mid - bh / 2} h={bh} przer linie={['Masowanie', 'brak zapisu', 'dzień i receptura', 'nieznane']} />)
    }
    const nw = p.produkcja.length; const wh = 40; const gap = 7
    const wy0 = mid - (nw * wh + (nw - 1) * gap) / 2
    const pozW = new Map<string, number>()
    p.produkcja.forEach((w, i) => {
      const wy = wy0 + i * (wh + gap); const ty = wy + wh / 2
      if (w.zMasowania || !m) {
        el.push(<Strzalka key={`mw${pi}-${i}`} x0={K.m[1]} y0={mid} x1={K.w[0]} y1={ty} kolor={w.zMasowania ? POM : SZ} przer={!w.zMasowania} />)
      } else {
        const yb = mid + bh / 2 + 26; const xr = K.r[1] + 7; const xw = K.w[0] - 9
        el.push(<g key={`mw${pi}-${i}`}><path d={`M${K.r[1]},${mid + bh / 2 - 8} L${xr},${mid + bh / 2 - 8} L${xr},${yb} L${xw},${yb} L${xw},${ty} L${K.w[0] - 5},${ty}`} fill="none" stroke={SZ} strokeWidth={1.1} strokeDasharray="3 2" />
          <path d={`M${K.w[0] - 5},${ty - 3} L${K.w[0]},${ty} L${K.w[0] - 5},${ty + 3} Z`} fill={SZ} /></g>)
      }
      el.push(<Skrzynka key={`w${pi}-${i}`} x={K.w} y={wy} h={wh} linie={[`${w.receptura ?? ''}${w.wspolnieZ.length ? ' *' : ''}`, `${fmtIle(w.szt)} szt · ${kg0(w.kg)} kg`, `${w.partia} · ${dm(w.data)}`]} />)
      if (!pozW.has(w.partia)) pozW.set(w.partia, ty)
    })
    if (m && p.produkcja.some(w => !w.zMasowania)) el.push(<text key={`bz${pi}`} x={K.m[0] + 4} y={mid + bh / 2 + 22} className="kd-t3">bez zapisu masowania</text>)
    const od = odbiorcyPartii(p); const oh = 18; const og = 6
    const oy0 = mid - (od.length * oh + (od.length - 1) * og) / 2
    od.forEach((o, i) => {
      const oy = oy0 + i * (oh + og)
      el.push(<Strzalka key={`wo${pi}-${i}`} x0={K.w[1]} y0={pozW.get(o.wyrob) ?? mid} x1={K.o[0]} y1={oy + oh / 2} kolor={o.czer ? CZ : o.przer ? SZ : POM} przer={o.przer} />)
      el.push(<g key={`o${pi}-${i}`}><rect x={K.o[0]} y={oy} width={K.o[1] - K.o[0]} height={oh} fill="#fff" stroke={o.czer ? CZ : INK} strokeWidth={0.8} strokeDasharray={o.przer ? '3 2' : undefined} />
        <text x={K.o[0] + 5} y={oy + 12} className={`kd-t2s${o.czer ? ' kd-czs' : ''}`}>{o.etykieta}</text></g>)
    })
    yy += lh + 16
  })
  const naglowki: [keyof typeof K, string][] = [['d', 'Dostawa'], ['p', 'Partia surowca'], ['r', 'Rozbiór'], ['m', 'Masowanie'], ['w', 'Wyrób'], ['o', 'Odbiorca']]
  return (
    <svg viewBox={`-2 -16 ${W + 4} ${total + 18}`} width="100%" role="img" aria-label="Przebieg dostawy" className="kd-svg">
      {naglowki.map(([kk, t]) => <text key={kk} x={K[kk][0]} y={-6} className="kd-h">{t}</text>)}
      {el}
    </svg>
  )
}
