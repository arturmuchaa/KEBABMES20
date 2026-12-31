import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import { OdcinekWz, RamkaTejWz, useSaldoWz } from '@/features/rozliczenia/OdcinekWz'
import { DRUK, KROJ_DRUKU, NaglowekDruku } from '@/features/rozliczenia/NaglowekDruku'
import { Dw, jezykKlienta, obcy, pl, type Klucz } from '@/features/rozliczenia/jezykDruku'
import { dataPl } from '@/features/rozliczenia/druk'
import { WzDoc, WzLine, type WydrukWz } from '@/lib/api'
import { fmtDatePl } from '@/lib/utils'
import { buildHdiRows } from './hdiRows'
import { pozycjeWydruku } from '@/features/wz/pozycjeWydruku'
import { bezPowtorzonychSlow, nazwaBezWagi } from '@/features/wz/nazwaWyrobu'
import { maVat, podsumowanieVat } from '@/features/wz/wzVat'

/** Dane dokumentu do renderu — pełny WzDoc z API albo szkic z formularza
 *  (przed wystawieniem; wtedy number/seller mogą być puste). */
export type WzDocData = {
  /** Zbiorczo / wszystkie pozycje i nazwy wpisane przez biuro. */
  wydruk?: WydrukWz | null
  number?: string
  place?: string
  issued_date?: string
  release_date?: string
  seller?: { name?: string; address?: string; nip?: string }
  buyer_name?: string
  buyer_address?: string
  buyer_nip?: string
  valued: boolean
  lines: WzLine[]
  total_value?: number
  currency?: string
  eur_rate?: number | null
  /** 'WM' = wewnętrzny WZ podziału wysyłki (Task 3) — niesie CAŁĄ przesyłkę,
   *  także część spoza faktury. */
  doc_series?: string
  /** Czy ten WM naprawdę ukrywa część spoza faktury (wysyłka Z PODZIAŁEM).
   *  Liczy backend po istnieniu WZ dla klienta. Tylko wtedy wydruk niesie
   *  pasek ostrzegawczy — przy całości na fakturę WM nie ukrywa niczego
   *  i wolno go dać klientowi (właściciel, 22.09.2026). */
  ukrywa_czesc_poza_faktura?: boolean
  /** Identyfikator dokumentu — po nim blok rozrachunków pyta backend
   *  o zaległości kontrahenta. Nieobecny na szkicu (dokument jeszcze
   *  nie istnieje), więc blok się wtedy nie rysuje. */
  id?: string
  /** Zakup pracownika potrącany z wypłaty — nie płaci gotówką. */
  z_wyplaty?: boolean
  /** Tylko WM: numer zamówienia i auto (wzór 1, właściciel 25.12.2026). */
  order_no?: string | null
  vehicle_plate?: string | null
}

export function asWzDocData(doc: WzDoc): WzDocData { return doc }

// Kwoty po polsku: 2 128,00 (jak na fakturze Subiekt), nie 2128.00.
// Spacja tysięcy także w liczbach 4-cyfrowych (pl-PL jej tam nie stawia): „8 520,00”, nie „8520,00”.
const fmt = (n: number | null | undefined) =>
  (n ?? 0).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/^(-?\d)(\d{3})(?=,)/, '$1\u00a0$2')
/** Kilogramy i ilości: „3 160”, „2 040,5” — bez zbędnych zer. */
const fmtKg3 = (n: number | null | undefined) =>
  Number(n ?? 0).toLocaleString('pl-PL', { maximumFractionDigits: 3 }).replace(/^(-?\d)(\d{3})(?=,|$)/, '$1\u00a0$2')
const curSymbol = (c?: string) => (c || 'PLN').toUpperCase() === 'EUR' ? '€' : 'zł'

const lineValue = (l: WzLine) => {
  if (l.value != null) return l.value
  const base = (l.total_kg ?? 0) > 0 ? Number(l.total_kg) : l.qty
  return base * (l.price ?? 0)
}


// Arkusz A4 przy marginesie 5 mm (@page niżej) minus zapas na zaokrąglenia.
const PAGE_H_PX = 287 /* mm */ / 25.4 * 96 - 8
const PAGE_W_PX = 756
const MIN_SCALE = 0.6   // niżej druk byłby nieczytelny — wtedy 2 strony w pełnym rozmiarze
const MIN_SCALE_WM = 0.75   // WM czyta się na hali, więc szybciej przechodzi na drugą kartkę

/** „Zmieść na jednej stronie": treść wyższa od A4 jest skalowana (jak „fit to
 *  page" w drukarce), a arkusz poszerzany o tyle samo, żeby dalej zajmował całą
 *  szerokość kartki. Wysokość zewnętrznego boksu ustawiamy na PRZESKALOWANĄ —
 *  inaczej Chrome dalej łamie stronę po nieskalowanym układzie i wypluwa
 *  pustą drugą kartkę. */
function useFitOnePage(minSkala: number, ...deps: unknown[]) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const o = outer.current, i = inner.current
    if (!o || !i) return
    const ustaw = (skala: number) => {
      i.style.transformOrigin = 'top left'
      i.style.transform = skala < 1 ? `scale(${skala})` : 'none'
      i.style.width = `${PAGE_W_PX / skala}px`
      i.style.minHeight = `${PAGE_H_PX / skala}px`
      o.style.height = skala < 1 ? `${Math.ceil(i.scrollHeight * skala)}px` : ''
      o.style.overflow = skala < 1 ? 'hidden' : ''
    }
    ustaw(1)
    const naturalna = i.scrollHeight
    // Za długi na jedną kartkę zostaje w pełnym rozmiarze i łamie się na strony. Przycięcie
    // skali do minimum ucinało dół: pozycje i podpisy znikały z wydruku (25.12.2026).
    if (naturalna > PAGE_H_PX + 1 && PAGE_H_PX / naturalna >= minSkala) ustaw(PAGE_H_PX / naturalna)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return { outer, inner }
}

const th: CSSProperties = { fontSize: '7.5pt', fontWeight: 600, lineHeight: 1.3, padding: '0 0 7px 10px', borderBottom: `0.75pt solid ${DRUK.liniaMocna}`, verticalAlign: 'bottom', textAlign: 'right' }
const td: CSSProperties = { padding: '9px 0 9px 10px', borderBottom: '0.75pt solid #d9dde2', textAlign: 'right', whiteSpace: 'nowrap', verticalAlign: 'baseline', fontVariantNumeric: 'tabular-nums' }
const suma: CSSProperties = { ...td, borderBottom: 0, fontWeight: 600, fontSize: '9.4pt', paddingTop: 11 }
const lewa: CSSProperties = { textAlign: 'left', paddingLeft: 0 }

/** Arkusz dokumentu WZ — wspólny dla podglądu (modal), strony wydruku i PDF.
 *  Wzór wybrany przez właściciela 24.12.2026: odbiorca w ramce, spokojna lista
 *  towarów (sztuki i kilogramy pogrubione), na dole odcinek z saldem.
 *  Pozycje z wagą (total_kg) mają cenę ZA KG. */
export function WzDocumentView({ doc: dane, draft, bezCen }: { doc: WzDocData; draft?: boolean
  /** Dla kontroli weterynaryjnej: bez cen, zapłaty i salda klienta. */
  bezCen?: boolean }) {
  // WM ma zawsze same ilości (właściciel 28.12.2026), także zakup pracownika i stare WM z cenami.
  const wm = dane.doc_series === 'WM'
  const doc = bezCen || wm ? { ...dane, valued: false } : dane
  // Odcinka nie ma na szkicu (nie jedzie do klienta) ani na WM (dokument
  // magazynowy, nie do zapłaty).
  const saldo = useSaldoWz(!draft && !bezCen && doc.id && !wm ? String(doc.id) : null)
  const j = jezykKlienta(saldo?.klient.jezyk, doc.buyer_nip)

  const hasKg = doc.lines.some(l => (l.total_kg ?? 0) > 0)
  // Tabela SCALA pozycje o tej samej nazwie/jm/cenie (np. „Kości z kurczaka"
  // z trzech partii = jedna pozycja z sumą kg) — rozbicie na partie daje
  // sekcja HDI pod spodem. Dane dokumentu zostają per partia.
  // Zbiorczo wg mięsa czy wszystkie pozycje i pod jaką nazwą — wybiera biuro
  // (właściciel 24.12.2026); inna cena zostaje osobną pozycją.
  const mergedLines = pozycjeWydruku(doc.lines, doc.wydruk).wiersze

  // WM (i wersja dla weterynarii): pod nazwą partie, a przy kilku — ile sztuk z każdej. Surowiec ma swoją tabelę partii niżej.
  const partie = mergedLines.map(l => (wm || bezCen ? partiePozycji(doc.lines, l) : ''))
  const zPartiami = partie.some(Boolean)

  const maWageSzt = mergedLines.some(l => (l.kg_per_unit ?? 0) > 0)
  const pokazVat = doc.valued && maVat(doc.lines)
  const vat = podsumowanieVat(mergedLines)
  const sym = curSymbol(doc.currency)
  const zl = (n: number | null | undefined) => `${fmt(n)}\u00a0${sym}`
  const isEur = (doc.currency || 'PLN').toUpperCase() === 'EUR'
  const totalKg = doc.lines.reduce((s, l) => s + Number(l.total_kg ?? 0), 0)
  const totalValue = doc.total_value ?? doc.lines.reduce((s, l) => s + lineValue(l), 0)
  // Sumę ilości podajemy tylko przy jednej jednostce — sztuk z kilogramami się nie dodaje.
  const jednostki = new Set(mergedLines.map(l => jm(l.unit)))
  // Sztuk kebabu nie sumujemy też z towarem bez wagi (jogurt).
  const bezWagi = mergedLines.filter(l => !((l.total_kg ?? 0) > 0)).length
  const sumaIlosci = jednostki.size === 1 && (bezWagi === 0 || bezWagi === mergedLines.length)
    ? `${fmtKg3(mergedLines.reduce((s, l) => s + Number(l.qty), 0))}\u00a0${[...jednostki][0]}` : ''

  const kolumny: [Klucz, number][] = [
    ...(maWageSzt ? [['d_waga_szt', 84] as [Klucz, number]] : []),
    ['d_ilosc', 82],
    // Gdy wszystko jest wydane na kilogramy, „Ilość” to już kilogramy — bez drugiej takiej samej kolumny.
    ...(hasKg && mergedLines.some(l => l.unit !== 'kg') ? [['d_razem_kg', 88] as [Klucz, number]] : []),
    ...(doc.valued ? [[hasKg ? 'd_cena_kg' : 'd_cena', 82] as [Klucz, number]] : []),
    ...(pokazVat ? [['d_vat', 46] as [Klucz, number]] : []),
    ...(doc.valued ? [['d_wartosc', 98] as [Klucz, number]] : []),
  ]
  const termin = saldo?.wz.pozycje.find(p => p.ten_dokument)?.termin
  const wystawiono = [doc.place, fmtDatePl(doc.issued_date)].filter(Boolean).join(', ')
  const gotowka = `${pl('d_gotowka')}${j === 'pl' ? '' : ` / ${obcy('d_gotowka', j)}`}`
  const fit = useFitOnePage(wm ? MIN_SCALE_WM : MIN_SCALE, doc, saldo)

  return (
    <div className="wz mx-auto" style={{ width: PAGE_W_PX, background: '#fff', color: DRUK.tusz, fontFamily: KROJ_DRUKU, fontSize: '8.6pt', lineHeight: 1.4 }}>
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 5mm; }
          html, body { margin: 0; background: #fff !important; }
        }
        .wz, .wz * {
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
      `}</style>
      <div ref={fit.outer}>
      <div ref={fit.inner} style={{ width: PAGE_W_PX, minHeight: PAGE_H_PX, display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: '24px 40px 18px', flex: 1, display: 'flex', flexDirection: 'column' }}>
        {/* WM ma własny tytuł (właściciel 25.12.2026), ale dalej bez czerwonego paska
            „nie wydawać klientowi” (14.11.2026). */}
        <NaglowekDruku jezyk={j} strona="odbiorca" tytul={wm ? 'd_wm' : 'd_wz'} numer={doc.number || (draft ? '—' : '')}
          firma={doc.seller?.name ? { name: doc.seller.name, address: doc.seller.address, nip: doc.seller.nip } : null}
          klient={{ nazwa: doc.buyer_name || (draft ? '—' : ''), adres: doc.buyer_address ?? '', nip: doc.buyer_nip ?? '' }}
          dane={wm ? [
            ['p_data', fmtDatePl(doc.release_date || doc.issued_date) || '—'],
            ...(doc.order_no ? [['m_zamowienie', doc.order_no] as [Klucz, string]] : []),
            ...(doc.vehicle_plate ? [['m_auto', doc.vehicle_plate] as [Klucz, string]] : []),
          ] : [
            ['k_data_wyst', wystawiono || '—'], ['p_data', fmtDatePl(doc.release_date) || '—'],
            // Za WZ klient płaci zawsze gotówką (właściciel 24.12.2026); WM nie jest do zapłaty.
            ...(bezCen ? [] : [['d_zaplata', gotowka] as [Klucz, string]]),
            ...(termin ? [['d_termin', dataPl(termin)] as [Klucz, string]] : []),
          ]} />

        <table data-testid="wz-pozycje" style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', marginTop: 4 }}>
          <colgroup><col style={{ width: 28 }} /><col />{kolumny.map(([k, w]) => <col key={k} style={{ width: w }} />)}</colgroup>
          <thead><tr>
            <th style={{ ...th, ...lewa }}>{pl('s_lp')}</th>
            <th style={{ ...th, ...lewa }}><Dw k={zPartiami ? 'm_towar' : 'd_towar'} j={j} pod /></th>
            {kolumny.map(([k]) => <th key={k} style={th}><Dw k={k} j={j} pod /></th>)}
          </tr></thead>
          <tbody>
            {mergedLines.map((l, i) => {
              // Czarna linia pod ostatnią pozycją oddziela sumę.
              const kd: CSSProperties = i === mergedLines.length - 1 ? { ...td, borderBottom: `0.75pt solid ${DRUK.liniaMocna}` } : td
              const kom: Partial<Record<Klucz, string>> = {
                d_waga_szt: (l.kg_per_unit ?? 0) > 0 ? `${fmtKg3(l.kg_per_unit)}\u00a0kg` : '',
                d_ilosc: `${fmtKg3(l.qty)}\u00a0${jm(l.unit)}`,
                d_razem_kg: (l.total_kg ?? 0) > 0 ? `${fmtKg3(l.total_kg)}\u00a0kg` : '—',
                d_cena_kg: (l.total_kg ?? 0) > 0 ? zl(l.price) : `${zl(l.price)}/${jm(l.unit)}`, d_cena: zl(l.price),
                d_vat: `${Number(l.vat_rate ?? 0)}%`, d_wartosc: zl(lineValue(l)),
              }
              return (
                <tr key={i} style={{ breakInside: 'avoid' }}>
                  <td style={{ ...kd, ...lewa, color: DRUK.szary }}>{i + 1}</td>
                  {/* Nazwa bez powtórzonego słowa (dokumenty sprzed poprawki mają
                      „KEBAB YAPRAK YAPRAK" w bazie) i bez wagi, która ma swoją kolumnę. */}
                  <td style={{ ...kd, ...lewa, whiteSpace: 'normal', textTransform: 'uppercase', fontWeight: 600, fontSize: '9pt' }}>
                    <NazwaPozycji n={l.nazwa} dwujezyczna={l.zbiorcza} />
                    {partie[i] && <div data-testid="wm-partia" style={{ fontWeight: 400, fontSize: '7.9pt', color: DRUK.szary, textTransform: 'none' }}><Dw k="m_partia" j={j} /> {partie[i]}</div>}
                    {l.wlasnosc_klienta && <div style={{ fontWeight: 400, fontSize: '7.9pt', color: DRUK.szary, textTransform: 'none' }}><Dw k="m_wlasnosc" j={j} /></div>}</td>
                  {kolumny.map(([k]) => (
                    <td key={k} style={k === 'd_ilosc' || k === 'd_razem_kg' ? { ...kd, fontWeight: 600, fontSize: '9pt' } : kd}>{kom[k]}</td>
                  ))}
                </tr>
              )
            })}
            {!mergedLines.length && (
              <tr><td colSpan={2 + kolumny.length} style={{ ...td, textAlign: 'center', color: DRUK.szary }}>Brak pozycji</td></tr>
            )}
          </tbody>
          {mergedLines.length > 0 && (
            <tfoot style={{ display: 'table-row-group' }}><tr style={{ breakInside: 'avoid' }}>
              <td colSpan={2} style={{ ...suma, ...lewa }}><Dw k="razem" j={j} /></td>
              {kolumny.map(([k]) => (
                <td key={k} style={suma}>{k === 'd_ilosc' ? sumaIlosci : k === 'd_razem_kg' ? `${fmtKg3(totalKg)}\u00a0kg` : k === 'd_wartosc' ? zl(totalValue) : ''}</td>
              ))}
            </tr></tfoot>
          )}
        </table>

        {(pokazVat || (doc.valued && isEur && !!doc.eur_rate)) && (
          <div style={{ alignSelf: 'flex-end', minWidth: 300, marginTop: 8, fontVariantNumeric: 'tabular-nums' }}>
            {pokazVat && <>
              {vat.wiersze.map(w => (
                <div key={w.stawka} style={wierszVat}><span><Dw k="d_vat" j={j} /> {w.stawka}% (<Dw k="d_netto" j={j} /> {zl(w.netto)})</span><span>{zl(w.vat)}</span></div>
              ))}
              <div style={{ ...wierszVat, fontWeight: 600, fontSize: '10.5pt', borderTop: `0.75pt solid ${DRUK.liniaMocna}`, marginTop: 3, paddingTop: 6 }}>
                <span><Dw k="d_brutto" j={j} /></span><span>{zl(vat.brutto)}</span></div>
            </>}
            {isEur && doc.eur_rate ? <div style={{ fontSize: '7.5pt', color: DRUK.szary, textAlign: 'right', marginTop: 4 }}>
              Kurs NBP (tab. A): <span style={{ whiteSpace: 'nowrap' }}>1 EUR = {Number(doc.eur_rate).toFixed(4).replace('.', ',')} PLN</span></div> : null}
          </div>
        )}

        <TabelaHdi lines={doc.lines} />
      </div>
      {saldo ? <OdcinekWz z={saldo} j={j} />
        : saldo === null && doc.valued && !wm && !draft && doc.id && !doc.z_wyplaty && <RamkaTejWz n={pokazVat ? vat.brutto : totalValue} waluta={isEur ? 'EUR' : 'PLN'} j={j} />}
        {/* ── Miejsce na pieczątkę i podpis (właściciel 14.11.2026: więcej miejsca;
            25.12.2026: na samym dole, pod kwotami) ── */}
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${wm ? 3 : 2}, 1fr)`, gap: wm ? '9mm' : '10mm', padding: '0 40px 20px', breakInside: 'avoid', fontSize: '7.9pt' }}>
          {(wm ? [['wystawiajacy', 'm_wydal'], ['kierowca', 'p_kierowca'], ['odbiorca', 'm_odebral']] as const
            : [['wystawiajacy', 'd_wydal'], ['odbiorca', 'd_odebral']] as const).map(([id, k]) => (
            <div key={id}>
              <div data-testid={`pole-podpisu-${id}`} style={{ height: 96 }} />
              <div style={{ borderTop: `0.75pt solid ${DRUK.liniaMocna}`, paddingTop: 5 }}><Dw k={k} j={j} pod /></div>
            </div>
          ))}
        </div>
      </div>
      </div>
    </div>
  )
}

/** „Kebab mrożony kurczak / Frozen kebab chicken” — polski pogrubiony, angielski pod spodem („udo/filet” zostaje w polskiej nazwie). */
function NazwaPozycji({ n, dwujezyczna }: { n: string; dwujezyczna: boolean }) {
  if (!dwujezyczna) return <>{n}</>
  const [polska, ...reszta] = n.split(/\s*\/\s*(?=[A-Z])/)
  return <>{polska.trim()}{reszta.length > 0 && <div style={{ fontWeight: 400, fontSize: '7.9pt', color: DRUK.szary, textTransform: 'none' }}>{reszta.join('/').trim()}</div>}</>
}

/** „221226 901” albo „221226 901 (18 szt.), 231226 904 (12 szt.)” — partie wyrobu z tej pozycji wydruku. */
function partiePozycji(lines: WzLine[], l: { klucz: string; kg_per_unit?: number | null; zbiorcza?: boolean }) {
  const ile = new Map<string, number>()
  for (const x of lines) {
    if (x.stock_type !== 'fg' || !x.batch_no) continue
    // Pozycja zbiorcza łączy kilka wag pod nazwą z faktury, więc wagi nie porównujemy.
    if (l.zbiorcza ? (x.invoice_name || x.nazwa_zbiorcza) !== l.klucz
      : Number(x.kg_per_unit ?? 0) !== Number(l.kg_per_unit ?? 0) || nazwaBezWagi(bezPowtorzonychSlow(x.name), x.kg_per_unit) !== l.klucz) continue
    ile.set(x.batch_no, (ile.get(x.batch_no) ?? 0) + Number(x.qty))
  }
  return [...ile].map(([b, q]) => (ile.size > 1 ? `${b}\u00a0(${fmtKg3(q)}\u00a0szt.)` : b)).join(', ')
}

const wierszVat: CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 24, padding: '2px 0' }
/** „szt" z bazy → „szt." na papierze; pozostałe jednostki bez zmian. */
const jm = (u: string | undefined) => (u === 'szt' ? 'szt.' : u || '')

/** Identyfikacja partii surowca (HDI) — tylko pozycje surowcowe; sprzedaż
 *  wyrobu (kebab) ma osobny, pełny HDI. Grupami towaru, w grupie partie od
 *  najstarszej, jedna partia = jedna linia (reguły i testy: hdiRows.ts). */
function TabelaHdi({ lines }: { lines: WzLine[] }) {
  const wiersze = buildHdiRows(lines)
  if (!wiersze.length) return null
  const sumKg = wiersze.reduce((s, l) => s + Number(l.total_kg ?? 0), 0)
  const sumPoj = wiersze.reduce((s, l) => s + Number(l.containers ?? 0), 0)
  const h: CSSProperties = { ...th, fontSize: '6.6pt', padding: '3px 5px', textAlign: 'center', whiteSpace: 'nowrap' }
  const c: CSSProperties = { padding: '2.5px 5px', borderBottom: '0.75pt solid #d9dde2', whiteSpace: 'nowrap', textAlign: 'center', fontVariantNumeric: 'tabular-nums' }
  const data = (d?: string | null) => (d ? fmtDatePl(d) : '—')
  return (
    <div style={{ marginTop: 18 }}>
      <div style={{ fontWeight: 600, marginBottom: 5 }}>Identyfikacja partii surowca (HDI)</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '7pt', lineHeight: 1.35 }}>
        <thead><tr>
          {['Lp.', 'Nazwa towaru', 'Partia', 'Masa netto [kg]', 'Data uboju', 'Data produkcji', 'Data ważności', 'Temp. przech.', 'Pojemniki*'].map((n, i) => (
            <th key={n} style={i === 1 ? { ...h, textAlign: 'left' } : h}>{n}</th>
          ))}
        </tr></thead>
        <tbody>
          {wiersze.map((l, i) => (
            <tr key={i}>
              <td style={c}>{i + 1}</td>
              <td style={{ ...c, textAlign: 'left', textTransform: 'uppercase' }}>{l.name}</td>
              <td style={{ ...c, fontWeight: 600 }}>{l.batch_no}</td>
              <td style={c}>{fmtKg3(l.total_kg)}</td>
              <td style={c}>{data(l.slaughter_date)}</td>
              <td style={c}>{data(l.production_date)}</td>
              <td style={c}>{data(l.expiry_date)}</td>
              <td style={c}>0–4°C</td>
              <td style={c}>{(l.containers ?? 0) > 0 ? l.containers : '—'}</td>
            </tr>
          ))}
          <tr style={{ fontWeight: 600 }}>
            <td colSpan={3} style={{ ...c, textAlign: 'right', borderBottom: 0 }}>Razem</td>
            <td style={{ ...c, borderBottom: 0 }}>{fmtKg3(sumKg)}</td>
            <td colSpan={4} />
            <td style={{ ...c, borderBottom: 0 }}>{sumPoj > 0 ? sumPoj : '—'}</td>
          </tr>
        </tbody>
      </table>
      <div style={{ marginTop: 3, fontSize: '6.8pt', color: DRUK.szary, lineHeight: 1.35 }}>
        * Liczba pojemników orientacyjna — prosimy o weryfikację podczas załadunku. Wiążąca jest masa netto [kg].
        <br />Zakład pod stałym nadzorem weterynaryjnym, posiada system HACCP. Dokument stanowi handlową identyfikację partii wydanego surowca.
      </div>
    </div>
  )
}
