import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Pencil, Plus, Save } from 'lucide-react'
import { useApp } from '../../shell/context'
import { cennikApi, productTypesApi, recipesApi, type Cennik, type CennikPozycja, type CennikZmiana, type WalutaCennika } from '@/lib/api'
import { zapomnijNazwyKlientow } from '@/lib/clientNames'
import { dataKrotka } from './model'

const klucz = (p: Pick<CennikPozycja, 'productTypeId' | 'recipeId'>) => `${p.productTypeId}|${p.recipeId}`
export const doPolaCeny = (n: number | null) => (n == null ? '' : n.toFixed(4).replace(/0{1,2}$/, '').replace('.', ','))
/** Cena z pola: pusto = brak ceny (null), błędny wpis = undefined. */
export function cenaZPola(t: string): number | null | undefined {
  const s = t.replace(/\s/g, '').replace(',', '.')
  if (!s) return null
  if (!/^\d+(\.\d{1,4})?$/.test(s)) return undefined
  const n = Number(s)
  return n > 0 && n <= 1000 ? n : undefined
}
const zl = (n: number | null, w: string) => (n == null ? 'brak' : `${doPolaCeny(n)} ${w}`)

/** Klient ma na dokumentach inną nazwę niż w naszej kartotece — pokaż też naszą. */
const wlasnaNazwa = (p: CennikPozycja) => p.name !== `${p.productTypeName} ${p.recipeName}`
const opis = (p: CennikPozycja) => [
  p.lastOrderedAt ? `ostatnio zamówiony ${dataKrotka(p.lastOrderedAt)}` : 'jeszcze niezamawiany',
  p.price != null && p.updatedAt ? `cena z ${dataKrotka(p.updatedAt)}, ${p.updatedBy}` : '',
].filter(Boolean).join(' · ')

/**
 * Ceny klienta (22.12.2026): netto za kg na rodzaj z recepturą, bez względu na wagę
 * sztuki i tuleję. Lista sama pokazuje to, co klient zamawiał; cena podpowiada się
 * na fakturze i tam można ją zmienić.
 */
export function CennikZakladka({ clientId }: { clientId: string }) {
  const app = useApp()
  const [dane, setDane] = useState<Cennik | null>(null)
  const [waluta, setWaluta] = useState<WalutaCennika>('PLN')
  const [wpisy, setWpisy] = useState<Record<string, string>>({})
  const [nazwy, setNazwy] = useState<Record<string, string>>({})
  const [dodane, setDodane] = useState<CennikPozycja[]>([])
  const [historia, setHistoria] = useState<CennikZmiana[]>([])
  const [dodawanie, setDodawanie] = useState(false)
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)

  const przyjmij = useCallback((c: Cennik) => { setDane(c); setWaluta(c.currency); setWpisy({}); setNazwy({}); setDodane([]) }, [])
  const wczytajHistorie = useCallback(() => { cennikApi.historia(clientId).then(setHistoria).catch(() => undefined) }, [clientId])
  useEffect(() => {
    cennikApi.get(clientId).then(przyjmij).catch(e => setBlad(e instanceof Error ? e.message : 'Nie udało się wczytać cen'))
    wczytajHistorie()
  }, [clientId, przyjmij, wczytajHistorie])

  const pozycje = useMemo(() => [...(dane?.items ?? []), ...dodane], [dane, dodane])
  const pole = (p: CennikPozycja) => wpisy[klucz(p)] ?? doPolaCeny(p.price)
  /** Nowa nazwa pozycji albo undefined, gdy jej nie zmieniono. */
  const nowaNazwa = (p: CennikPozycja) => { const n = nazwy[klucz(p)]?.trim().toUpperCase(); return n === undefined || n === (p.ownName || p.name).toUpperCase() ? undefined : n }
  const zmienione = pozycje.filter(p => cenaZPola(pole(p)) !== p.price || nowaNazwa(p) !== undefined)
  const zNazwa = zmienione.some(p => nowaNazwa(p) !== undefined)
  const bledne = zmienione.filter(p => cenaZPola(pole(p)) === undefined)
  const bezCeny = pozycje.filter(p => p.price == null).length

  const zapisz = async (w: WalutaCennika = waluta) => {
    if (busy || bledne.length) return
    setBusy(true); setBlad(null)
    try {
      const c = await cennikApi.zapisz(clientId, w, zmienione.map(p => ({ productTypeId: p.productTypeId, recipeId: p.recipeId, price: cenaZPola(pole(p)) ?? null, ...(nowaNazwa(p) === undefined ? {} : { name: nowaNazwa(p) }) })))
      if (zNazwa) zapomnijNazwyKlientow()
      przyjmij(c); wczytajHistorie()
      app.toast({ kind: 'ok', title: zNazwa ? 'Zapisano nazwy i ceny' : zmienione.length ? 'Zapisano ceny' : `Faktury tego klienta w ${w}` })
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać cen') }
    finally { setBusy(false) }
  }

  if (!dane) return blad ? <div className="note crit" role="alert">{blad}</div> : <p className="muted">Wczytywanie cen…</p>
  return (
    <form className="kh-ceny" onSubmit={e => { e.preventDefault(); if (zmienione.length) void zapisz() }}>
      <div className="row-wrap kh-ceny-g">
        <span className="label">Waluta faktur</span>
        <div className="seg" role="group" aria-label="Waluta faktur">
          {(['PLN', 'EUR'] as const).map(w => <button key={w} type="button" aria-pressed={waluta === w} disabled={busy || zmienione.length > 0}
            data-tip={zmienione.length ? 'najpierw zapisz wpisane ceny' : 'ceny w każdej walucie są osobne'} onClick={() => { if (w !== waluta) void zapisz(w) }}>{w}</button>)}
        </div>
        {pozycje.length > 0 && <span className={bezCeny ? 'tag warn' : 'tag ok'}>{bezCeny ? `bez ceny: ${bezCeny} z ${pozycje.length}` : 'wszystkie z ceną'}</span>}
      </div>
      <p className="muted kh-vat-opis">Cena netto za kilogram. Podpowie się na fakturze i tam można ją zmienić. Puste pole = cenę wpisujesz przy fakturze.</p>
      {blad && <div className="note crit" role="alert">{blad}</div>}
      <table className="tbl kh-ceny-t" aria-label="Ceny klienta">
        <thead><tr><th>Rodzaj kebabu</th><th className="num">Cena netto</th></tr></thead>
        <tbody>
          {!pozycje.length && <tr><td colSpan={2} className="muted">Klient nic jeszcze nie zamawiał. Dodaj rodzaj, żeby wpisać cenę.</td></tr>}
          {pozycje.map(p => {
            const zla = cenaZPola(pole(p)) === undefined
            return (
              <tr key={klucz(p)} className="row">
                <td>{nazwy[klucz(p)] === undefined
                  ? <span className="kh-nazwa"><b>{p.name}</b><button type="button" className="btn ghost icon sm" aria-label={`Zmień nazwę: ${p.name}`} data-tip="Zmień nazwę u tego klienta: na WZ, HDI i kartkach" onClick={() => setNazwy(s => ({ ...s, [klucz(p)]: p.ownName || p.name }))}><Pencil size={14} /></button></span>
                  : <label className="kh-nazwa-f"><span className="faint">Nazwa u tego klienta na WZ, HDI i kartkach (puste = nazwa zwykła)</span>
                    <input className="field kh-nazwa-in" autoFocus maxLength={80} value={nazwy[klucz(p)]} aria-label={`Nazwa u klienta: ${p.name}`} onChange={e => { const v = e.target.value; setNazwy(s => ({ ...s, [klucz(p)]: v })) }} /></label>}
                  {wlasnaNazwa(p) && <div className="faint">{p.productTypeName}, {p.recipeName}</div>}
                  <div className="faint">{opis(p)}</div></td>
                <td className="num"><span className="wz-p-in"><input className={`field num${zla ? ' invalid' : ''}`} inputMode="decimal" placeholder="brak" value={pole(p)}
                  aria-label={`Cena za kg: ${p.name}`} aria-invalid={zla} onFocus={e => e.currentTarget.select()} onChange={e => { const v = e.target.value; setWpisy(s => ({ ...s, [klucz(p)]: v })) }} /><span>{waluta === 'EUR' ? '€' : 'zł'}/kg</span></span></td>
              </tr>)
          })}
        </tbody>
      </table>
      {bledne.length > 0 && <div className="note warn">Cena musi być liczbą większą od 0, najwyżej 4 miejsca po przecinku.</div>}
      <div className="row-wrap">
        <button type="submit" className="btn primary" disabled={busy || !zmienione.length || bledne.length > 0}><Save size={15} />{zmienione.length ? `${zNazwa ? 'Zapisz zmiany' : 'Zapisz ceny'} (${zmienione.length})` : 'Zapisz ceny'}</button>
        {!dodawanie && <button type="button" className="btn" onClick={() => setDodawanie(true)}><Plus size={15} />Dodaj rodzaj</button>}
      </div>
      {dodawanie && <DodajRodzaj zajete={new Set(pozycje.map(klucz))} onClose={() => setDodawanie(false)} onDodaj={p => { setDodane(d => [...d, p]); setDodawanie(false) }} />}
      {historia.length > 0 && <details className="kh-ceny-h"><summary>Historia zmian ({historia.length})</summary>
        <ul>{historia.map((h, i) => <li key={i}><span className="tnum">{dataKrotka(h.changedAt)}</span> {h.productTypeName} {h.recipeName}: {zl(h.oldPrice, h.currency)} → <b>{zl(h.newPrice, h.currency)}</b> <span className="faint">{h.changedBy}</span></li>)}</ul></details>}
    </form>
  )
}

function DodajRodzaj({ zajete, onDodaj, onClose }: { zajete: Set<string>; onDodaj: (p: CennikPozycja) => void; onClose: () => void }) {
  const [typy, setTypy] = useState<Array<{ id: string; name: string }>>([])
  const [receptury, setReceptury] = useState<Array<{ id: string; name: string }>>([])
  const [typ, setTyp] = useState(''); const [rec, setRec] = useState('')
  useEffect(() => {
    productTypesApi.list().then(r => setTypy(r)).catch(() => undefined)
    recipesApi.list().then(r => setReceptury(r)).catch(() => undefined)
  }, [])
  const t = typy.find(x => x.id === typ), r = receptury.find(x => x.id === rec)
  const jest = !!t && !!r && zajete.has(`${t.id}|${r.id}`)
  return (
    <div className="box kh-ceny-d" role="group" aria-label="Dodaj rodzaj do cennika">
      <select className="field" value={typ} onChange={e => setTyp(e.target.value)} aria-label="Rodzaj"><option value="">Rodzaj…</option>{typy.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      <select className="field" value={rec} onChange={e => setRec(e.target.value)} aria-label="Receptura"><option value="">Receptura…</option>{receptury.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      <button type="button" className="btn primary" disabled={!t || !r || jest} onClick={() => onDodaj({ productTypeId: t!.id, recipeId: r!.id, productTypeName: t!.name, recipeName: r!.name, name: `${t!.name} ${r!.name}`, lastOrderedAt: null, price: null, updatedAt: null, updatedBy: '' })}>Dodaj</button>
      <button type="button" className="btn ghost" onClick={onClose}>Anuluj</button>
      {jest && <span className="muted">Ten rodzaj już jest na liście.</span>}
    </div>
  )
}
