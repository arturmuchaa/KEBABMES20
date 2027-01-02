/**
 * MasowanieHmiPage — stanowisko masowni hali.
 *
 * Układ 1:1 z prototypu 0.9: szyna masownic u góry, pojemniki z przyprawami
 * i kolejka dnia po lewej, panel roboczy po prawej. DWA TORY PRACY, bo maszyna
 * chodzi 50 minut i wiązanie ważenia przypraw z maszyną blokowało robotę na
 * cały cykl:
 *   • PRZYGOTOWANIE — zlecenie + wielkość wsadu → przyprawy odważone do
 *     ponumerowanego pojemnika. Bez maszyny, bez palet, bez wody.
 *   • ZAŁADUNEK — wolna maszyna + pojemnik + mięso + woda → start.
 *
 * W proces wchodzi się WYŁĄCZNIE dwoma kafelkami; zlecenie wskazuje się już
 * w środku. Kolejka dnia po lewej jest tablicą informacyjną — kiedy dało się
 * przez nią wejść w ważenie przypraw, operator gubił się, czym zaczyna robotę.
 *
 * Bramka partii siedzi w `MeatPicker`: gdy biuro wskazało partie w planie
 * masowania, operator widzi całe mięso, ale dotknąć może tylko wskazanego.
 *
 * Wygląd bierze wspólny motyw hali (`hmi-theme`), rama kiosku jest ta sama,
 * co w rozbiorze i produkcji.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { HMI_VARS, HMI_FONT } from '@/features/hmi-theme/vars'
import '@/features/hmi-theme/hmi-font.css'
import { useAuth } from '@/features/auth/AuthContext'
import { masowniaApi } from '@/lib/api'
import { MACHINES, fitsMachine, maszyna as maszynaOId, maszynyDla, minutyWsadu, zapasNadNominalem } from '@/features/masownia/machines'
import { scaleIngredients, waterOf, kgNaWyjsciu, type SpiceItem } from '@/features/masownia/spiceCheck'
import { useMasowniaData, type Charge, type SpiceCart } from '@/features/masownia/useMasowniaData'
import { MachineRail, machineState } from '@/features/masownia/components/MachineRail'
import { DayQueue, type QueueOrder } from '@/features/masownia/components/DayQueue'
import { CartList } from '@/features/masownia/components/CartList'
import { ActionTile, KOLOR_PRZYPRAW, KOLOR_MIESZANIA } from '@/features/masownia/components/ActionTile'
import { DayBar } from '@/features/masownia/components/DayBar'
import { SpiceWeighing } from '@/features/masownia/components/SpiceWeighing'
import { LoadPicker } from '@/features/masownia/components/LoadPicker'
import { PackPicker, workiOpis } from '@/features/masownia/components/PackPicker'
import { czytajKodPaczki } from '@/features/masownia/kodPaczki'
import { useSkanerGlobalny } from '@/features/masownia/useSkanerGlobalny'
import { MeatPicker, type MeatTake } from '@/features/masownia/components/MeatPicker'
import { plakietkaSurowca } from '@/features/masownia/meatTiles'
import { WaterStep } from '@/features/masownia/components/WaterStep'
import { PickupDialog } from '@/features/masownia/components/PickupDialog'
import { StartDialog } from '@/features/masownia/components/StartDialog'
import { MixedToday } from '@/features/masownia/components/MixedToday'
import { PrinterPanel } from '@/features/masownia/components/PrinterPanel'
import { useServiceHold, ServiceMenuModal, serviceSections } from '@/features/deboning/ServiceMenu'
import { useStanowisko, STANOWISKA_OPIS, type Stanowisko } from '@/features/masownia/stanowisko'
import { StanowiskoPanel } from '@/features/masownia/components/StanowiskoPanel'
import { zplPaczki } from '@/features/masownia/mixingLabelZpl'
import type { DostawaPrzyprawy } from '@/features/masownia/components/WyborDostawy'
import type { DostawyPozycji } from '@/features/masownia/components/SpiceWeighing'
import { mixingLabelZpl } from '@/features/masownia/mixingLabelZpl'
import { getDevices, sendZpl } from '@/lib/zebra'

// Wersja kiosku masowni — wstrzykiwana przez Vite (define w vite.config.ts).
declare const __MASOWANIE_VERSION__: string

const hhmm = (d: Date) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

type Tryb =
  | null
  | { kind: 'prep'; orderId: string; kg: number }
  | { kind: 'prep-size'; orderId: string }
  | { kind: 'prep-order' }
  | { kind: 'load-pick'; machineId: number | null; cartId: string | null; orderId: string | null }
  // Kolejność jak na hali (właściciel 19.12.2026): paczka (mówi, na ile kg
  // jest wsad) → woda → [przyprawy przy maszynie, gdy nie ma paczki] → mięso.
  | { kind: 'load'; orderId: string; machineId: number; cartId: string | null
      step: 'paczka' | 'water' | 'spices' | 'meat'; wsadKg: number; waterL: number
      spices: { seq: number; name: string; unit: string; qty: number; weighed: number; manual: boolean }[] }

export function MasowanieHmiPage() {
  const { zlecenia, pojemniki, wsady, mieso, receptury, nastepnePp, dzisiaj, error, odswiez } = useMasowniaData()
  const { user } = useAuth()
  const [now, setNow] = useState(() => Date.now())
  const [tryb, setTryb] = useState<Tryb>(null)
  const [odbior, setOdbior] = useState<Charge | null>(null)
  const [zapisuje, setZapisuje] = useState(false)
  const [komunikat, setKomunikat] = useState('')
  // Wejście serwisowe (przytrzymanie tytułu 3 s → kod 0099). Masownia to
  // ODDZIELNY komputer od kiosku rozbioru, a serwisant podpina wagę przy
  // zalogowanym operatorze — samo wejście z ekranu logowania by tu nie pomogło.
  // Wsad świeżo załadowany, czekający na decyzję „start teraz czy później".
  const [doStartu, setDoStartu] = useState<{ id: string; machineId: number } | null>(null)
  // Etykieta, której nie udało się wydrukować — zostaje pod ręką z przyciskiem
  // ponowienia. Odbiór jest już zaksięgowany, więc brak etykiety nie może
  // kosztować operatora niczego poza jednym dotknięciem.
  const [etykietaDoDruku, setEtykietaDoDruku] = useState<{ zpl: string; opis: string } | null>(null)
  // Historia dnia (kafelek „Wymieszane") — stąd idzie dodruk etykiet.
  const [historia, setHistoria] = useState(false)
  const [drukujeId, setDrukujeId] = useState<string | null>(null)
  const [menuSerwisowe, setMenuSerwisowe] = useState(false)
  const { holdProps: serviceHoldProps } = useServiceHold(() => setMenuSerwisowe(true))
  const [odwazone, setOdwazone] = useState<Record<number, { weighed: number; manual: boolean; dostawa?: DostawyPozycji }>>({})
  const [stanowisko] = useStanowisko()
  /** Tryb Ważalnia: dostawy przypraw bieżącego ważenia (undefined = jeszcze nie ma). */
  const [dostawy, setDostawy] = useState<Record<string, DostawaPrzyprawy[]> | undefined>(undefined)

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!komunikat) return
    const t = setTimeout(() => setKomunikat(''), 4000)
    return () => clearTimeout(t)
  }, [komunikat])

  const kgInMachine = useMemo(() => {
    const out: Record<string, number> = {}
    for (const c of wsady) out[c.order_id] = (out[c.order_id] ?? 0) + Number(c.kg_meat || 0)
    return out
  }, [wsady])

  const kgPrepared = useMemo(() => {
    const out: Record<string, number> = {}
    for (const p of pojemniki) out[p.order_id] = (out[p.order_id] ?? 0) + Number(p.kg_target || 0)
    return out
  }, [pojemniki])

  /** Rodzaj surowca partii wskazanych przez biuro — null dla codziennego z/s. */
  const rodzajZlecenia = useCallback((meatLots: { meatLotNo?: string }[] | undefined) => {
    const nazwy = new Set<string>()
    for (const l of meatLots ?? []) {
      const lot = mieso.lots.find((x: any) => String(x.lotNo) === String(l.meatLotNo))
      const p = lot ? plakietkaSurowca(lot.materialName, lot.materialTypeId) : null
      if (p) nazwy.add(p)
    }
    return nazwy.size ? [...nazwy].join(' + ') : null
  }, [mieso.lots])

  const kolejka: QueueOrder[] = useMemo(
    () => zlecenia
      .filter((o: any) => o.status !== 'cancelled')
      .map((o: any) => ({
        id: o.id, orderNo: o.orderNo, recipeName: o.recipeName,
        meatKg: Number(o.meatKg || 0), kgDone: Number(o.kgDone || 0),
        daySeq: o.daySeq, meatLots: o.meatLots ?? [],
        // Bez partii od biura rodzaj mówi samo zlecenie — filet nie może iść do bębna z udkiem.
        rodzaj: rodzajZlecenia(o.meatLots) ?? plakietkaSurowca(o.materialName, o.materialTypeId),
      })),
    [zlecenia, rodzajZlecenia],
  )

  const zlecenie = (id: string | null | undefined) => zlecenia.find((o: any) => o.id === id)
  const skladniki = useCallback((recipeId: string) => {
    const r = receptury.find((x: any) => x.id === recipeId)
    return (r?.ingredients ?? []) as { ingredientId?: string; ingredientName: string; qtyPer100kg: number; unit: string }[]
  }, [receptury])

  const zostaloW = (id: string) => {
    const o = kolejka.find(x => x.id === id)
    if (!o) return 0
    return Math.max(0, o.meatKg - o.kgDone - (kgInMachine[id] ?? 0) - (kgPrepared[id] ?? 0))
  }

  /** Wsad bez gotowej paczki: tyle, ile zostało w zleceniu, ale nie ponad
   *  nominał masownicy. Na tyle idą woda i przyprawy ważone przy maszynie. */
  const planowanyWsad = (orderId: string, machineId: number) =>
    Math.min(zostaloW(orderId), maszynaOId(machineId)?.cap ?? 0)

  const doOdbioru = wsady.filter(c => machineState(c, now) === 'ready')
  const zaladowane = wsady.filter(c => machineState(c, now) === 'loaded')
  const wolneMaszyny = MACHINES.filter(m => !wsady.some(c => c.machine_id === m.id))
  const nastepne = kolejka.find(o => zostaloW(o.id) > 0)
  // Start jednym dotknięciem (właściciel 19.12.2026): następne zlecenie
  // i największy nominał, który mieści się w reszcie; gdy żaden — reszta.
  const wsadNastepnego = nastepne ? podpowiedzWsadu(zostaloW(nastepne.id)) : null

  // Średni cykl receptur, które ZOSTAŁY do zrobienia — ważony kilogramami.
  // Dzień na samych „yaprakach" kończy się realnie wcześniej niż dzień na
  // standardzie i prognoza ma to widzieć.
  const sredniCykl = useMemo(() => {
    let kg = 0, minuty = 0
    for (const o of kolejka) {
      const zostalo = Math.max(0, o.meatKg - o.kgDone)
      if (zostalo <= 0) continue
      const r = receptury.find((x: any) => x.id === (zlecenia.find((z: any) => z.id === o.id)?.recipeId))
      kg += zostalo
      minuty += zostalo * minutyWsadu({ mix_minutes: r?.mixingMinutes })
    }
    return kg > 0 ? minuty / kg : undefined
  }, [kolejka, receptury, zlecenia])

  const planKg = kolejka.reduce((s, o) => s + o.meatKg, 0)
  const zrobioneKg = kolejka.reduce((s, o) => s + o.kgDone, 0)
  // Słownictwo hali: „mięso na magazynie" w KILOGRAMACH, nie „palety wolne".
  // Ze stanu partii: zapis ważenia palety zostaje na zawsze, także gdy mięsa już nie ma.
  const miesoKg = Math.round(mieso.lots.reduce((s, l) => s + (l.kgStock ?? 0), 0))

  // ── Tor 1: przyprawy ────────────────────────────────────────────────────
  const zacznijPrzyprawy = (orderId: string) => {
    setOdwazone({})
    setTryb({ kind: 'prep-size', orderId })
  }

  const wybierzWielkosc = (orderId: string, kgWsadu: number) => {
    // Paczka POWSTAJE DOPIERO po zatwierdzeniu całego ważenia (`zamknijPaczke`),
    // a numer nadaje jej backend z licznika ciągłego od 1. Wcześniej zakładaliśmy
    // ją tutaj i wystarczyło wejść na ekran i wyjść, żeby w „Przygotowanych
    // przyprawach" pojawiła się paczka, której nikt nie ważył.
    setOdwazone({})
    setTryb({ kind: 'prep', orderId, kg: kgWsadu })
  }

  // Ważalnia: przy każdym ważeniu świeża lista dostaw (stany zmieniają się
  // z każdą paczką). W trybie Oba ważenie idzie jak dotąd, bez dostaw.
  const prepOrderId = tryb?.kind === 'prep' ? tryb.orderId : null
  useEffect(() => {
    setDostawy(undefined)
    if (stanowisko !== 'wazalnia' || !prepOrderId) return
    const ids = skladniki(zlecenie(prepOrderId)?.recipeId ?? '')
      .filter(i => i.unit !== 'L').map(i => i.ingredientId ?? '').filter(Boolean)
    let zywe = true
    masowniaApi.dostawyPrzypraw(ids)
      .then(d => { if (zywe) setDostawy(d) })
      .catch((e: any) => { if (zywe) setKomunikat(e?.message ?? 'Nie udało się wczytać dostaw przypraw') })
    return () => { zywe = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stanowisko, prepOrderId])

  const drukujPaczke = async (zpl: string, nr: number) => {
    try {
      const { default: dom, list } = await getDevices()
      const dev = dom ?? list[0]
      if (!dev) throw new Error('Nie znaleziono drukarki etykiet')
      await sendZpl(dev, zpl)
    } catch (e: any) {
      // Paczka bez etykiety nie da się zeskanować w masowni — dodruk musi być
      // pod ręką, nie tylko w komunikacie, który zaraz zniknie.
      setEtykietaDoDruku({ zpl, opis: `paczki nr ${nr}` })
      setKomunikat(`Paczka nr ${nr} zapisana, ale etykieta nie wyszła: ${e?.message ?? 'brak drukarki'}`)
    }
  }

  /** Zatwierdzenie CAŁEGO ważenia: dopiero teraz paczka trafia do bazy. */
  const zamknijPaczke = async (worki: number) => {
    if (tryb?.kind !== 'prep') return
    const pozycje = scaleIngredients(skladniki(zlecenie(tryb.orderId)?.recipeId ?? ''), tryb.kg)
    const komplet = pozycje.every(i => odwazone[i.seq] !== undefined)
    if (!komplet) {
      setKomunikat('Najpierw odważ wszystkie składniki.')
      return
    }
    setZapisuje(true)
    try {
      const paczka = await masowniaApi.createCart({
        orderId: tryb.orderId, kgTarget: tryb.kg, bags: worki,
        weighedBy: (user as any)?.fullName ?? user?.name ?? undefined,
        ingredients: pozycje.map(i => {
          const d = odwazone[i.seq]?.dostawa
          return {
            seq: i.seq, name: i.name, unit: i.unit, qty: i.qty,
            weighed: odwazone[i.seq]?.weighed ?? 0, manual: odwazone[i.seq]?.manual ?? false,
            ...(d ? { ingredientId: i.ingredientId, lots: d.lots, suggestedLotId: d.suggestedLotId,
                      overrideReason: d.overrideReason } : {}),
          }
        }),
      })
      setTryb(null)
      setOdwazone({})
      odswiez()
      const nr = (paczka as any)?.cart_no
      setKomunikat(
        `Przyprawy nr ${nr ?? '?'} gotowe — ${worki === 1 ? '1 worek' : `${worki} worki`}, odstaw przy masownicy.`,
      )
      // Ważalnia drukuje etykietę paczki z kodem — masownia ją skanuje.
      if (stanowisko === 'wazalnia' && nr != null) {
        void drukujPaczke(zplPaczki({
          cartNo: Number(nr), recipeName: zlecenie(tryb.orderId)?.recipeName ?? '',
          orderNo: zlecenie(tryb.orderId)?.orderNo ?? '', kgTarget: tryb.kg, bags: worki,
          weighedBy: (user as any)?.fullName ?? user?.name ?? null, weighedAt: new Date().toISOString(),
        }), Number(nr))
      }
    } catch (e: any) {
      setKomunikat(e?.message ?? 'Nie udało się zapisać przypraw')
    } finally {
      setZapisuje(false)
    }
  }

  const zapiszSkladnik = (item: SpiceItem, kgOdczyt: number, recznie: boolean, dostawa?: DostawyPozycji) => {
    // Odczyty żyją w panelu do czasu zatwierdzenia całości. Wyjście z ekranu
    // w połowie ważenia ma NIE zostawiać śladu — hala wyraźnie tego chciała.
    setOdwazone(p => ({ ...p, [item.seq]: { weighed: kgOdczyt, manual: recznie, ...(dostawa ? { dostawa } : {}) } }))
  }

  // ── Tor 2: załadunek ────────────────────────────────────────────────────
  const wybierzMaszyne = (machineId: number, charge: Charge | undefined) => {
    if (charge) {
      if (machineState(charge, now) === 'ready') setOdbior(charge)
      return
    }
    setTryb({ kind: 'load-pick', machineId, cartId: null, orderId: null })
  }

  /** Skan paczki na starcie masowni: zlecenie, wsad i wolna masownica z jednego
   *  kodu — od razu woda. Najpierw maszyna o nominale paczki (200 → 1/2). */
  const zaladujZeSkanu = (kod: string) => {
    const nr = czytajKodPaczki(kod)
    const cart = nr === null ? undefined : pojemniki.find(p => Number(p.cart_no) === nr)
    if (!cart) { setKomunikat(`Nie znam paczki ${kod.trim()}`); return }
    const kgP = Number(cart.kg_target || 0)
    const m = wolneMaszyny.find(x => x.cap === kgP) ?? wolneMaszyny.find(x => fitsMachine(kgP, x.id))
    if (!m) { setKomunikat(`Nie ma wolnej masownicy na paczkę nr ${cart.cart_no} (${Math.round(kgP)} kg).`); return }
    setOdwazone({})
    setTryb({ kind: 'load', orderId: cart.order_id, machineId: m.id, cartId: cart.id,
      step: 'water', wsadKg: kgP, waterL: 0, spices: [] })
  }

  // Czytnik-klawiatura na ekranie startowym: kod łapany bez klikania w pole.
  useSkanerGlobalny(tryb === null && stanowisko !== 'wazalnia', zaladujZeSkanu)

  const zaladujZPojemnika = (cart: SpiceCart) => {
    const maszyna = wolneMaszyny.find(m => fitsMachine(Number(cart.kg_target), m.id))
    if (!maszyna) {
      setKomunikat('Nie ma wolnej masownicy na ten wsad — poczekaj na koniec cyklu.')
      return
    }
    setTryb({ kind: 'load-pick', machineId: maszyna.id, cartId: cart.id, orderId: cart.order_id })
  }

  const wyslijWsad = async (take: MeatTake[]) => {
    if (tryb?.kind !== 'load') return
    setZapisuje(true)
    try {
      const wsad = await masowniaApi.load({
        orderId: tryb.orderId, machineId: tryb.machineId, cartId: tryb.cartId,
        waterL: tryb.waterL, meat: take, spices: tryb.spices,
      })
      setTryb(null)
      odswiez()
      // Maszyna stoi ZAŁADOWANA i czeka na świadomą decyzję operatora: puścić
      // teraz czy poczekać na pozostałe i puścić wszystkie razem.
      setDoStartu({ id: String((wsad as any)?.id ?? ''), machineId: tryb.machineId })
    } catch (e: any) {
      setKomunikat(e?.message ?? 'Nie udało się załadować masownicy')
    } finally {
      setZapisuje(false)
    }
  }

  const puscMaszyne = async (chargeId: string, machineId: number) => {
    setZapisuje(true)
    try {
      await masowniaApi.start(chargeId)
      setDoStartu(null)
      odswiez()
      setKomunikat(`Masownica ${machineId} ruszyła.`)
    } catch (e: any) {
      setKomunikat(e?.message ?? 'Nie udało się uruchomić masownicy')
    } finally {
      setZapisuje(false)
    }
  }

  const puscWszystkie = async () => {
    setZapisuje(true)
    try {
      const wynik = await masowniaApi.startAll()
      setDoStartu(null)
      odswiez()
      const ile = Number(wynik?.started ?? 0)
      setKomunikat(ile
        ? `Ruszyły masownice ${(wynik?.machines ?? []).join(', ')}.`
        : 'Nie ma załadowanych masownic do puszczenia.')
    } catch (e: any) {
      setKomunikat(e?.message ?? 'Nie udało się uruchomić masownic')
    } finally {
      setZapisuje(false)
    }
  }

  /** Wydruk etykiety partii — osobno od księgowania.
   *
   *  Odbiór jest już w bazie, więc padnięta drukarka NIE może go cofnąć ani
   *  zablokować ekranu: etykieta ląduje wtedy w `etykietaDoDruku` z przyciskiem
   *  ponowienia. */
  const drukujEtykiete = useCallback(async (zpl: string, opis: string) => {
    try {
      const { default: dom, list } = await getDevices()
      const dev = dom ?? list[0]
      if (!dev) throw new Error('Nie znaleziono drukarki etykiet')
      await sendZpl(dev, zpl)
      setEtykietaDoDruku(null)
      setKomunikat(`Etykieta ${opis} wydrukowana.`)
      return true
    } catch (e: any) {
      setEtykietaDoDruku({ zpl, opis })
      setKomunikat(`Etykieta ${opis} nie wyszła: ${e?.message ?? 'brak drukarki'}`)
      return false
    }
  }, [])

  /** Etykieta wsadu — JEDNO źródło dla odbioru i dla dodruku z historii dnia.
   *  Rozjazd tych dwóch wydruków byłby nie do wykrycia: na obu widniałby ten
   *  sam numer partii. */
  const zplWsadu = useCallback((wsad: Charge, kgOutput: number, koniec?: string | null) =>
    mixingLabelZpl({
      batchNo: wsad.batch_no || '',
      recipeName: wsad.recipe_name,
      orderNo: wsad.order_no,
      machineId: wsad.machine_id,
      kgMeat: Number(wsad.kg_meat || 0),
      kgExpected: oczekiwaneKg(wsad, receptury),
      kgWeighed: kgOutput,
      startedAt: wsad.started_at,
      finishedAt: koniec ?? (wsad as any).finished_at ?? new Date().toISOString(),
      mixMinutes: wsad.mix_minutes ?? null,
      palletNo: (wsad as any).out_pallet_no ?? null,
      palletQr: wsad.pallet_qr ?? null,
      meat: (wsad.meat ?? []).map((m: any) => ({
        palletNo: m.pallet_no ?? '',
        lotNo: m.lot_no,
        kg: Number(m.kg || 0),
        materialName: m.material_name ?? '',
        materialTypeId: m.material_type_id ?? '',
      })),
    }), [receptury])

  const dodrukuj = async (wsad: Charge) => {
    setDrukujeId(wsad.id)
    try {
      await drukujEtykiete(zplWsadu(wsad, Number((wsad as any).kg_output || 0)), `partii ${wsad.batch_no || ''}`)
    } finally {
      setDrukujeId(null)
    }
  }

  const zatwierdzOdbior = async (kgOutput: number) => {
    if (!odbior) return
    const wsad = odbior
    setZapisuje(true)
    try {
      const odebrany: any = await masowniaApi.finish(wsad.id, kgOutput)
      setOdbior(null)
      odswiez()
      setKomunikat('Wsad odebrany i zapisany.')

      // Numer palety i jej kod QR nadaje dopiero odbiór — bierzemy je
      // z odpowiedzi serwera, nie ze stanu wsadu sprzed odbioru.
      const zOdbioru: Charge = {
        ...wsad,
        out_pallet_no: odebrany?.out_pallet_no ?? wsad.out_pallet_no ?? null,
        pallet_qr: odebrany?.pallet_qr ?? null,
      }
      void drukujEtykiete(zplWsadu(zOdbioru, kgOutput, new Date().toISOString()), `partii ${wsad.batch_no || ''}`)
    } catch (e: any) {
      setKomunikat(e?.message ?? 'Nie udało się zapisać odbioru')
    } finally {
      setZapisuje(false)
    }
  }

  return (
    <div data-testid="masowanie-hmi"
      style={{ ...HMI_VARS, fontFamily: HMI_FONT, height: '100%', background: 'var(--bg)' }}
      className="flex flex-col overflow-hidden relative">

      <header className="shrink-0 h-[76px] flex items-center gap-5 px-6"
        style={{ background: 'var(--barBg)', borderBottom: '1px solid var(--line)' }}>
        {/* Nazwa stanowiska duża i w kolorze toru — dwa komputery na hali nie
            mogą się pomylić. Przytrzymanie dalej otwiera menu serwisowe. */}
        <div {...serviceHoldProps} style={{ touchAction: 'manipulation' }} className="flex items-center gap-3">
          <div className="text-[22px] font-extrabold uppercase leading-none tracking-tight">Masowanie</div>
          {stanowisko !== 'oba' ? (
            <div className="text-[20px] font-extrabold uppercase tracking-tight px-3.5 py-2 rounded-[10px]"
              style={{ background: stanowisko === 'wazalnia' ? KOLOR_PRZYPRAW : KOLOR_MIESZANIA, color: '#fff' }}>
              {STANOWISKA_OPIS[stanowisko]}
            </div>
          ) : null}
        </div>
        <Chip label="Plan dnia" value={`${Math.round(zrobioneKg)} / ${Math.round(planKg)} kg`} />
        <Chip label="Zlecenia" value={String(kolejka.length)} />
        <Chip label="Mięso na magazynie" value={`${miesoKg} kg`} />
        <Chip label="Operator" value={(user?.name ?? '—').split(' ')[0]} accent />
        <div className="flex-1" />
        <div className="hmi-v10-mono text-[26px] font-bold tracking-tight">{hhmm(new Date(now))}</div>
      </header>

      {stanowisko === 'wazalnia' ? null : <MachineRail charges={wsady} now={now} wyjscieKg={c => oczekiwaneKg(c, receptury)} onPick={wybierzMaszyne}
        pickedMachine={tryb?.kind === 'load' ? tryb.machineId : null} />}

      <main className="flex-1 min-h-0 flex gap-3 p-3 px-6">
        <aside className="w-[498px] shrink-0 flex flex-col gap-3 min-h-0">
          <Card title="Przygotowane przyprawy" className="shrink-0 max-h-[296px]"
            right={pojemniki.length
              ? `${pojemniki.length} × pojemnik · ${Math.round(pojemniki.reduce((s, p) => s + Number(p.kg_target || 0), 0))} kg`
              : 'brak'}>
            <CartList carts={pojemniki}
              selectedId={tryb?.kind === 'load' ? tryb.cartId : null}
              />
          </Card>
          <Card title="Kolejka dnia" className="flex-1"
            right={`${Math.round(zrobioneKg)} / ${Math.round(planKg)} kg`}>
            <DayQueue orders={kolejka} kgInMachine={kgInMachine} kgPrepared={kgPrepared}
              selectedId={tryb && 'orderId' in tryb ? tryb.orderId : null} />
          </Card>
        </aside>

        <section className="flex-1 min-w-0 flex flex-col min-h-0 rounded-xl overflow-hidden relative"
          style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>

          {tryb === null ? (
            <RestScreen doOdbioru={doOdbioru} wolneMaszyny={wolneMaszyny}
              pojemnikiGotowe={pojemniki.length} nastepne={nastepne?.recipeName ?? ''}
              podpowiedzPrzypraw={nastepne && wsadNastepnego
                ? `${nastepne.recipeName} — ${kgTxt(wsadNastepnego)} kg wsadu` : ''}
              zaladowane={zaladowane.map(c => c.machine_id)}
              onStartAll={puscWszystkie}
              onPrzyprawy={() => (nastepne && wsadNastepnego
                ? wybierzWielkosc(nastepne.id, wsadNastepnego)
                : setTryb({ kind: 'prep-order' }))}
              onInneZlecenie={() => setTryb({ kind: 'prep-order' })}
              onZaladunek={() => setTryb({
                kind: 'load-pick',
                machineId: wolneMaszyny.length === 1 ? wolneMaszyny[0].id : null,
                cartId: null, orderId: null,
              })}
              onOdbierz={() => doOdbioru[0] && setOdbior(doOdbioru[0])}
              stanowisko={stanowisko} />
          ) : null}

          {tryb?.kind === 'load-pick' ? (
            <LoadPicker
              // Zlecenie z odważonymi paczkami zostaje do załadunku, choć „do
              // odważenia" ma już 0 — w trybie ważalnia/masownia to norma.
              orders={kolejka
                .filter(o => zostaloW(o.id) > 0 || pojemniki.some(p => p.order_id === o.id))
                .map(o => ({ ...o, zostalo: zostaloW(o.id) }))}
              zajeteMaszyny={wsady.map(c => c.machine_id)}
              machineId={tryb.machineId}
              orderId={tryb.orderId}
              onMachine={id => setTryb({ ...tryb, machineId: id })}
              onOrder={id => setTryb({ ...tryb, cartId: null, orderId: id })}
              onBack={() => setTryb(null)}
              onNext={() => {
                if (!tryb.machineId || !tryb.orderId) return
                const paczka = tryb.cartId ? pojemniki.find(p => p.id === tryb.cartId) : undefined
                setTryb({
                  kind: 'load', orderId: tryb.orderId, machineId: tryb.machineId,
                  cartId: paczka ? paczka.id : null,
                  step: paczka ? 'water' : 'paczka',
                  wsadKg: paczka ? Number(paczka.kg_target || 0) : planowanyWsad(tryb.orderId, tryb.machineId),
                  waterL: 0, spices: [],
                })
              }} />
          ) : null}

          {tryb?.kind === 'prep-order' ? (
            <OrderScreen
              orders={kolejka.map(o => ({ ...o, zostalo: zostaloW(o.id) }))}
              onBack={() => setTryb(null)}
              onPick={zacznijPrzyprawy} />
          ) : null}

          {tryb?.kind === 'prep-size' ? (
            <SizeScreen
              recepturaNazwa={zlecenie(tryb.orderId)?.recipeName ?? ''}
              zostalo={zostaloW(tryb.orderId)}
              busy={zapisuje}
              onBack={() => setTryb(null)}
              onPick={kgWsadu => wybierzWielkosc(tryb.orderId, kgWsadu)} />
          ) : null}

          {tryb?.kind === 'prep' ? (
            <SpiceWeighing
              items={scaleIngredients(skladniki(zlecenie(tryb.orderId)?.recipeId ?? ''), tryb.kg)}
              weighed={odwazone}
              dostawy={stanowisko === 'wazalnia' ? (dostawy ?? {}) : undefined}
              onWeigh={zapiszSkladnik}
              onDone={zamknijPaczke}
              onBack={() => { setTryb(null); setOdwazone({}) }} />
          ) : null}

          {tryb?.kind === 'load' && tryb.step === 'paczka' ? (
            <PackPicker
              carts={pojemniki}
              machineId={tryb.machineId}
              maxKg={maszynaOId(tryb.machineId)?.max ?? 0}
              recipeName={zlecenie(tryb.orderId)?.recipeName}
              onBack={() => setTryb({ kind: 'load-pick', machineId: tryb.machineId, cartId: null, orderId: tryb.orderId })}
              orderId={tryb.orderId}
              bezWazenia={stanowisko === 'masownia'}
              onPick={c => setTryb({ ...tryb, cartId: c.id, wsadKg: Number(c.kg_target || 0), step: 'water' })}
              onWeighNow={() => {
                setOdwazone({})
                setTryb({ ...tryb, cartId: null, wsadKg: planowanyWsad(tryb.orderId, tryb.machineId), step: 'water' })
              }} />
          ) : null}

          {tryb?.kind === 'load' && tryb.step === 'water' ? (() => {
            const paczka = tryb.cartId ? pojemniki.find(p => p.id === tryb.cartId) : undefined
            return (
              <WaterStep
                naglowek={`Masownica ${tryb.machineId} — wsad ${kgTxt(tryb.wsadKg)} kg`}
                targetL={waterOf(skladniki(zlecenie(tryb.orderId)?.recipeId ?? ''), tryb.wsadKg)}
                dalej={paczka ? 'Dalej — mięso' : 'Dalej — przyprawy'}
                nastepnie={paczka
                  ? `Potem wsyp przyprawy z paczki nr ${paczka.cart_no} (${workiOpis(Number(paczka.bags || 1))}) i wymieszaj.`
                  : 'Potem odważysz przyprawy przy maszynie.'}
                onBack={() => setTryb({ ...tryb, step: 'paczka' })}
                onDone={litry => setTryb({ ...tryb, waterL: litry, step: paczka ? 'meat' : 'spices' })} />
            )
          })() : null}

          {tryb?.kind === 'load' && tryb.step === 'spices' ? (
            <SpiceWeighing
              items={scaleIngredients(skladniki(zlecenie(tryb.orderId)?.recipeId ?? ''), tryb.wsadKg)}
              weighed={odwazone}
              przyMaszynie
              onWeigh={zapiszSkladnik}
              onDone={() => {
                const pozycje = scaleIngredients(skladniki(zlecenie(tryb.orderId)?.recipeId ?? ''), tryb.wsadKg)
                setTryb({
                  ...tryb, step: 'meat',
                  spices: pozycje.map(i => ({
                    seq: i.seq, name: i.name, unit: i.unit, qty: i.qty,
                    weighed: odwazone[i.seq]?.weighed ?? 0,
                    manual: odwazone[i.seq]?.manual ?? false,
                  })),
                })
              }}
              onBack={() => setTryb({ ...tryb, step: 'water' })} />
          ) : null}

          {tryb?.kind === 'load' && tryb.step === 'meat' ? (
            <MeatPicker
              meat={mieso}
              orderId={tryb.orderId}
              orderLots={(zlecenie(tryb.orderId)?.meatLots ?? []) as { meatLotNo: string }[]}
              targetKg={tryb.wsadKg}
              wsadKg={tryb.wsadKg}
              maxKg={maszynaOId(tryb.machineId)?.max ?? 0}
              receptura={skladniki(zlecenie(tryb.orderId)?.recipeId ?? '')}
              nastepnePp={nastepnePp}
              onBack={() => setTryb({ ...tryb, step: tryb.cartId ? 'water' : 'spices' })}
              onConfirm={take => void wyslijWsad(take)} />
          ) : null}
        </section>
      </main>

      <DayBar planKg={planKg} doneKg={zrobioneKg}
        inMachineKg={wsady.reduce((s, c) => s + Number(c.kg_meat || 0), 0)}
        preparedKg={pojemniki.reduce((s, p) => s + Number(p.kg_target || 0), 0)}
        meatKg={miesoKg} now={now} minutyCyklu={sredniCykl}
        onWymieszane={() => setHistoria(true)} />

      {odbior ? (
        <PickupDialog charge={odbior} busy={zapisuje}
          expectedKg={oczekiwaneKg(odbior, receptury)}
          onConfirm={zatwierdzOdbior}
          onClose={() => setOdbior(null)} />
      ) : null}

      {historia ? (
        <MixedToday charges={dzisiaj} busyId={drukujeId}
          onPrint={c => void dodrukuj(c)} onClose={() => setHistoria(false)} />
      ) : null}

      {doStartu ? (
        <StartDialog
          machineId={doStartu.machineId}
          czekaINnych={zaladowane.filter(c => c.id !== doStartu.id).length}
          busy={zapisuje}
          onStart={() => puscMaszyne(doStartu.id, doStartu.machineId)}
          onLater={() => { setDoStartu(null); setKomunikat('Masownica czeka — puścisz ją razem z pozostałymi.') }} />
      ) : null}

      {etykietaDoDruku ? (
        <div className="absolute left-1/2 -translate-x-1/2 bottom-24 z-[60] flex items-center gap-4 rounded-[10px] py-3 px-5"
          style={{ background: 'var(--ambSoft)', border: '1.5px solid var(--amb)' }}>
          <span className="text-[15px] font-extrabold" style={{ color: 'var(--amb)' }}>
            Etykieta {etykietaDoDruku.opis} czeka na drukarkę
          </span>
          <button type="button" onClick={() => void drukujEtykiete(etykietaDoDruku.zpl, etykietaDoDruku.opis)}
            className="h-[46px] px-5 rounded-[9px] text-base font-extrabold"
            style={{ background: 'var(--amb)', color: '#fff' }}>
            Drukuj ponownie
          </button>
          <button type="button" onClick={() => setEtykietaDoDruku(null)}
            className="h-[46px] px-4 rounded-[9px] text-base font-bold"
            style={{ background: 'transparent', color: 'var(--mut)' }}>
            Odłóż
          </button>
        </div>
      ) : null}

      {komunikat ? (
        <div className="absolute left-1/2 -translate-x-1/2 bottom-6 z-[60] rounded-[10px] py-3.5 px-6 text-base font-extrabold"
          style={{ background: 'var(--panel)', border: '1px solid var(--line)', boxShadow: '0 8px 24px -8px rgba(0,0,0,.25)' }}>
          {komunikat}
        </div>
      ) : null}

      {error ? (
        <div className="shrink-0 px-6 py-2 text-sm font-bold"
          style={{ background: 'var(--redSoft)', color: 'var(--red)', borderTop: '1px solid var(--redLine)' }}>
          Brak łączności z serwerem MES — dane mogą być nieaktualne.
        </div>
      ) : null}

      {/* Bez drukarki etykiet i wzorów podpisów — przy masownicach nie ma ani
          drukarki, ani księgi HACCP; zostaje diagnostyka wagi, cofnięcie
          wersji i wyjście do Windows. */}
      <ServiceMenuModal open={menuSerwisowe} onClose={() => setMenuSerwisowe(false)}
        channel="masowanie" version={__MASOWANIE_VERSION__}
        buildLabel={`Masowanie · ${__MASOWANIE_VERSION__}`}
        sections={serviceSections('masowanie')}
        extra={<><StanowiskoPanel /><PrinterPanel /></>} />
    </div>
  )
}

/** Ile wyrobu POWINNO wyjść z wsadu wg receptury — punkt odniesienia przy odbiorze. */
function oczekiwaneKg(charge: Charge, receptury: any[]): number {
  const r = receptury.find((x: any) => x.id === charge.recipe_id)
  return kgNaWyjsciu(Number(charge.kg_meat || 0), r?.ingredients ?? [])
}

function Chip({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="flex flex-col justify-center pl-5 shrink-0" style={{ borderLeft: '1px solid var(--lineSoft)' }}>
      <span className="text-[12px] font-bold uppercase tracking-[0.14em] leading-none mb-1.5"
        style={{ color: 'var(--mut)' }}>{label}</span>
      <b className="hmi-v10-mono text-sm font-bold leading-tight"
        style={accent ? { color: 'var(--accent)' } : undefined}>{value}</b>
    </div>
  )
}

function Card({ title, right, className, children }: {
  title: string; right?: string; className?: string; children: React.ReactNode
}) {
  return (
    <div className={`flex flex-col min-h-0 overflow-hidden rounded-xl ${className ?? ''}`}
      style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
      <div className="shrink-0 h-11 flex items-center gap-2.5 px-4"
        style={{ background: 'var(--bg)', borderBottom: '1px solid var(--line)' }}>
        <h2 className="m-0 text-[13px] font-extrabold uppercase tracking-[0.1em]" style={{ color: 'var(--mut)' }}>
          {title}
        </h2>
        {right ? (
          <span className="ml-auto hmi-v10-mono text-[13px] font-bold" style={{ color: 'var(--mut)' }}>{right}</span>
        ) : null}
      </div>
      {children}
    </div>
  )
}

/**
 * Wybór zlecenia dla toru przypraw.
 *
 * Wcześniej kafelek „Przygotuj przyprawy" brał PIERWSZE zlecenie z kolejki, a
 * inne wybierało się klikając wiersz po lewej — i to było drugie wejście
 * w proces, które myliło halę (właściciel, 18.09.2026). Teraz zlecenie wskazuje
 * się tutaj, dokładnie tak jak przy załadunku masownicy.
 */
function OrderScreen({ orders, onPick, onBack }: {
  orders: (QueueOrder & { zostalo: number })[]
  onPick: (orderId: string) => void
  onBack: () => void
}) {
  return (
    <>
      <div className="shrink-0 flex items-center gap-4 p-3 px-4" style={{ borderBottom: '1px solid var(--line)' }}>
        <button type="button" onClick={onBack} className="text-sm font-extrabold" style={{ color: 'var(--accent)' }}>
          ← Wróć
        </button>
        <span className="text-[22px] font-extrabold tracking-tight">Na które zlecenie ważysz przyprawy?</span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
          {orders.map(o => {
            const wolne = o.zostalo > 0
            return (
              <button key={o.id} type="button" disabled={!wolne} onClick={() => onPick(o.id)}
                className="rounded-xl p-4 text-left flex flex-col gap-2 min-h-[132px]"
                style={{
                  background: 'var(--panel)',
                  border: `2px solid ${wolne ? 'var(--line)' : 'var(--lineSoft)'}`,
                  opacity: wolne ? 1 : 0.45,
                  cursor: wolne ? 'pointer' : 'not-allowed',
                }}>
                <span className="flex items-center gap-2">
                  <span className="text-[19px] font-extrabold leading-none truncate">{o.recipeName}</span>
                  {o.rodzaj ? (
                    <span className="shrink-0 text-[13px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded"
                      style={{ background: 'var(--accentSoft)', color: 'var(--accent)', border: '1px solid var(--accent)' }}>
                      {o.rodzaj}
                    </span>
                  ) : null}
                </span>
                <span className="hmi-v10-mono text-[13px] font-semibold" style={{ color: 'var(--mut)' }}>
                  {o.orderNo}
                </span>
                <span className="mt-auto hmi-v10-mono text-[26px] font-bold leading-none">
                  {Math.round(o.zostalo)}
                  <small className="text-xs font-semibold ml-1.5" style={{ color: 'var(--mut)' }}>kg do rozpisania</small>
                </span>
                {!wolne ? (
                  <span className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--success)' }}>
                    Całe rozpisane
                  </span>
                ) : null}
              </button>
            )
          })}
          {orders.length === 0 ? (
            <div className="p-4 text-center text-[13px] font-semibold rounded-[10px] col-span-full"
              style={{ color: 'var(--mut)', border: '1.5px dashed var(--line)' }}>
              Biuro nie zaplanowało masowania na dziś.
            </div>
          ) : null}
        </div>
      </div>
    </>
  )
}

/** Wielkość wsadu, na którą ważymy przyprawy. Pokazujemy NOMINALNE wielkości
 *  masownic — cichy zapas zostaje niewidoczny, żeby nie stał się normą. */
function SizeScreen({ recepturaNazwa, zostalo, busy, onPick, onBack }: {
  recepturaNazwa: string
  zostalo: number
  busy: boolean
  onPick: (kg: number) => void
  onBack: () => void
}) {
  const rozmiary = [...new Set(MACHINES.map(m => m.cap))]
    .sort((a, b) => b - a)
    .filter(x => x <= zostalo + zapasNadNominalem(x))

  // Reszta zlecenia jako OSOBNY kafelek. Biuro planuje ilości, których nie ma
  // w żadnym nominale (507 kg fileta, 440 kg z/s) — bez tego kafelka takiego
  // wsadu nie da się odważyć w ogóle, bo przyprawy liczy się na konkretne kg
  // (właściciel, 18.09.2026). Pokazujemy tylko wtedy, gdy to JEDEN wsad:
  // ponad granicę największej masownicy zlecenie trzeba i tak rozbić.
  const reszta = Math.round(zostalo * 10) / 10
  const maszynyReszty = maszynyDla(reszta)
  const pokazReszte = reszta > 0 && maszynyReszty.length > 0 && !rozmiary.includes(reszta)
  const kgTekst = (n: number) => `${Math.round(n * 10) / 10}`.replace('.', ',')

  return (
    <>
      <div className="shrink-0 flex items-center gap-4 p-3 px-4" style={{ borderBottom: '1px solid var(--line)' }}>
        <button type="button" onClick={onBack} className="text-sm font-extrabold" style={{ color: 'var(--accent)' }}>
          ← Wróć
        </button>
        <span className="text-[22px] font-extrabold tracking-tight">{recepturaNazwa}</span>
        <div className="flex-1" />
        <span className="text-[15px] font-bold" style={{ color: 'var(--mut)' }}>
          nierozpisane <b className="hmi-v10-mono text-xl" style={{ color: 'var(--ink)' }}>{Math.round(zostalo)} kg</b>
        </span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <div className="flex items-center gap-2.5 py-2.5 px-3.5 rounded-[9px] mb-3 text-[13px] font-bold"
          style={{ background: 'var(--accentSoft)', color: 'var(--accent)' }}>
          Przyprawy ważysz na konkretną wielkość wsadu — wybierz taką, jaka wejdzie do maszyny.
        </div>
        <div className="grid grid-cols-3 gap-3">
          {rozmiary.map(x => (
            <button key={x} type="button" disabled={busy} onClick={() => onPick(x)}
              className="rounded-xl p-4 text-left flex flex-col gap-1.5 min-h-[128px]"
              style={{ background: 'var(--panel)', border: '2px solid var(--line)' }}>
              <span className="hmi-v10-mono text-[38px] font-bold leading-none tracking-tighter">{x} kg</span>
              <span className="hmi-v10-mono text-xs font-semibold" style={{ color: 'var(--mut)' }}>
                masownica {MACHINES.filter(m => m.cap === x).map(m => m.id).join(' lub ')}
              </span>
              <span className="mt-auto text-xs font-extrabold uppercase tracking-wider"
                style={{ color: x <= zostalo ? 'var(--success)' : 'var(--mut)' }}>
                {x <= zostalo ? 'Mieści się w zleceniu' : 'Ponad resztę zlecenia'}
              </span>
            </button>
          ))}
          {pokazReszte ? (
            <button type="button" disabled={busy} onClick={() => onPick(reszta)}
              className="rounded-xl p-4 text-left flex flex-col gap-1.5 min-h-[128px]"
              style={{ background: 'var(--accentSoft)', border: '2px solid var(--accent)' }}>
              <span className="hmi-v10-mono text-[38px] font-bold leading-none tracking-tighter"
                style={{ color: 'var(--accent)' }}>
                {kgTekst(reszta)} kg
              </span>
              <span className="hmi-v10-mono text-xs font-semibold" style={{ color: 'var(--mut)' }}>
                masownica {maszynyReszty.join(' lub ')}
              </span>
              <span className="mt-auto text-xs font-extrabold uppercase tracking-wider"
                style={{ color: 'var(--accent)' }}>
                Reszta zlecenia
              </span>
            </button>
          ) : null}
          {rozmiary.length === 0 && !pokazReszte ? (
            <div className="p-4 text-center text-[13px] font-semibold rounded-[10px] col-span-full"
              style={{ color: 'var(--mut)', border: '1.5px dashed var(--line)' }}>
              To zlecenie jest już całe rozpisane.
            </div>
          ) : null}
        </div>
      </div>
    </>
  )
}

const kgTxt = (n: number) => `${Math.round(n * 10) / 10}`.replace('.', ',')

/** Wielkość wsadu do podpowiedzi: największy nominał masownicy mieszczący się
 *  w reszcie zlecenia; gdy żaden — sama reszta, jeśli wejdzie do maszyny. */
export function podpowiedzWsadu(zostalo: number): number | null {
  const nominal = [...new Set(MACHINES.map(m => m.cap))].sort((a, b) => b - a).find(x => x <= zostalo + 1e-9)
  if (nominal) return nominal
  const reszta = Math.round(zostalo * 10) / 10
  return reszta > 0 && maszynyDla(reszta).length ? reszta : null
}

/** Spoczynek — co teraz zrobić. Dwa tory pracy i wołanie o odbiór. */
function RestScreen({ doOdbioru, wolneMaszyny, pojemnikiGotowe, nastepne, podpowiedzPrzypraw = '', zaladowane, onPrzyprawy, onInneZlecenie, onZaladunek, onOdbierz, onStartAll, stanowisko = 'oba' }: {
  doOdbioru: Charge[]
  wolneMaszyny: { id: number; cap: number }[]
  pojemnikiGotowe: number
  nastepne: string
  /** „KIRMIZI — 600 kg wsadu”: co zważy dotknięcie kafla. */
  podpowiedzPrzypraw?: string
  onInneZlecenie?: () => void
  /** Numery masownic, które stoją załadowane i czekają na wspólny start. */
  zaladowane: number[]
  onPrzyprawy: () => void
  onZaladunek: () => void
  onOdbierz: () => void
  onStartAll: () => void
  /** Ważalnia widzi tylko przyprawy, masownia tylko masownice; „oba” jak dotąd. */
  stanowisko?: Stanowisko
}) {
  const przyprawy = stanowisko !== 'masownia'
  const masownice = stanowisko !== 'wazalnia'
  return (
    <div className="flex-1 min-h-0 flex flex-col gap-4 p-5 justify-center">
      {masownice && doOdbioru.length ? (
        <div className="flex flex-col items-center gap-1.5 px-9 py-5 rounded-2xl min-w-[440px]"
          style={{ background: 'var(--successSoft)', border: '1.5px solid var(--successLine)' }}>
          <span className="text-[13px] font-extrabold uppercase tracking-[0.14em]" style={{ color: 'var(--success)' }}>
            Najpierw odbierz
          </span>
          <span className="text-[23px] font-extrabold" style={{ color: 'var(--success)' }}>
            Masownica {doOdbioru.map(c => c.machine_id).join(' i ')} — gotowe
          </span>
          <span className="text-[15px] leading-relaxed" style={{ color: 'var(--mut)' }}>
            {doOdbioru.map(c => `partia ${c.batch_no || '—'} · ${Math.round(c.kg_meat)} kg`).join(' · ')}
          </span>
          <button type="button" onClick={onOdbierz}
            className="h-[60px] px-7 rounded-[10px] text-lg font-extrabold mt-3"
            style={{ background: 'var(--success)', color: '#fff' }}>
            Odbierz z masownicy {doOdbioru[0].machine_id}
          </button>
        </div>
      ) : null}

      {/* Masownice załadowane, ale jeszcze nie puszczone. Hala ładuje je po
          kolei i puszcza razem, więc wołanie o wspólny start stoi tu, nad
          kaflami — to jedyne miejsce, w które operator patrzy między wsadami. */}
      {masownice && zaladowane.length ? (
        <div className="flex flex-col items-center gap-1.5 px-9 py-5 rounded-2xl min-w-[440px]"
          style={{ background: 'var(--ambSoft)', border: '1.5px solid var(--amb)' }}>
          <span className="text-[13px] font-extrabold uppercase tracking-[0.14em]" style={{ color: 'var(--amb)' }}>
            Czeka na start
          </span>
          <span className="text-[23px] font-extrabold" style={{ color: 'var(--amb)' }}>
            {zaladowane.length === 1
              ? `Masownica ${zaladowane[0]} jest załadowana`
              : `Masownice ${zaladowane.join(', ')} są załadowane`}
          </span>
          <button type="button" onClick={onStartAll}
            className="h-[60px] px-7 rounded-[10px] text-lg font-extrabold mt-3"
            style={{ background: 'var(--amb)', color: '#fff' }}>
            {zaladowane.length === 1 ? 'Rozpocznij masowanie' : `Rozpocznij wszystkie (${zaladowane.length})`}
          </button>
        </div>
      ) : null}

      <div className={`grid ${przyprawy && masownice ? 'grid-cols-2' : 'grid-cols-1'} gap-5 w-full shrink-0`} style={{ height: '62%' }}>
        {przyprawy ? (
          <div className="flex flex-col gap-3 h-full min-h-0">
            <ActionTile
              title="Przygotuj przyprawy"
              lead={podpowiedzPrzypraw || 'Odważ przyprawy na następny wsad do ponumerowanego pojemnika.'}
              leadDuzy={!!podpowiedzPrzypraw}
              foot={nastepne ? 'Dotknij i waż — następne w kolejce' : 'Cały plan dnia jest rozpisany'}
              color={KOLOR_PRZYPRAW}
              disabled={!nastepne}
              onClick={onPrzyprawy} />
            {nastepne && onInneZlecenie ? (
              <button type="button" onClick={onInneZlecenie}
                className="shrink-0 h-[64px] rounded-xl text-[19px] font-extrabold"
                style={{ background: 'var(--panel)', border: `2px solid ${KOLOR_PRZYPRAW}`, color: KOLOR_PRZYPRAW }}>
                Inne zlecenie lub wielkość
              </button>
            ) : null}
          </div>
        ) : null}
        {masownice ? <ActionTile
          title="Załaduj masownicę"
          lead={wolneMaszyny.length
            ? 'Zeskanuj etykietę paczki przypraw — albo dotknij: masownica, paczka, woda, mięso.'
            : 'Wszystkie trzy masownice pracują. Wykorzystaj ten czas na przyprawy do następnych wsadów.'}
          foot={wolneMaszyny.length
            ? `Wolne masownice: ${wolneMaszyny.map(m => m.id).join(', ')}${
                pojemnikiGotowe ? ` · przyprawy czekają w ${pojemnikiGotowe === 1 ? 'pojemniku' : 'pojemnikach'}` : ''}`
            : ''}
          color={KOLOR_MIESZANIA}
          disabled={!wolneMaszyny.length}
          onClick={onZaladunek} /> : null}
      </div>
    </div>
  )
}
