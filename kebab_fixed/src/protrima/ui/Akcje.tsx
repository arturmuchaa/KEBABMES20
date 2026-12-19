import React, { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { Menu, type MenuItem } from '../shell/context'
import { ile } from '../data/tekst'

/**
 * Jeden układ akcji we wszystkich zakładkach (projekt 2026-12-19):
 *  - PasekAkcji — prawy górny róg sekcji: najwyżej 3 przyciski, główny ostatni, reszta w „Więcej ▾”;
 *  - PasekZaznaczenia — tylko gdy coś zaznaczone; sam się zwija (pełne → krótkie → „Więcej ▾”);
 *  - AkcjeRzeczy — akcje jednej palety/kartonu/dokumentu, czerwone „Usuń” osobno z prawej.
 */
export type Akcja = {
  id: string
  label: string
  /** Krótka etykieta na ciasny pasek zaznaczenia. */
  krotko?: string
  icon?: React.ReactNode
  run: () => void
  disabled?: boolean
  tip?: string
  glowna?: boolean
  danger?: boolean
  ukryta?: boolean
  /** Zawsze w „Więcej ▾” (rzadka akcja), nawet gdy na pasku jest miejsce. */
  wMenu?: boolean
  /** Główna stoi na swoim miejscu (ostatnia), ale bez niebieskiego — gdy jeszcze nie jest następnym krokiem. */
  przygaszona?: boolean
}

export type Poziom = 'pelny' | 'krotki' | 'menu'

const widoczne = (a: Akcja[]) => a.filter(x => !x.ukryta)
const doMenu = (a: Akcja[]): MenuItem[] => a.map(x => ({ label: x.label, icon: x.icon, onSelect: x.run, disabled: x.disabled, danger: x.danger, tip: x.tip }))

function Przycisk({ a, cls = 'btn sm', krotko }: { a: Akcja; cls?: string; krotko?: boolean }) {
  const label = krotko && a.krotko ? a.krotko : a.label
  return (
    <button type="button" className={`${cls}${a.glowna && !a.przygaszona ? ' primary' : ''}${a.danger ? ' danger' : ''}`} disabled={a.disabled} onClick={a.run}
      data-tip={a.tip ?? (label !== a.label ? a.label : undefined)}>{a.icon}{label}</button>
  )
}

function Wiecej({ akcje }: { akcje: Akcja[] }) {
  const [kotwica, setKotwica] = useState<Element | null>(null)
  if (!akcje.length) return null
  return <>
    <button type="button" className="btn sm" aria-haspopup="menu" aria-expanded={!!kotwica} onClick={e => setKotwica(kotwica ? null : e.currentTarget)}>Więcej<ChevronDown size={14} /></button>
    {kotwica && <Menu anchor={kotwica} items={doMenu(akcje)} onClose={() => setKotwica(null)} align="right" />}
  </>
}

/** Pasek zakładki: do dwóch zwykłych przycisków, „Więcej ▾”, główny na końcu. */
export function PasekAkcji({ akcje }: { akcje: Akcja[] }) {
  const v = widoczne(akcje)
  const glowna = v.find(a => a.glowna)
  const zwykle = v.filter(a => a !== glowna && !a.wMenu)
  const wMenu = v.filter(a => a !== glowna && a.wMenu)
  const naPasku = zwykle.length + (glowna ? 1 : 0) <= 3 && !wMenu.length ? zwykle : zwykle.slice(0, 2)
  const reszta = [...zwykle.slice(naPasku.length), ...wMenu]
  if (!v.length) return null
  return (
    <div className="tools akcje-pasek">
      {naPasku.map(a => <Przycisk key={a.id} a={a} />)}
      <Wiecej akcje={reszta} />
      {glowna && <Przycisk a={glowna} />}
    </div>
  )
}

/** Poziom zwinięcia paska zaznaczenia przy danej szerokości. */
export function poziomPaska(dostepne: number, szerPelna: number, szerKrotka: number): Poziom {
  if (dostepne >= szerPelna) return 'pelny'
  if (dostepne >= szerKrotka) return 'krotki'
  return 'menu'
}

/** Pasek akcji na zaznaczonych — pojawia się dopiero po zaznaczeniu. */
export function PasekZaznaczenia({ ile: n, rzeczownik, akcje, onOdznacz, poziom, dodatki }: {
  ile: number; rzeczownik: [string, string, string]; akcje: Akcja[]; onOdznacz: () => void; poziom?: Poziom; dodatki?: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const pomiar = useRef<HTMLDivElement>(null)
  const dod = useRef<HTMLSpanElement>(null)
  const v = widoczne(akcje)
  // Przemierz, gdy zmienia się to, co widać (akcja odkryta na żywo, inna etykieta), nie tylko liczba akcji.
  const podpis = `${n}|${v.map(a => `${a.id}:${a.label}:${a.krotko ?? ''}`).join('|')}`
  const [mierzony, setMierzony] = useState<Poziom>('pelny')
  const mierz = !poziom && typeof ResizeObserver !== 'undefined'
  useLayoutEffect(() => {
    const el = ref.current, m = pomiar.current
    if (!el || !m || typeof ResizeObserver === 'undefined') return
    const licz = () => {
      const extra = dod.current?.offsetWidth ?? 0
      const pelna = (m.querySelector<HTMLElement>('.pm-pelna')?.scrollWidth || 0) + extra
      const krotka = (m.querySelector<HTMLElement>('.pm-krotka')?.scrollWidth || 0) + extra
      setMierzony(poziomPaska(el.clientWidth, pelna, krotka))
    }
    const ro = new ResizeObserver(licz)
    ro.observe(el); licz()
    return () => ro.disconnect()
  }, [podpis, mierz])
  if (n <= 0) return null
  const p = poziom ?? mierzony
  const naPasku = p === 'menu' ? v.slice(0, 2) : v
  // Kopie do pomiaru nie montują `dodatki` (mogą mieć stan i efekty) — ich szerokość dodaje się z prawdziwego elementu.
  const wiersz = (kr: boolean, lista: Akcja[], wiecej: Akcja[], kopia = false) => <>
    <b className="zazn-ile">Zaznaczono {ile(n, ...rzeczownik)}</b>
    {!kopia && dodatki && <span ref={dod} className="zazn-dodatki">{dodatki}</span>}
    {lista.map(a => <Przycisk key={a.id} a={a} krotko={kr} />)}
    {wiecej.length > 0 && <Wiecej akcje={wiecej} />}
    <span className="zazn-grow" />
    <button type="button" className="btn sm ghost icon" aria-label="Odznacz wszystko" data-tip="Odznacz wszystko" onClick={onOdznacz}><X size={15} /></button>
  </>
  return (
    <div ref={ref} className="box zazn-pasek" data-poziom={p} role="toolbar" aria-label="Akcje na zaznaczonych">
      {wiersz(p !== 'pelny', naPasku, p === 'menu' ? v.slice(2) : [])}
      {/* Niewidoczna kopia (visibility: hidden) do pomiaru szerokości pełnej i krótkiej wersji. */}
      {mierz && <div ref={pomiar} className="zazn-pomiar" aria-hidden="true">
        <div className="pm-pelna">{wiersz(false, v, [], true)}</div>
        <div className="pm-krotka">{wiersz(true, v, [], true)}</div>
      </div>}
    </div>
  )
}

/** Akcje jednej rzeczy (paleta, karton, dokument): pod danymi, czerwone osobno z prawej. */
export function AkcjeRzeczy({ tytul, akcje }: { tytul: string; akcje: Akcja[] }) {
  const v = widoczne(akcje)
  if (!v.length) return null
  const zwykle = v.filter(a => !a.danger), grozne = v.filter(a => a.danger)
  return (
    <div className="akcje-rzeczy" role="group" aria-label={tytul}>
      <div className="akcje-rzeczy-h">{tytul}</div>
      <div className="akcje-rzeczy-b">
        {zwykle.map(a => <Przycisk key={a.id} a={a} />)}
        {grozne.length > 0 && <span className="akcje-rzeczy-danger">{grozne.map(a => <Przycisk key={a.id} a={a} />)}</span>}
      </div>
    </div>
  )
}
