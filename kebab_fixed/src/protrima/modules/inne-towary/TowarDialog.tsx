import { useRef, useState } from 'react'
import { ShoppingBasket } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { Marza } from './marza'
import { cenaZPola, doPolaCeny } from '../kontrahenci/Cennik'
import { useApi } from '@/hooks/useApi'
import { clientsApi, towaryApi, type Towar, type TowarForm } from '@/lib/api'
import { Wybor } from '../../ui/Wybor'

const zLiczby = (n: number | null) => (n == null ? '' : String(n).replace('.', ','))
const zCeny = (n: number | null) => (n == null ? '' : doPolaCeny(n))

export function StawkaVat({ vat, onZmiana, opis }: { vat: number | null; onZmiana: (v: number) => void; opis?: string }) {
  return <div className="fld"><span className="label">Stawka VAT</span><div className="seg" role="group" aria-label={opis ? `Stawka VAT: ${opis}` : 'Stawka VAT'}>{[5, 8, 23].map(v =>
    <button key={v} type="button" aria-pressed={vat === v} onClick={() => onZmiana(v)}>{v} %</button>)}</div></div>
}

/** Karta innego towaru — ta sama w magazynie i przy pisaniu zamówienia. */
export function TowarDialog({ towar, klient, onClose, onZapis }: { towar?: Towar; /** Nowy towar od razu na tego klienta (wyjazd sztuk). */ klient?: string; onClose: () => void; onZapis: (t: Towar) => void }) {
  const [f, setF] = useState<TowarForm>(() => towar
    ? { nazwa: towar.nazwa, jednostka: towar.jednostka, kgSzt: zLiczby(towar.kgSzt), cenaPln: zCeny(towar.cenaPln), cenaEur: zCeny(towar.cenaEur), symbol: towar.symbol, nazwaFaktury: towar.nazwaFaktury, aktywny: towar.aktywny, cenaZakupu: zCeny(towar.cenaZakupu), vat: towar.vat, wlasciciel: towar.wlasciciel ?? '' }
    : { nazwa: '', jednostka: 'szt', kgSzt: '', cenaPln: '', cenaEur: '', symbol: '', nazwaFaktury: '', aktywny: true, cenaZakupu: '', vat: null, wlasciciel: klient ?? '' })
  const klienci = useApi(() => clientsApi.list())
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const ust = (p: Partial<TowarForm>) => setF(x => ({ ...x, ...p }))
  const zapisz = async () => {
    if (lock.current || !f.nazwa.trim()) return
    lock.current = true; setBusy(true); setBlad(null)
    try { onZapis(await towaryApi.zapisz(f, towar?.id)); onClose() }
    catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać towaru'); lock.current = false; setBusy(false) }
  }
  const lista = [...(klienci.data ?? [])].filter(k => k.active !== false).sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name, 'pl'))
  // Towar należy do całej grupy klienta, więc w polu pokazujemy jej pierwszą firmę.
  const wlasciciel = lista.find(k => k.id === f.wlasciciel || k.groupId === f.wlasciciel)?.id ?? ''
  const obcy = !!f.wlasciciel
  const pole = (k: 'kgSzt' | 'cenaPln' | 'cenaEur' | 'cenaZakupu', etykieta: string, jm: string) => (
    <label className="fld"><span className="label">{etykieta}</span><span className="it-in">
      <input className="field num" inputMode="decimal" value={f[k]} onChange={e => ust({ [k]: e.target.value })} aria-label={etykieta} /><span className="muted">{jm}</span></span></label>)
  return (
    <Dialog title={towar ? towar.nazwa : 'Nowy towar'} icon={<ShoppingBasket size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={busy || !f.nazwa.trim()} onClick={() => void zapisz()}>Zapisz towar</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      <form className="it-form" onSubmit={e => { e.preventDefault(); void zapisz() }}>
        <label className="fld it-szer"><span className="label">Nazwa</span><input className="field" maxLength={50} value={f.nazwa} onChange={e => ust({ nazwa: e.target.value })} placeholder="np. Jogurt naturalny 1 kg" data-autofocus aria-label="Nazwa towaru" /></label>
        <div className="fld"><span className="label">Jednostka</span><div className="seg" role="group" aria-label="Jednostka">{(['szt', 'opak.', 'kg'] as const).map(j =>
          <button key={j} type="button" aria-pressed={f.jednostka === j} onClick={() => ust({ jednostka: j })}>{j}</button>)}</div></div>
        {f.jednostka !== 'kg' && pole('kgSzt', `Waga za 1 ${f.jednostka}`, 'kg, na CMR')}
        {f.jednostka === 'kg' && <span />}
        <div className="fld it-szer"><span className="label">Czyj to towar</span><Wybor id="it-wlasciciel" label="Czyj to towar" value={wlasciciel} noneLabel="Nasz" onChange={v => ust({ wlasciciel: v })}
          items={lista.map(k => ({ id: k.id, label: k.displayName || k.name }))} />
          {obcy && <span className="muted">Własność klienta: pilnujemy stanu, na WM jedzie bez ceny, nie wchodzi na HDI ani fakturę.</span>}</div>
        {!obcy && <>
        {pole('cenaZakupu', 'Cena zakupu netto', `zł/${f.jednostka}`)}
        {pole('cenaPln', 'Cena sprzedaży netto', `zł/${f.jednostka}`)}
        {pole('cenaEur', 'Cena sprzedaży w euro', `€/${f.jednostka}`)}
        <div className="fld it-marza"><Marza cena={cenaZPola(f.cenaPln)} zakup={cenaZPola(f.cenaZakupu)} waluta="PLN" /></div>
        <h4 className="it-szer">W Subiekcie</h4>
        <label className="fld"><span className="label">Symbol</span><input className="field" maxLength={20} value={f.symbol} onChange={e => ust({ symbol: e.target.value })} placeholder={f.nazwa.trim().toUpperCase().slice(0, 20).trim() || 'JOGURT'} aria-label="Symbol w Subiekcie" /></label>
        <label className="fld"><span className="label">Nazwa na fakturze</span><input className="field" maxLength={50} value={f.nazwaFaktury} onChange={e => ust({ nazwaFaktury: e.target.value })} placeholder={f.nazwa.trim() || 'jak nazwa towaru'} aria-label="Nazwa na fakturze" /></label>
        <StawkaVat vat={f.vat} onZmiana={vat => ust({ vat })} />
        <p className="muted it-szer">Jeśli Subiekt nie zna tego towaru, przy pierwszej fakturze PROTRIMA zapyta, czy go założyć.</p></>}
        {towar && <label className="ko-chk it-szer"><input type="checkbox" className="cbx" checked={f.aktywny} onChange={e => ust({ aktywny: e.target.checked })} /> Można go dodawać do zamówień</label>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
