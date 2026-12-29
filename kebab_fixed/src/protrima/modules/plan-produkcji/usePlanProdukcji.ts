import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../../shell/context'
import { useApi } from '@/hooks/useApi'
import { clientOrdersApi, finishedUnitsApi, packagingApi, planowanieApi, productionPlansApi, productTypesApi, recipesApi, seasonedPalletsApi, type PlanSummary } from '@/lib/api'
import { jedyneMieso, lineComponents } from '@/features/production-plan/planComponents'
import { pullableLines, type OrderLite, type ProgressByLine } from '@/features/production-plan/pullFromOrders'
import { dataPl, dzisIso, nazwaDnia, przesunDzien } from '../plan-masowania/model'
import { bledyPozycji, doDto, podpowiedzPalet, type Paleta, type Pozycja, type Skladnik } from './model'

const fmt = (n: number) => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1 }).format(n)
let licznik = 0
const nowyKlucz = () => `n${Date.now().toString(36)}${(licznik++).toString(36)}`

export interface PlanSerwera {
  id: string; planNo: string; planDate: string; status: string; summary: PlanSummary | null; notes?: string | null
  lines: Array<Record<string, any> & { pallets: Paleta[] }>
}

export type Wyrzuc = Array<{ qrSeq: number; linePosition: number; batchNo: string }>

function zPlanu(plan: PlanSerwera | null): Pozycja[] {
  return (plan?.lines ?? []).map(l => {
    const klucze = Object.keys(l.batchAllocation ?? {})
    const palety = (l.pallets ?? []) as Paleta[]
    return {
      klucz: l.id, id: l.id, qty: Number(l.qty) || 0, kgPerUnit: Number(l.kgPerUnit) || 0, recipeId: l.recipeId ?? '',
      productTypeId: l.productTypeId ?? '', packagingId: l.packagingId ?? undefined, klient: l.clientName ?? undefined,
      zamowienieId: l.clientOrderId ?? undefined, zamowienieNo: l.clientOrderNo ?? undefined, zamowienieLiniaId: l.clientOrderLineId ?? undefined,
      palety: palety.map(p => p.id),
      zamrozona: Number(l.qtyDone) > 0,
      zKoncowek: palety.length > 1 && palety.every(p => p.isRemainder) && klucze.some(k => k === '__MIXED__' || /^PM\d+$/.test(k)),
    }
  })
}

const odcisk = (w: Pozycja[]) => JSON.stringify(w.map(({ klucz: _k, ...r }) => r))

/** Kg palet zajęte przez INNE pozycje planu — po kolei, jak pobiera hala. */
function zajeteKg(pozycje: Pozycja[], pominKlucz: string, palety: Map<string, Paleta>, sklad: (p: Pozycja) => Skladnik[]): Map<string, number> {
  const zaj = new Map<string, number>()
  for (const poz of pozycje) {
    if (poz.klucz === pominKlucz) continue
    const grupy: Array<Skladnik | undefined> = sklad(poz).length ? sklad(poz) : [undefined]
    for (const s of grupy) {
      let potrzeba = poz.qty * poz.kgPerUnit * (s ? s.pct / 100 : 1)
      for (const id of poz.palety) {
        const p = palety.get(id)
        if (!p || (s && (p.materialTypeId ?? '') !== s.materialTypeId) || potrzeba <= 0) continue
        const wolne = p.kgWeighed - (zaj.get(id) ?? 0)
        const bierze = Math.max(0, Math.min(wolne, potrzeba))
        zaj.set(id, (zaj.get(id) ?? 0) + bierze)
        potrzeba -= bierze
      }
    }
  }
  return zaj
}

/**
 * Plan produkcji na dzień — stan, zapis i wysłanie bez wyglądu. Wspólne dla biura i telefonu.
 * `pokazZamowienia` — dopiero wtedy pobiera się postęp zamówień (dużo zapytań).
 * `naEtykiety` — plan wysłany albo zmieniony po wysłaniu: są etykiety do druku.
 */
export function usePlanProdukcji({ start, pokazZamowienia, naEtykiety }: { start?: string; pokazZamowienia: boolean; naEtykiety?: (przedruk?: string[], wyrzuc?: Wyrzuc) => void }) {
  const app = useApp()
  const etykietyRef = useRef(naEtykiety); etykietyRef.current = naEtykiety
  const dzis = dzisIso()
  const [dzien, setDzien] = useState(start ?? przesunDzien(dzis, 1))
  const [plany, setPlany] = useState<PlanSerwera[]>([])
  const [planId, setPlanId] = useState<string | null>(null)
  const [palety, setPalety] = useState<Paleta[]>([])
  const [pozycje, setPozycje] = useState<Pozycja[]>([])
  const [zapisany, setZapisany] = useState('[]')
  const [wczytano, setWczytano] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const [bladZapisu, setBladZapisu] = useState<string | null>(null)
  const [pokazBledy, setPokazBledy] = useState(false)
  const [zapisuje, setZapisuje] = useState(false)
  const [postep, setPostep] = useState<ProgressByLine>({})
  const [wysyla, setWysyla] = useState(false)

  const recepturyRes = useApi(() => recipesApi.list())
  const rodzajeRes = useApi(() => productTypesApi.list())
  const tulejeRes = useApi(() => packagingApi.list())
  const zamowieniaRes = useApi(() => clientOrdersApi.list('confirmed'))
  const receptury = (recepturyRes.data ?? []) as Array<{ id: string; name: string; components?: unknown }>
  const rodzaje = (rodzajeRes.data ?? []) as Array<{ id: string; name: string; components?: unknown }>
  const tuleje = (tulejeRes.data ?? []) as Array<{ id: string; name: string }>
  const zamowienia = (zamowieniaRes.data ?? []) as unknown as OrderLite[]

  const dzienRef = useRef(dzien); dzienRef.current = dzien
  const zmieniony = odcisk(pozycje) !== zapisany

  const wczytaj = useCallback(async (d: string, wybierz?: string | null): Promise<PlanSerwera | null> => {
    try {
      const [ps, pal] = await Promise.all([productionPlansApi.list(), seasonedPalletsApi.list('in_cold')])
      if (dzienRef.current !== d) return null
      const lista = ps as unknown as PlanSerwera[]
      setPlany(lista)
      const dnia = lista.filter(p => p.planDate?.slice(0, 10) === d && p.status !== 'cancelled')
      const plan = dnia.find(p => p.id === wybierz) ?? dnia[0] ?? null
      setPlanId(plan?.id ?? null)
      const w = zPlanu(plan)
      setPozycje(w); setZapisany(odcisk(w))
      // Palety pozycji, które już wyjechały na halę, nie są „w chłodni” — dokładamy je z planu.
      const zPlanuPal = (plan?.lines ?? []).flatMap(l => l.pallets ?? [])
      const mapa = new Map<string, Paleta>((pal as Paleta[]).map(p => [p.id, p]))
      zPlanuPal.forEach(p => { if (!mapa.has(p.id)) mapa.set(p.id, p) })
      setPalety([...mapa.values()])
      setBlad(null)
      return plan
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać planu'); return null } finally { setWczytano(true) }
  }, [])
  useEffect(() => { setWczytano(false); setPokazBledy(false); setBladZapisu(null); void wczytaj(dzien) }, [dzien, wczytaj])

  const plan = plany.find(p => p.id === planId) ?? null
  const liniePlanu = useMemo(() => new Map((plan?.lines ?? []).map(l => [String(l.id), l])), [plan])
  const reszta = useMemo(() => (plan?.status === 'active' ? (plan.lines ?? []).filter(l => Number(l.qty) > Number(l.qtyDone)).reduce((a, l) => a + Number(l.qty) - Number(l.qtyDone), 0) : 0), [plan])
  const ustawPilne = async (lineId: string, wartosc: boolean) => {
    if (!plan) return
    try { await planowanieApi.priorytet(plan.id, lineId, wartosc); await wczytaj(dzien, plan.id) }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się zmienić priorytetu', detail: e instanceof Error ? e.message : '' }) }
  }
  const przeniesReszte = async () => {
    if (!plan) return
    try {
      const r = await planowanieApi.przeniesReszte(plan.id)
      app.toast({ kind: 'ok', title: r.linie ? `Reszta przeniesiona na ${dataPl(r.dzien)}` : 'Nie ma niezrobionej reszty', detail: r.linie ? `${r.linie} poz. — pilne idą na górę planu` : undefined })
      await wczytaj(dzien, plan.id)
    } catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się przenieść reszty', detail: e instanceof Error ? e.message : '' }) }
  }
  const tylkoPodglad = !!plan && plan.status !== 'draft' && plan.status !== 'active'
  const mapaPalet = useMemo(() => new Map(palety.map(p => [p.id, p])), [palety])
  const katalog = useMemo(() => ({ productTypes: rodzaje, recipes: receptury }), [rodzaje, receptury])
  const sklad = useCallback((p: Pozycja): Skladnik[] => lineComponents({ productTypeId: p.productTypeId, recipeId: p.recipeId }, katalog)
    .map(c => ({ materialTypeId: c.materialTypeId, nazwa: (c.materialName || c.materialTypeId).toUpperCase(), pct: c.pct })), [katalog])
  const nazwaRec = (id: string) => receptury.find(r => r.id === id)?.name ?? ''
  const bledy = useMemo(() => new Map(pozycje.map(p => [p.klucz, bledyPozycji(p, sklad(p), mapaPalet, planId)])), [pozycje, sklad, mapaPalet, planId])
  const pierwszyBlad = pozycje.find(p => (bledy.get(p.klucz) ?? []).length)
  const razem = useMemo(() => ({ szt: pozycje.reduce((a, p) => a + p.qty, 0), kg: pozycje.reduce((a, p) => a + p.qty * p.kgPerUnit, 0) }), [pozycje])

  const ustaw = (klucz: string, zm: Partial<Pozycja>) => { setPozycje(s => s.map(p => p.klucz === klucz ? { ...p, ...zm } : p)); setBladZapisu(null) }
  const dodajPusta = useCallback((): string | null => {
    if (tylkoPodglad) return null
    const klucz = nowyKlucz()
    setPozycje(s => [...s, { klucz, qty: 0, kgPerUnit: 0, recipeId: '', productTypeId: '', palety: [], zKoncowek: false }])
    return klucz
  }, [tylkoPodglad])
  const podpowiedz = (poz: Pozycja | null) => {
    if (!poz) return
    const ids = podpowiedzPalet(poz, sklad(poz), palety, zajeteKg(pozycje, poz.klucz, mapaPalet, sklad), jedyneMieso(poz, katalog))
    ustaw(poz.klucz, { palety: ids })
    if (!ids.length) app.toast({ kind: 'warn', title: 'Brak palet dla tej pozycji', detail: 'W chłodni nie ma wolnych palet tej receptury' })
  }
  const podpowiedzWszystkie = () => {
    setPozycje(s => {
      let wynik = s
      for (const poz of s) {
        if (poz.palety.length || !poz.recipeId || poz.zKoncowek) continue
        const ids = podpowiedzPalet(poz, sklad(poz), palety, zajeteKg(wynik, poz.klucz, mapaPalet, sklad), jedyneMieso(poz, katalog))
        wynik = wynik.map(x => x.klucz === poz.klucz ? { ...x, palety: ids } : x)
      }
      return wynik
    })
  }
  const zKoncowek = (ids: string[]): string => {
    const pierwsza = mapaPalet.get(ids[0])
    const klucz = nowyKlucz()
    setPozycje(s => [...s, { klucz, qty: 0, kgPerUnit: 0, recipeId: pierwsza?.recipeId ?? '', productTypeId: '', palety: ids, zKoncowek: true }])
    return klucz
  }
  const zZamowienia = (...linie: ReturnType<typeof pullableLines>): string | null => {
    const nowe: Pozycja[] = linie.map(l => ({
      klucz: nowyKlucz(), qty: l.qtyRemaining, kgPerUnit: l.kgPerUnit, recipeId: l.recipeId, productTypeId: l.productTypeId, packagingId: l.packagingId || undefined,
      klient: l.clientName, zamowienieId: l.orderId, zamowienieNo: l.orderNo, zamowienieLiniaId: l.lineId, palety: [], zKoncowek: false,
    }))
    if (!nowe.length) return null
    setPozycje(s => [...s, ...nowe])
    return nowe[0].klucz
  }

  // Postęp zamówień (ile już zrobione) — przy otwarciu zakładki, jak w starym edytorze.
  useEffect(() => {
    if (!pokazZamowienia || !zamowienia.length) return
    let stop = false
    void (async () => {
      const zebrane: ProgressByLine = {}
      await Promise.all(zamowienia.map(async o => {
        try { const p = await clientOrdersApi.productionProgress(o.id); for (const pl of p.lines ?? []) zebrane[pl.lineId] = { qtyRemaining: pl.qtyRemaining } } catch { /* całość */ }
      }))
      if (!stop) setPostep(zebrane)
    })()
    return () => { stop = true }
  }, [pokazZamowienia, zamowienia])
  const doWciagniecia = useMemo(() => {
    const juz = new Set(pozycje.map(p => p.zamowienieLiniaId).filter(Boolean))
    return pullableLines(zamowienia, postep).filter(l => !juz.has(l.lineId))
  }, [zamowienia, postep, pozycje])
  const nazwaRodz = (id: string) => rodzaje.find(r => r.id === id)?.name ?? ''

  const zapisz = useCallback(async (): Promise<boolean> => {
    if (zapisuje || tylkoPodglad) return false
    const doZapisu = pozycje.filter(p => p.qty > 0 || p.kgPerUnit > 0 || p.recipeId || p.palety.length)
    if (doZapisu.some(p => (bledy.get(p.klucz) ?? []).length || !p.recipeId || !(p.qty > 0) || !(p.kgPerUnit > 0))) {
      setPokazBledy(true); return false
    }
    setZapisuje(true); setBladZapisu(null)
    try {
      const dto = doDto(doZapisu, dzien)
      const wynik = plan ? await productionPlansApi.update(plan.id, dto) : await productionPlansApi.create(dto)
      await wczytaj(dzien, (wynik as { id?: string })?.id ?? plan?.id)
      setPokazBledy(false)
      // Plan już wysłany: serwer w tej samej transakcji dopasował sztuki i mówi,
      // które etykiety są do przedruku, a które do wyrzucenia.
      const sync = (wynik as { unitsSync?: { reprint?: string[]; invalidated?: Wyrzuc; added?: number } | null })?.unitsSync
      if (sync && ((sync.reprint?.length ?? 0) || (sync.invalidated?.length ?? 0) || (sync.added ?? 0))) {
        etykietyRef.current?.(sync.reprint ?? [], sync.invalidated ?? [])
      }
      app.toast({ kind: 'ok', title: `Plan produkcji na ${nazwaDnia(dzien, dzis)} zapisany`, detail: `${doZapisu.length} poz. · ${fmt(razem.szt)} szt. · ${fmt(razem.kg)} kg` })
      return true
    } catch (e) { setBladZapisu(e instanceof Error ? e.message : 'Nie udało się zapisać planu'); return false } finally { setZapisuje(false) }
  }, [zapisuje, tylkoPodglad, pozycje, bledy, dzien, plan, wczytaj, app, dzis, razem])

  const wyslij = useCallback(async (): Promise<boolean> => {
    if (!plan || plan.status !== 'draft' || zmieniony || wysyla) return false
    setWysyla(true); setBladZapisu(null)
    try {
      await productionPlansApi.updateStatus(plan.id, 'active')
      // Sztuki z QR w kolejności pozycji i palet — w tej kolejności drukują się etykiety.
      for (const l of [...plan.lines].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) await finishedUnitsApi.generateFromPlanLine(l.id)
      await wczytaj(dzien, plan.id)
      app.toast({ kind: 'ok', title: `Plan ${plan.planNo} wysłany do produkcji`, detail: 'mięso zarezerwowane, sztuki gotowe do druku etykiet' })
      etykietyRef.current?.()
      return true
    } catch (e) { setBladZapisu(e instanceof Error ? e.message : 'Nie udało się wysłać planu'); return false } finally { setWysyla(false) }
  }, [plan, zmieniony, wysyla, wczytaj, dzien, app])

  return {
    dzis, dzien, setDzien, plany, planId, palety, pozycje, setPozycje, wczytano, blad, bladZapisu, pokazBledy, setPokazBledy, zapisuje, wysyla, receptury, rodzaje, tuleje, wczytaj, zmieniony, plan, liniePlanu, reszta, ustawPilne, przeniesReszte, tylkoPodglad, mapaPalet, sklad, nazwaRec, nazwaRodz, bledy, pierwszyBlad, razem, ustaw, dodajPusta, podpowiedz, podpowiedzWszystkie, zKoncowek, zZamowienia, doWciagniecia, zapisz, wyslij,
  }
}
