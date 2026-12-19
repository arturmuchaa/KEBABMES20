/**
 * Okno „Tuleje” z paska dnia (19.12.2026): ile tulei przygotować na cały
 * dzień, ile poszło, ile zostało — per rodzaj — i postęp każdej pozycji.
 *
 * Pasek pozycji ma trzy odcinki, w kolejności drogi kebaba:
 * zeskanowane (zielony, zafoliowane i oklejone) → w robocie (wydane, leżą
 * u ludzi) → do wydania (jeszcze w ręku kierownika).
 */
import type { ScanMap } from '../scanProgress'
import { postepPozycji, tulejeWgRodzaju } from '../tulejeDnia'
import { sztukiRazyWaga, type PlanLineView } from './PlanList'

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

export function TulejeDnia({ lines, scans, onClose }: {
  lines: PlanLineView[]
  scans?: ScanMap
  onClose: () => void
}) {
  const rodzaje = tulejeWgRodzaju(lines)
  const pozycje = postepPozycji(lines, scans)
  const plan = rodzaje.reduce((a, r) => a + r.plan, 0)
  const wydane = rodzaje.reduce((a, r) => a + r.wydane, 0)
  const zostalo = rodzaje.reduce((a, r) => a + r.zostalo, 0)
  const zeskanowane = pozycje.reduce((a, p) => a + p.zeskanowane, 0)
  const wRobocie = pozycje.reduce((a, p) => a + p.wRobocie, 0)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6" style={{ background: 'rgba(15,23,42,.34)' }}>
      <div data-testid="okno-tuleje" className="flex flex-col p-6 gap-5" style={{
        width: 1240, maxWidth: '100%', maxHeight: '100%', borderRadius: 14, background: 'var(--panel)',
        border: '1px solid var(--line)', color: 'var(--ink)', boxShadow: '0 20px 60px -20px rgba(0,0,0,.3)',
      }}>
        {/* Nagłówek: całość dnia jednym zdaniem i jednym paskiem. */}
        <div className="flex-shrink-0 flex flex-col gap-3">
          <div className="flex items-baseline gap-4">
            <h3 className="m-0 text-[26px] font-extrabold" style={{ letterSpacing: '-.01em' }}>Tuleje i postęp dnia</h3>
            <span className="ml-auto text-[15px] font-semibold" style={{ color: 'var(--mut)' }}>
              {lines.length} {lines.length === 1 ? 'pozycja' : 'pozycji'} w planie
            </span>
          </div>
          <div className="grid grid-cols-4 gap-3">
            {[
              { t: 'Przygotować na dziś', v: plan, c: 'var(--ink)', id: 'tuleje-plan' },
              { t: 'Wydane ludziom', v: wydane, c: 'var(--accent)', id: 'tuleje-wydane' },
              { t: 'Zostało do wydania', v: zostalo, c: zostalo ? 'var(--amb)' : 'var(--success)', id: 'tuleje-zostalo' },
              { t: 'Zeskanowane', v: zeskanowane, c: 'var(--success)', id: 'tuleje-skan' },
            ].map(k => (
              <div key={k.id} className="flex flex-col px-4 py-3" style={{ background: 'var(--bg)', borderRadius: 12, border: '1px solid var(--line)' }}>
                <span className="text-[14px] font-bold" style={{ color: 'var(--mut)' }}>{k.t}</span>
                <b data-testid={k.id} className="hmi-v10-mono text-[40px] font-extrabold leading-tight" style={{ color: k.c }}>{k.v}</b>
              </div>
            ))}
          </div>
          <Pasek plan={plan} h={18} czesci={[{ n: zeskanowane, kolor: KOLOR.skan }, { n: wRobocie, kolor: KOLOR.robota }]} />
          <div className="flex gap-5 text-[13px] font-bold" style={{ color: 'var(--mut)' }}>
            <span><i className="inline-block align-middle mr-1.5" style={{ width: 12, height: 12, borderRadius: 3, background: KOLOR.skan }} />zeskanowane</span>
            <span><i className="inline-block align-middle mr-1.5" style={{ width: 12, height: 12, borderRadius: 3, background: KOLOR.robota }} />w robocie {wRobocie}</span>
            <span><i className="inline-block align-middle mr-1.5" style={{ width: 12, height: 12, borderRadius: 3, background: KOLOR.reszta, border: '1px solid var(--line)' }} />do wydania</span>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-5 pr-1">
          {/* Rodzaje tulei — to kierownik szykuje rano. */}
          <section className="flex flex-col gap-2">
            <h4 className="m-0 text-[17px] font-extrabold">Tuleje według rodzaju</h4>
            <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))' }}>
              {rodzaje.map(r => (
                <div key={r.rodzaj} data-testid={`rodzaj-${r.rodzaj}`} className="flex flex-col gap-2 px-4 py-3"
                  style={{ borderRadius: 12, border: '1.5px solid var(--line)', background: 'var(--panel)' }}>
                  <div className="flex items-baseline gap-2">
                    <b className="text-[19px] font-extrabold truncate">{r.rodzaj}</b>
                    <span className="ml-auto text-[13px] font-semibold flex-shrink-0" style={{ color: 'var(--mut)' }}>
                      {r.pozycji} poz.
                    </span>
                  </div>
                  <div className="flex items-baseline gap-4 hmi-v10-mono whitespace-nowrap">
                    <span className="text-[15px]"><b className="text-[24px] font-extrabold">{r.plan}</b> szt.</span>
                    <span className="text-[14px] font-bold" style={{ color: 'var(--accent)' }}>wydane {r.wydane}</span>
                    <span className="ml-auto text-[14px] font-bold" style={{ color: r.zostalo ? 'var(--amb)' : 'var(--success)' }}>
                      {r.zostalo ? `zostało ${r.zostalo}` : 'wszystkie ✓'}
                    </span>
                  </div>
                  <Pasek plan={r.plan} h={10} czesci={[{ n: Math.min(r.wydane, r.plan), kolor: KOLOR.robota }]} />
                </div>
              ))}
            </div>
          </section>

          {/* Pozycje planu — postęp każdej, w kolejności planu. */}
          <section className="flex flex-col gap-2">
            <h4 className="m-0 text-[17px] font-extrabold">Pozycje planu</h4>
            <ol className="m-0 p-0 list-none flex flex-col gap-1.5">
              {pozycje.map((p, i) => {
                const l = lines[i]
                const gotowa = p.plan > 0 && p.zeskanowane >= p.plan
                return (
                  <li key={p.id} data-testid={`postep-pozycji-${p.id}`} className="grid items-center gap-4 px-3 py-2.5"
                    style={{ gridTemplateColumns: '40px minmax(260px, 1.3fr) minmax(220px, 1fr) 300px',
                             borderRadius: 10, border: '1px solid var(--line)',
                             background: gotowa ? 'var(--successSoft)' : 'var(--panel)' }}>
                    <span className="hmi-v10-mono text-[17px] font-extrabold text-center"
                      style={{ background: 'var(--bg)', borderRadius: 7, padding: '3px 0' }}>{p.lp}</span>
                    <span className="min-w-0 flex flex-col">
                      <span className="flex items-baseline gap-2 min-w-0">
                        <b className="hmi-v10-mono text-[19px] font-extrabold whitespace-nowrap">{sztukiRazyWaga(l)}</b>
                        <b className="text-[17px] font-extrabold truncate">{l.recipeName}</b>
                      </span>
                      <span className="text-[13px] font-semibold truncate" style={{ color: 'var(--mut)' }}>
                        {[l.packagingName ? `tuleja ${l.packagingName}` : '', l.clientName || 'na magazyn'].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <Pasek plan={p.plan} czesci={[{ n: p.zeskanowane, kolor: KOLOR.skan }, { n: p.wRobocie, kolor: KOLOR.robota }]} />
                    <span className="grid grid-cols-3 gap-2 hmi-v10-mono text-right">
                      <span className="flex flex-col">
                        <b className="text-[18px] font-extrabold">{p.wydane}<span style={{ color: 'var(--mut)' }}>/{p.plan}</span></b>
                        <span className="text-[11px] font-bold" style={{ color: 'var(--mut)' }}>wydane</span>
                      </span>
                      <span className="flex flex-col">
                        <b className="text-[18px] font-extrabold" style={{ color: 'var(--success)' }}>{p.zeskanowane}</b>
                        <span className="text-[11px] font-bold" style={{ color: 'var(--mut)' }}>zeskanowane</span>
                      </span>
                      <span className="flex flex-col">
                        <b className="text-[18px] font-extrabold" style={{ color: p.doWydania ? 'var(--amb)' : 'var(--success)' }}>
                          {p.doWydania || '✓'}
                        </b>
                        <span className="text-[11px] font-bold" style={{ color: 'var(--mut)' }}>do wydania</span>
                      </span>
                    </span>
                  </li>
                )
              })}
            </ol>
          </section>
        </div>

        <button type="button" onClick={onClose} className="flex-shrink-0 text-[17px] font-bold self-end"
          style={{ height: 56, padding: '0 32px', borderRadius: 10, border: '1px solid var(--line)', color: 'var(--ink)' }}>
          Zamknij
        </button>
      </div>
    </div>
  )
}
