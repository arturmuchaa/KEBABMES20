/**
 * Tabelka „Stan rozliczeń na dzień … — dokumenty niezapłacone” (spec p. 10.1).
 *
 * Drukuje się na osobnej kartce „Zestawienie należności” (pod WZ stoi krótszy
 * `OdcinekWz`). WZ i faktury to dwie OSOBNE tabele —
 * klient płaci je osobno (gotówka przy WZ, przelew za faktury) i tak samo
 * je sprawdza.
 *
 * Wygląd: delikatne linie między wierszami zamiast siatki i szarych pasów,
 * kwoty do prawej cyframi tabelarycznymi, suma w ramce na dole.
 *
 * Druk bywa czarno-biały: wiersz po terminie jest czerwony, ale liczba dni
 * jest dodatkowo pogrubiona, żeby była czytelna bez koloru. Czerwień tylko
 * dla zaległości — saldo w terminie jest zwykłym tuszem.
 *
 * Zaległe dokumenty sprzed startu przychodzą z backendu z prawdziwym
 * numerem, datą i terminem — drukują się jak każdy dokument. Tylko zbiorcza
 * kwota salda otwarcia ma numer „Saldo otwarcia”.
 */
import type { CSSProperties } from 'react'
import { dataPl, kwota, type KsiegaZestawienia, type Zestawienie } from './druk'
import { DRUK, LICZBOWA } from './NaglowekDruku'
import { Dw, jezykKlienta, type Jezyk, type Klucz } from './jezykDruku'
import { KontoDoWplat } from './KontoDoWplat'
import { RamkaZaplaty } from './RamkaZaplaty'

const S = {
  h: { fontSize: '1.05em', fontWeight: 600, margin: '0 0 .7em' } as CSSProperties,
  ks: { fontSize: '1em', fontWeight: 600, margin: '1.1em 0 .35em' } as CSSProperties,
  table: { width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' } as CSSProperties,
  th: { padding: '.35em .55em .4em', fontWeight: 600, fontSize: '.8em', color: DRUK.szary, whiteSpace: 'nowrap',
        textAlign: 'left', borderBottom: `0.75pt solid ${DRUK.liniaMocna}`, verticalAlign: 'bottom' } as CSSProperties,
  td: { padding: '.42em .55em', borderBottom: `0.5pt solid ${DRUK.linia}`, verticalAlign: 'baseline' } as CSSProperties,
  sum: { padding: '.5em .55em .2em', fontWeight: 600 } as CSSProperties,
}

const KOLUMNY: Klucz[] = ['k_dokument', 'k_data_wyst', 'k_termin', 'k_kwota', 'k_zaplacono', 'k_pozostalo', 'k_dni']
/** Te same szerokości w tabeli WZ i faktur — kolumny stoją jedna pod drugą. */
const SZEROKOSCI = ['18%', '14%', '14%', '14%', '13%', '14%', '13%']

function Ksiega({ k, naglowek, tytul, waluta, j }: { k: KsiegaZestawienia; naglowek: Klucz; tytul: Klucz; waluta: string; j: Jezyk }) {
  if (k.pozycje.length === 0) return null
  return (
    <>
      <h3 style={S.ks}><Dw k={naglowek} j={j} /></h3>
      <table style={S.table}>
        <colgroup>{SZEROKOSCI.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
        <thead>
          <tr>
            {KOLUMNY.map((n, i) => (
              <th key={n} style={i >= 3 ? { ...S.th, textAlign: 'right' } : S.th}><Dw k={n} j={j} pod /></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {k.pozycje.map((p, i) => {
            const po = p.dni_po_terminie > 0
            return (
              <tr key={`${p.numer}-${i}`} data-po-terminie={po ? '1' : undefined}>
                <td style={{ ...S.td, fontWeight: 600 }}>
                  <span>{p.numer}</span>
                  {p.ten_dokument ? <span style={{ fontWeight: 400, fontSize: '.88em' }}> (<Dw k="ten_dokument" j={j} />)</span> : null}
                </td>
                <td style={{ ...S.td, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{dataPl(p.data)}</td>
                <td style={{ ...S.td, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{dataPl(p.termin)}</td>
                <td style={{ ...S.td, ...LICZBOWA }}>{kwota(p.kwota, waluta)}</td>
                <td style={{ ...S.td, ...LICZBOWA }}>{p.zaplacono > 0 ? kwota(p.zaplacono, waluta) : '–'}</td>
                <td style={{ ...S.td, ...LICZBOWA, fontWeight: 600, color: po ? DRUK.czerwony : undefined }}>{kwota(p.pozostalo, waluta)}</td>
                <td style={{ ...S.td, ...LICZBOWA, fontWeight: po ? 700 : undefined, color: po ? DRUK.czerwony : undefined }}>
                  {po ? p.dni_po_terminie : '–'}
                </td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <td style={S.sum} colSpan={5}><Dw k={tytul} j={j} /></td>
            <td style={{ ...S.sum, ...LICZBOWA }}>{kwota(k.razem, waluta)}</td>
            <td style={S.sum} />
          </tr>
        </tfoot>
      </table>
    </>
  )
}

/**
 * Treść salda klienta: tabela WZ, tabela faktur, a pod nimi rachunek do
 * przelewu i ta sama ramka z sumą co na odcinku WZ.
 *
 * `bezTytulu` — osobna kartka ma stan na dzień w nagłówku, więc tytuł
 * tabelki byłby powtórzeniem.
 */
export function TabelaSalda({ z, bezTytulu = false, odbiorcaPrzelewu }: {
  z: Zestawienie; bezTytulu?: boolean
  /** Nazwa firmy przy rachunku do wpłat. */
  odbiorcaPrzelewu?: string
}) {
  const dzien = dataPl(z.na_dzien)
  const nadplata = z.nadplata_wz > 0 || z.nadplata_fv > 0
  const brakPozycji = z.wz.pozycje.length === 0 && z.fv.pozycje.length === 0
  const j = jezykKlienta(z.klient?.jezyk, z.klient?.nip)

  return (
    <div style={{ fontSize: '8.6pt', color: DRUK.tusz, lineHeight: 1.35 }}>
      {!bezTytulu && <div style={S.h}><Dw k="stan_rozliczen" j={j} d={dzien} pod /></div>}

      {z.razem === 0 && brakPozycji && !nadplata ? (
        <div style={{ fontSize: '1.1em', fontWeight: 500, padding: '.6em 0' }}><Dw k="brak_naleznosci" j={j} pod /></div>
      ) : (
        <>
          <Ksiega k={z.fv} naglowek="ks_fv" tytul="razem_fv" waluta={z.waluta} j={j} />
          <Ksiega k={z.wz} naglowek="ks_wz" tytul="razem_wz" waluta={z.waluta} j={j} />

          {(z.razem > 0 || nadplata) && (
            <div className="druk-panel" style={{
              display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 72mm', gap: '6mm', marginTop: '7mm',
              background: '#f4f5f7', borderTop: `1.1pt dashed ${DRUK.szary}`, padding: '5mm',
            }}>
              <div>
                {z.fv.razem > 0 && <KontoDoWplat konto={z.konto} odbiorca={odbiorcaPrzelewu} j={j} />}
                <div style={{ marginTop: '.9em', fontSize: '.86em', color: DRUK.szary }}><Dw k="wplaty_do" j={j} d={dzien} pod /></div>
              </div>
              <RamkaZaplaty z={z} j={j} />
            </div>
          )}
        </>
      )}
    </div>
  )
}
