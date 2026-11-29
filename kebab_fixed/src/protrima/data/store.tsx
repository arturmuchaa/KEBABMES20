import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { clientOrdersApi, clientsApi, finishedGoodsApi, orderPalletsApi, productionPlansApi, wzApi, zaladunkiApi, type OrderPallet, type WzDoc, type ZaladunekDoWydruku } from '@/lib/api'
import type { Client as ApiClient, ClientOrder, FinishedGoodsItem } from '@/lib/mockApi'
import { mapujWyrob, mapujZamowienie, planyPozycji } from './mapuj'
import type { AutoZamowienia, Order } from './model'
import type { StockPos } from './stock'
import { useNaZywo } from '@/hooks/useNaZywo'

/**
 * Stan PROTRIMA: zamówienia i magazyn wyrobu gotowego z API kopii bazy.
 * Backend jest jedynym źródłem prawdy — tu nic nie jest liczone „na boku”
 * ani zmieniane lokalnie. Zapis (faza 3) będzie wołał istniejące endpointy
 * i odświeżał ten stan.
 */
interface Store {
  orders: Order[]
  stock: StockPos[]
  byId: (id: string) => Order | undefined
  loading: boolean
  error: string | null
  /** Kiedy ostatnio udało się pobrać dane. */
  stamp: Date | null
  refresh: () => Promise<void>
}
const Ctx = createContext<Store>(null as unknown as Store)
export const useOrders = () => useContext(Ctx)
export const useMes = useOrders

/** Na żywo (spec 2026-11-29, etap 2): sygnał zmiany z serwera → pobranie, najwyżej co 3 s
 *  (pobranie jest ciężkie: zamówienia + palety każdego otwartego + kursy). Zapas co 60 s. */
const TEMATY_STANU = ['zamowienia', 'zaladunek', 'wyrob', 'plan'] as const
const MIN_ODSTEP_MS = 3000

interface Surowe {
  orders: ClientOrder[]
  clients: ApiClient[]
  wz: WzDoc[]
  plans: Array<{ planNo: string; status?: string; lines: Array<{ clientOrderLineId?: string | null }> }>
  fg: FinishedGoodsItem[]
  pallets: Record<string, OrderPallet[]>
  zaladunki: Record<string, AutoZamowienia>
}

/** Zapytanie pomocnicze: brak danych pobocznych (np. WZ) nie może zablokować listy zamówień. */
const albo = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback)

async function pobierz(): Promise<Surowe> {
  const [orders, clients, wz, plans, fg] = await Promise.all([
    clientOrdersApi.list(undefined, true),
    albo(clientsApi.list(), [] as ApiClient[]),
    albo(wzApi.list(), [] as WzDoc[]),
    albo(productionPlansApi.list(), []),
    albo(finishedGoodsApi.list(), [] as FinishedGoodsItem[]),
  ])
  // Palety tylko dla zamówień w toku — zamknięte nie zmieniają już rozpisu.
  const otwarte = orders.filter(o => o.status !== 'done' && o.status !== 'cancelled')
  const pary = await Promise.all(otwarte.map(o => albo(orderPalletsApi.list(o.id), [] as OrderPallet[]).then(p => [o.id, p] as const)))
  return { orders, clients, wz, plans, fg, pallets: Object.fromEntries(pary), zaladunki: await autaKursow() }
}

/**
 * Zamówienia z zakończonych kursów, które czekają na papiery biura → auto.
 * Lista kursów nie niesie id zamówień — dociągamy szczegóły (kursów czeka zwykle kilka).
 */
export async function autaKursow(): Promise<Record<string, AutoZamowienia>> {
  const kursy = await albo(zaladunkiApi.doWydruku(), [] as ZaladunekDoWydruku[])
  const szczegoly = await Promise.all(kursy.map(k => albo(zaladunkiApi.get(k.id) as Promise<{ plate?: string; finished_at?: string; pozycje?: Array<{ order_id?: string; wz_status?: string }> } | null>, null)))
  const out: Record<string, AutoZamowienia> = {}
  szczegoly.forEach((d, i) => (d?.pozycje ?? []).forEach(p => {
    if (!p.order_id) return
    // wz_status pozycji kursu: do_wystawienia / rozjazd = czeka na biuro, wystawiony = papiery zrobione.
    const czekaNaBiuro = p.wz_status ? p.wz_status !== 'wystawiony' : undefined
    // Zamówienie w dwóch kursach (lista od najnowszego): zostaje pierwszy, chyba że dopiero dalszy czeka na biuro.
    const byl = out[p.order_id]
    if (byl && (byl.czekaNaBiuro || !czekaNaBiuro)) return
    out[p.order_id] = { plate: d?.plate || kursy[i].plate, at: d?.finished_at || kursy[i].finishedAt || undefined, czekaNaBiuro }
  }))
  return out
}

export function OrdersProvider({ children }: { children: React.ReactNode }) {
  const [raw, setRaw] = useState<Surowe | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [stamp, setStamp] = useState<Date | null>(null)
  const inFlight = useRef<Promise<void> | null>(null)

  const refresh = useCallback(() => {
    if (inFlight.current) return inFlight.current
    const p = (async () => {
      try {
        const r = await pobierz()
        setRaw(r); setError(null); setStamp(new Date())
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setLoading(false)
        inFlight.current = null
      }
    })()
    inFlight.current = p
    return p
  }, [])

  useEffect(() => { refresh() }, [refresh])
  // Okno zminimalizowane nie słucha; po powrocie pobiera od razu (useNaZywo: nieaktywny → aktywny).
  const [widoczne, setWidoczne] = useState(() => typeof document === 'undefined' || !document.hidden)
  useEffect(() => {
    const f = () => setWidoczne(!document.hidden)
    document.addEventListener('visibilitychange', f)
    return () => document.removeEventListener('visibilitychange', f)
  }, [])
  useNaZywo([...TEMATY_STANU], refresh, { aktywny: widoczne, minOdstepMs: MIN_ODSTEP_MS })

  const orders = useMemo<Order[]>(() => {
    if (!raw) return []
    const ctx = { clients: raw.clients, pallets: raw.pallets, wz: raw.wz, planByLine: planyPozycji(raw.plans), zaladunki: raw.zaladunki }
    return raw.orders.map(o => mapujZamowienie(o, ctx))
  }, [raw])
  const stock = useMemo<StockPos[]>(() => raw ? raw.fg.map(f => mapujWyrob(f, orders)).filter((x): x is StockPos => !!x) : [], [raw, orders])

  const value = useMemo(() => ({
    orders, stock, loading, error, stamp, refresh,
    byId: (id: string) => orders.find(o => o.id === id),
  }), [orders, stock, loading, error, stamp, refresh])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
