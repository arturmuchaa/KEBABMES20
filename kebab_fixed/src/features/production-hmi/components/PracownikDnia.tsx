/**
 * Dzień pracownika — otwierany przytrzymaniem kafelka osoby (21.12.2026).
 * Co dziś zrobił: jaki kebab, ile sztuk, ile kg. Tylko podgląd.
 */
import { useEffect, useRef } from 'react'
import { useModalFocus } from '../useModalFocus'
import { dzienPracownika } from '../dzienPracownika'
import { tulejaTxt, type PlanLineView } from './PlanList'

const kg = (n: number) => `${(Math.round(n * 100) / 100).toLocaleString('pl-PL')} kg`

export function PracownikDnia({ workerId, name, lines, onClose }: {
  workerId: string; name: string; lines: PlanLineView[]; onClose: () => void
}) {
  const zamknij = useRef<HTMLButtonElement | null>(null)
  const okno = useRef<HTMLDivElement | null>(null)
  useModalFocus(okno, zamknij)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose() } }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  const d = dzienPracownika(lines, workerId)
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6" style={{ background: 'rgba(15,23,42,.38)' }}>
      <div ref={okno} role="dialog" aria-modal="true" aria-labelledby="pracownik-tytul" data-testid="dzien-pracownika" className="phmi-d">
        <div className="phmi-d__glowa">
          <h3 id="pracownik-tytul">{name}</h3>
          <div><b>{d.sztuki}</b> szt. dziś</div>
          <div><b>{kg(d.kg)}</b> razem</div>
          <button ref={zamknij} type="button" onClick={onClose} className="phmi-btn">Zamknij</button>
        </div>
        {d.pozycje.length === 0 ? <p className="phmi-d__pusto">Dziś nie ma jeszcze żadnych sztuk na tę osobę.</p> : (
          <div className="phmi-d__lista">
            <table>
              <thead><tr><th>Kebab</th><th>Sztuki</th><th>Razem</th><th>Receptura i rodzaj</th><th>Klient i tuleja</th><th>Partia</th><th>Wpisane</th></tr></thead>
              <tbody>{d.pozycje.map(p => (
                <tr key={p.line.id} data-testid={`dzien-${p.line.id}`}>
                  <td><b>{p.line.kgPerUnit} kg</b></td>
                  <td><b className="phmi-d__szt">{p.sztuki}</b> szt.</td>
                  <td><b>{kg(p.kg)}</b></td>
                  <td><b>{p.line.recipeName}</b><span>{p.line.productTypeName}</span></td>
                  <td>{p.line.clientName || 'na magazyn'}<span>{tulejaTxt(p.line.packagingName)}</span></td>
                  <td>{(p.line.seasonedBatchNos ?? []).join(', ') || 'brak'}</td>
                  <td>{p.godziny.join(', ')}</td>
                </tr>))}</tbody>
            </table>
          </div>)}
      </div>
    </div>
  )
}
