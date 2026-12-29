/** Co przyjechało: dostawca, masa, nośniki, nasze partie i partie dostawcy. Ta sama karta przed podpisem i w podglądzie. */
import type { DostawaHala } from '@/lib/api'
import { dzien, forma, kgPl, nazwaInnych } from './model'

export function KartaDostawy({ d }: { d: DostawaHala }) {
  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
      <div className="shrink-0 px-6 py-5" style={{ borderBottom: '1px solid var(--line)' }}>
        <h2 className="text-[clamp(22px,1.8vw,32px)] font-extrabold leading-tight">{d.supplier}</h2>
        <p className="mt-1 text-[16px]" style={{ color: 'var(--mut)' }}>
          Przyjęcie {d.no}{d.hdiNo ? `, HDI ${d.hdiNo}` : ''}{d.documentNo ? `, dokument ${d.documentNo}` : ''}
        </p>
        <div className="mt-4 flex flex-wrap gap-x-10 gap-y-3">
          {([['Masa', `${kgPl(d.kg)} kg`], ['Pojemniki', String(d.containers || '—')], ['Palety H1', String(d.palletsH1 || '—')],
            ...(d.palletsOther ? [[nazwaInnych(d.otherKind), String(d.palletsOther)]] : [])]).map(([n, w]) => (
            <div key={n}><div className="text-[14px] font-semibold" style={{ color: 'var(--mut)' }}>{n}</div>
              <div className="hmi-v10-mono text-[clamp(24px,2vw,36px)] font-bold leading-tight">{w}</div></div>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {d.batches.map((b, i) => (
          <div key={b.id} className="px-6 py-4" style={{ borderTop: i ? '1px solid var(--line)' : undefined }}>
            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
              <b className="hmi-v10-mono text-[28px] leading-none">{b.no}</b>
              <span className="min-w-0 flex-1 text-[18px] font-semibold">{b.material}</span>
              <b className="hmi-v10-mono text-[24px]">{kgPl(b.kg)} kg</b>
            </div>
            <p className="mt-1.5 text-[16px]" style={{ color: 'var(--mut)' }}>
              {b.containers ? `${b.containers} ${forma(b.containers, 'pojemnik', 'pojemniki', 'pojemników')}, ` : ''}
              {b.palletsH1 ? `${b.palletsH1} ${forma(b.palletsH1, 'paleta', 'palety', 'palet')} H1, ` : ''}ważne do <b style={{ color: 'var(--ink)' }}>{dzien(b.expiryDate)}</b>
            </p>
            {b.supplierBatches.length ? (
              <table className="mt-2 w-full text-[16px]">
                <thead><tr style={{ color: 'var(--mut)' }}><th className="py-1 text-left text-[14px] font-semibold">Partia dostawcy</th><th className="text-right text-[14px] font-semibold">Masa</th><th className="text-right text-[14px] font-semibold">Ważne do</th></tr></thead>
                <tbody>{b.supplierBatches.map((p, j) => (
                  <tr key={j} style={{ borderTop: '1px solid var(--lineSoft)' }}>
                    <td className="hmi-v10-mono py-1.5 font-bold">{p.no}</td>
                    <td className="hmi-v10-mono text-right">{p.kg === null ? '—' : `${kgPl(p.kg)} kg`}</td>
                    <td className="hmi-v10-mono text-right">{dzien(p.expiryDate)}</td>
                  </tr>))}</tbody>
              </table>
            ) : null}
          </div>
        ))}
        {d.notes ? <p className="px-6 py-4 text-[16px]" style={{ borderTop: '1px solid var(--line)' }}><b>Uwagi biura:</b> {d.notes}</p> : null}
      </div>
    </section>
  )
}
