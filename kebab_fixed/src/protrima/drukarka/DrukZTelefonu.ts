/**
 * Druk z telefonu (właściciel 2.01.2027): otwarta i zalogowana PROTRIMA na Windows sama zgłasza się
 * serwerowi i drukuje to, co ktoś zlecił z telefonu na ten komputer. Bez potwierdzania i bez okien.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { drukApi, type ZlecenieDruku } from '@/lib/api'
import { useNaZywo } from '@/hooks/useNaZywo'
import { natywny } from '@/lib/druk/natywny'
import { drukarkaNaTelefon, drukujZlecenie } from '@/lib/druk/zdalny'
import { stanTu } from '../modules/wysylki/subiektTu'
import type { Toast } from '../shell/context'

const CO_ILE_MS = 15_000, DRUKARKA_WAZNA_MS = 5 * 60_000, PROBY_WYNIKU = [2000, 5000, 15_000]
const czekaj = (ms: number) => new Promise(r => setTimeout(r, ms))

export function useDrukZTelefonu(toast: (t: Omit<Toast, 'id'>) => void): void {
  const [komputer, setKomputer] = useState('')
  const zajete = useRef(false), jeszcze = useRef(false), subiekt = useRef(false), drukarka = useRef({ nazwa: '', o: 0 }), pokaz = useRef(toast)
  pokaz.current = toast

  const drukuj = async (z: ZlecenieDruku) => {
    let w: Parameters<typeof drukApi.wynik>[1]
    try { w = { proba: z.proba, ok: true, ...await drukujZlecenie(z) } } catch (e) { w = { proba: z.proba, ok: false, powod: e instanceof Error ? e.message : String(e) } }
    pokaz.current(w.ok ? { kind: 'ok', title: `Wydrukowano z telefonu: ${z.tytul}`, detail: z.zlecil } : { kind: 'warn', title: `Nie wydrukowano z telefonu: ${z.tytul}`, detail: w.powod })
    // Powtarza się tylko odpowiedź. Gdy nie dojdzie wcale, telefon pokaże „nie wiadomo” i zapyta człowieka.
    for (let i = 0; ; i++) { try { await drukApi.wynik(z.id, w); return } catch { if (i >= PROBY_WYNIKU.length) return; await czekaj(PROBY_WYNIKU[i]) } }
  }

  const sprawdz = useCallback(async () => {
    if (!komputer) return
    if (zajete.current) { jeszcze.current = true; return }
    zajete.current = true
    try {
      do {
        jeszcze.current = false
        const d = drukarka.current
        if (!d.nazwa || Date.now() - d.o > DRUKARKA_WAZNA_MS) drukarka.current = { nazwa: await drukarkaNaTelefon().catch(() => ''), o: Date.now() }
        const { zlecenie } = await drukApi.pobierz(komputer, { drukarka: drukarka.current.nazwa, subiekt: subiekt.current })
        if (zlecenie) { await drukuj(zlecenie); jeszcze.current = true }
      } while (jeszcze.current)
    } catch { /* serwer chwilowo niedostępny: następne pytanie za 15 s */ } finally { zajete.current = false }
  }, [komputer]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let zywe = true
    void (async () => {
      if (!(await natywny.dostepny())) return
      subiekt.current = !!(await stanTu())?.tu
      const k = await natywny.komputer()
      if (zywe) setKomputer(k)
    })()
    return () => { zywe = false }
  }, [])
  useEffect(() => { void sprawdz() }, [sprawdz])
  useNaZywo(['druk'], () => void sprawdz(), { aktywny: !!komputer, zapasMs: CO_ILE_MS })
}
