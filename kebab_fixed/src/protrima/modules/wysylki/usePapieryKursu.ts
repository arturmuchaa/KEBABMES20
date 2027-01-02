import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../../shell/context'
import { useOrders } from '../../data/store'
import { kg } from '../../data/model'
import { carriersApi, orderSplitApi, podzialApi, przedZaladunkiemApi, vatUeApi, zaladunkiApi, type Carrier, type PoZmianie, type VatUeWynik } from '@/lib/api'
import { useNaZywo } from '@/hooks/useNaZywo'
import { INSTRUKCJE_DOMYSLNE } from '../orders/dokumenty/Cmr'
import {
  czyPrzed, zamowieniePrzed, PUSTA_DECYZJA, startowaDecyzja, dzieliPozycje, kgWpisane, sztukiFaktury, zCmr, zeSztuk, doPola, doWystawienia, kgNaFakture, kgNaWz, kgSprzedazy, tylkoUsluga, uklad, wpiszKg, zamowieniaDoWystawienia,
  type Decyzja, type Kurs, type PozycjaKursu, type Transport,
} from './kurs'
import { czescioweWystawiona, useFakturyKursu } from './FakturaSubiekt'

/**
 * Papiery kursu bez wyglądu: dane, decyzje faktura/WZ, przewoźnik i wystawienie.
 * Wspólne dla biura (`PapieryKursu`) i telefonu (`telefon/Wyjazd`), żeby zasady i numery były jedne.
 */
export function usePapieryKursu(kursId: string, active: boolean) {
  const app = useApp()
  const { refresh } = useOrders()
  const przed = czyPrzed(kursId)
  const orderId = przed ? zamowieniePrzed(kursId) : ''
  /** Przed załadunkiem wystawione dokumenty można poprawić — te same numery, nowa treść. */
  const [popraw, setPopraw] = useState(false)
  const [kurs, setKurs] = useState<Kurs | null>(null)
  /** Odmowa wystawienia zostaje na ekranie do następnej próby — odświeżenie danych jej nie zmazuje. */
  const [blad, setBlad] = useState<string | null>(null)
  const [bladWczytania, setBladWczytania] = useState<string | null>(null)
  const [decyzje, setDecyzje] = useState<Record<string, Decyzja>>({})
  const [transport, setTransport] = useState<Transport>({ carrier_id: '', plate: '', invoice_no: '', instructions: INSTRUKCJE_DOMYSLNE })
  const [carriers, setCarriers] = useState<Carrier[] | null>(null)
  const [pytanie, setPytanie] = useState<false | 'wystaw' | 'anuluj'>(false)
  const [busy, setBusy] = useState<string | null>(null)
  const lock = useRef(false)
  // VAT UE odbiorców (27.11.2026): sprawdzenie przy każdym otwarciu papierów.
  // Tylko ostrzeżenie — nieaktywny = faktura z VAT; nic tu nie blokuje.
  const [vatUe, setVatUe] = useState<Record<string, VatUeWynik>>({})
  const [vatUeLad, setVatUeLad] = useState<Record<string, boolean>>({})
  const klientPrzed = przed ? kurs?.pozycje[0]?.client_id : null
  useEffect(() => {
    if (przed && !klientPrzed) return
    const wyniki = przed ? vatUeApi.sprawdzKlienta(klientPrzed!, { context: 'zamowienie', orderId }).then(w => (w.status === 'nie_dotyczy' ? [] : [w])) : vatUeApi.sprawdzKurs(kursId)
    wyniki
      .then(w => setVatUe(Object.fromEntries(w.map(x => [x.clientId, x]))))
      .catch(() => undefined)
  }, [kursId, przed, klientPrzed, orderId])
  const ponowVatUe = (clientId: string) => {
    setVatUeLad(s => ({ ...s, [clientId]: true }))
    vatUeApi.sprawdzKlienta(clientId, { context: 'kurs' })
      .then(w => setVatUe(s => ({ ...s, [clientId]: w })))
      .catch(() => app.toast({ kind: 'warn', title: 'VIES nie odpowiada', detail: 'Spróbuj ponownie za chwilę.' }))
      .finally(() => setVatUeLad(s => ({ ...s, [clientId]: false })))
  }
  const vatUeDlaWz = (wzId: string) => {
    const p = kurs?.pozycje.find(x => x.wz.some(w => w.id === wzId))
    const w = p?.client_id ? vatUe[p.client_id] : undefined
    return w ? (w.status === 'blad' ? w.ostatniPewny?.status ?? '' : w.status) : undefined
  }
  const wczytaj = useCallback(async () => {
    try {
      const k = await (przed ? przedZaladunkiemApi.get(orderId) : zaladunkiApi.get(kursId)) as Kurs
      setKurs(k); setBladWczytania(null)
      // Numer rejestracyjny z potwierdzenia załadunku — nie nadpisujemy tego, co biuro już wpisało.
      if (k?.plate) setTransport(t => (t.plate.trim() ? t : { ...t, plate: String(k.plate) }))
      if (!k?.plate && k?.transport?.plate) setTransport(t => (t.plate.trim() ? t : { ...t, plate: k.transport!.plate }))
      // Przewoźnik wpisany przed załadunkiem — nie pytamy drugi raz; wpisane teraz zostaje.
      if (k?.transport?.carrier_id) setTransport(t => (t.carrier_id ? t : { ...t, carrier_id: k.transport!.carrier_id, plate: k.transport!.plate || t.plate, instructions: k.transport!.instructions || t.instructions }))
      // Domyślnie CAŁOŚĆ na fakturę; decyzje już wpisane zostają.
      setDecyzje(d => Object.fromEntries((k?.pozycje ?? []).map(p => [p.order_id, d[p.order_id] ?? startowaDecyzja(p)])))
    } catch (e) { setBladWczytania(e instanceof Error ? e.message : przed ? 'Nie udało się wczytać zamówienia' : 'Nie udało się wczytać kursu') }
  }, [kursId, orderId, przed])
  useEffect(() => { void wczytaj() }, [wczytaj])
  // Przed załadunkiem magazyn może w każdej chwili zeskanować auto — wtedy to okno odsyła do kursu.
  useNaZywo(['zamowienia'], () => void wczytaj(), { aktywny: active && przed })
  useEffect(() => { carriersApi.list().then(setCarriers).catch(() => setCarriers([])) }, [])

  const faktury = useFakturyKursu(kursId, active)
  // Numer z Subiekta sam wchodzi do papierów; kilogramy zostają takie jak na fakturze.
  useEffect(() => {
    const gotowe = faktury.lista.filter(f => f.status === 'wystawiona' || czescioweWystawiona(f))
    if (!gotowe.length || !kurs) return
    setDecyzje(s => {
      let zmiana = false
      const n = { ...s }
      for (const f of gotowe) {
        const p = kurs.pozycje.find(x => x.order_id === f.orderId)
        if (!p) continue
        const d = n[f.orderId] ?? PUSTA_DECYZJA
        const szt = sztukiFaktury(p, f.szt)
        const cel = szt ? kgNaFakture(p, zeSztuk(p, PUSTA_DECYZJA, szt)) : Math.min(f.celKg, kgSprzedazy(p))
        const teSame = !szt || !d.szt || Object.keys(szt).every(k => szt[k] === d.szt![k])
        // Druga faktura jeszcze nie powstała: biuro mogło dopisać jej numer samo.
        const nr = f.status === 'blad' && d.fakturaNr.startsWith(f.invoiceNo) ? d.fakturaNr : f.invoiceNo
        if (d.fakturaNr === nr && teSame && Math.abs((szt ? kgNaFakture(p, d) : kgWpisane(p, d)) - cel) < 1e-6 && (!szt || !dzieliPozycje(p, d) || d.szt)) continue
        n[f.orderId] = { ...(szt ? zeSztuk(p, d, szt) : wpiszKg(p, d, 'fv', doPola(cel))), fakturaNr: nr }; zmiana = true
      }
      return zmiana ? n : s
    })
  }, [faktury.lista, kurs])
  // Faktura wystawiona po papierach (zmiana podziału) dochodzi do listy sama: jej PDF, CMR z numerem
  // i rozrachunki są już na serwerze. Każdą pobieramy raz — bez PDF-a z Subiekta nie wejdzie na listę.
  const pobrane = useRef(new Set<string>())
  useEffect(() => {
    const nowe = faktury.lista.filter(f => f.status === 'wystawiona' && !pobrane.current.has(f.id + f.invoiceNo)
      && kurs?.pozycje.some(p => p.order_id === f.orderId && (p.faktura?.id !== f.id || (f.czesci?.length ?? 1) > 1 + (p.faktury?.length ?? 0))))
    if (!nowe.length) return
    nowe.forEach(f => pobrane.current.add(f.id + f.invoiceNo))
    void wczytaj()
  }, [faktury.lista, kurs, wczytaj])
  // Podział zmieniony po wystawieniu: stara faktura do korekty, nowa czeka na numer.
  const [zmiany, setZmiany] = useState<Record<string, PoZmianie>>({})
  const wystawione = faktury.lista.filter(f => f.status === 'wystawiona').map(f => f.id).join()
  useEffect(() => { if (!przed && kurs) podzialApi.kurs(kursId).then(z => setZmiany(z && !Array.isArray(z) ? z : {})).catch(() => undefined) }, [kursId, przed, kurs, wystawione])
  const wTrakcie = faktury.lista.some(f => f.status === 'czeka' || f.status === 'w_toku' || f.status === 'do_sprawdzenia')
  const doRoboty = useMemo<Kurs | null>(() => {
    if (!kurs || !przed) return kurs
    if (kurs.przeszkoda) return { ...kurs, pozycje: [] }
    return popraw ? { ...kurs, pozycje: kurs.pozycje.map(p => ({ ...p, wz_status: 'do_wystawienia' })) } : kurs
  }, [kurs, przed, popraw])
  const czekajace = doWystawienia(doRoboty)
  const wynik = useMemo(() => (wTrakcie ? { blad: 'Poczekaj na numer faktury z Subiekta.' } : zamowieniaDoWystawienia(doRoboty, decyzje)), [doRoboty, decyzje, wTrakcie])
  const wystaw = async () => {
    if (lock.current || 'blad' in wynik) return
    lock.current = true; setBusy('wystaw'); setBlad(null); setPytanie(false)
    try {
      if (przed) {
        const { order_id: _, ...d } = wynik.orders[0]
        await przedZaladunkiemApi.wystaw(orderId, d, { ...transport })
        app.toast({ kind: 'ok', title: `Wystawiono dokumenty: ${kurs?.pozycje[0]?.client_name ?? ''}`, detail: 'Towar zejdzie ze stanu po zeskanowaniu załadunku.' })
        setPopraw(false)
      } else {
        await zaladunkiApi.wystaw(kursId, wynik.orders, { ...transport })
        app.toast({ kind: 'ok', title: `Wystawiono komplet dla kursu ${kurs?.plate ?? ''}`, detail: `${wynik.orders.length} ${wynik.orders.length === 1 ? 'odbiorca' : 'odbiorców'} — WM zdjął towar ze stanu.` })
      }
      await Promise.all([wczytaj(), refresh().catch(() => undefined)])
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się wystawić dokumentów') }
    finally { lock.current = false; setBusy(null) }
  }
  const anuluj = async () => {
    if (lock.current) return
    lock.current = true; setBusy('anuluj'); setBlad(null); setPytanie(false)
    try {
      await orderSplitApi.cancelDocuments(orderId)
      setPopraw(false)
      app.toast({ kind: 'ok', title: 'WZ anulowany', detail: 'Zamówienie można znowu zmieniać.' })
      await Promise.all([wczytaj(), refresh().catch(() => undefined)])
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się anulować dokumentów') }
    finally { lock.current = false; setBusy(null) }
  }
  const wydrukowane = async () => {
    if (lock.current) return
    lock.current = true; setBusy('druk')
    try {
      await zaladunkiApi.wydrukowano(kursId)
      app.toast({ kind: 'ok', title: `Kurs ${kurs?.plate ?? ''} oznaczony jako wydrukowany`, detail: 'Znika z pulpitu. Ponowny wydruk — z listy dokumentów zamówienia.' })
      await wczytaj()
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się oznaczyć kursu') }
    finally { lock.current = false; setBusy(null) }
  }

  const wybierzPrzewoznika = (id: string) => setTransport(t => ({ ...t, carrier_id: id, plate: t.plate.trim() || (carriers?.find(c => c.id === id)?.defaultPlate ?? '') }))

  return { przed, orderId, kurs, blad, bladWczytania, popraw, setPopraw, decyzje, setDecyzje, transport, setTransport, carriers, pytanie, setPytanie, busy, setBusy, vatUe, vatUeLad, ponowVatUe, vatUeDlaWz, wczytaj, faktury, zmiany, czekajace, wynik, wystaw, anuluj, wydrukowane, wybierzPrzewoznika }
}

export const opisUkladu = (p: PozycjaKursu, d: Decyzja, przed = false) => {
  const wm = przed ? '' : 'WM i '
  const u = uklad(p, d)
  const usluga = (p.kg_usluga ?? 0) > 0 ? ` · usługa ${kg(p.kg_usluga ?? 0)}: ${wm}HDI usługa` : ''
  if (tylkoUsluga(p)) return `sama usługa ${kg(p.kg_usluga ?? 0)} — ${przed ? '' : 'WM, '}HDI usługa${zCmr(p, d) ? ' i CMR' : ''}, bez WZ i faktury`
  if (u === 'fv') return `całość ${kg(kgSprzedazy(p))} na fakturę${usluga}`
  if (u === 'wz') return `całość ${kg(kgSprzedazy(p))} na WZ — bez dokumentów do faktury${usluga}`
  return `${kg(kgNaFakture(p, d))} na fakturę, ${kg(kgNaWz(p, d))} na WZ${usluga}`
}

/** Sztuki na fakturę liczy serwer (te same zasady co dokumenty) po każdej zmianie kilogramów albo wskazań. */
export function useRozklad(p: PozycjaKursu, d: Decyzja, zmien: (d: Decyzja) => void, kursId: string) {
  const [blad, setBlad] = useState<string | null>(null)
  const [proba, setProba] = useState(0)
  const ostatnie = useRef<Record<string, number> | undefined>(d.szt)
  if (d.szt) ostatnie.current = d.szt
  const teraz = useRef({ d, zmien }); teraz.current = { d, zmien }
  const cel = kgWpisane(p, d), trzeba = dzieliPozycje(p, d) && !d.szt && cel >= 0 && cel <= kgSprzedazy(p) + 1e-6
  const klucz = JSON.stringify([cel, d.stale ?? {}])
  useEffect(() => {
    if (!trzeba) return
    let zywe = true
    const t = setTimeout(() => {
      przedZaladunkiemApi.rozklad(kursId, p.order_id, cel, teraz.current.d.stale ?? {})
        .then(r => { if (zywe) { setBlad(null); teraz.current.zmien({ ...teraz.current.d, szt: r.szt }) } })
        .catch(e => { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się przeliczyć sztuk.') })
    }, 200)
    return () => { zywe = false; clearTimeout(t) }
  }, [trzeba, klucz, proba, kursId, p.order_id]) // eslint-disable-line react-hooks/exhaustive-deps
  return { sztuki: ostatnie.current, blad, ponow: () => { setBlad(null); setProba(x => x + 1) } }
}
