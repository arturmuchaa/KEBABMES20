/**
 * Ramka „Razem do zapłaty” — ta sama na odcinku pod WZ i na saldzie klienta.
 *
 * WZ klient płaci ZAWSZE gotówką, faktury przelewem (właściciel 24.12.2026:
 * „my wz zawsze mamy gotówką”), więc pod sumą stoją osobno obie kwoty,
 * a rachunek tylko wtedy, gdy jest co przelać.
 */
import type { CSSProperties } from 'react'
import { kwota, type Zestawienie } from './druk'
import { DRUK, LICZBOWA } from './NaglowekDruku'
import { Dw, type Jezyk } from './jezykDruku'
import { numerRachunku } from './KontoDoWplat'

const wiersz: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '1em', padding: '.16em 0' }

export function RamkaZaplaty({ z, j, zRachunkiem = false }: { z: Zestawienie; j: Jezyk; zRachunkiem?: boolean }) {
  const rozbicie = ([
    ['d_wz_gotowka', z.wz.razem], ['d_fv_przelew', z.fv.razem],
    ['nadplata_wz', z.nadplata_wz], ['nadplata_fv', z.nadplata_fv],
  ] as const).filter(([, n]) => n > 0)
  return (
    <div data-testid="panel-sumy" className="druk-panel" style={{
      background: '#fff', border: `1.1pt solid ${DRUK.liniaMocna}`, padding: '1.15em 1.35em', fontSize: '8.25pt', alignSelf: 'start',
    }}>
      {z.razem > 0 && <>
        <div data-testid="suma-razem">
          <div style={{ fontSize: '9pt' }}><Dw k="do_zaplaty" j={j} /></div>
          <div style={{ fontSize: '21pt', fontWeight: 600, letterSpacing: '-.02em', lineHeight: 1.2, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{kwota(z.razem, z.waluta)}</div>
        </div>
        {z.po_terminie > 0 && (
          <div data-testid="suma-po-terminie" style={{ color: DRUK.czerwony, fontWeight: 600, fontSize: '9pt', marginTop: '.3em' }}>
            <Dw k="po_terminie" j={j} /> <span style={{ whiteSpace: 'nowrap' }}>{kwota(z.po_terminie, z.waluta)}</span>
          </div>
        )}
      </>}
      {rozbicie.length > 0 && (
        <div style={z.razem > 0 ? { borderTop: `0.75pt solid ${DRUK.linia}`, marginTop: '.8em', paddingTop: '.7em' } : undefined}>
          {rozbicie.map(([k, n]) => (
            <div key={k} data-testid={`rozbicie-${k}`} style={wiersz}>
              <span><Dw k={k} j={j} /></span><b style={{ ...LICZBOWA, fontWeight: 600 }}>{kwota(n, z.waluta)}</b>
            </div>
          ))}
        </div>
      )}
      {zRachunkiem && z.fv.razem > 0 && z.konto?.numer && (
        <div data-testid="konto-do-wplat" style={{ fontSize: '7.5pt', marginTop: '.8em', lineHeight: 1.5 }}>
          <div><Dw k="d_rachunek" j={j} /> {z.konto.waluta}</div>
          <b style={{ fontWeight: 600, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{numerRachunku(z.konto.numer)}</b>
          <div>{[z.konto.bank, z.konto.swift && `SWIFT ${z.konto.swift}`].filter(Boolean).join(', ')}</div>
        </div>
      )}
    </div>
  )
}
