/**
 * Odcinek „do zapłaty” na dole WZ wychodzącej do klienta (spec p. 10.1,
 * wzór wybrany przez właściciela 24.12.2026): lista niezapłaconych
 * dokumentów i ramka z sumą. Faktury i WZ w jednej liście — co płaci się
 * gotówką, a co przelewem, mówi ramka.
 */
import { useEffect, useState, type CSSProperties } from 'react'
import { rozliczeniaApi } from '@/lib/api'
import { dataPl, kwota, type Zestawienie } from './druk'
import { DRUK } from './NaglowekDruku'
import { Dw, type Jezyk, type Klucz } from './jezykDruku'
import { RamkaZaplaty } from './RamkaZaplaty'

/** Saldo do wydruku tej WZ. Odcinek jest dodatkiem do dokumentu, nie warunkiem:
 *  gdy backend nie ma zestawienia (WM, WZ bez kontrahenta, sprzed startu → 404)
 *  albo zapytanie padnie, WZ drukuje się bez niego. */
export function useSaldoWz(wzId: string | null): Zestawienie | null {
  const [z, setZ] = useState<Zestawienie | null>(null)
  useEffect(() => {
    let porzucone = false
    setZ(null)
    if (!wzId) return
    rozliczeniaApi.naWz(wzId)
      .then(w => { if (!porzucone) setZ(w) })
      .catch(() => { if (!porzucone) setZ(null) })
    return () => { porzucone = true }
  }, [wzId])
  return z
}

const KOLUMNY: Klucz[] = ['k_dokument', 'k_data_wyst', 'k_termin', 'k_kwota', 'k_zaplacono', 'k_pozostalo']
const KROTKO: Partial<Record<Klucz, Klucz>> = { k_data_wyst: 'h_data', k_termin: 'd_termin_kr' }
const th: CSSProperties = { padding: '.35em .45em .4em 0', fontWeight: 500, fontSize: '7.5pt', textAlign: 'left', verticalAlign: 'bottom', lineHeight: 1.25 }
const td: CSSProperties = { padding: '.4em .45em .4em 0', borderTop: `0.75pt solid ${DRUK.linia}`, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
const prawa: CSSProperties = { textAlign: 'right' }

export function OdcinekWz({ z, j }: { z: Zestawienie; j: Jezyk }) {
  const pozycje = [...z.fv.pozycje, ...z.wz.pozycje]
  const dzien = dataPl(z.na_dzien)
  return (
    <section data-testid="odcinek-salda" style={{ borderTop: `1.1pt dashed ${DRUK.szary}`, background: '#f4f5f7', padding: '18px 40px 22px', color: DRUK.tusz, fontSize: '7.65pt', lineHeight: 1.4 }}>
      {!pozycje.length && z.razem === 0 && z.nadplata_wz <= 0 && z.nadplata_fv <= 0 ? (
        <div style={{ fontSize: '11pt', fontWeight: 600 }}><Dw k="brak_naleznosci" j={j} /></div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: pozycje.length ? 'minmax(0,1fr) 250px' : '250px', gap: 20 }}>
          {pozycje.length > 0 && <div>
            <h2 style={{ fontSize: '11.25pt', fontWeight: 600, margin: '0 0 .4em' }}><Dw k="d_co_do_zaplaty" j={j} d={dzien} /></h2>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{KOLUMNY.map((k, i) => <th key={k} style={i >= 3 ? { ...th, ...prawa } : th}><Dw k={KROTKO[k] ?? k} j={j} pod /></th>)}</tr></thead>
              <tbody>
                {pozycje.map((p, i) => {
                  const po = p.dni_po_terminie > 0
                  return (
                    <tr key={`${p.numer}-${i}`} data-po-terminie={po ? '1' : undefined}>
                      <td style={{ ...td, fontWeight: 600 }}>{p.numer}
                        {p.ten_dokument && <div style={{ fontWeight: 400, color: DRUK.szary, fontSize: '.93em' }}><Dw k="ten_dokument" j={j} pod /></div>}</td>
                      <td style={td}>{dataPl(p.data)}</td>
                      <td style={td}>{dataPl(p.termin)}
                        {po && <div style={{ color: DRUK.czerwony, fontWeight: 600, fontSize: '.93em' }}><Dw k="d_po_terminie" j={j} d={String(p.dni_po_terminie)} pod /></div>}</td>
                      <td style={{ ...td, ...prawa }}>{kwota(p.kwota, z.waluta)}</td>
                      <td style={{ ...td, ...prawa }}>{p.zaplacono > 0 ? kwota(p.zaplacono, z.waluta) : '–'}</td>
                      <td style={{ ...td, ...prawa, fontWeight: 600, color: po ? DRUK.czerwony : undefined }}>{kwota(p.pozostalo, z.waluta)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div style={{ marginTop: '.9em', fontSize: '6.6pt', color: DRUK.szary }}><Dw k="wplaty_do" j={j} d={dzien} pod /></div>
          </div>}
          <RamkaZaplaty z={z} j={j} zRachunkiem />
        </div>
      )}
    </section>
  )
}
