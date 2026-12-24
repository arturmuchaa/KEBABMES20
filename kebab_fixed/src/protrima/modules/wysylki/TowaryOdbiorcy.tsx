import { useState } from 'react'
import { useApp } from '../../shell/context'
import { num } from '../../data/model'
import { towaryApi } from '@/lib/api'
import { cenaZPola, doPolaCeny } from '../kontrahenci/Cennik'
import { Marza } from '../inne-towary/marza'
import type { PozycjaKursu, TowarKursu } from './kurs'

/** Inne towary odbiorcy: domyślnie idą tam, gdzie faktura; biuro może przenieść je na WZ i sprawdzić marżę. */
export function TowaryOdbiorcy({ p, kursId, naFakture, zamkniete, zmien }: { p: PozycjaKursu; kursId: string; /** Cokolwiek z kebabu idzie na fakturę. */ naFakture: boolean; zamkniete: boolean; zmien: (id: string, z: Partial<TowarKursu>) => void }) {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const zapisz = async (t: TowarKursu, z: Partial<TowarKursu>, wyslij: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); zmien(t.id, z)
    try { await wyslij() }
    catch (e) { zmien(t.id, { strona: t.strona, cena: t.cena }); app.toast({ kind: 'warn', title: 'Nie zmieniono', detail: e instanceof Error ? e.message : '' }) }
    finally { setBusy(false) }
  }
  return (
    <div className="ko-inne" role="group" aria-label={`Inne towary, ${p.client_name ?? ''}`}>
      <span className="label">Inne towary</span>
      {p.towary!.map(t => (
        <div key={t.id} className="ko-inne-w"><b>{t.nazwa}</b><span className="tnum">{num(t.ilosc)} {t.jednostka}</span>
          {naFakture ? <div className="seg" role="group" aria-label={`${t.nazwa}: faktura czy WZ`}>{([['fv', 'Faktura'], ['wz', 'WZ']] as const).map(([s, n]) =>
            <button key={s} type="button" disabled={zamkniete || busy} aria-pressed={t.strona === s} onClick={() => { if (t.strona !== s) void zapisz(t, { strona: s }, () => towaryApi.ustawStrone(p.order_id, kursId, { [t.id]: s })) }}>{n}</button>)}</div>
            : <span className="muted">na WZ</span>}
          {(!naFakture || t.strona === 'wz') && <CenaNaWz key={`${t.cena}`} t={t} zablokowana={busy || !p.client_id} onZapis={c => void zapisz(t, { cena: c }, () => towaryApi.ustawCene(p.order_id, t.towar_id!, c))} />}
        </div>))}
    </div>
  )
}

function CenaNaWz({ t, zablokowana, onZapis }: { t: TowarKursu; zablokowana: boolean; onZapis: (c: number) => void }) {
  const [tekst, setTekst] = useState(doPolaCeny(t.cena ?? null))
  const c = cenaZPola(tekst)
  const zapisz = () => { if (typeof c === 'number' && c > 0 && c !== t.cena) onZapis(c); else setTekst(doPolaCeny(t.cena ?? null)) }
  return <span className="ko-inne-c"><span className="wz-p-in"><input className={`field num${c === undefined ? ' invalid' : ''}`} inputMode="decimal" value={tekst} placeholder="wpisz" disabled={zablokowana} aria-label={`Cena na WZ: ${t.nazwa}`} data-tip="zapisze się przy kliencie na następny raz"
    onFocus={e => e.currentTarget.select()} onChange={e => setTekst(e.target.value)} onBlur={zapisz} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} /><span>{t.waluta === 'EUR' ? '€' : 'zł'}/{t.jednostka}</span></span>
    {c == null ? <span className="tag warn">brak ceny</span> : <Marza cena={c} zakup={t.zakup} waluta={t.waluta ?? 'PLN'} />}</span>
}
