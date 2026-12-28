import { useEffect, useRef, useState } from 'react'
import { fxApi, towaryApi, wzApi } from '@/lib/api'
import type { WalutaWz } from '../wysylki/kurs'

export interface LiniaCeny { line_id?: string; name: string; qty: number; unit: string; total_kg?: number; price?: number | null; value?: number | null; rodzaj?: string; z_zamowienia?: boolean }
type Cennik = { waluta: WalutaWz; ceny: Record<WalutaWz, Record<string, number>> }
export const liczbaCeny = (s: string) => { const v = parseFloat(String(s ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(v) ? v : NaN }
export const cena2 = (n: unknown) => (n == null || n === '' ? '' : Number(n).toFixed(2).replace('.', ','))
const komunikat = (e: unknown, d: string) => (e instanceof Error ? e.message : d)

/** Ceny wystawionego WZ bez wyglądu: wspólne dla okna w biurze i na telefonie (28.12.2026). */
export function useCenyWz(d: { id: string; data?: string }, poZapisie: (suma: number, waluta: WalutaWz) => void) {
  const [linie, setLinie] = useState<LiniaCeny[] | null>(null)
  const [ceny, setCeny] = useState<string[]>([])
  const [waluta, ustawWalute] = useState<WalutaWz>('PLN')
  const [kurs, setKurs] = useState('')
  /** Ceny zakupu innych towarów (zł): marża tylko na ekranie, nigdy na WZ. */
  const [zakup, setZakup] = useState<Record<string, number>>({})
  const [err, setErr] = useState<string | null>(null)
  const [zapis, setZapis] = useState(false)
  const cennik = useRef<Cennik | null>(null)
  const pobierzKurs = async () => {
    try { const r = await fxApi.eurRate(d.data || undefined); if (r?.rate) { setKurs(String(r.rate).replace('.', ',')); return } } catch { /* niżej */ }
    setErr('Nie udało się pobrać kursu NBP. Wpisz go ręcznie.')
  }
  /** Podpowiedź z cennika klienta tylko tam, gdzie na WZ nie ma jeszcze ceny. */
  const zCennika = (l: LiniaCeny, w: WalutaWz) => cena2(l.rodzaj ? cennik.current?.ceny[w]?.[l.rodzaj] : null)
  useEffect(() => {
    let zywe = true
    wzApi.byId(d.id).then(doc => {
      if (!zywe) return
      const l = (doc.lines ?? []) as unknown as LiniaCeny[]
      cennik.current = (doc as unknown as { cennik?: Cennik }).cennik ?? null
      const w: WalutaWz = !doc.valued && cennik.current ? cennik.current.waluta : doc.currency === 'EUR' ? 'EUR' : 'PLN'
      setLinie(l); setCeny(l.map(x => cena2(x.price) || zCennika(x, w))); ustawWalute(w)
      setKurs(doc.eur_rate ? String(doc.eur_rate).replace('.', ',') : '')
      if (w === 'EUR' && !doc.eur_rate) void pobierzKurs()
      if (l.some(x => x.z_zamowienia)) towaryApi.zakupWz(d.id).then(setZakup).catch(() => {})
    }).catch(e => { if (zywe) setErr(komunikat(e, 'Nie udało się wczytać dokumentu')) })
    return () => { zywe = false }
  }, [d.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const setWaluta = (w: WalutaWz) => {
    if (w === waluta) return
    // Podpowiedziana cena nie zamienia po cichu 3 € w 3 zł; wpisane ręcznie zostają.
    setCeny(c => c.map((x, i) => (linie && (!x || x === zCennika(linie[i], waluta)) ? zCennika(linie[i], w) : x)))
    ustawWalute(w); setErr(null)
    if (w === 'EUR' && !kurs) void pobierzKurs()
  }
  const baza = (l: LiniaCeny) => (Number(l.total_kg) > 0 ? Number(l.total_kg) : Number(l.qty))
  const suma = (linie ?? []).reduce((a, l, i) => a + (Number.isFinite(liczbaCeny(ceny[i])) ? Math.round(baza(l) * liczbaCeny(ceny[i]) * 100) / 100 : 0), 0)
  const zapisz = async () => {
    if (!linie || zapis) return
    const zle = ceny.findIndex(c => !/^\d+([.,]\d{1,2})?$/.test(c.replace(/\s/g, '')))
    if (zle >= 0) { setErr(`${ceny[zle].trim() ? 'Popraw' : 'Wpisz'} cenę: ${linie[zle].name}`); return }
    if (waluta === 'EUR' && !(liczbaCeny(kurs) > 0)) { setErr('Dokument w EUR potrzebuje kursu — pobierz z NBP albo wpisz.'); return }
    setZapis(true); setErr(null)
    try {
      await wzApi.updatePrices(d.id, linie.map((_, i) => ({ index: i, price: liczbaCeny(ceny[i]) })), waluta, waluta === 'EUR' ? liczbaCeny(kurs) : null)
      poZapisie(suma, waluta)
    } catch (e) { setErr(komunikat(e, 'Nie udało się zapisać cen')) } finally { setZapis(false) }
  }
  const ustawCene = (i: number, t: string) => setCeny(c => c.map((x, j) => (j === i ? t : x)))
  return { linie, ceny, ustawCene, waluta, setWaluta, kurs, setKurs, pobierzKurs, zakup, err, zapis, suma, baza, zapisz }
}
