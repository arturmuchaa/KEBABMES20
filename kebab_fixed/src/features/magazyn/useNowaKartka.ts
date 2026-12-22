import { useEffect, useRef } from 'react'
import { magazynApi, type KartonDoWazenia } from '@/lib/api'

/** Zmniejszony karton czeka na kartkę z biura — sprawdzaj co 5 s, aż ją wydrukują. */
export function useNowaKartka(kod: string | undefined, czeka: boolean, onStan: (k: KartonDoWazenia) => void) {
  const cb = useRef(onStan)
  cb.current = onStan
  useEffect(() => {
    if (!kod || !czeka) return
    let zyje = true
    const t = setInterval(() => {
      magazynApi.mrozniaSprawdz(kod).then(k => { if (zyje && k.result === 'OK') cb.current(k) }).catch(() => undefined)
    }, 5000)
    return () => { zyje = false; clearInterval(t) }
  }, [kod, czeka])
}
