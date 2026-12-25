import { useEffect, useState } from 'react'
import { BASE } from '@/lib/api'

const CO_ILE_MS = 10_000
/** Sieć hali potrafi zamilknąć bez błędu — cisza dłuższa niż to też jest brakiem połączenia. */
const CZEKAJ_MS = 8_000

/** Łączność z serwerem: pytanie o /health co 10 s + zdarzenia przeglądarki. */
export function useServerOnline(): boolean {
  const [online, setOnline] = useState(true)
  useEffect(() => {
    let alive = true
    const ping = async () => {
      const stop = new AbortController()
      const zegar = setTimeout(() => stop.abort(), CZEKAJ_MS)
      try {
        const r = await fetch(`${BASE}/health`, { cache: 'no-store', signal: stop.signal })
        if (alive) setOnline(r.ok)
      } catch {
        if (alive) setOnline(false)
      } finally {
        clearTimeout(zegar)
      }
    }
    void ping()
    const t = setInterval(ping, CO_ILE_MS)
    const on = () => { void ping() }
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      alive = false; clearInterval(t)
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}
