/**
 * paySlipPrint.ts — czysta logika i HTML wydruku pasków wypłat
 * (src/pages/office/PayrollPage.tsx). Kartka A4 POZIOMO, 4 paski w siatce
 * 2×2 — każdy pasek 148,5×105 mm, czyli szeroki: dane pracownika u góry,
 * dni pracy po lewej, rozliczenie po prawej. Wydzielone, żeby dało się to
 * testować bez renderowania React i bez okna wydruku.
 */

export const SLIPS_PER_PAGE = 4

/**
 * Gęstość listy dni liczy się w LINIACH WYDRUKU, nie w dniach: dzień
 * z powrotem po południu (7:30–15:00, potem 18:00–20:00) zajmuje dwa wiersze.
 * Tydzień z sześcioma takimi dniami to 7 dni, ale 13 linii — po dniach mieścił
 * się w progu, a po wydrukowaniu wychodził poza komórkę 148,5×105 mm i był
 * ucinany przez overflow:hidden (pasek ARTUR-a za 3–9.08.2026).
 */
const COMPACT_THRESHOLD_LINES = 8
/** Bez kolumny godzin: dwie kolumny po 7 dni mieszczą się w zwykłym pasku. */
const SPLIT_MAX_LINES = 14
/** Miejsce na dni pod nagłówkiem tabeli i wysokość wiersza w drobniejszym kroju [mm]. */
const DAYS_HEIGHT_MM = 52
/** Tyle wierszy podsumowania mieści się nad kwotą; dalsze potrącenia idą razem w ostatnim. */
const MAX_SUM_ROWS = 10
const compactMm = (d: any, withShift: boolean) => 1.26 + 3.3 * dayLines(d, withShift)

/** Wszystkie zmiany dnia, jedna pod drugą — powrót po południu (6–15,
 *  potem 18–20) to dwa osobne wiersze, nie jeden. */
function shiftLines(d: any): string[] {
  const list: string[] = d?.shifts ?? []
  if (list.length) return list
  return d?.time_from ? [`${d.time_from}–${d.time_to || '…'}`] : []
}

/** Ile wierszy wydruku zajmie ten dzień. Bez kolumny godzin zawsze jeden. */
export function dayLines(d: any, withShift: boolean): number {
  return withShift ? Math.max(1, shiftLines(d).length) : 1
}

export function totalDayLines(days: any[], withShift: boolean): number {
  return days.reduce((n, d) => n + dayLines(d, withShift), 0)
}

/**
 * Który wariant listy dni zmieści się w komórce paska:
 *  • plain   — luźny, do 8 linii;
 *  • compact — jedna kolumna drobniejszym pismem, do 14 linii. Godziny ZOSTAJĄ:
 *              pracownik z dwiema zmianami dziennie właśnie po to bierze pasek,
 *              żeby sprawdzić, od której do której pracował;
 *  • split   — dwie kolumny (data + wartość) dla akordu i dniówki do 14 dni;
 *  • wide    — rozliczenie miesięczne (24.12.2026): pasek na całą szerokość kartki,
 *              czyli dwa pola siatki. Dni idą w kolumnach obok siebie i niczego
 *              nie gubią: zostaje dzień tygodnia i godziny od–do.
 */
export function daysLayout(days: any[], withShift: boolean): 'plain' | 'compact' | 'split' | 'wide' {
  const lines = totalDayLines(days, withShift)
  if (lines <= COMPACT_THRESHOLD_LINES) return 'plain'
  if (!withShift) return lines <= SPLIT_MAX_LINES ? 'split' : 'wide'
  return days.reduce((mm, d) => mm + compactMm(d, true), 0) <= DAYS_HEIGHT_MM ? 'compact' : 'wide'
}

/** Dni w kolumnach szerokiego paska: po kolei, każda do pełnej wysokości. */
export function dayColumns<T>(days: T[], withShift: boolean): T[][] {
  const cols: T[][] = [[]]
  let mm = 0
  for (const d of days) {
    const h = compactMm(d, withShift)
    if (mm + h > DAYS_HEIGHT_MM && cols[cols.length - 1].length) { cols.push([]); mm = 0 }
    cols[cols.length - 1].push(d); mm += h
  }
  return cols
}

/** Czas pracy „od–do” widać tylko przy rozliczeniu godzinowym. */
const hasShifts = (s: any) => basisOf(s) === 'hours' && (s?.work_dates_detail ?? []).some((d: any) => d.time_from || (d.shifts ?? []).length)
export const isWideSlip = (s: any): boolean => !!s && daysLayout(s.work_dates_detail ?? [], hasShifts(s)) === 'wide'

export const ROLE_LABEL: Record<string, string> = {
  WORKER_DEBONING: 'Rozbiór', WORKER_PRODUCTION: 'Produkcja', WORKER_GENERAL: 'Ogólny',
}

export interface SettlementRange {
  date_from: string
  date_to: string
}

/** Okres rozliczenia zahacza o zakres [from, to] (brzegi włącznie).
 * Pusty koniec zakresu = brak ograniczenia z tej strony. */
export function settlementOverlapsRange(s: SettlementRange, from: string, to: string): boolean {
  if (to && s.date_from > to) return false
  if (from && s.date_to < from) return false
  return true
}

/** Podział na strony po 4, ostatnia dopełniona `null` (puste komórki 2×2).
 * Pusta lista → jedna pusta strona (tak drukował dotychczasowy kod). */
export function chunkIntoPages<T>(items: T[]): (T | null)[][] {
  const pages: (T | null)[][] = []
  for (let i = 0; i < Math.max(1, items.length); i += SLIPS_PER_PAGE) {
    const chunk: (T | null)[] = items.slice(i, i + SLIPS_PER_PAGE)
    while (chunk.length < SLIPS_PER_PAGE) chunk.push(null)
    pages.push(chunk)
  }
  return pages
}

/** Miejsca na kartkach: najpierw zwykłe paski, potem szerokie, każdy w swoim rzędzie.
 *  `undefined` = pole zajęte przez szeroki pasek obok. */
function slots(items: any[]): any[] {
  const zwykle: any[] = items.filter(s => !isWideSlip(s))
  const szerokie = items.filter(isWideSlip)
  if (szerokie.length && zwykle.length % 2) zwykle.push(null)
  return [...zwykle, ...szerokie.flatMap(s => [s, undefined])]
}

/** Liczba kartek A4 (min 1): dla samej liczby zwykłych pasków albo dla listy rozliczeń. */
export function pageCount(n: number | any[]): number {
  return Math.max(1, Math.ceil((typeof n === 'number' ? n : slots(n).length) / SLIPS_PER_PAGE))
}

// ─── Formatowanie ─────────────────────────────────────────────

/** Nazwiska i opisy potrąceń trafiają wprost do HTML — muszą być escapowane. */
function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function num(v: unknown): string {
  return Number(v ?? 0).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** Liczba bez zbędnych groszy: 10 → „10", 7,5 → „7,5". Wiersz premii musi
 *  zmieścić się w jednej linii wąskiej kolumny paska. */
function numShort(v: unknown): string {
  return Number(v ?? 0).toLocaleString('pl-PL', { maximumFractionDigits: 2 })
}

function fmtDate(d: string, opts: Intl.DateTimeFormatOptions): string {
  return new Date(d + 'T12:00:00').toLocaleDateString('pl-PL', opts)
}

export function kgLabel(role: string): string {
  if (role?.includes('DEBONING')) return 'Pobrana ćwiartka'
  if (role?.includes('PRODUCTION')) return 'Wyprodukowane'
  return 'Przepracowane kg'
}

/** Podstawa rozliczenia: kilogramy (akord) albo godziny (pracownicy ogólni). */
export function basisOf(s: any): 'kg' | 'hours' | 'daily' {
  const b = s?.basis ?? 'kg'
  return b === 'hours' ? 'hours' : b === 'daily' ? 'daily' : 'kg'
}

export function basisLabel(s: any): string {
  const b = basisOf(s)
  if (b === 'hours') return 'Przepracowane godziny'
  if (b === 'daily') return 'Dni obecności'
  return kgLabel(s?.worker_role ?? '')
}

export function basisUnit(s: any): string {
  const b = basisOf(s)
  return b === 'hours' ? 'h' : b === 'daily' ? 'dni' : 'kg'
}

export function basisTotal(s: any): number {
  const b = basisOf(s)
  if (b === 'hours') return Number(s?.hours_total ?? 0)
  if (b === 'daily') return Number(s?.days_total ?? 0)
  return Number(s?.kg_total ?? 0)
}

export function dayAmount(d: any, s: any): number {
  const b = basisOf(s)
  if (b === 'hours') return Number(d?.hours ?? 0)
  if (b === 'daily') return Number(d?.days ?? 0)
  return Number(d?.kg ?? 0)
}

/** Premie weekendowe doliczają się WYŁĄCZNIE do godzin z danego dnia. */
export function dayEarning(d: any, s: any): number {
  const b = basisOf(s)
  if (b === 'daily') return Number(d?.days ?? 0) * Number(s?.rate_per_day ?? 0)
  if (b !== 'hours') return Number(d?.kg ?? 0) * Number(s?.rate_per_kg ?? 0)
  const bonus = d?.sunday
    ? Number(s?.sunday_bonus_per_hour ?? 0)
    : d?.saturday ? Number(s?.saturday_bonus_per_hour ?? 0) : 0
  return Number(d?.hours ?? 0) * (Number(s?.rate_per_hour ?? 0) + bonus)
}

/** Kwota samej premii niedzielnej na całym rozliczeniu (0 gdy nie dotyczy). */
export function sundayBonusTotal(s: any): number {
  if (basisOf(s) !== 'hours') return 0
  return Number(s?.sunday_hours ?? 0) * Number(s?.sunday_bonus_per_hour ?? 0)
}

/** Kwota samej premii sobotniej (0 gdy nie dotyczy). */
export function saturdayBonusTotal(s: any): number {
  if (basisOf(s) !== 'hours') return 0
  return Number(s?.saturday_hours ?? 0) * Number(s?.saturday_bonus_per_hour ?? 0)
}

// ─── Pojedynczy pasek (komórka siatki 2×2, 148,5×105 mm) ──────

function paySlipHtml(s: any | null): string {
  if (!s) {
    return `<div class="cell empty"><div class="empty-mark">— miejsce na kolejny pasek —</div></div>`
  }
  const role = s.worker_role ?? ''
  const label = basisLabel(s)
  const unit = basisUnit(s)
  const days: any[] = s.work_dates_detail ?? []
  const wszystkie: any[] = s.deductions ?? []
  // Kilka zaliczek w miesiącu nie może wypchnąć kwoty do wypłaty poza pasek.
  const stale = 2 + (saturdayBonusTotal(s) > 0 ? 1 : 0) + (sundayBonusTotal(s) > 0 ? 1 : 0)
  const miejsca = MAX_SUM_ROWS - stale
  const reszta = wszystkie.length > miejsca ? wszystkie.slice(miejsca - 1) : []
  const saldo = reszta.reduce((x, d) => x + (d.kind === 'credit' ? 1 : -1) * Number(d.amount ?? 0), 0)
  const deducts: any[] = reszta.length
    ? [...wszystkie.slice(0, miejsca - 1), { description: `Pozostałe (${reszta.length})`, amount: Math.abs(saldo), kind: saldo > 0 ? 'credit' : 'deduction' }]
    : wszystkie
  const wierszy = stale + deducts.length
  const gesto = wierszy > 6 ? ' ciasno' : wierszy > 5 ? ' gesto' : ''

  // Przy podstawie godzinowej pracownik musi widzieć, OD KTÓREJ DO KTÓREJ
  // pracował — sama suma nie pozwala mu sprawdzić dnia. Kolumna dochodzi
  // tylko tam, gdzie ma sens (akord jej nie ma).
  const hourly = basisOf(s) === 'hours'
  const daily = basisOf(s) === 'daily'
  const withShift = hasShifts(s)

  // Stawka ukryta na pasku, ale używamy jej do policzenia zarobku per dzień.
  // Wariant listy dni MUSI być wybrany po withShift — bez kolumny godzin dzień
  // z dwiema zmianami zajmuje jedną linię, a nie dwie.
  const layout = daysLayout(days, withShift)
  const split = layout === 'split'
  const compact = layout === 'compact'
  const wide = layout === 'wide'
  const cols = wide ? dayColumns(days, withShift) : []
  // W dwóch kolumnach brakuje miejsca na nazwę dnia tygodnia — sama data.
  const dateFmt: Intl.DateTimeFormatOptions = split || cols.length > 4
    ? { day: '2-digit', month: '2-digit' }
    : { weekday: 'short', day: '2-digit', month: '2-digit' }

  const shiftCell = (d: any) => {
    const lines = shiftLines(d)
    return lines.length
      ? lines.map(l => `<div class="nw">${esc(l)}</div>`).join('')
      : '—'
  }

  // Kolumny zależą od podstawy:
  //  • godziny — bez „Zarobek" (stawkę zna tylko szef), zostaje czas pracy;
  //  • dniówka — bez liczby dni (jedynka przy każdym dniu to szum), zostaje
  //    data i kwota;
  //  • akord — bez zmian: kilogramy i zarobek.
  const dayRow = (d: any) => split
    ? `<tr><td class="nw">${esc(fmtDate(d.work_date, dateFmt))}</td><td class="r nw">${num(dayAmount(d, s))}</td></tr>`
    : `<tr>
      <td class="nw">${esc(fmtDate(d.work_date, dateFmt))}${d.sunday ? ' *' : ''}</td>
      ${withShift ? `<td>${shiftCell(d)}</td>` : ''}
      ${daily ? '' : `<td class="r nw">${num(dayAmount(d, s))}</td>`}
      ${hourly ? '' : `<td class="r nw">${num(dayEarning(d, s))} zł</td>`}
    </tr>`
  const daysHead = split
    ? `<tr><th>Dzień</th><th class="r">${esc(unit)}</th></tr>`
    : `<tr><th>Dzień</th>${withShift ? '<th>Godziny</th>' : ''}${daily ? '' : `<th class="r">${esc(unit)}</th>`}${hourly ? '' : '<th class="r">Zarobek</th>'}</tr>`
  const daysTable = (rows: any[]) => `<table class="days">
      <thead>${daysHead}</thead>
      <tbody>${rows.map(dayRow).join('')}</tbody>
    </table>`

  // W trybie dwukolumnowym godzin nie ma, więc każdy dzień to jedna linia
  // i podział po połowie dni daje kolumny równej wysokości.
  const half = Math.ceil(days.length / 2)
  const daysBlock = days.length === 0
    ? `<div class="no-days">Rozliczenie zbiorcze za okres</div>`
    : wide
      ? `<div class="days-wrap compact${cols.length > 4 ? ' waskie' : ''}" style="grid-template-columns:repeat(${Math.max(3, cols.length)},1fr)">${cols.map(daysTable).join('')}</div>`
    : split
      ? `<div class="days-wrap split">${daysTable(days.slice(0, half))}${daysTable(days.slice(half))}</div>`
      : `<div class="days-wrap${compact ? ' compact' : ''}">${daysTable(days)}</div>`

  // Uznanie to odwrotność potrącenia — na pasku musi być widać kierunek,
  // inaczej pracownik czyta dodatek jako kolejne obcięcie.
  const deductRows = deducts.map(d => d.kind === 'credit'
    ? `<tr>
      <td class="lbl">${esc(d.description)}</td>
      <td class="r plus">+ ${num(d.amount)} zł</td>
    </tr>`
    : `<tr>
      <td class="lbl">${esc(d.description)}</td>
      <td class="r minus">− ${num(d.amount)} zł</td>
    </tr>`).join('')

  return `<div class="cell${wide ? ' wide' : ''}${gesto}">
    <div class="head">
      <div>
        <div class="kicker">Pasek wypłaty</div>
        <div class="name">${esc(s.worker_name)}</div>
        <div class="role">${esc(ROLE_LABEL[role] ?? role)}</div>
      </div>
      <div class="period">
        <div class="period-lbl">Okres rozliczenia</div>
        <div class="period-val">${esc(fmtDate(s.date_from, { day: 'numeric', month: 'short' }))} – ${esc(fmtDate(s.date_to, { day: 'numeric', month: 'short', year: 'numeric' }))}</div>
      </div>
    </div>

    <div class="body${split ? ' wide-days' : wide ? ' full' : ''}">
      <div class="col-days">${daysBlock}</div>
      <div class="col-sum">
        <table class="sum">
          <tr><td class="lbl">${esc(label)}</td><td class="r bold nw">${num(basisTotal(s))} ${esc(unit)}</td></tr>
          ${saturdayBonusTotal(s) > 0 ? `<tr><td class="lbl nw">sobota ${numShort(s.saturday_hours)} h \u00d7 ${numShort(s.saturday_bonus_per_hour)} zł</td><td class="r nw">+ ${num(saturdayBonusTotal(s))} zł</td></tr>` : ''}
          ${sundayBonusTotal(s) > 0 ? `<tr><td class="lbl nw">niedziela ${numShort(s.sunday_hours)} h \u00d7 ${numShort(s.sunday_bonus_per_hour)} zł</td><td class="r nw">+ ${num(sundayBonusTotal(s))} zł</td></tr>` : ''}
          <tr><td class="lbl">Wynagrodzenie</td><td class="r bold nw">${num(s.gross_amount)} zł</td></tr>
          ${deductRows}
        </table>
        <div class="net">
          <span class="net-lbl">Do wypłaty</span>
          <span class="net-val">${num(s.net_amount)} zł</span>
        </div>
      </div>
    </div>

    <div class="sigs">
      <div class="sig">Podpis pracodawcy</div>
      <div class="sig">Podpis pracownika</div>
    </div>
  </div>`
}

// ─── Dokument: N pasków → kartki A4 poziomo, po 4 (2×2) ───────

/** Klucz w sessionStorage, którym PayrollPage przekazuje paski stronie wydruku. */
export const KLUCZ_PASKOW = 'paski-do-druku'

/**
 * Style dokumentu pasków — wspólne dla wydruku w przeglądarce (osobny dokument)
 * i dla strony `/office/wyplaty/druk` renderowanej wewnątrz aplikacji.
 */
export const PASKI_CSS = `
  @page { size: A4 landscape; margin: 0; }
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Arial,Helvetica,sans-serif;color:#171717;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}

  /* A4 poziomo = 297×210 mm; 2×2 → każdy pasek 148,5×105 mm (szeroki) */
  .sheet{width:297mm;height:210mm;display:grid;
    grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;page-break-after:always}
  .sheet:last-child{page-break-after:auto}
  .cell{border:1px dashed #999;padding:7mm 8mm;display:flex;flex-direction:column;overflow:hidden;font-size:12px;line-height:1.35}
  .cell.wide{grid-column:span 2}
  .cell.empty{align-items:center;justify-content:center;color:#bbb;font-size:10px;font-style:italic}
  .empty-mark{transform:rotate(-12deg);opacity:.5}

  /* Nagłówek: kto i za jaki okres */
  .head{display:flex;justify-content:space-between;align-items:flex-start;
    border-bottom:2px solid #171717;padding-bottom:2.5mm;margin-bottom:3.5mm}
  .kicker{font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:#666;margin-bottom:.8mm}
  .name{font-size:19px;font-weight:900;line-height:1.1}
  .role{font-size:11px;color:#555;margin-top:.6mm}
  .period{text-align:right}
  .period-lbl{font-size:9px;letter-spacing:.1em;text-transform:uppercase;color:#666}
  .period-val{font-size:12.5px;font-weight:700;margin-top:.8mm;white-space:nowrap}

  /* Środek: dni pracy | rozliczenie */
  .body{flex:1;display:grid;grid-template-columns:1.15fr 1fr;gap:7mm;min-height:0}
  .body.wide-days{grid-template-columns:1.3fr 1fr;gap:6mm}
  .body.full{grid-template-columns:1fr 66mm;gap:9mm}
  .cell.wide .days-wrap{gap:7mm}
  .cell.wide .days-wrap.waskie{gap:3.5mm}
  .days-wrap.compact.waskie .days td{font-size:9.5px}
  .days-wrap.waskie td+td,.days-wrap.waskie th+th{padding-left:1.5mm}
  .col-days{min-width:0;overflow:hidden}
  .col-sum{display:flex;flex-direction:column;justify-content:flex-start}
  .days-wrap{display:grid;grid-template-columns:1fr;gap:4mm;align-items:start}
  .days-wrap.split{grid-template-columns:1fr 1fr}

  table{width:100%;border-collapse:collapse}
  td,th{padding:1.5mm 0;vertical-align:baseline}
  td+td,th+th{padding-left:3mm}   /* kolumny nie mogą się sklejać */
  .r{text-align:right;font-variant-numeric:tabular-nums}
  .nw{white-space:nowrap}
  /* Kwota trzyma się w jednej linii — przy ciasnocie łamie się etykieta,
     nigdy liczba (dlatego kolumna z liczbą kurczy się do treści). */
  td.r{width:1%}
  .lbl{color:#555}
  .bold{font-weight:700}
  .minus{color:#c00000;font-weight:700;white-space:nowrap}
  .plus{color:#166534;font-weight:700;white-space:nowrap}

  .days th{font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:#666;
    text-align:left;border-bottom:1px solid #bbb;padding-bottom:1.2mm}
  .days th.r{text-align:right}
  .days td{font-size:12px;border-bottom:1px solid #e8e8e8}
  .days.split td,.days-wrap.split .days td{font-size:11px}
  /* Tryb zagęszczony: tydzień z drugimi zmianami to ~13 linii i przy luźnym
     kroju wychodził poza komórkę. Zbite interlinie na SAMYCH zmianach —
     data i liczba godzin zostają czytelne. */
  .days-wrap.compact .days th{font-size:8.5px;padding-bottom:.7mm}
  .days-wrap.compact .days td{font-size:10.5px;padding-top:.5mm;padding-bottom:.5mm;line-height:1.15}
  .days-wrap.compact .days td .nw+.nw{margin-top:.2mm}
  .no-days{font-size:11px;color:#888;font-style:italic;padding-top:2mm}

  .sum td{font-size:12.5px;border-bottom:1px solid #e8e8e8}

  .cell.gesto .sum td{font-size:11px;padding-top:.8mm;padding-bottom:.8mm}
  .cell.ciasno .sum td{font-size:10px;padding-top:.3mm;padding-bottom:.3mm}

  /* Kwota do wypłaty — najważniejsza liczba na pasku */
  .net{margin-top:4mm;border:2.5px solid #166534;padding:3mm 3.5mm;color:#166534;
    display:flex;justify-content:space-between;align-items:baseline;gap:3mm}
  .net-lbl{font-size:10px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;white-space:nowrap}
  .net-val{font-size:21px;font-weight:900;font-variant-numeric:tabular-nums;white-space:nowrap}

  .cell.ciasno .net{margin-top:2mm;padding:1.5mm 3mm}
  .cell.ciasno .net-val{font-size:18px}

  .sigs{display:grid;grid-template-columns:1fr 1fr;gap:10mm;margin-top:auto;padding-top:7mm}
  .sig{border-top:1px solid #333;padding-top:1.2mm;font-size:9px;color:#666;text-align:center}
  /* Pasek sterowania — znika przy druku, nie brudzi dokumentu. */
  .pasek{position:sticky;top:0;z-index:99;display:flex;gap:8px;align-items:center;
    padding:8px 12px;background:#fff;border-bottom:1px solid #d8dee6}
  .pasek button{height:38px;padding:0 16px;border-radius:8px;font-weight:700;cursor:pointer;
    font-family:inherit;font-size:14px}
  .pasek .wroc{border:1px solid #d8dee6;background:#fff;color:#0f172a}
  .pasek .druk{border:none;background:#2563eb;color:#fff}
  @media print{.pasek{display:none!important}}
`

/** Same kartki z paskami, bez opakowania HTML — do osadzenia w aplikacji. */
export function buildPaySlipsSheets(items: any[]): string {
  return chunkIntoPages(slots(items))
    .map(p => `<div class="sheet">${p.filter(s => s !== undefined).map(paySlipHtml).join('')}</div>`)
    .join('')
}

export function buildPaySlipsDocument(items: any[]): string {
  const sheets = buildPaySlipsSheets(items)

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Paski wyp\u0142aty</title>
<style>${PASKI_CSS}</style></head><body>
<div class="pasek">
  <button type="button" class="wroc" onclick="history.back()">&larr; Wr\u00f3\u0107</button>
  <button type="button" class="druk" onclick="window.print()">Drukuj</button>
</div>
${sheets}
<script>
// Auto-druk tylko w przegl\u0105darce. W oknie desktopowym (Tauri) window.print()
// z JavaScriptu nic nie robi \u2014 operator ma przycisk powy\u017cej albo Ctrl+P,
// a przede wszystkim ma jak WR\u00d3CI\u0106: bez tego paska aplikacja
// przechodzi\u0142a pod adres blob i jedynym wyj\u015bciem by\u0142o zamkni\u0119cie MES-a.
if (!('__TAURI_INTERNALS__' in window)) { window.onload = function(){ window.print() } }
</script>
</body></html>`
}
