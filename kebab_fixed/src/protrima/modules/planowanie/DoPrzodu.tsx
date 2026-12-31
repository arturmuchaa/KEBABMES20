import React, { useEffect, useMemo, useState } from 'react'
import { FastForward } from 'lucide-react'
import { planowanieApi, type DoPrzoduPozycja, type DoPrzoduWidok } from '@/lib/api'
import { Dialog, useApp } from '../../shell/context'
import { ile } from '../../data/tekst'
import './doPrzodu.css'
import { ddmm, dzienTyg, kg } from './model'

const blad = (e: unknown) => e instanceof Error ? e.message : 'Nie udało się zapisać'
const klucz = (p: DoPrzoduPozycja) => [p.clientId, p.recipeId, p.productTypeId, p.kgPerUnit].join('|')
const PEWNE = 85

/** Ile z podpowiedzi klient zwykle naprawdę zamawia — słowami, żeby było jasne, na ile temu ufać. */
export const pewnosc = (t: number | null) => t == null ? { ton: 'uwaga', tekst: 'za krótka historia, żeby sprawdzić' }
  : t >= PEWNE ? { ton: 'dobrze', tekst: `sprawdza się w ${t}%` } : { ton: 'uwaga', tekst: `niepewne, sprawdza się w ${t}%` }

/** „Produkcja do przodu”: co klienci prawdopodobnie zamówią w 2 tygodnie, do zrobienia przy wolnej mocy (31.12.2026). */
export function DoPrzodu({ onClose, onZmiana }: { onClose: () => void; onZmiana: () => void }) {
  const app = useApp()
  const [d, setD] = useState<DoPrzoduWidok | null>(null)
  const [wyb, setWyb] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false)
  useEffect(() => { planowanieApi.doPrzodu().then(setD).catch(e => setErr(blad(e))) }, [])

  const wszystkie = useMemo(() => (d?.klienci ?? []).flatMap(k => k.pozycje), [d])
  const zazn = wszystkie.filter(p => klucz(p) in wyb)
  const szt = (p: DoPrzoduPozycja) => Number((wyb[klucz(p)] ?? '').trim() || 0)
  const zle = zazn.some(p => !Number.isInteger(szt(p)) || szt(p) < 1 || szt(p) > 1000)
  const razem = zle ? 0 : zazn.reduce((s, p) => s + szt(p) * p.kgPerUnit, 0)
  const wolne = (d?.wolne ?? []).filter(x => x.kg > 0), wolneRazem = wolne.reduce((s, x) => s + x.kg, 0)
  const przelacz = (ps: DoPrzoduPozycja[], tak: boolean) => setWyb(w => {
    const n = { ...w }
    for (const p of ps) if (!tak) delete n[klucz(p)]; else if (!(klucz(p) in n)) n[klucz(p)] = String(p.propozycja)
    return n
  })
  const dodaj = async () => {
    setBusy(true); setErr(null)
    try {
      const r = await planowanieApi.dodajDoPrzodu(zazn.map(p => ({ clientId: p.clientId, recipeId: p.recipeId, productTypeId: p.productTypeId, packagingId: p.packagingId, kgPerUnit: p.kgPerUnit, qty: szt(p) })))
      app.toast({ kind: 'ok', title: `Do planu dodane ${kg(razem)}`, detail: r.zamowienia.join(', ') })
      onZmiana(); onClose()
    } catch (e) { setErr(blad(e)) } finally { setBusy(false) }
  }

  return (
    <Dialog xl title="Produkcja do przodu" icon={<FastForward size={18} />} onClose={onClose} footer={<>
      <span className="dp-suma" aria-live="polite">{zazn.length === 0 ? 'Nic nie wybrano' : zle ? <b className="pl-alarm">Wpisz całe sztuki, od 1 do 1000.</b>
        : <>Wybrano <b>{kg(razem)}</b>{razem > wolneRazem && <span className="pl-alarm"> to więcej niż wolne miejsce, reszta przejdzie na dalsze dni</span>}</>}</span>
      <button className="btn" onClick={onClose}>Zamknij</button>
      <button className="btn primary" disabled={busy || zle || zazn.length === 0} onClick={() => void dodaj()}>Dodaj do planu</button></>}>
      <p className="dp-opis">Co klienci prawdopodobnie zamówią w ciągu 2 tygodni, policzone z ich wcześniejszych zamówień. Gdy przyjdzie prawdziwe zamówienie, te sztuki same się na nie zaliczą.</p>
      {d && <p className="dp-wolne">{wolne.length ? <>Wolne miejsce w masowaniu: {wolne.map(x => <span key={x.data}>{dzienTyg(x.data)} {ddmm(x.data)} <b>{kg(x.kg)}</b></span>)}</> : 'W najbliższym tygodniu masowanie jest pełne.'}</p>}
      {err && <p className="pl-alarm" role="alert">{err}</p>}
      {!d && !err && <p className="muted">Liczę z historii zamówień…</p>}
      {d && wszystkie.length === 0 && <p className="muted">Nie ma teraz nic pewnego do zrobienia z wyprzedzeniem.</p>}
      {d && wszystkie.length > 0 && (
        <table className="dp-tab">
          <thead><tr><th>Wyrób</th><th className="num">Sztuka</th><th className="num">Ostatnie 3 × 2 tyg.</th><th>Zamawia</th><th className="num">W zamówieniach</th><th className="num">Gotowe wolne</th><th className="num">Zrobić</th><th className="num">Razem</th></tr></thead>
          {d.klienci.map(k => {
            const all = k.pozycje.every(p => klucz(p) in wyb), t = pewnosc(k.trafnosc)
            return (
              <tbody key={k.id}>
                <tr className="dp-klient"><th colSpan={7} scope="rowgroup"><label><input type="checkbox" checked={all} onChange={e => przelacz(k.pozycje, e.target.checked)} aria-label={`Wszystko dla ${k.klient}`} />{k.klient}</label>
                  <span className={`pl-akcja ${t.ton}`}>{t.tekst}</span></th>
                  <td className="num">{kg(k.pozycje.reduce((s, p) => s + (klucz(p) in wyb ? szt(p) : p.propozycja) * p.kgPerUnit, 0))}</td></tr>
                {k.pozycje.map(p => {
                  const id = klucz(p), on = id in wyb, nazwa = `${p.productTypeName} ${p.recipeName}`.trim()
                  return (
                    <tr key={id} className={on ? 'on' : ''}>
                      <td><label><input type="checkbox" checked={on} onChange={e => przelacz([p], e.target.checked)} aria-label={`${k.klient} ${nazwa} ${p.kgPerUnit} kg`} />{nazwa}</label></td>
                      <td className="num">{String(p.kgPerUnit).replace('.', ',')} kg</td>
                      <td className="num">{[...p.okresy].reverse().join(', ')}</td>
                      <td>{p.coIleDni ? `co ${ile(p.coIleDni, 'dzień', 'dni', 'dni')}` : ''}{p.ostatnio && <span className="muted">{p.coIleDni ? ', ' : ''}ostatnio {ddmm(p.ostatnio)}</span>}</td>
                      <td className="num">{p.otwarte || <span className="faint">0</span>}</td>
                      <td className="num">{p.gotowe || <span className="faint">0</span>}</td>
                      <td className="num">{on ? <input className="field sm" inputMode="numeric" value={wyb[id]} aria-label={`Ile zrobić: ${k.klient} ${nazwa} ${p.kgPerUnit} kg`} onChange={e => setWyb(w => ({ ...w, [id]: e.target.value }))} /> : p.propozycja}</td>
                      <td className="num">{kg((on ? szt(p) || 0 : p.propozycja) * p.kgPerUnit)}</td>
                    </tr>)
                })}
              </tbody>)
          })}
        </table>)}
    </Dialog>
  )
}
