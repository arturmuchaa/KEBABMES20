import { useState } from 'react'
import type { FirmaKlienta } from '@/lib/api'

const INNE = '\u0000inne'
/** Miejsce rozładunku na HDI: z kartoteki firmy, z innej firmy tego klienta albo wpisane ręcznie. */
export function MiejsceRozladunku({ firmy, clientId, value, disabled, onChange }: { firmy: FirmaKlienta[]; clientId: string; value: string; disabled?: boolean; onChange: (v: string) => void }) {
  const wlasne = firmy.find(f => f.id === clientId)?.rozladunek ?? ''
  const inne = [...new Set(firmy.map(f => f.rozladunek ?? '').filter(r => r && r !== wlasne))]
  const [reczne, setReczne] = useState(false)
  const wpis = reczne || (!!value && !inne.includes(value))
  return <>
    <label className="fld ws-rozl"><span className="label">Miejsce rozładunku na HDI</span>
      <select className="field" disabled={disabled} value={wpis ? INNE : value} onChange={e => { const v = e.target.value; setReczne(v === INNE); onChange(v === INNE ? '' : v) }}>
        <option value="">{wlasne || 'z kartoteki firmy'}</option>{inne.map(r => <option key={r} value={r}>{r}</option>)}<option value={INNE}>Inny adres…</option></select></label>
    {wpis && <label className="fld ws-rozl"><span className="label">Inny adres rozładunku</span><input className="field" maxLength={200} disabled={disabled} value={value} placeholder="nazwa, ulica, miasto" onChange={e => onChange(e.target.value)} /></label>}
  </>
}
