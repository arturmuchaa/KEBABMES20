/**
 * Okno „Tuleje” z paska dnia (19.12.2026, właściciel): suma tulei z planu na
 * cały dzień per rodzaj — „150 × METAL 65CM” — ile wydano i ile zostało.
 * Postęp pozycji jest na głównym ekranie (lista planu), nie tutaj.
 */
import type { ScanMap } from '../scanProgress'
import { tulejeWgRodzaju } from '../tulejeDnia'
import type { PlanLineView } from './PlanList'

const KOLOR = { skan: 'var(--success)', robota: 'var(--accent)', reszta: 'var(--barBg)' }

function Pasek({ plan, czesci, h = 14 }: { plan: number; czesci: { n: number; kolor: string }[]; h?: number }) {
  const mianownik = Math.max(plan, czesci.reduce((a, c) => a + c.n, 0), 1)
  return (
    <div className="flex w-full overflow-hidden" style={{ height: h, borderRadius: h / 2, background: KOLOR.reszta }}>
      {czesci.map((c, i) => c.n > 0 && (
        <span key={i} style={{ width: `${(c.n / mianownik) * 100}%`, background: c.kolor }} />
      ))}
    </div>
  )
}

export function TulejeDnia({ lines, onClose }: {
  lines: PlanLineView[]
  scans?: ScanMap
  onClose: () => void
}) {
  const rodzaje = tulejeWgRodzaju(lines)
  const plan = rodzaje.reduce((a, r) => a + r.plan, 0)
  const wydane = rodzaje.reduce((a, r) => a + r.wydane, 0)
  const zostalo = rodzaje.reduce((a, r) => a + r.zostalo, 0)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6" style={{ background: 'rgba(15,23,42,.34)' }}>
      <div data-testid="okno-tuleje" className="flex flex-col p-7 gap-5" style={{
        width: 900, maxWidth: '100%', maxHeight: '100%', borderRadius: 16, background: 'var(--panel)',
        border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)',
      }}>
        <div className="flex-shrink-0 flex items-baseline gap-4">
          <h3 className="m-0 text-[28px] font-extrabold" style={{ letterSpacing: '-.01em' }}>Tuleje na cały dzień</h3>
          <span className="ml-auto text-[15px] font-semibold" style={{ color: 'var(--mut)' }}>z planu produkcji</span>
        </div>

        {/* Lista do przygotowania: „150 × METAL 65CM” — jak kierownik liczy rano. */}
        <ol className="flex-1 min-h-0 overflow-y-auto m-0 p-0 list-none flex flex-col gap-3">
          {rodzaje.map(r => (
            <li key={r.rodzaj} data-testid={`rodzaj-${r.rodzaj}`} className="flex flex-col gap-2.5 px-5 py-4"
              style={{ borderRadius: 14, border: '1.5px solid var(--line)', background: r.zostalo ? 'var(--panel)' : 'var(--successSoft)' }}>
              <div className="flex items-baseline gap-4 whitespace-nowrap">
                <b data-testid={`rodzaj-plan-${r.rodzaj}`} className="hmi-v10-mono text-[44px] font-extrabold leading-none">{r.plan}</b>
                <span className="text-[26px] font-bold" style={{ color: 'var(--mut)' }}>×</span>
                <b className="text-[30px] font-extrabold truncate">{r.rodzaj}</b>
                <span className="ml-auto flex items-baseline gap-5 hmi-v10-mono">
                  <span className="text-[17px] font-bold" style={{ color: 'var(--accent)' }}>wydane <b className="text-[24px]">{r.wydane}</b></span>
                  <span className="text-[17px] font-bold" style={{ color: r.zostalo ? 'var(--amb)' : 'var(--success)' }}>
                    {r.zostalo ? <>zostało <b className="text-[24px]">{r.zostalo}</b></> : 'wszystkie wydane ✓'}
                  </span>
                </span>
              </div>
              <Pasek plan={r.plan} h={12} czesci={[{ n: Math.min(r.wydane, r.plan), kolor: KOLOR.robota }]} />
              <span className="text-[13px] font-semibold" style={{ color: 'var(--mut)' }}>
                {r.pozycji} {r.pozycji === 1 ? 'pozycja' : r.pozycji < 5 ? 'pozycje' : 'pozycji'} planu
              </span>
            </li>
          ))}
        </ol>

        {/* Razem — jedna linia na dole. */}
        <div className="flex-shrink-0 flex items-baseline gap-6 px-5 py-4 hmi-v10-mono whitespace-nowrap"
          style={{ borderRadius: 12, background: 'var(--bg)', border: '1px solid var(--line)' }}>
          <span className="text-[18px] font-extrabold" style={{ fontFamily: 'inherit' }}>Razem</span>
          <span className="text-[17px] font-bold">przygotować <b data-testid="tuleje-plan" className="text-[26px]">{plan}</b></span>
          <span className="text-[17px] font-bold" style={{ color: 'var(--accent)' }}>wydane <b data-testid="tuleje-wydane" className="text-[26px]">{wydane}</b></span>
          <span className="ml-auto text-[17px] font-bold" style={{ color: zostalo ? 'var(--amb)' : 'var(--success)' }}>
            zostało <b data-testid="tuleje-zostalo" className="text-[26px]">{zostalo}</b>
          </span>
        </div>

        <button type="button" onClick={onClose} className="flex-shrink-0 text-[17px] font-bold self-end"
          style={{ height: 56, padding: '0 32px', borderRadius: 10, border: '1px solid var(--line)', color: 'var(--ink)' }}>
          Zamknij
        </button>
      </div>
    </div>
  )
}
