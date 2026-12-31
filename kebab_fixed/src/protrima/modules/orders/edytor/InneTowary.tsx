import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { towaryApi, type Towar } from '@/lib/api'
import { num } from '../../../data/model'
import { Wybor } from '../../../ui/Wybor'
import { TowarDialog } from '../../inne-towary/TowarDialog'
import { iloscTowaru, type Bledy, type WierszTowaru } from './model'

/** Jogurt, tortilla… w zamówieniu: osobno od pozycji kebabu, bo nie idą do produkcji ani na palety. */
export function InneTowary({ tabId, wiersze, errors, disabled, onZmiana, klient }: { tabId: string; wiersze: WierszTowaru[]; errors: Bledy; disabled: boolean; onZmiana: (w: WierszTowaru[]) => void
  /** Zamiast naszych towarów pokaż te, które przechowujemy dla tego klienta. */ klient?: { id: string; pula: string } }) {
  const res = useApi(() => towaryApi.list())
  const [dodane, setDodane] = useState<Towar[]>([])
  const [nowy, setNowy] = useState(false)
  const towary = [...(res.data ?? []).filter(t => !dodane.some(d => d.id === t.id)), ...dodane].filter(t => (t.wlasciciel ?? '') === (klient?.pula ?? ''))
  const co = klient ? 'towar klienta' : 'inny towar'
  const ustaw = (i: number, p: Partial<WierszTowaru>) => onZmiana(wiersze.map((w, j) => (j === i ? { ...w, ...p } : w)))
  const fokus = (id: string) => requestAnimationFrame(() => document.getElementById(`${tabId}-${id}`)?.focus())
  const dopisz = (t?: Towar) => {
    const pusty = wiersze.findIndex(w => !w.towarId)
    const i = pusty >= 0 ? pusty : wiersze.length
    const w = { ...(wiersze[i] ?? { id: '', ilosc: '' }), towarId: t?.id ?? '', jednostka: t?.jednostka }
    onZmiana(pusty >= 0 ? wiersze.map((x, j) => (j === i ? w : x)) : [...wiersze, w])
    fokus(`${t ? 'y' : 'x'}-${i}`)
  }
  return (
    <>
      <div className="sect-h"><h3>{klient ? 'Towar klienta' : 'Inne towary'}</h3><span className="sub">{klient ? 'np. jego bułki: na WM bez ceny, nie wchodzą na HDI ani fakturę' : 'np. jogurt, tortilla: jadą z kebabem i wchodzą na fakturę albo WZ, bez produkcji'}</span>
        <div className="tools">
          {wiersze.length > 0 && <button className="btn sm ghost" onClick={() => setNowy(true)} disabled={disabled}>Nowy towar w kartotece…</button>}
          <button className="btn sm" disabled={disabled} onClick={() => (res.data && !towary.length ? setNowy(true) : dopisz())}><Plus size={15} />Dodaj {co}</button></div></div>
      {res.error && wiersze.length > 0 && <p className="crit-ink">Nie udało się pobrać listy towarów.</p>}
      {wiersze.length > 0 && <div className="box it-box"><table className="tbl editor-tbl it-tbl" aria-label={klient ? 'Towar klienta' : 'Inne towary w zamówieniu'}>
        <thead><tr><th style={{ width: '46%' }}>Towar</th><th className="num" style={{ width: 150 }}>Ilość</th><th>Stan</th><th style={{ width: 44 }} /></tr></thead>
        <tbody>{wiersze.map((w, i) => {
          const t = towary.find(x => x.id === w.towarId)
          const jm = t?.jednostka ?? w.jednostka ?? ''
          const blad = errors[`x${i}`] ?? errors[`y${i}`]
          return (
            <tr key={w.id || `n${i}`} className="row editing">
              <td>{w.wyjechal ? <b>{w.nazwa}</b> : <Wybor id={`${tabId}-x-${i}`} label={`${klient ? 'Towar klienta' : 'Inny towar'} ${i + 1}`} value={w.towarId} disabled={disabled} invalid={!!errors[`x${i}`]} placeholder="Wybierz towar…"
                pusto="Nie ma takiego towaru w kartotece" items={towary.filter(x => x.aktywny || x.id === w.towarId).map(x => ({ id: x.id, label: x.nazwa }))}
                onChange={id => ustaw(i, { towarId: id, jednostka: towary.find(x => x.id === id)?.jednostka })} onDalej={() => fokus(`y-${i}`)} />}</td>
              <td className="num">{w.wyjechal ? <>{w.ilosc} {jm}</> : <><input id={`${tabId}-y-${i}`} className={`field num w-num${errors[`y${i}`] ? ' invalid' : ''}`} inputMode="decimal" placeholder="0" value={w.ilosc} disabled={disabled} aria-label={`Ilość, inny towar ${i + 1}`}
                onChange={e => ustaw(i, { ilosc: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); dopisz() } }} /> <span className="sub">{jm}</span></>}</td>
              <td className="muted" style={{ whiteSpace: 'normal' }}>{blad ? <span className="crit-ink">{blad}</span> : w.wyjechal ? 'już wyjechał'
                : t?.liczony ? (iloscTowaru(w) > t.stan ? <span className="tag warn">na stanie tylko {num(Math.max(0, t.stan))} {jm}</span> : `na stanie ${num(t.stan)} ${jm}`) : ''}</td>
              <td>{!w.wyjechal && <button className="btn ghost icon sm" style={{ width: 28 }} disabled={disabled} onClick={() => onZmiana(wiersze.filter((_, j) => j !== i))} aria-label={`Usuń ${co} ${i + 1}`}><Trash2 size={15} /></button>}</td>
            </tr>)
        })}</tbody>
      </table></div>}
      {nowy && <TowarDialog klient={klient?.id} onClose={() => setNowy(false)} onZapis={t => { setDodane(d => [...d, t]); dopisz(t) }} />}
    </>
  )
}
