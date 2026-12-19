import React, { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, MoreHorizontal } from 'lucide-react'
import { Menu, type Cmd, type MenuItem } from '../../shell/context'
import type { Akcja } from '../../ui/Akcje'

/**
 * Menu „Działania ▾” w nagłówku zamówienia — jedno miejsce ze wszystkimi akcjami:
 * polecenia zamówienia (te same co pasek narzędzi listy, `orderCommands`) i akcje otwartej zakładki,
 * które zakładka zgłasza przez `useDzialaniaZakladki`.
 */
export type Zgloszone = { nazwa: string; akcje: Akcja[] }

/** Mały magazyn poza stanem Reacta — zgłoszenie zakładki nie przerysowuje samej zakładki (bez pętli). */
function nowyMagazyn() {
  let biezace: { wlasciciel: object; z: Zgloszone } | null = null
  const sluchacze = new Set<() => void>()
  const powiadom = () => sluchacze.forEach(f => f())
  return {
    ustaw(wlasciciel: object, z: Zgloszone) { biezace = { wlasciciel, z }; powiadom() },
    usun(wlasciciel: object) { if (biezace?.wlasciciel === wlasciciel) { biezace = null; powiadom() } },
    pobierz: () => biezace?.z ?? null,
    subskrybuj(f: () => void) { sluchacze.add(f); return () => { sluchacze.delete(f) } },
  }
}
type Magazyn = ReturnType<typeof nowyMagazyn>
const Ctx = createContext<Magazyn | null>(null)

export function DzialaniaProvider({ children }: { children: React.ReactNode }) {
  const [m] = useState(nowyMagazyn)
  return <Ctx.Provider value={m}>{children}</Ctx.Provider>
}

/** Zakładka zgłasza swoje akcje (pasek + zaznaczenie). Bez Providera — nic nie robi. */
export function useDzialaniaZakladki(nazwa: string, akcje: Akcja[]): void {
  const m = useContext(Ctx)
  const ja = useRef({})
  useEffect(() => { m?.ustaw(ja.current, { nazwa, akcje }) })
  useEffect(() => { const w = ja.current; return () => m?.usun(w) }, [m])
}

export function useZgloszoneDzialania(): Zgloszone | null {
  const m = useContext(Ctx)
  return useSyncExternalStore(m?.subskrybuj ?? (() => () => {}), m?.pobierz ?? (() => null))
}

const zCmd = (c: Cmd): MenuItem => ({ label: c.label, icon: c.icon, kbd: c.kbd, onSelect: c.run, disabled: c.disabled, danger: c.danger, tip: c.tip })

/** Pozycje menu w stałej kolejności grup: Zamówienie · Ta zakładka · Drukuj · Dokumenty · Niebezpieczne. */
export function menuDzialan(cmds: Cmd[], zakladka: Zgloszone | null): MenuItem[] {
  const zam = cmds.filter(c => (c.group === 2 || c.group === 8) && !c.menu && !c.danger).map(zCmd)
  const widziane = new Set<string>()
  const tab = (zakladka?.akcje ?? []).filter(a => !a.ukryta && !widziane.has(a.id) && widziane.add(a.id))
    .map((a): MenuItem => ({ label: a.label, icon: a.icon, onSelect: a.run, disabled: a.disabled, danger: a.danger, tip: a.tip }))
  const druk = cmds.find(c => c.id === 'print')?.menu ?? []
  const dok = cmds.find(c => c.id === 'docs')?.menu ?? []
  const grozne = cmds.filter(c => c.danger && !c.menu).map(zCmd)
  const grupy: Array<[string, MenuItem[]]> = [
    ['Zamówienie', zam], [`Ta zakładka: ${zakladka?.nazwa ?? ''}`, tab], ['Drukuj', druk], ['Dokumenty', dok], ['Niebezpieczne', grozne],
  ]
  return grupy.filter(([, it]) => it.length).flatMap(([h, it]) => [{ header: h }, ...it])
}

/** Przycisk „Działania ▾” w nagłówku zamówienia (zwykły, nie główny). */
export function PrzyciskDzialan({ cmds }: { cmds: Cmd[] }) {
  const z = useZgloszoneDzialania()
  const [kotwica, setKotwica] = useState<Element | null>(null)
  return <>
    <button type="button" className="btn dzialania-btn" aria-haspopup="menu" aria-expanded={!!kotwica} aria-label="Działania zamówienia" data-tip="Wszystkie działania zamówienia"
      onClick={e => setKotwica(kotwica ? null : e.currentTarget)}><MoreHorizontal size={16} /><span className="dz-lbl">Działania</span><ChevronDown size={14} className="dz-lbl" /></button>
    {kotwica && <Menu anchor={kotwica} items={menuDzialan(cmds, z)} onClose={() => setKotwica(null)} align="right" />}
  </>
}
