/**
 * Odcinek „do zapłaty” na dole WZ wychodzącej do klienta. Właściciel
 * 25.12.2026: najważniejsza jest kwota bieżącej WZ, obok zaległe WZ i ich suma
 * (WZ płaci się gotówką). Faktury nie wchodzą do sumy — zaległe, jeżeli są,
 * stoją osobno pod spodem z rachunkiem do przelewu.
 */
import { useEffect, useState, type CSSProperties } from 'react'
import { rozliczeniaApi } from '@/lib/api'
import { dataPl, kwota, type PozycjaZestawienia, type Zestawienie } from './druk'
import { DRUK, LICZBOWA } from './NaglowekDruku'
import { Dw, type Jezyk, type Klucz } from './jezykDruku'
import { numerRachunku } from './KontoDoWplat'

/** Saldo do wydruku tej WZ. Odcinek jest dodatkiem do dokumentu, nie warunkiem:
 *  gdy backend nie ma zestawienia (WM, WZ bez kontrahenta, sprzed startu → 404)
 *  albo zapytanie padnie, WZ drukuje się bez niego. */
export function useSaldoWz(wzId: string | null): Zestawienie | null | undefined {
  // undefined = jeszcze pyta; null = saldo się nie drukuje (wtedy zostaje sama kwota tej WZ).
  const [z, setZ] = useState<Zestawienie | null | undefined>(wzId ? undefined : null)
  useEffect(() => {
    let porzucone = false
    setZ(wzId ? undefined : null)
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

const naglowek: CSSProperties = { fontSize: '10pt', fontWeight: 600, margin: '0 0 .3em' }

function Lista({ pozycje, waluta, j }: { pozycje: PozycjaZestawienia[]; waluta: string; j: Jezyk }) {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead><tr>{KOLUMNY.map((k, i) => <th key={k} style={i >= 3 ? { ...th, ...prawa } : th}><Dw k={KROTKO[k] ?? k} j={j} pod /></th>)}</tr></thead>
      <tbody>
        {pozycje.map((p, i) => {
          const po = p.dni_po_terminie > 0
          return (
            <tr key={`${p.numer}-${i}`} data-po-terminie={po ? '1' : undefined}>
              <td style={{ ...td, fontWeight: 600 }}>{p.numer}</td>
              <td style={td}>{dataPl(p.data)}</td>
              <td style={td}>{dataPl(p.termin)}
                {po && <div style={{ color: DRUK.czerwony, fontWeight: 600, fontSize: '.93em' }}><Dw k="d_po_terminie" j={j} d={String(p.dni_po_terminie)} pod /></div>}</td>
              <td style={{ ...td, ...prawa }}>{kwota(p.kwota, waluta)}</td>
              <td style={{ ...td, ...prawa }}>{p.zaplacono > 0 ? kwota(p.zaplacono, waluta) : '–'}</td>
              <td style={{ ...td, ...prawa, fontWeight: 600 }}>{kwota(p.pozostalo, waluta)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

const odcinek: CSSProperties = { borderTop: `0.75pt solid ${DRUK.liniaMocna}`, background: '#f4f5f7', padding: '18px 40px 22px', color: DRUK.tusz, fontSize: '7.65pt', lineHeight: 1.4 }
const panel: CSSProperties = { background: '#fff', border: `1.1pt solid ${DRUK.liniaMocna}`, padding: '12px 15px', alignSelf: 'start' }

function DuzaKwota({ k, n, waluta, j }: { k: Klucz; n: number; waluta: string; j: Jezyk }) {
  return <>
    <div style={{ fontSize: '9pt', fontWeight: 600 }}><Dw k={k} j={j} pod /></div>
    <div style={{ ...LICZBOWA, fontSize: '21pt', fontWeight: 600, letterSpacing: '-.02em', lineHeight: 1.2, whiteSpace: 'nowrap' }}>{kwota(n, waluta)}</div>
  </>
}

/** Klient bez salda otwarcia: zaległości nie znamy, ale kwota tej WZ ma być
 *  w ramce zawsze (właściciel 28.12.2026) — podpis mówi, że to tylko ta WZ. */
export function RamkaTejWz({ n, waluta, j }: { n: number; waluta: string; j: Jezyk }) {
  return <section data-testid="ramka-tej-wz" style={{ ...odcinek, display: 'flex', justifyContent: 'flex-end' }}>
    <div className="druk-panel" style={{ ...panel, minWidth: 270 }}><DuzaKwota k="d_gotowka_za_wz" n={n} waluta={waluta} j={j} /></div>
  </section>
}

export function OdcinekWz({ z, j }: { z: Zestawienie; j: Jezyk }) {
  const ta = z.wz.pozycje.find(p => p.ten_dokument)
  const zalegleWz = z.wz.pozycje.filter(p => !p.ten_dokument)
  const kwotaZaleglych = Math.round((z.wz.razem - (ta?.pozostalo ?? 0)) * 100) / 100
  const zalegleFv = z.fv.pozycje.filter(p => p.dni_po_terminie > 0)
  const nadplaty = ([['nadplata_wz', z.nadplata_wz], ['nadplata_fv', z.nadplata_fv]] as const).filter(([, n]) => n > 0)
  const nicDoZaplaty = z.razem === 0 && !nadplaty.length
  // Pokazujemy tylko część salda: „Brak należności” mogłoby być nieprawdą.
  if (nicDoZaplaty && z.zakres && z.zakres !== 'wszystko') return null
  const ramka = z.wz.razem > 0 || nadplaty.length > 0
  // Tylko faktury przed terminem — klient nie zalega z niczym, nie ma o czym pisać.
  if (!nicDoZaplaty && !ramka && !zalegleFv.length) return null
  const skladniki = ta && kwotaZaleglych > 0 ? ([['d_ta_wz', ta.pozostalo], ['d_zalegle_wz', kwotaZaleglych]] as const) : []
  const wplaty = <div style={{ marginTop: '.9em', fontSize: '6.6pt', color: DRUK.szary }}><Dw k="wplaty_do" j={j} d={dataPl(z.na_dzien)} pod /></div>
  return (
    <section data-testid="odcinek-salda" style={odcinek}>
      {nicDoZaplaty ? <div style={{ fontSize: '11pt', fontWeight: 600 }}><Dw k="brak_naleznosci" j={j} /></div> : <>
        {ramka && <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 270px', gap: 20 }}>
          <div>
            {zalegleWz.length > 0 && <div data-testid="zalegle-wz">
              <h2 style={naglowek}><Dw k="d_zalegle_wz" j={j} /></h2>
              <Lista pozycje={zalegleWz} waluta={z.waluta} j={j} />
            </div>}
            {wplaty}
          </div>
          <div data-testid="panel-sumy" className="druk-panel" style={panel}>
            {skladniki.map(([k, n]) => (
              <div key={k} data-testid={`suma-${k}`} style={{ marginBottom: 7 }}>
                <div style={{ fontSize: '8.6pt', lineHeight: 1.3 }}><Dw k={k} j={j} pod /></div>
                <div style={{ ...LICZBOWA, fontSize: '15pt', fontWeight: 600, lineHeight: 1.2, whiteSpace: 'nowrap' }}>{kwota(n, z.waluta)}</div>
              </div>
            ))}
            {z.wz.razem > 0 && <div data-testid="suma-razem" style={skladniki.length ? { borderTop: `1.1pt solid ${DRUK.liniaMocna}`, paddingTop: 8 } : undefined}>
              <DuzaKwota k={z.zakres === 'fv' ? 'd_gotowka_za_wz' : 'd_razem_gotowka'} n={z.wz.razem} waluta={z.waluta} j={j} />
            </div>}
            {nadplaty.map(([k, n]) => (
              <div key={k} data-testid={`suma-${k}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '1em', fontSize: '8.25pt', marginTop: 6 }}>
                <span><Dw k={k} j={j} /></span><b style={{ ...LICZBOWA, fontWeight: 600 }}>{kwota(n, z.waluta)}</b>
              </div>
            ))}
          </div>
        </div>}
        {zalegleFv.length > 0 && <div data-testid="zalegle-fv" style={ramka ? { borderTop: `0.75pt solid ${DRUK.liniaMocna}`, marginTop: 14, paddingTop: 11 } : undefined}>
          <h2 style={{ ...naglowek, display: 'flex', justifyContent: 'space-between', gap: 20 }}>
            <span><Dw k="d_zalegle_fv" j={j} /></span>
            <span style={{ ...LICZBOWA, whiteSpace: 'nowrap' }}>{kwota(zalegleFv.reduce((s, p) => s + p.pozostalo, 0), z.waluta)}</span>
          </h2>
          <Lista pozycje={zalegleFv} waluta={z.waluta} j={j} />
          {z.konto?.numer && <div data-testid="konto-do-wplat" style={{ fontSize: '7.5pt', marginTop: 7 }}>
            <Dw k="d_rachunek" j={j} /> {z.konto.waluta}: <b style={{ fontWeight: 600, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{numerRachunku(z.konto.numer)}</b>
            {[z.konto.bank, z.konto.swift && `SWIFT ${z.konto.swift}`].filter(Boolean).map(t => `, ${t}`).join('')}
          </div>}
          {!ramka && wplaty}
        </div>}
      </>}
    </section>
  )
}
