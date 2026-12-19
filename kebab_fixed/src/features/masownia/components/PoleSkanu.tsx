/**
 * Pole skanu dla czytnika-klawiatury: czytnik „pisze” kod i kończy Enterem.
 * Bez czytnika pracownik wybiera z listy — to pole niczego nie wymusza.
 */
import { useState } from 'react'

export function PoleSkanu({ opis, onKod, blad }: { opis: string; onKod: (kod: string) => void; blad?: string | null }) {
  const [wpis, setWpis] = useState('')
  return (
    <div className="flex items-center gap-3 flex-wrap">
      <label className="flex items-center gap-2 text-[13px] font-bold" style={{ color: 'var(--mut)' }}>
        {opis}
        <input aria-label={opis} value={wpis} onChange={e => setWpis(e.target.value)} autoComplete="off"
          onKeyDown={e => {
            if (e.key !== 'Enter') return
            const kod = wpis.trim()
            setWpis('')
            if (kod) onKod(kod)
          }}
          className="h-[44px] w-[220px] px-3 rounded-[8px] hmi-v10-mono text-[16px]"
          style={{ background: 'var(--panel)', border: '1.5px solid var(--line)', color: 'var(--ink)' }} />
      </label>
      {blad ? <span role="alert" className="text-[14px] font-extrabold" style={{ color: 'var(--red)' }}>{blad}</span> : null}
    </div>
  )
}
