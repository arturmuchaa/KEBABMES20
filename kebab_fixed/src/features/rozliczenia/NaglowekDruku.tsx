/**
 * Kartka rozliczeń dla klienta (zestawienie należności, historia rozliczeń):
 * arkusz A4, nagłówek z logo zakładu i danymi firmy, tytuł dokumentu,
 * nabywca w ramce, stopka z kontaktem i chwilą wydruku.
 *
 * Dane firmy zawsze z `settingsApi.getCompany()` — nigdy wpisane w kod;
 * logo ze wspólnego `LogoZakladu` (to samo co na WZ).
 *
 * Wygląd (wzór WZ wybrany przez właściciela 24.12.2026): jeden krój (IBM Plex Sans, self-hosted w aplikacji — działa też
 * w renderze PDF bez internetu), delikatne linie zamiast szarych pasów,
 * kwoty do prawej cyframi tabelarycznymi. Na ekranie kartka leży na tle
 * jak arkusz papieru; w druku tło i cień znikają.
 */
import type { CSSProperties, ReactNode } from 'react'
import type { CompanySettings } from '@/lib/api'
import { LogoZakladu } from '@/components/print/LogoZakladu'
import { chwilaWydruku, type KlientWydruku } from './druk'
import { Dw, DRUGI_JEZYK, type Jezyk, type Klucz, obcy, pl } from './jezykDruku'

/** Kolory kartki — druk bywa czarno-biały, więc treść niesie tusz,
 *  a szarości tylko porządkują (etykiety, linie). */
export const DRUK = {
  tusz: '#1a1d21',
  szary: '#5d646d',
  linia: '#d3d8de',
  liniaMocna: '#1a1d21',
  tlo: '#f5f7f9',
  czerwony: '#b00020',
} as const

export const KROJ_DRUKU = "'IBM Plex Sans', 'Segoe UI', Arial, sans-serif"

export const LICZBOWA: CSSProperties = {
  textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
}

/** Marginesy @page; `min-height` arkusza w druku = wysokość A4 minus
 *  marginesy minus zapas, żeby stopka stała na dole jedynej kartki,
 *  a zaokrąglenia nie wypchnęły pustej drugiej strony. */
export const CSS_DRUKU = `
  @page { size: A4 portrait; margin: 12mm 14mm 11mm; }
  html, body { margin: 0; padding: 0; }
  .druk-arkusz {
    box-sizing: border-box; display: flex; flex-direction: column;
    background: #fff; color: ${DRUK.tusz};
    font-family: ${KROJ_DRUKU};
    font-size: 9.5pt; line-height: 1.38;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .druk-arkusz h1, .druk-arkusz h2, .druk-arkusz h3 { margin: 0; }
  .druk-tresc { flex: 1 0 auto; }
  .druk-arkusz tr, .druk-panel, .druk-arkusz footer { break-inside: avoid; }
  .druk-arkusz thead { display: table-header-group; }
  @media screen {
    html, body { background: #e8ebee; }
    .druk-arkusz {
      width: 210mm; min-height: 297mm; margin: 16px auto 32px; padding: 12mm 14mm 11mm;
      box-shadow: 0 1px 2px rgba(16, 24, 32, .10), 0 10px 30px rgba(16, 24, 32, .10);
    }
  }
  @media print {
    html, body { background: #fff; }
    .druk-arkusz { min-height: 270mm; }
  }
`

function adresFirmy(f: FirmaNaglowka): string {
  const miasto = [f.postalCode, f.city].filter(Boolean).join(' ')
  return [(f.address ?? '').trim().replace(/\s*\n\s*/g, ', '), miasto].filter(Boolean).join(', ')
}

/** Arkusz ze stopką na dole. Treść kartki to `children`. */
export function ArkuszDruku({ firma, jezyk = 'pl', children }: { firma: CompanySettings | null; jezyk?: Jezyk; children: ReactNode }) {
  return (
    <div className="druk-arkusz">
      <style>{CSS_DRUKU}</style>
      <div className="druk-tresc">{children}</div>
      <StopkaDruku firma={firma} jezyk={jezyk} />
    </div>
  )
}

export function StopkaDruku({ firma, jezyk }: { firma: CompanySettings | null; jezyk: Jezyk }) {
  const kontakt = firma
    ? [firma.name, adresFirmy(firma), firma.phone && `tel. ${firma.phone}`, firma.email].filter(Boolean)
    : []
  return (
    <footer data-testid="druk-stopka" style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '6mm',
      marginTop: '6mm', paddingTop: '2mm', borderTop: `0.5pt solid ${DRUK.linia}`,
      fontSize: '7.5pt', color: DRUK.szary, lineHeight: 1.45,
    }}>
      <div>{kontakt.join('  ·  ')}</div>
      <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
        <div>Wydrukowano{jezyk !== 'pl' ? ` / ${obcy('wydrukowano', jezyk)}` : ''} {chwilaWydruku()}</div>
        <div>Dokument wygenerowany w systemie PROTRIMA</div>
      </div>
    </footer>
  )
}

export const ETYKIETA: CSSProperties = {
  fontSize: '7.5pt', fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase',
  color: DRUK.szary,
}

/** Dane firmy potrzebne w nagłówku — ustawienia zakładu albo sprzedawca zapisany na WZ. */
export type FirmaNaglowka = Pick<CompanySettings, 'name'> & Partial<CompanySettings>

export function NaglowekDruku({ firma, klient, tytul, numer, dane, jezyk = 'pl', strona = 'nabywca' }: {
  firma: FirmaNaglowka | null
  klient: KlientWydruku
  /** Klucz tytułu — drukuje się po polsku, a pod spodem w języku klienta. */
  tytul: Klucz
  /** Numer dokumentu pod tytułem (WZ). */
  numer?: string
  /** Pary etykieta–wartość pod tytułem (np. „Stan na dzień”, „Waluta”). */
  dane: [Klucz, ReactNode][]
  jezyk?: Jezyk
  /** Jak nazwać stronę w ramce: nabywca (rozliczenia) albo odbiorca (WZ, stan magazynu). */
  strona?: 'nabywca' | 'odbiorca'
}) {
  const adres = firma ? adresFirmy(firma) : ''
  const kontakt = firma ? [firma.nip && `NIP ${firma.nip}`, firma.phone && `tel. ${firma.phone}`].filter(Boolean).join(', ') : ''
  return (
    <header style={{ marginBottom: '6mm' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    gap: '8mm', paddingBottom: '4mm', borderBottom: `0.75pt solid ${DRUK.liniaMocna}` }}>
        <LogoZakladu wysokosc={39} przyciete style={{ flex: 'none' }} />
        <div data-testid="druk-firma" style={{ lineHeight: 1.45, fontSize: '7.5pt', textAlign: 'right', color: '#374151' }}>
          {firma ? (
            <>
              <div style={{ fontWeight: 600 }}>{firma.name}</div>
              {adres && <div>{adres}</div>}
              {kontakt && <div>{kontakt}</div>}
            </>
          ) : null}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10mm', marginTop: '6mm' }}>
        <div data-testid="druk-nabywca" style={{
          border: `0.75pt solid ${DRUK.liniaMocna}`, padding: '3.4mm 4.2mm 3.6mm', lineHeight: 1.48, fontSize: '9pt',
        }}>
          <div style={{ fontSize: '7.5pt', color: DRUK.szary, marginBottom: '1mm' }}><Dw k={strona} j={jezyk} /></div>
          <div style={{ fontWeight: 600, fontSize: '10.5pt', textTransform: 'uppercase' }}>{klient.nazwa}</div>
          {klient.adres && <div style={{ whiteSpace: 'pre-line' }}>{klient.adres}</div>}
          {klient.nip && <div><Dw k="nip" j={jezyk} /> {klient.nip}</div>}
        </div>
        <div>
          <h1 style={{ margin: 0, fontSize: '14.25pt', fontWeight: 600, letterSpacing: '-.005em', lineHeight: 1.2 }}>
            {pl(tytul)}
            {jezyk !== 'pl' && <span data-drugi-jezyk={jezyk} style={{ ...DRUGI_JEZYK, display: 'block', fontSize: '9.75pt' }}>{obcy(tytul, jezyk)}</span>}
          </h1>
          {numer && <div data-testid="druk-numer" style={{ fontWeight: 600, fontSize: '10.5pt', marginTop: '.5mm' }}>{numer}</div>}
          <dl data-testid="druk-dane" style={{ margin: '2.6mm 0 0', fontSize: '8.25pt' }}>
            {dane.map(([etykieta, wartosc]) => (
              <div key={etykieta} style={{ display: 'flex', justifyContent: 'space-between', gap: '4mm', padding: '.9mm 0' }}>
                <dt><Dw k={etykieta} j={jezyk} /></dt>
                <dd style={{ margin: 0, fontWeight: 600, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                  {wartosc}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </header>
  )
}
