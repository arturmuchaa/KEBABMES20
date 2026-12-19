import React, { useState } from 'react'
import { Boxes } from 'lucide-react'
import { useApp, Dialog } from '../../../shell/context'
import { containersApi, type ContainerDoc, type DrukPalet } from '@/lib/api'
import { ASSET_SHORT, type AssetType } from '@/lib/containers'

/** Rodzaje palet na druku (tylko te, które na nim są). */
const rodzaje = (d: DrukPalet) => d.lines.map(l => l.asset_type as AssetType)

/** „wydano 15 · saldo 27 u klienta” — skrót druku palet na liście dokumentów. */
export function opisDrukuPalet(d: DrukPalet): string {
  const wydano = d.lines.reduce((s, l) => s + l.in_qty, 0)
  const saldo = rodzaje(d).reduce((s, a) => s + (d.balance_after[a] ?? 0), 0)
  const gdzie = saldo < 0 ? `${-saldo} u klienta` : saldo > 0 ? `${saldo} u nas` : '0'
  return `wydano ${wydano} · saldo ${gdzie}`
}

/**
 * Popraw wydane / Wpisz zwrot na druku palet z kursu. Zwrot zamyka druk
 * (reszta zostaje na saldzie klienta), poprawka zmienia tylko liczbę wydanych.
 */
export function PaletyDialog({ druk, tryb, onClose, onZapis }: {
  druk: DrukPalet; tryb: 'wydane' | 'zwrot'; onClose: () => void; onZapis: () => void
}) {
  const app = useApp()
  const [liczby, setLiczby] = useState<Record<string, string>>(() => Object.fromEntries(
    druk.lines.map(l => [l.asset_type, tryb === 'wydane' ? String(l.in_qty) : ''])))
  const [busy, setBusy] = useState(false)
  const zle = Object.values(liczby).some(v => v.trim() !== '' && !/^\d+$/.test(v.trim()))
  // Zwrot zamyka druk na stałe — puste pola to „nie wpisano”, nie „zero”.
  const pusto = tryb === 'zwrot' && Object.values(liczby).every(v => v.trim() === '')
  const zapisz = async () => {
    const dane = Object.fromEntries(Object.entries(liczby).map(([a, v]) => [a, Number(v.trim() || 0)])) as Partial<Record<AssetType, number>>
    setBusy(true)
    try {
      const wynik: Promise<ContainerDoc> = tryb === 'wydane' ? containersApi.poprawWydane(druk.id, dane) : containersApi.settleDoc(druk.id, dane)
      await wynik
      app.toast({ kind: 'ok', title: tryb === 'wydane' ? `Poprawiono wydane na ${druk.number}` : `Zapisano zwrot na ${druk.number}` })
      onZapis()
      onClose()
    } catch (e) {
      app.toast({ kind: 'warn', title: 'Nie udało się zapisać', detail: e instanceof Error ? e.message : '' })
    } finally { setBusy(false) }
  }
  return (
    <Dialog title={tryb === 'wydane' ? `Popraw wydane — ${druk.number}` : `Wpisz zwrot — ${druk.number}`} icon={<Boxes size={20} color="var(--ink-2)" />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button>
        <button className="btn primary" disabled={busy || zle || pusto} onClick={() => void zapisz()}>Zapisz</button></>}>
      <p className="muted">{tryb === 'wydane'
        ? 'Ile palet faktycznie wyjechało do klienta. Saldo przeliczy się o różnicę.'
        : 'Ile pustych palet klient oddał. Druk się zamknie, reszta zostaje na saldzie klienta.'}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, auto) 120px', gap: '10px 16px', alignItems: 'center', marginTop: 12 }}>
        {druk.lines.map(l => {
          const a = l.asset_type as AssetType
          const id = `palety-${druk.id}-${a}`
          return (
            <React.Fragment key={a}>
              <label htmlFor={id} className="strong">{ASSET_SHORT[a] ?? a}</label>
              <input id={id} className={`field num tnum${zle && liczby[a]?.trim() && !/^\d+$/.test(liczby[a].trim()) ? ' invalid' : ''}`} inputMode="numeric"
                placeholder={tryb === 'zwrot' ? 'ile zwrócił' : ''} value={liczby[a] ?? ''} autoFocus={a === druk.lines[0].asset_type}
                onChange={e => setLiczby(v => ({ ...v, [a]: e.target.value }))} />
            </React.Fragment>
          )
        })}
      </div>
      {zle && <div className="note warn"><div>Wpisz liczby całkowite (0 lub więcej).</div></div>}
    </Dialog>
  )
}
