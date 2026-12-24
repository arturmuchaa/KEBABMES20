import { describe, it, expect } from 'vitest'
import {
  settlementOverlapsRange, chunkIntoPages, pageCount, buildPaySlipsDocument,
  basisLabel, basisTotal, basisUnit, dayEarning, sundayBonusTotal, saturdayBonusTotal,
  dayColumns, dayLines, totalDayLines, daysLayout,
} from './paySlipPrint'

const sample = (over: Record<string, unknown> = {}) => ({
  id: 'x',
  worker_name: 'Jan Kowalski',
  worker_role: 'WORKER_DEBONING',
  date_from: '2026-07-13',
  date_to: '2026-07-19',
  kg_total: 820,
  rate_per_kg: 2,
  gross_amount: 1640,
  net_amount: 1440,
  deductions: [{ id: 'd1', description: 'zaliczka', amount: 200 }],
  work_dates_detail: [{ work_date: '2026-07-13', kg: 120.5 }],
  ...over,
})

describe('settlementOverlapsRange — filtr zakresu dat druku zbiorczego', () => {
  const s = { date_from: '2026-07-13', date_to: '2026-07-19' }

  it('okres w całości w zakresie', () => {
    expect(settlementOverlapsRange(s, '2026-07-01', '2026-07-31')).toBe(true)
  })

  it('zahacza początkiem lub końcem (brzegi włącznie)', () => {
    expect(settlementOverlapsRange(s, '2026-07-19', '2026-07-25')).toBe(true)
    expect(settlementOverlapsRange(s, '2026-07-06', '2026-07-13')).toBe(true)
  })

  it('całkowicie poza zakresem', () => {
    expect(settlementOverlapsRange(s, '2026-07-20', '2026-07-26')).toBe(false)
    expect(settlementOverlapsRange(s, '2026-07-06', '2026-07-12')).toBe(false)
  })

  it('pusty zakres = bez filtra (pokaż wszystko)', () => {
    expect(settlementOverlapsRange(s, '', '')).toBe(true)
    expect(settlementOverlapsRange(s, '2026-07-01', '')).toBe(true)
    expect(settlementOverlapsRange(s, '', '2026-07-12')).toBe(false)
  })
})

describe('chunkIntoPages — podział pasków na strony A4 po 4 (2×2)', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i) }))

  it('1 pasek → 1 strona dopełniona trzema pustymi', () => {
    const pages = chunkIntoPages(items(1))
    expect(pages).toHaveLength(1)
    expect(pages[0]).toHaveLength(4)
    expect(pages[0].filter(x => x === null)).toHaveLength(3)
  })

  it('4 paski → 1 pełna strona bez pustych', () => {
    const pages = chunkIntoPages(items(4))
    expect(pages).toHaveLength(1)
    expect(pages[0].every(x => x !== null)).toBe(true)
  })

  it('5 pasków → 2 strony, druga z 3 pustymi', () => {
    const pages = chunkIntoPages(items(5))
    expect(pages).toHaveLength(2)
    expect(pages[1].filter(x => x === null)).toHaveLength(3)
  })

  it('12 pasków (typowa wypłata) → 3 pełne strony', () => {
    const pages = chunkIntoPages(items(12))
    expect(pages).toHaveLength(3)
    expect(pages.every(p => p.length === 4 && p.every(x => x !== null))).toBe(true)
  })

  it('0 pasków → 1 pusta strona (zachowanie dotychczasowego druku)', () => {
    const pages = chunkIntoPages([])
    expect(pages).toHaveLength(1)
    expect(pages[0]).toEqual([null, null, null, null])
  })

  it('kolejność zachowana wiersz po wierszu', () => {
    const pages = chunkIntoPages(items(6))
    expect(pages[0].map(x => (x ? x.id : null))).toEqual(['0', '1', '2', '3'])
    expect(pages[1].map(x => (x ? x.id : null))).toEqual(['4', '5', null, null])
  })
})

describe('buildPaySlipsDocument — dokument do druku', () => {
  it('kartka A4 POZIOMO, siatka 2×2 (297×210 mm)', () => {
    const html = buildPaySlipsDocument([sample()])
    expect(html).toContain('size: A4 landscape')
    expect(html).toContain('width:297mm')
    expect(html).toContain('height:210mm')
  })

  it('12 pasków → 3 kartki', () => {
    const html = buildPaySlipsDocument(Array.from({ length: 12 }, () => sample()))
    expect(html.match(/class="sheet"/g)).toHaveLength(3)
  })

  it('niepełna kartka ma puste komórki na dalsze paski', () => {
    const html = buildPaySlipsDocument([sample(), sample()])
    expect(html.match(/class="cell empty"/g)).toHaveLength(2)
  })

  it('dane pracownika i kwoty w formacie polskim', () => {
    const html = buildPaySlipsDocument([sample()])
    expect(html).toContain('Jan Kowalski')
    expect(html).toContain('Rozbiór')
    expect(html).toContain('1440,00 zł')    // do wypłaty (pl-PL nie grupuje 4 cyfr)
    expect(html).toContain('820,00 kg')     // suma kg
    expect(html).toContain('241,00 zł')     // zarobek dnia: 120,5 kg × 2 zł
    expect(html).toContain('zaliczka')      // potrącenie
  })

  it('kwoty 5-cyfrowe grupowane po polsku (spacja nierozdzielająca)', () => {
    const html = buildPaySlipsDocument([sample({ net_amount: 14400 })])
    expect(html).toContain('14 400,00 zł')
  })

  it('nazwiska ze znakami HTML nie rozbijają wydruku', () => {
    const html = buildPaySlipsDocument([sample({ worker_name: 'Jan <b>&</b> Syn' })])
    expect(html).not.toContain('<b>&</b> Syn')
    expect(html).toContain('Jan &lt;b&gt;&amp;&lt;/b&gt; Syn')
  })

  it('długie rozliczenie (>8 dni) łamie listę dni na dwie kolumny', () => {
    const days = Array.from({ length: 14 }, (_, i) => ({ work_date: `2026-07-${String(6 + i).padStart(2, '0')}`, kg: 100 }))
    const html = buildPaySlipsDocument([sample({ work_dates_detail: days })])
    expect(html).toContain('days-wrap split')
    expect(html.match(/<table class="days">/g)).toHaveLength(2)
    days.forEach(d => expect(html).toContain(d.work_date.slice(8) + '.07'))
  })

  it('krótkie rozliczenie zostaje w jednej kolumnie', () => {
    const days = Array.from({ length: 6 }, (_, i) => ({ work_date: `2026-07-1${i + 3}`, kg: 100 }))
    const html = buildPaySlipsDocument([sample({ work_dates_detail: days })])
    expect(html).not.toContain('days-wrap split')
    expect(html.match(/<table class="days">/g)).toHaveLength(1)
  })

  it('potrącenia na czerwono, kwota do wypłaty na zielono', () => {
    const html = buildPaySlipsDocument([sample()])
    expect(html).toContain('.minus{color:#c00000')
    expect(html).toContain('color:#166534')
    expect(html).toContain('print-color-adjust:exact')  // inaczej druk zignoruje kolory
  })

  it('kwoty nie łamią się do nowej linii (nowrap na liczbach)', () => {
    const html = buildPaySlipsDocument([sample()])
    expect(html).toContain('class="r bold nw">820,00 kg')
    expect(html).toContain('class="r bold nw">1640,00 zł')
    expect(html).toContain('td.r{width:1%}')
  })

  it('pasek bez rozpisanych dni i bez potrąceń nadal się generuje', () => {
    const html = buildPaySlipsDocument([sample({ work_dates_detail: [], deductions: [] })])
    expect(html).toContain('Jan Kowalski')
    expect(html).toContain('1440,00 zł')
  })
})

describe('pageCount — licznik kartek w stopce dialogu', () => {
  it('⌈n/4⌉, minimum 1', () => {
    expect(pageCount(0)).toBe(1)
    expect(pageCount(1)).toBe(1)
    expect(pageCount(4)).toBe(1)
    expect(pageCount(5)).toBe(2)
    expect(pageCount(12)).toBe(3)
    expect(pageCount(13)).toBe(4)
  })
})


// ─── Podstawa godzinowa i premia niedzielna ───────────────────

const hourly = (over: Record<string, unknown> = {}) => sample({
  worker_role: 'WORKER_GENERAL',
  basis: 'hours',
  kg_total: 0,
  rate_per_kg: 0,
  hours_total: 44,
  rate_per_hour: 25,
  sunday_hours: 0,
  sunday_bonus_per_hour: 0,
  gross_amount: 1100,
  net_amount: 1100,
  deductions: [],
  work_dates_detail: [{ work_date: '2026-08-03', hours: 9, sunday: false }],
  ...over,
})

describe('pasek godzinowy', () => {
  it('etykieta i jednostka idą za podstawą', () => {
    expect(basisLabel(hourly())).toBe('Przepracowane godziny')
    expect(basisUnit(hourly())).toBe('h')
    expect(basisTotal(hourly())).toBe(44)
  })

  it('zarobek dnia liczy się ze stawki godzinowej', () => {
    expect(dayEarning({ work_date: '2026-08-03', hours: 9 }, hourly())).toBe(225)
  })

  it('akord zostaje przy kilogramach', () => {
    const s = sample()
    expect(basisUnit(s)).toBe('kg')
    expect(basisTotal(s)).toBe(820)
    expect(dayEarning({ work_date: '2026-07-13', kg: 120.5 }, s)).toBe(241)
  })

  it('pasek godzinowy renderuje się z jednostką h', () => {
    const html = buildPaySlipsDocument([hourly()])
    expect(html).toContain('44,00 h')
    expect(html).toContain('Przepracowane godziny')
  })
})

describe('godziny od-do na pasku', () => {
  const zGodzinami = () => hourly({
    hours_total: 17,
    gross_amount: 425,
    net_amount: 425,
    work_dates_detail: [
      { work_date: '2026-08-03', hours: 8.5, sunday: false, time_from: '6:00', time_to: '14:30' },
      { work_date: '2026-08-04', hours: 8.5, sunday: false, time_from: '6:30', time_to: '15:00' },
    ],
  })

  it('pasek pokazuje od ktorej do ktorej i ile godzin', () => {
    const html = buildPaySlipsDocument([zGodzinami()])
    expect(html).toContain('6:00–14:30')
    expect(html).toContain('6:30–15:00')
    expect(html).toContain('8,50')
    expect(html).toContain('Godziny')
  })

  it('akord nie dostaje kolumny godzin', () => {
    const html = buildPaySlipsDocument([sample()])
    expect(html).not.toContain('Godziny')
  })
})

describe('premia niedzielna na pasku', () => {
  const zBonusem = () => hourly({
    sunday_hours: 8,
    sunday_bonus_per_hour: 5,
    work_dates_detail: [
      { work_date: '2026-08-03', hours: 9, sunday: false },
      { work_date: '2026-08-09', hours: 8, sunday: true },
    ],
  })

  it('dodatek liczy się tylko za godziny niedzielne', () => {
    const s = zBonusem()
    expect(dayEarning({ work_date: '2026-08-03', hours: 9, sunday: false }, s)).toBe(225)
    expect(dayEarning({ work_date: '2026-08-09', hours: 8, sunday: true }, s)).toBe(240)
  })

  it('suma premii to godziny niedzielne razy dodatek', () => {
    expect(sundayBonusTotal(zBonusem())).toBe(40)
    expect(sundayBonusTotal(hourly())).toBe(0)
    expect(sundayBonusTotal(sample())).toBe(0)
  })

  it('pasek pokazuje wiersz premii tylko gdy jest', () => {
    expect(buildPaySlipsDocument([zBonusem()])).toContain('niedziela 8 h × 5 zł')
    expect(buildPaySlipsDocument([hourly()])).not.toContain('niedziela')
  })
})


describe('uznanie na pasku', () => {
  it('uznanie ma plus, potrącenie minus', () => {
    const html = buildPaySlipsDocument([sample({
      deductions: [
        { id: 'd1', description: 'zaliczka', amount: 100, kind: 'deduction' },
        { id: 'c1', description: 'dodatek', amount: 50, kind: 'credit' },
      ],
    })])
    expect(html).toContain('− 100,00 zł')
    expect(html).toContain('+ 50,00 zł')
  })

  it('uznanie ma własny kolor w druku', () => {
    const html = buildPaySlipsDocument([sample()])
    expect(html).toContain('.plus{color:#166534')
  })

  it('brak kind czyta się jako potrącenie (stare paski)', () => {
    const html = buildPaySlipsDocument([sample({
      deductions: [{ id: 'd1', description: 'zaliczka', amount: 100 }],
    })])
    expect(html).toContain('− 100,00 zł')
    expect(html).not.toContain('+ 100,00 zł')
  })
})


describe('premia sobotnia i dniówka na pasku', () => {
  it('sobota liczy się osobno od niedzieli', () => {
    const s = hourly({
      saturday_hours: 8, saturday_bonus_per_hour: 4,
      sunday_hours: 8, sunday_bonus_per_hour: 6,
    })
    expect(saturdayBonusTotal(s)).toBe(32)
    expect(sundayBonusTotal(s)).toBe(48)
    expect(dayEarning({ hours: 8, saturday: true }, s)).toBe(8 * (25 + 4))
    expect(dayEarning({ hours: 8, sunday: true }, s)).toBe(8 * (25 + 6))
    expect(dayEarning({ hours: 8 }, s)).toBe(8 * 25)
  })

  it('pasek pokazuje osobny wiersz soboty', () => {
    const html = buildPaySlipsDocument([hourly({
      saturday_hours: 8, saturday_bonus_per_hour: 4,
    })])
    expect(html).toContain('sobota 8 h × 4 zł')
  })

  it('dniówka: jednostka „dni", zarobek z rate_per_day', () => {
    const s = sample({
      worker_role: 'WORKER_GENERAL', basis: 'daily',
      kg_total: 0, rate_per_kg: 0, days_total: 3, rate_per_day: 150,
      gross_amount: 450, net_amount: 450, deductions: [],
      work_dates_detail: [{ work_date: '2026-08-03', days: 1 }],
    })
    expect(basisLabel(s)).toBe('Dni obecności')
    expect(basisUnit(s)).toBe('dni')
    expect(basisTotal(s)).toBe(3)
    expect(dayEarning({ days: 1 }, s)).toBe(150)
    const html = buildPaySlipsDocument([s])
    expect(html).toContain('3,00 dni')
  })
})


describe('pasek godzinowy: bez zarobku, obie zmiany widoczne', () => {
  const dwieZmiany = () => hourly({
    hours_total: 11,
    work_dates_detail: [{
      work_date: '2026-08-09', hours: 11, sunday: true,
      time_from: '6:00', time_to: '15:00',
      shifts: ['6:00–15:00', '18:00–20:00'],
    }],
  })

  it('nie drukuje kolumny Zarobek przy godzinach', () => {
    const html = buildPaySlipsDocument([hourly({
      work_dates_detail: [{ work_date: '2026-08-03', hours: 9, time_from: '6:00', time_to: '15:00' }],
    })])
    expect(html).not.toContain('Zarobek')
  })

  it('akord dalej pokazuje zarobek dnia', () => {
    expect(buildPaySlipsDocument([sample()])).toContain('Zarobek')
  })

  it('obie zmiany dnia jedna pod drugą', () => {
    const html = buildPaySlipsDocument([dwieZmiany()])
    expect(html).toContain('6:00–15:00')
    expect(html).toContain('18:00–20:00')
  })

  it('suma godzin dnia liczy obie zmiany', () => {
    const html = buildPaySlipsDocument([dwieZmiany()])
    expect(html).toContain('11,00')
  })
})


describe('pasek dniówkowy: tylko data i zarobek', () => {
  const daily = () => sample({
    worker_role: 'WORKER_GENERAL', basis: 'daily',
    kg_total: 0, rate_per_kg: 0, days_total: 6, rate_per_day: 175,
    gross_amount: 1050, net_amount: 1050, deductions: [],
    work_dates_detail: [
      { work_date: '2026-08-03', days: 1 },
      { work_date: '2026-08-04', days: 1 },
    ],
  })

  it('kolumna z liczbą dni wypada — jedynka przy każdym dniu to szum', () => {
    const html = buildPaySlipsDocument([daily()])
    expect(html).not.toContain('<th class="r">dni</th>')
    expect(html).not.toContain('>1,00<')
  })

  it('zostaje data i zarobek dnia', () => {
    const html = buildPaySlipsDocument([daily()])
    expect(html).toContain('Zarobek')
    expect(html).toContain('175,00 zł')
  })

  it('podsumowanie dalej podaje liczbę dni', () => {
    const html = buildPaySlipsDocument([daily()])
    expect(html).toContain('Dni obecności')
    expect(html).toContain('6,00 dni')
  })
})


describe('wiersz premii mieści się w jednej linii', () => {
  const zPremia = () => hourly({
    saturday_hours: 10, saturday_bonus_per_hour: 5,
    sunday_hours: 8, sunday_bonus_per_hour: 6,
  })

  it('bez „w tym" i bez zbędnych groszy', () => {
    const html = buildPaySlipsDocument([zPremia()])
    expect(html).toContain('sobota 10 h × 5 zł')
    expect(html).toContain('niedziela 8 h × 6 zł')
    expect(html).not.toContain('w tym sobota')
    expect(html).not.toContain('10,00 h × 5,00 zł')
  })

  it('ułamkowe godziny i stawki nadal czytelne', () => {
    const html = buildPaySlipsDocument([hourly({
      saturday_hours: 7.5, saturday_bonus_per_hour: 4.5,
    })])
    expect(html).toContain('sobota 7,5 h × 4,5 zł')
  })
})

describe('gęstość listy dni liczona w LINIACH, nie w dniach', () => {
  /** Tydzień Artura 3–9.08.2026 (prod): 7 dni, z czego 6 po dwie zmiany.
   *  Dni jest 7, ale wierszy na wydruku 13 — po tym pasek przestawał się
   *  mieścić w komórce 148,5×105 mm i był ucinany przez overflow:hidden. */
  const arturDni = [
    { work_date: '2026-08-03', hours: 10,  shifts: ['7:30–15:00', '16:30–19:00'] },
    { work_date: '2026-08-04', hours: 9.5, shifts: ['7:30–15:00', '18:00–20:00'] },
    { work_date: '2026-08-05', hours: 9.5, shifts: ['7:30–15:00', '19:00–21:00'] },
    { work_date: '2026-08-06', hours: 8.5, shifts: ['7:30–15:00', '21:00–22:00'] },
    { work_date: '2026-08-07', hours: 8.5, shifts: ['7:30–15:00', '21:00–22:00'] },
    { work_date: '2026-08-08', hours: 8,   shifts: ['7:00–15:00'], saturday: true },
    { work_date: '2026-08-09', hours: 8,   shifts: ['6:00–11:00', '19:30–22:30'], sunday: true },
  ]
  const artur = () => hourly({ hours_total: 62, work_dates_detail: arturDni })

  it('dzień z dwiema zmianami to dwie linie', () => {
    expect(dayLines({ shifts: ['7:30–15:00', '16:30–19:00'] }, true)).toBe(2)
    expect(dayLines({ shifts: ['7:00–15:00'] }, true)).toBe(1)
    expect(totalDayLines(arturDni, true)).toBe(13)
  })

  it('bez kolumny godzin dzień zawsze zajmuje jedną linię', () => {
    expect(dayLines({ shifts: ['7:30–15:00', '16:30–19:00'] }, false)).toBe(1)
    expect(totalDayLines(arturDni, false)).toBe(7)
  })

  it('tydzień z dwiema zmianami wchodzi w tryb zagęszczony, nie dwukolumnowy', () => {
    expect(daysLayout(arturDni, true)).toBe('compact')
    const html = buildPaySlipsDocument([artur()])
    expect(html).toContain('days-wrap compact')
    expect(html).not.toContain('days-wrap split')
  })

  it('tryb zagęszczony NIE gubi godzin — po to jest pasek', () => {
    const html = buildPaySlipsDocument([artur()])
    expect(html).toContain('16:30–19:00')
    expect(html).toContain('19:30–22:30')
    expect(html).toContain('Godziny')
  })

  it('zwykły tydzień bez drugich zmian zostaje w trybie luźnym', () => {
    const dni = arturDni.map(d => ({ ...d, shifts: [d.shifts[0]] }))
    expect(daysLayout(dni, true)).toBe('plain')
    expect(buildPaySlipsDocument([hourly({ work_dates_detail: dni })]))
      .not.toContain('days-wrap compact')
  })

  const miesiac = (dwieZmiany = 0) => Array.from({ length: 31 }, (_, i) => ({ work_date: `2026-12-${String(i + 1).padStart(2, '0')}`, hours: 8.5,
    shifts: i < dwieZmiany ? ['6:00–14:30', '18:00–20:00'] : ['6:00–14:30'] }))
  const godzinowy = (dni: any[]) => sample({ worker_role: 'WORKER_GENERAL', basis: 'hours', work_dates_detail: dni })

  it('miesiąc idzie na szeroki pasek i nie gubi żadnego dnia ani godzin', () => {
    expect(daysLayout(miesiac(), true)).toBe('wide')
    const html = buildPaySlipsDocument([godzinowy(miesiac(6))])
    expect(html).toContain('class="cell wide"')
    miesiac().forEach(d => expect(html).toContain(d.work_date.slice(8) + '.12'))
    expect(html.match(/6:00–14:30/g)).toHaveLength(31); expect(html.match(/18:00–20:00/g)).toHaveLength(6)
  })

  it('dużo zaliczek: nadmiar w jednym wierszu z prawdziwą sumą', () => {
    const deductions = [...Array.from({ length: 11 }, (_, i) => ({ description: `Z${i}`, amount: 100, kind: 'deduction' })), { description: 'D', amount: 50, kind: 'credit' }]
    const html = buildPaySlipsDocument([sample({ deductions })])
    expect(html).toContain('Pozostałe (5)'); expect(html).toContain('− 350,00 zł'); expect(html).toContain('Z6'); expect(html).not.toContain('>Z7<')
  })

  it('kolumny trzymają kolejność dni', () => {
    const cols = dayColumns(miesiac(6), true)
    expect(cols.length).toBeGreaterThan(2); expect(cols.flat().map(d => d.work_date)).toEqual(miesiac().map(d => d.work_date))
  })

  it('szeroki pasek zajmuje cały rząd: 3 zwykłe i 1 szeroki to 2 kartki, 2 zwykłe i 1 szeroki to jedna', () => {
    const w = godzinowy(miesiac())
    expect(pageCount([sample(), w, sample()])).toBe(1); expect(pageCount([w, sample(), sample(), sample()])).toBe(2)
    const html = buildPaySlipsDocument([w, sample(), sample()])
    expect(html.match(/class="sheet"/g)).toHaveLength(1); expect(html).not.toContain('cell empty')
  })

  it('akord z 12 dniami (bez zmian) dalej dzieli się na dwie kolumny', () => {
    const dni = Array.from({ length: 12 }, (_, i) => ({ work_date: `2026-07-${13 + i}`, kg: 100 }))
    expect(daysLayout(dni, false)).toBe('split')
  })
})
