/**
 * Wspólny stan załadunku auta — JEDYNE źródło prawdy ekranu skanera.
 *
 * Zasada: ekran nie liczy potwierdzeń sam. Każda operacja idzie na serwer
 * i kończy się PRZYJĘCIEM ŚWIEŻEJ MIGAWKI stamtąd. HMI dostaje migawkę
 * razem z potwierdzeniem skanu — bez dodatkowego round-tripu GET. Dzięki temu nie może powstać
 * rozjazd „front mówi 10/10, backend 8/10".
 *
 * POLLING służy synchronizacji INNYCH stanowisk. Identyczna odpowiedź nie
 * powoduje przerysowania, podobnie jak w `useApi` w pozostałych ekranach.
 * Własny skan nie czeka na polling:
 * zielony kafel pojawia się po odpowiedzi POST, bez optymistycznego +1.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { vehicleLoadingApi, type VehicleState } from '@/lib/api'
import { useNaZywo } from '@/hooks/useNaZywo'

/** Co ile dopytujemy serwer o stan auta. */
export const POLL_MS = 4000

export interface UseVehicleLoading {
  aktualizacja: Date | null
  stan: VehicleState | null
  /** Pierwsze ładowanie — dopiero wtedy wolno pokazać „pusto". */
  ladowanie: boolean
  /** Czy ostatni kontakt z serwerem się udał. */
  online: boolean
  /** Zapis bez migawki wymaga synchronizacji przed zamknięciem kursu. */
  czekaNaStan: boolean
  /** Wymuś odczyt teraz (po skanie, po akcji, po kliknięciu odśwież). */
  odswiez: () => Promise<VehicleState | null>
  /** Odczyt po zapisie, bez zajmowania kolejki skanera. */
  odswiezPoZapisie: () => void
  /** Przyjmij migawkę zwróconą przez operację zapisu — bez dodatkowego GET-a. */
  przyjmij: (s: VehicleState) => void
}

/** Czy migawka różni się od poprzedniej.
 *
 *  Odpytywanie co 4 s ustawiałoby stan także wtedy, gdy serwer oddaje
 *  IDENTYCZNE dane — a każde takie ustawienie przerysowuje ekran i mruga
 *  paskami postępu. `useApi` w tym projekcie rozwiązuje to tak samo
 *  i z tego samego powodu; nie powielamy pomysłu, tylko wzorzec.
 */
function inna(a: unknown, b: unknown): boolean {
  if (a === b) return false
  try { return JSON.stringify(a) !== JSON.stringify(b) } catch { return true }
}

export function useVehicleLoading(vehicleId: string): UseVehicleLoading {
  const [stan, setStan] = useState<VehicleState | null>(null)
  const [ladowanie, setLadowanie] = useState(true)
  const [online, setOnline] = useState(true)
  const [aktualizacja, setAktualizacja] = useState<Date | null>(null)
  const [czekaNaStan, setCzekaNaStan] = useState(false)
  const numer = useRef(0)
  // Żywotność komponentu — polling nie może pisać po odmontowaniu.
  const zywy = useRef(true)
  // Ostatnia migawka poza stanem Reacta — do porównania bez re-renderu.
  const ostatnia = useRef<VehicleState | null>(null)

  const odswiez = useCallback(async (): Promise<VehicleState | null> => {
    if (!vehicleId) return null
    const n = ++numer.current
    try {
      const s = await vehicleLoadingApi.state(vehicleId)
      if (!zywy.current || n !== numer.current) return null
      if (inna(ostatnia.current, s)) {
        ostatnia.current = s
        setStan(s)
      }
      setOnline(true)
      setAktualizacja(new Date())
      setCzekaNaStan(false)
      return s
    } catch (e) {
      // Zerwana sieć NIE kasuje ostatniej znanej migawki — magazynier ma
      // dalej widzieć, co ma na aucie. Zmienia się tylko znacznik OFFLINE,
      // żeby wiedział, że patrzy na dane sprzed chwili.
      if (zywy.current && n === numer.current) setOnline(false)
      return null
    } finally {
      if (zywy.current && n === numer.current) setLadowanie(false)
    }
  }, [vehicleId])

  const odswiezPoZapisie = useCallback(() => {
    setCzekaNaStan(true)
    // odswiez podbija numer synchronicznie: starszy GET nie może zdjąć tej
    // blokady. Zdejmuje ją dopiero przyjęta migawka z nowego odczytu/pollingu.
    void odswiez()
  }, [odswiez])

  const przyjmij = useCallback((s: VehicleState) => {
    if (!zywy.current) return
    numer.current++
    ostatnia.current = s
    setStan(s)
    setOnline(true)
    setAktualizacja(new Date())
    setCzekaNaStan(false)
  }, [])

  useEffect(() => {
    zywy.current = true
    setLadowanie(true)
    void odswiez()
    const t = setInterval(() => { void odswiez() }, POLL_MS)
    // Powrót do ekranu (telefon w kieszeni, kiosk wybudzony) — nie czekamy
    // na kolejny tik, bo przez ten czas ktoś mógł zamknąć załadunek.
    const naWidocznosc = () => { if (!document.hidden) void odswiez() }
    document.addEventListener('visibilitychange', naWidocznosc)
    window.addEventListener('online', naWidocznosc)
    return () => {
      zywy.current = false
      numer.current++
      clearInterval(t)
      document.removeEventListener('visibilitychange', naWidocznosc)
      window.removeEventListener('online', naWidocznosc)
    }
  }, [odswiez])

  // Na żywo (etap 3): skan z drugiego skanera / biura → stan od razu; tik POLL_MS zostaje jako zapas.
  useNaZywo(['zaladunek'], () => { void odswiez() }, { aktywny: true, zapasMs: 0 })

  return { stan, ladowanie, online, aktualizacja, czekaNaStan, odswiez, odswiezPoZapisie, przyjmij }
}
