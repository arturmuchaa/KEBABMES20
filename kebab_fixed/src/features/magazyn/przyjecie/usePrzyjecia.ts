/**
 * Dostawy czekające na magazyn — na każdym ekranie kiosku. Sygnał z serwera przychodzi od razu,
 * odpytywanie co 15 s jest zapasem. Gong gra przy nowej dostawie i powtarza się co 30 s,
 * dopóki ktoś nie otworzy ekranu przyjęcia; mruganie zostaje do przyjęcia towaru.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { magazynApi, type DostawaHala } from '@/lib/api'
import { useNaZywo } from '@/hooks/useNaZywo'
import { grajDostawa } from '../dzwiek'

const POWTORKA_MS = 30_000

export function usePrzyjecia(otwarty: boolean) {
  const [stan, setStan] = useState<{ czekaja: DostawaHala[]; przyjete: DostawaHala[]; wczytane: boolean; blad: boolean }>(
    { czekaja: [], przyjete: [], wczytane: false, blad: false })
  const widziane = useRef(new Set<string>())
  const zywy = useRef(true)
  const nr = useRef(0)

  const odswiez = useCallback(async () => {
    const moj = ++nr.current
    try {
      const d = await magazynApi.przyjecia()
      if (zywy.current && moj === nr.current) setStan({ czekaja: d.czekaja, przyjete: d.przyjete, wczytane: true, blad: false })
    } catch {
      if (zywy.current && moj === nr.current) setStan(s => ({ ...s, blad: true }))
    }
  }, [])

  useEffect(() => {
    zywy.current = true
    void odswiez()
    const t = setInterval(() => void odswiez(), 15_000)
    return () => { zywy.current = false; clearInterval(t) }
  }, [odswiez])
  useNaZywo(['przyjecia'], () => void odswiez(), { aktywny: true, zapasMs: 0 })

  const ids = stan.czekaja.map(d => d.id).join(',')
  useEffect(() => {
    const lista = ids ? ids.split(',') : []
    const nowa = lista.some(id => !widziane.current.has(id))
    if (nowa) grajDostawa()
    if (otwarty) { lista.forEach(id => widziane.current.add(id)); return }
    if (!nowa) return
    const t = setInterval(grajDostawa, POWTORKA_MS)
    return () => clearInterval(t)
  }, [ids, otwarty])

  return { ...stan, odswiez }
}
