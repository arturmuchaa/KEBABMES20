import React, { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useApp } from '../../shell/context'
import { planowanieApi, type Dzial, type KalendarzDzien } from '@/lib/api'
import { DNI_KROTKO, DZIALY_ETYKIETY, zIso } from './model'

const MIESIACE = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień']
const przesun = (m: string, n: number) => { const [y, mm] = m.split('-').map(Number); const d = new Date(y, mm - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }

/**
 * Kalendarz pracy działów na miesiąc: dotknięcie komórki przełącza
 * pracuje / wolne (zmiana względem zwykłego tygodnia jest obwiedziona),
 * pole „możliwości produkcji” na dni z mniejszą obsadą.
 */
export function KalendarzMiesiaca({ onZmiana }: { onZmiana: () => void }) {
  const app = useApp()
  const [miesiac, setMiesiac] = useState(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` })
  const [dni, setDni] = useState<KalendarzDzien[] | null>(null)

  const wczytaj = useCallback(() => { planowanieApi.kalendarz(miesiac).then(r => setDni(r.dni)).catch(() => setDni([])) }, [miesiac])
  useEffect(() => { wczytaj() }, [wczytaj])

  const zapisz = async (dto: Parameters<typeof planowanieApi.zapiszDzien>[0]) => {
    try { const r = await planowanieApi.zapiszDzien(dto); setDni(r.dni); onZmiana() }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się zapisać kalendarza', detail: e instanceof Error ? e.message : '' }) }
  }
  const przelacz = (d: KalendarzDzien, z: Dzial) => void zapisz({ dzien: d.data, dzial: z, pracuje: !d.pracuje[z] })
  const [y, m] = miesiac.split('-').map(Number)

  return (
    <div className="pl-wrap">
      <div className="toolbar" role="toolbar" aria-label="Miesiąc">
        <button className="btn sm ghost icon" aria-label="Poprzedni miesiąc" onClick={() => setMiesiac(x => przesun(x, -1))}><ChevronLeft size={16} /></button>
        <b className="pl-mies">{MIESIACE[m - 1]} {y}</b>
        <button className="btn sm ghost icon" aria-label="Następny miesiąc" onClick={() => setMiesiac(x => przesun(x, 1))}><ChevronRight size={16} /></button>
        <span className="muted" style={{ marginLeft: 12 }}>Dotknij dnia, żeby przełączyć pracuje / wolne. Obwiedzione = inaczej niż zwykły tydzień. Święta są wolne z góry.</span>
      </div>
      {dni && (
        <div className="pl-kal" role="grid" aria-label="Kalendarz pracy działów" style={{ gridTemplateColumns: `170px repeat(${dni.length}, minmax(30px, 1fr))` }}>
          <div className="pl-rh" />
          {dni.map(d => { const wd = zIso(d.data).getDay(); return (
            <div key={d.data} className={`pl-kh${wd === 0 || wd === 6 ? ' we' : ''}`}><span>{DNI_KROTKO[wd]}</span><b>{Number(d.data.slice(8))}</b></div>) })}
          {DZIALY_ETYKIETY.map(([z, etyk]) => (
            <React.Fragment key={z}>
              <div className="pl-rh">{etyk}</div>
              {dni.map(d => (
                <button key={d.data} className={`pl-kc${d.pracuje[z] ? ' on' : ''}${d.zmienione[z] ? ' zm' : ''}`} data-testid={`kal-${z}-${d.data}`}
                  aria-pressed={d.pracuje[z]} aria-label={`${etyk} ${d.data}: ${d.pracuje[z] ? 'pracuje' : 'wolne'}`} onClick={() => przelacz(d, z)}>
                  {d.pracuje[z] ? '✓' : ''}
                </button>
              ))}
            </React.Fragment>
          ))}
          <div className="pl-rh" title="Wpisz przy mniejszej obsadzie — planowanie pokaże, co przejdzie na kolejny dzień">Możliwości produkcji (kg)</div>
          {dni.map(d => (
            <input key={d.data} className="pl-kin tnum" placeholder="—" inputMode="numeric" aria-label={`Możliwości produkcji ${d.data}`} data-testid={`lim-${d.data}`}
              defaultValue={d.produkcjaKg ?? ''} disabled={!d.pracuje.produkcja}
              onBlur={e => { const v = e.target.value.trim(); const n = v ? Number(v.replace(/\s/g, '')) : null
                if (v && !Number.isFinite(n)) return
                if ((n ?? null) !== (d.produkcjaKg ?? null)) void zapisz({ dzien: d.data, dzial: '_limit', produkcjaKg: n }) }} />
          ))}
        </div>
      )}
    </div>
  )
}
