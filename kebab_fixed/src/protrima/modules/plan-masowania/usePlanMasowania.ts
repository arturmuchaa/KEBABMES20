import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../../shell/context'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { ingredientsApi, meatStockApi, mixingOrdersApi, planowanieApi, recipesApi, type MixingDemandRow, type StaleMixingOrder } from '@/lib/api'
import type { IngredientStock, Recipe } from '@/features/ingredients/types'
import { autoFefoDistribute } from '@/features/products/lib/autoFefo'
import { liveFreeByLot, reservedByLot, withDayPool } from '@/features/products/lib/planLiveBalance'
import { fefoLotCompare } from '@/lib/utils/fefo'
import {
  bilans, bledy, doZapisu, dzisIso, fmt, kgWiersza, nazwaDnia, nietykalny, nowyKlucz, odcisk, pierwszyBlad, potrzebyNaZywo, przyprawyPlanu, rodzajDnia,
  inneMieso, miesoWiersza, toZs, wypelniony, zOgonem, zPlanu, type LotPlanu, type PartiaMiesa, type PozycjaSerwera, type Potrzeba, type Wiersz,
} from './model'

const opisz = (l: { meatLotId: string; kgPlanned: number }, partie: PartiaMiesa[]): LotPlanu => {
  const p = partie.find(x => x.id === l.meatLotId)
  return { ...l, lotNo: p?.lotNo, materialTypeId: p?.materialTypeId, materialName: p?.materialName, supplierName: p?.supplierName }
}

/**
 * Plan masowania na dzień — stan i zapis bez wyglądu. Wspólne dla biura i telefonu,
 * żeby pula mięsa, FEFO i szkice liczyły się wszędzie tak samo.
 * `zablokuj` — otwarte okno: odświeżanie na żywo nie rusza wtedy planu pod ręką piszącego.
 * `naBlad` — dostaje id pola, którego nie da się zapisać.
 */
export function usePlanMasowania({ active, start, zablokuj = false, naBlad }: { active: boolean; start?: string; zablokuj?: boolean; naBlad?: (pole: string) => void }) {
  const app = useApp()
  const bladRef = useRef(naBlad); bladRef.current = naBlad
  const dzis = dzisIso()
  const [dzien, setDzien] = useState(start ?? dzis)
  const rodzaj = rodzajDnia(dzien, dzis)
  const tylkoPodglad = rodzaj === 'miniony'

  const recepturyRes = useApi(() => recipesApi.list())
  const stanyRes = useApi(() => ingredientsApi.stock())
  const potrzebyRes = useApi(() => mixingOrdersApi.demand(dzien), [dzien])
  const zalegleRes = useApi(() => mixingOrdersApi.stale())
  // useApi zwraca nowy obiekt przy każdym renderze — w zależnościach tylko stałe `refetch`.
  const odswiezPotrzeby = potrzebyRes.refetch, odswiezZalegle = zalegleRes.refetch, odswiezStany = stanyRes.refetch

  const [wiersze, setWiersze] = useState<Wiersz[]>([])
  const [zapisany, setZapisany] = useState('[]')
  const [mieso, setMieso] = useState<Array<Record<string, unknown>>>([])
  const [wlasne, setWlasne] = useState<Map<string, number>>(new Map())
  const [wczytano, setWczytano] = useState<string | null>(null)
  const [bladPlanu, setBladPlanu] = useState<string | null>(null)
  const [zapisuje, setZapisuje] = useState(false)
  const [bladZapisu, setBladZapisu] = useState<string | null>(null)
  const [pokazBledy, setPokazBledy] = useState(false)
  // Szkic z modułu Planowanie (status draft — hala go nie widzi). Przeniesiony do planu
  // staje się zwykłymi pozycjami; po zapisie planu szkic znika z serwera.
  const [szkice, setSzkice] = useState<Array<{ id: string; recipeId: string; recipeName: string; meatKg: number; materialTypeId?: string; materialName?: string }>>([])
  const zeSzkicu = useRef<string[]>([])
  const wczytajSzkice = useCallback((d: string) => {
    planowanieApi.szkiceMasowania(d)
      .then(r => { if (dzienRef.current === d) setSzkice((r ?? []).map((x: Record<string, unknown>) => ({ id: String(x.id), recipeId: String(x.recipeId ?? ''), recipeName: String(x.recipeName ?? ''), meatKg: Number(x.meatKg) || 0,
        materialTypeId: String(x.materialTypeId ?? '') || undefined, materialName: String(x.materialName ?? '') || undefined }))) })
      .catch(() => setSzkice([]))
  }, [])

  const zmieniony = odcisk(wiersze) !== zapisany
  const zmienionyRef = useRef(false); zmienionyRef.current = zmieniony
  const oknoRef = useRef(false); oknoRef.current = zablokuj || zapisuje
  const dzienRef = useRef(dzien); dzienRef.current = dzien

  const receptury = useMemo(() => new Map(((recepturyRes.data ?? []) as Recipe[]).map(r => [r.id, r])), [recepturyRes.data])
  const stany = (stanyRes.data ?? null) as IngredientStock[] | null

  // Plan i magazyn mięsa w PARZE, z jednej chwili: pula dnia = wolne z API + rezerwacje wczytanego planu.
  const wczytaj = useCallback(async (d: string) => {
    try {
      const [plan, ms] = await Promise.all([mixingOrdersApi.dayPlan(d), meatStockApi.list(true)])
      if (dzienRef.current !== d) return
      const w = zPlanu(plan.items as unknown as PozycjaSerwera[])
      setWiersze(rodzajDnia(d) === 'miniony' ? w : zOgonem(w))
      setZapisany(odcisk(w))
      setWlasne(reservedByLot(w))
      setMieso((ms.data ?? []) as unknown as Array<Record<string, unknown>>)
      setBladPlanu(null); setWczytano(d)
    } catch (e) {
      if (dzienRef.current === d) { setBladPlanu(e instanceof Error ? e.message : 'Nie udało się pobrać planu'); setWczytano(d) }
    }
  }, [])
  useEffect(() => {
    setWczytano(null); setPokazBledy(false); setBladZapisu(null)
    zeSzkicu.current = []
    void wczytaj(dzien); wczytajSzkice(dzien)
  }, [dzien, wczytaj, wczytajSzkice])

  const odswiez = useCallback(() => {
    void odswiezPotrzeby(); void odswiezZalegle(); void odswiezStany()
    if (!zmienionyRef.current) void wczytaj(dzienRef.current)
  }, [odswiezPotrzeby, odswiezZalegle, odswiezStany, wczytaj])
  // Na żywo: panel masowni i zamówienia zmieniają plan w ciągu dnia — odświeżamy od razu,
  // ale nigdy pod ręką piszącego (niezapisany szkic albo otwarte okno).
  useNaZywo(['plan', 'zamowienia'], () => {
    void odswiezPotrzeby(); void odswiezZalegle(); void odswiezStany()
    if (!zmienionyRef.current && !oknoRef.current) void wczytaj(dzienRef.current)
  }, { aktywny: active })

  const partie = useMemo<PartiaMiesa[]>(() => withDayPool(
    mieso.filter(m => m.status !== 'DEPLETED' && m.status !== 'IN_PRODUCTION').map(m => ({
      id: String(m.id), lotNo: String(m.lotNo ?? ''), kgAvailable: Math.max(0, Number(m.kgAvailable) || 0), expiryDate: String(m.expiryDate ?? ''),
      materialName: m.materialName ? String(m.materialName) : undefined, materialTypeId: m.materialTypeId ? String(m.materialTypeId) : undefined,
      supplierName: m.supplierName ? String(m.supplierName) : undefined,
    })), wlasne,
  ).sort((a, b) => fefoLotCompare({ expiryDate: a.expiryDate, no: a.lotNo, id: a.id }, { expiryDate: b.expiryDate, no: b.lotNo, id: b.id })), [mieso, wlasne])
  const wPlanie = useMemo(() => reservedByLot(wiersze), [wiersze])
  const wolne = useMemo(() => liveFreeByLot(partie, wPlanie), [partie, wPlanie])
  const b = useMemo(() => bilans(wiersze, receptury, partie), [wiersze, receptury, partie])
  const przyprawy = useMemo(() => przyprawyPlanu(wiersze, receptury, stany), [wiersze, receptury, stany])
  const brakiPrzypraw = przyprawy.filter(p => p.brak > 0.0005)
  const potrzeby = useMemo(() => potrzebyNaZywo(wiersze, (potrzebyRes.data?.items ?? []) as MixingDemandRow[], receptury), [wiersze, potrzebyRes.data, receptury])
  const doZamasowania = potrzeby.filter(p => p.brakKg > 0).length
  const zalegle = ((zalegleRes.data ?? []) as StaleMixingOrder[]).filter(z => z.planDate !== dzien)
  const bl = useMemo(() => bledy(wiersze), [wiersze])
  // Stałe referencje: `cmds` zależy od nich, a każde nowe `cmds` → setCmds → render powłoki → render modułu (pętla).
  const brak = useMemo(() => pierwszyBlad(wiersze, bl), [wiersze, bl])
  const pelne = useMemo(() => wiersze.filter(wypelniony), [wiersze])
  const nazwa = (w: Wiersz) => receptury.get(w.recipeId)?.name ?? ''

  // ── Edycja szkicu ──
  const ustaw = (klucz: string, p: Partial<Wiersz>) => { setWiersze(s => zOgonem(s.map(w => w.klucz === klucz ? { ...w, ...p } : w))); setBladZapisu(null) }
  const usun = (klucz: string) => { setWiersze(s => zOgonem(s.filter(w => w.klucz !== klucz))) }
  const zPotrzeby = (p: Potrzeba): string => {
    const klucz = nowyKlucz()
    setWiersze(s => zOgonem([...s.filter(wypelniony), { klucz, recipeId: p.recipeId, kg: String(p.proponowaneMiesoKg), uwagi: '', status: 'new', lots: [], miesoId: p.materialTypeId, miesoNazwa: p.materialName }]))
    app.toast({ kind: 'ok', title: `${[p.recipeName, inneMieso(p)].filter(Boolean).join(', ')}: ${fmt(p.proponowaneMiesoKg)} kg mięsa w planie`, detail: `pokrywa brak ${fmt(p.brakKg)} kg półproduktu — zapisz plan, żeby trafił na masownię` })
    return klucz
  }
  const przeniesSzkic = () => {
    const nowe = szkice.filter(z => !zeSzkicu.current.includes(z.id))
    if (!nowe.length) return
    setWiersze(s => zOgonem([...s.filter(wypelniony), ...nowe.map(z => ({ klucz: nowyKlucz(), recipeId: z.recipeId, kg: String(z.meatKg), uwagi: '', status: 'new' as const, lots: [], miesoId: z.materialTypeId, miesoNazwa: z.materialName }))]))
    zeSzkicu.current = [...zeSzkicu.current, ...nowe.map(z => z.id)]
    fefo()
    app.toast({ kind: 'ok', title: `Szkic przeniesiony do planu: ${nowe.length} poz.`, detail: 'Partie mięsa dobrane FEFO — sprawdź i zapisz plan, żeby trafił na masownię.' })
  }
  const odrzucSzkic = async () => {
    await Promise.all(szkice.map(z => planowanieApi.usunSzkic(z.id).catch(() => null)))
    zeSzkicu.current = []; wczytajSzkice(dzien)
    app.toast({ kind: 'ok', title: 'Szkic odrzucony' })
  }
  // FEFO: każda pozycja dostaje partie swojego mięsa (udko albo filet). Partie po wierszach w kolejności; pozycje w masownicy trzymają swoje.
  const fefo = useCallback((tylko?: string) => {
    setWiersze(s => {
      const cele = s.filter(w => wypelniony(w) && !nietykalny(w) && kgWiersza(w) > 0 && (!tylko || w.klucz === tylko))
      const zajete = new Map<string, number>()
      s.forEach(w => { if (cele.includes(w)) return; w.lots.forEach(l => zajete.set(l.meatLotId, (zajete.get(l.meatLotId) ?? 0) + (l.kgPlanned || 0))) })
      // Filet i inne dobrane ręcznie zostają przy pozycji — automat przestawia tylko mięso z/s.
      const inne = new Set(partie.filter(p => !toZs(p)).map(p => p.id))
      cele.forEach(w => w.lots.filter(l => inne.has(l.meatLotId)).forEach(l => zajete.set(l.meatLotId, (zajete.get(l.meatLotId) ?? 0) + (l.kgPlanned || 0))))
      const dist: ReturnType<typeof autoFefoDistribute> = {}
      const mieso = new Map(cele.map(w => [w.klucz, miesoWiersza(w).id]))
      new Set(mieso.values()).forEach(rodzajMiesa => Object.assign(dist, autoFefoDistribute(
        cele.filter(w => mieso.get(w.klucz) === rodzajMiesa).map(w => ({ rowKey: w.klucz, kg: Math.max(0, kgWiersza(w) - w.lots.filter(l => inne.has(l.meatLotId)).reduce((a, l) => a + (l.kgPlanned || 0), 0)) })),
        partie.filter(p => toZs(p) ? toZs({ materialTypeId: rodzajMiesa }) : p.materialTypeId === rodzajMiesa)
          .map(p => ({ id: p.id, expiryDate: p.expiryDate, kgFree: Math.max(0, p.kgAvailable - (zajete.get(p.id) ?? 0)) })),
      )))
      const polacz = (a: LotPlanu[], b: LotPlanu[]) => b.reduce((o, l) => {
        const i = o.findIndex(x => x.meatLotId === l.meatLotId)
        return i < 0 ? [...o, l] : o.map((x, j) => j === i ? { ...x, kgPlanned: x.kgPlanned + l.kgPlanned } : x)
      }, a)
      return s.map(w => cele.includes(w) ? { ...w, lots: polacz(w.lots.filter(l => inne.has(l.meatLotId)), (dist[w.klucz] ?? []).map(l => opisz(l, partie))) } : w)
    })
  }, [partie])

  const zapisz = useCallback(async (): Promise<boolean> => {
    if (zapisuje || tylkoPodglad) return false
    if (brak) { setPokazBledy(true); bladRef.current?.(brak.pole); return false }
    if (!zmieniony) return true
    setZapisuje(true); setBladZapisu(null)
    try {
      await mixingOrdersApi.saveDayPlan(doZapisu(wiersze), dzien)
      if (zeSzkicu.current.length) {
        await Promise.all(zeSzkicu.current.map(id => planowanieApi.usunSzkic(id).catch(() => null)))
        zeSzkicu.current = []
        wczytajSzkice(dzien)
      }
      await wczytaj(dzien)
      setPokazBledy(false)
      app.toast({ kind: 'ok', title: `Plan masowania na ${nazwaDnia(dzien, dzis)} zapisany`, detail: `${b.pozycji} poz. · ${fmt(b.miesoKg)} kg mięsa → ${fmt(b.polproduktKg)} kg półproduktu${b.bezPartiiKg > 0.5 ? ` · ${fmt(b.bezPartiiKg)} kg bez partii` : ''}` })
      void odswiezPotrzeby()
      return true
    } catch (e) { setBladZapisu(e instanceof Error ? e.message : 'Nie udało się zapisać planu'); return false } finally { setZapisuje(false) }
  }, [zapisuje, tylkoPodglad, brak, zmieniony, wiersze, dzien, dzis, wczytaj, wczytajSzkice, app, b, odswiezPotrzeby])

  return {
    dzis, dzien, setDzien, rodzaj, tylkoPodglad, potrzebyRes, zalegleRes, stanyRes, odswiezPotrzeby, wiersze, setWiersze, wczytano, bladPlanu, zapisuje, bladZapisu, pokazBledy, setPokazBledy, szkice, zeSzkicu, zmieniony, receptury, stany, wczytaj, odswiez, partie, wPlanie, wolne, b, przyprawy, brakiPrzypraw, potrzeby, doZamasowania, zalegle, bl, brak, pelne, nazwa, ustaw, usun, zPotrzeby, przeniesSzkic, odrzucSzkic, fefo, zapisz,
  }
}
