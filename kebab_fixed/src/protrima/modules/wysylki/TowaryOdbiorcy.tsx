import { useEffect, useState } from 'react'
import { useApp } from '../../shell/context'
import { num } from '../../data/model'
import { towaryApi } from '@/lib/api'
import type { PozycjaKursu } from './kurs'

/** Inne towary odbiorcy: domyślnie idą tam, gdzie faktura; biuro może przenieść je na WZ. */
export function TowaryOdbiorcy({ p, kursId, naFakture, zamkniete }: { p: PozycjaKursu; kursId: string; /** Cokolwiek z kebabu idzie na fakturę. */ naFakture: boolean; zamkniete: boolean }) {
  const app = useApp()
  const zPozycji = (): Record<string, 'fv' | 'wz'> => Object.fromEntries(p.towary!.map(t => [t.id, t.strona]))
  const [strony, setStrony] = useState(zPozycji)
  const [busy, setBusy] = useState(false)
  const zSerwera = p.towary!.map(t => `${t.id}:${t.strona}`).join()
  useEffect(() => setStrony(zPozycji()), [zSerwera]) // eslint-disable-line react-hooks/exhaustive-deps
  const wybierz = async (id: string, s: 'fv' | 'wz') => {
    if (strony[id] === s || busy) return
    const przedtem = strony
    setStrony({ ...strony, [id]: s }); setBusy(true)
    try { await towaryApi.ustawStrone(p.order_id, kursId, { [id]: s }) }
    catch (e) { setStrony(przedtem); app.toast({ kind: 'warn', title: 'Nie zmieniono', detail: e instanceof Error ? e.message : '' }) }
    finally { setBusy(false) }
  }
  return (
    <div className="ko-inne" role="group" aria-label={`Inne towary, ${p.client_name ?? ''}`}>
      <span className="label">Inne towary</span>
      {p.towary!.map(t => (
        <div key={t.id} className="ko-inne-w"><b>{t.nazwa}</b><span className="tnum">{num(t.ilosc)} {t.jednostka}</span>
          {naFakture ? <div className="seg" role="group" aria-label={`${t.nazwa}: faktura czy WZ`}>{([['fv', 'Faktura'], ['wz', 'WZ']] as const).map(([s, n]) =>
            <button key={s} type="button" disabled={zamkniete || busy} aria-pressed={strony[t.id] === s} onClick={() => void wybierz(t.id, s)}>{n}</button>)}</div>
            : <span className="muted">na WZ</span>}</div>))}
    </div>
  )
}
