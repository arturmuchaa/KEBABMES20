import React, { useState } from 'react'
import { useApp } from '../../shell/context'
import { rozliczeniaApi } from '@/lib/api'

export type ZakresSalda = 'wszystko' | 'wz' | 'fv' | 'brak'
const OPCJE: { v: ZakresSalda; napis: string; zapisano: string }[] = [
  { v: 'wszystko', napis: 'Saldo: WZ i faktury', zapisano: 'na WZ saldo z WZ i faktur' },
  { v: 'wz', napis: 'Saldo: tylko WZ', zapisano: 'na WZ saldo tylko z WZ' },
  { v: 'fv', napis: 'Saldo: tylko faktury', zapisano: 'na WZ saldo tylko z faktur' },
  { v: 'brak', napis: 'Bez salda', zapisano: 'WZ bez salda' },
]
export const zakresSalda = (p: { saldo_na_wz?: boolean; saldo_zakres?: ZakresSalda }): ZakresSalda =>
  p.saldo_zakres ?? (p.saldo_na_wz === false ? 'brak' : 'wszystko')

/**
 * Które saldo drukuje się pod WZ (właściciel 18.12 i 31.12.2026). Wybór jest
 * ustawieniem klienta na serwerze, wspólnym dla wszystkich komputerów. Rodzic
 * trzyma jeden stan na klienta; tu tylko zmiana od razu (onZmiana) i cofnięcie,
 * gdy serwer odmówi.
 */
export function SaldoNaWz({ clientId, klient, zakres, onZmiana, onZapisuje, zablokowany }: {
  clientId: string; klient: string; zakres: ZakresSalda; onZmiana: (v: ZakresSalda) => void
  /** true na czas zapisu — rodzic blokuje druk, żeby WZ nie wyprzedziła zapisu ustawienia. */
  onZapisuje?: (trwa: boolean) => void; zablokowany?: boolean
}) {
  const app = useApp()
  const [zapis, setZapis] = useState(false)
  const zmien = async (v: ZakresSalda) => {
    setZapis(true); onZapisuje?.(true)
    onZmiana(v)
    try {
      await rozliczeniaApi.ustawKlienta(clientId, { saldo_zakres: v })
      app.toast({ kind: 'ok', title: `${klient}: ${OPCJE.find(o => o.v === v)!.zapisano}` })
    } catch (e) {
      onZmiana(zakres)
      app.toast({ kind: 'warn', title: 'Nie zapisano wyboru salda', detail: e instanceof Error ? e.message : '' })
    } finally {
      setZapis(false); onZapisuje?.(false)
    }
  }
  return (
    <select className="field chip-select" style={{ minWidth: 190 }} value={zakres} disabled={zablokowany || zapis} aria-label={`Saldo klienta na WZ: ${klient}`}
      data-tip="Co drukuje się na dole WZ tego klienta. Wybór zapamiętany dla klienta na wszystkich komputerach."
      onChange={e => void zmien(e.target.value as ZakresSalda)}>
      {OPCJE.map(o => <option key={o.v} value={o.v}>{o.napis}</option>)}
    </select>
  )
}
