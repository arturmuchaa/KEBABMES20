import { useEffect, useRef } from 'react'

/**
 * Czytnik kodów działa jak klawiatura: „pisze” kod i kończy Enterem. Na ekranie
 * startowym nie ma pola w fokusie, więc łapiemy klawisze z całego okna —
 * pracownik skanuje etykietę bez dotykania ekranu. Klawisze wpisywane w pole
 * tekstowe zostają dla tego pola.
 */
export function useSkanerGlobalny(aktywny: boolean, onKod: (kod: string) => void) {
  const bufor = useRef('')
  const ostatni = useRef(0)
  const cb = useRef(onKod)
  cb.current = onKod
  useEffect(() => {
    if (!aktywny) return
    const nasluch = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      const teraz = Date.now()
      // Czytnik pisze szybko; przerwa ponad sekundę to już nie ten sam kod.
      if (teraz - ostatni.current > 1000) bufor.current = ''
      ostatni.current = teraz
      if (e.key === 'Enter') {
        const kod = bufor.current.trim()
        bufor.current = ''
        if (kod.length >= 3) cb.current(kod)
        return
      }
      if (e.key.length === 1) bufor.current += e.key
    }
    window.addEventListener('keydown', nasluch)
    return () => window.removeEventListener('keydown', nasluch)
  }, [aktywny])
}
