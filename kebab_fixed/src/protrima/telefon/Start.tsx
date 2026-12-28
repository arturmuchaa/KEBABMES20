import React, { useEffect, useState } from 'react'
import { LogoStart } from '../brand/Logo'

const RUCH = 1250, ZNIKA = 180
const bezRuchu = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Ekran startowy telefonu (właściciel 28.12.2026: logo za duże, ma się „tworzyć”).
 * Leży NA programie, który pod spodem już się wczytuje, więc animacja nie wydłuża startu
 * wolnej sieci, a dotknięcie od razu ją zamyka.
 */
export function Start({ laczy }: { laczy: boolean }) {
  const [ruch, setRuch] = useState(() => !bezRuchu()), [jest, setJest] = useState(true), [dlugo, setDlugo] = useState(false)
  useEffect(() => { const t = setTimeout(() => setRuch(false), RUCH), d = setTimeout(() => setDlugo(true), 2500); return () => { clearTimeout(t); clearTimeout(d) } }, [])
  const koniec = !ruch && !laczy
  useEffect(() => { if (!koniec) return; const t = setTimeout(() => setJest(false), ZNIKA); return () => clearTimeout(t) }, [koniec])
  if (!jest) return null
  return <div className={`t-start${koniec ? ' koniec' : ''}`} onPointerDown={() => setRuch(false)}>
    <LogoStart height={28} />{laczy && dlugo && <p role="status">Łączenie z serwerem…</p>}</div>
}
