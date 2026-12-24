import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AppCtx, type AppApi } from '../shell/context'

/** Logika wspólna z biurem potrzebuje tylko komunikatów i przejścia do kursu albo zamówienia. */
export function Kontekst({ children }: { children: React.ReactNode }) {
  const [info, setInfo] = useState<{ title: string; detail?: string; kind?: string } | null>(null)
  const zegar = useRef<ReturnType<typeof setTimeout>>()
  const app = useMemo(() => ({
    toast: t => { setInfo(t); clearTimeout(zegar.current); zegar.current = setTimeout(() => setInfo(null), 6000) },
    openKurs: id => { location.hash = `#/wyjazd/${encodeURIComponent(id)}` },
    openOrder: id => { location.hash = `#/zamowienie/${encodeURIComponent(id)}` },
  }) as Partial<AppApi> as AppApi, [])
  return <AppCtx.Provider value={app}>{children}
    {info && <div className={`t-info${info.kind === 'warn' ? ' uwaga' : ''}`} role="status" onClick={() => setInfo(null)}><b>{info.title}</b>{info.detail && <span>{info.detail}</span>}</div>}</AppCtx.Provider>
}

/** Niezapisany plan: „wstecz” i zmiana ekranu pytają, zanim zmiany przepadną. */
let niezapisane = false
export const moznaWyjsc = () => !niezapisane || window.confirm('Plan ma niezapisane zmiany. Wyjść bez zapisania?')
export function useStraz(zmieniony: boolean) {
  useEffect(() => {
    niezapisane = zmieniony
    if (!zmieniony) return
    const f = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', f)
    return () => { niezapisane = false; window.removeEventListener('beforeunload', f) }
  }, [zmieniony])
}
