import React, { useState } from 'react'
import { useApp } from '../../shell/context'
import { rozliczeniaApi } from '@/lib/api'

/**
 * Ptaszek „z saldem” przy WZ (właściciel 18.12.2026: „wybrać czy drukować saldo
 * dla klienta na WZ”). Wybór jest ustawieniem klienta na serwerze — wspólny dla
 * wszystkich komputerów i dla druku WZ ze starego MES. Rodzic trzyma jeden stan
 * na klienta; tu tylko zmiana od razu (onZmiana) i cofnięcie, gdy serwer odmówi.
 */
export function SaldoNaWz({ clientId, klient, wlaczone, onZmiana, onZapisuje, zablokowany }: {
  clientId: string; klient: string; wlaczone: boolean; onZmiana: (v: boolean) => void
  /** true na czas zapisu — rodzic blokuje druk, żeby WZ nie wyprzedziła zapisu ustawienia. */
  onZapisuje?: (trwa: boolean) => void; zablokowany?: boolean
}) {
  const app = useApp()
  const [zapis, setZapis] = useState(false)
  const zmien = async (v: boolean) => {
    setZapis(true); onZapisuje?.(true)
    onZmiana(v)
    try {
      await rozliczeniaApi.ustawKlienta(clientId, { saldo_na_wz: v })
      app.toast({ kind: 'ok', title: `${klient}: WZ ${v ? 'z saldem' : 'bez salda'}` })
    } catch (e) {
      onZmiana(!v)
      app.toast({ kind: 'warn', title: 'Nie zapisano wyboru salda', detail: e instanceof Error ? e.message : '' })
    } finally {
      setZapis(false); onZapisuje?.(false)
    }
  }
  return (
    <label className="row-wrap" style={{ gap: 6, whiteSpace: 'nowrap' }}
      data-tip="Pod WZ tego klienta drukuje się tabelka salda. Wybór zapamiętany dla klienta na wszystkich komputerach.">
      <input type="checkbox" className="cbx" checked={wlaczone} disabled={zablokowany || zapis}
        aria-label={`Saldo klienta na WZ: ${klient}`} onChange={e => void zmien(e.target.checked)} />
      <span>z saldem</span>
    </label>
  )
}
