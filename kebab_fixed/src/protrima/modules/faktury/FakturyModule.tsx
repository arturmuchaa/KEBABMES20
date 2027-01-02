import { useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { fakturySubiektApi } from '@/lib/api'
import { CommandBar, type Cmd } from '../../shell/context'
import { StanSubiektaChip } from '../wysylki/FakturaSubiekt'
import { DoWystawienia } from './DoWystawienia'
import { Wystawione } from './Wystawione'

/** Dział Faktury: co z dostaw czeka na fakturę i wszystkie nasze faktury w jednym miejscu. */
export function FakturyModule({ cmd, active, setCtx, setCmds }: { /** Wejście z wyjazdu sztuk: pokaż tę jedną dostawę. */ cmd?: { n: number; wyjazd?: string }; active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const [zakladka, setZakladka] = useState<'czekaja' | 'wystawione'>('czekaja')
  useEffect(() => { if (cmd?.wyjazd) setZakladka('czekaja') }, [cmd])
  const czekaja = useApi(() => fakturySubiektApi.dostawy())
  const wystawione = useApi(() => fakturySubiektApi.wystawione())
  const stan = useApi(() => fakturySubiektApi.stan())
  const odswiez = async () => { await Promise.all([czekaja.refetch(), wystawione.refetch(), stan.refetch()]) }
  useNaZywo(['zamowienia', 'wyjazdy'], () => void odswiez(), { aktywny: active, zapasMs: 20_000 })
  // Gdy Subiekt coś robi, numer faktury ma się pokazać od razu.
  const trwa = !!wystawione.data?.some(f => f.status === 'czeka' || f.status === 'w_toku' || f.pdfCzeka)
  useEffect(() => {
    if (!active || !trwa) return
    const t = setInterval(() => void wystawione.refetch(), 2000)
    return () => clearInterval(t)
  }, [active, trwa, wystawione.refetch])
  const cmds = useMemo<Cmd[]>(() => [{ id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: () => void odswiez() }], []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  const ile = (czekaja.data ?? []).reduce((s, k) => s + k.dostawy.length, 0)
  useEffect(() => { if (active) setCtx(<span>Dostaw do wyfakturowania: <b>{ile}</b></span>) }, [active, ile, setCtx])
  return (
    <>
      <CommandBar title="Faktury" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Rodzaj faktur">
        <div className="seg" role="tablist" aria-label="Faktury">
          {([['czekaja', 'Do wyfakturowania', czekaja.data && ile], ['wystawione', 'Wystawione', wystawione.data?.length]] as const).map(([k, n, l]) =>
            <button key={k} type="button" role="tab" aria-selected={zakladka === k} aria-pressed={zakladka === k} onClick={() => setZakladka(k)}>{n}<span className="count">{l ?? '…'}</span></button>)}
        </div>
        <span style={{ marginLeft: 'auto' }}><StanSubiektaChip stan={stan.data} onZmiana={async () => { await stan.refetch() }} /></span>
      </div>
      {zakladka === 'czekaja'
        ? <DoWystawienia cel={cmd} klienci={czekaja.data} blad={czekaja.error} stan={stan.data} odswiez={odswiez} onWystawione={() => { setZakladka('wystawione'); void odswiez() }} />
        : <Wystawione lista={wystawione.data} blad={wystawione.error} polaczony={!!stan.data?.polaczony} odswiez={odswiez} />}
    </>
  )
}
