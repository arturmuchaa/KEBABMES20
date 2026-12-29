/**
 * Skład słupka na etykiecie: ile kilogramów z której partii.
 *
 * Mięso każdego pracownika jest zważone z partią, więc program wie, ile z danej
 * partii nie ma jeszcze etykiety. Do 1.0.112 cała waga słupka szła na partię
 * zaznaczoną na ekranie, nawet gdy leżała w nim końcówka poprzedniej.
 *
 * Rozbiór NIE nadaje numeru PP: słupek jedzie do masowni z numerami partii
 * i kilogramami, a PP powstaje dopiero przy masowaniu.
 */
import type { LotPick } from './meatPallet'

/** Pełny słupek z rozbioru: równo tyle, bez tolerancji (właściciel 25.12.2026). */
export const CEL_SLUPKA_KG = 200
/** Luz na ŁĄCZENIU partii, nie na wadze słupka: suma ważeń pracowników różni się
 *  od wagi gotowego słupka, a rozbiór nie może się przez to zatrzymać. Ten sam
 *  limit ma serwer (`BULK_TOL_KG`), łącznie na całą partię. */
export const LUZ_PARTII_KG = 2

export interface SkladSlupka {
  lots: LotPick[]
  /** Kilogramy na wadze, których nikt nie zważył na rozbiorze. */
  brakKg: number
  /** Waga na etykietę, zawsze równa sumie partii. */
  kg: number
}

const r1 = (n: number) => Math.round(n * 10) / 10
const bezSkory = (nr: string) => /-BS$/i.test(nr)

/** `kgBezEtykiety` liczy serwer, także dla partii już zakończonych: to właśnie
 *  ich końcówki wchodzą do pierwszego słupka z następnej partii. */
export function bezEtykiety(
  stan: { lotNo: string; kgBezEtykiety?: number | null; expiryDate?: string | null }[],
): LotPick[] {
  return stan
    .map(m => ({ lotNo: m.lotNo, exp: m.expiryDate || '9999', kg: r1(Number(m.kgBezEtykiety ?? 0)) }))
    .filter(m => m.kg > LUZ_PARTII_KG)
    .sort((a, b) => a.exp.localeCompare(b.exp) || a.lotNo.localeCompare(b.lotNo, 'pl', { numeric: true }))
    .map(({ lotNo, kg }) => ({ lotNo, kg }))
}

function zlicz(netKg: number, partia: string, pula: LotPick[], luz = LUZ_PARTII_KG): SkladSlupka {
  const net = r1(netKg)
  const lots: LotPick[] = []
  let brak = net
  for (const l of pula) {
    const kg = r1(Math.min(brak, l.kg))
    if (kg <= 0.05) continue
    lots.push({ lotNo: l.lotNo, kg })
    brak = r1(brak - kg)
  }
  if (brak > 0 && brak <= luz && lots.length) {
    const cel = lots.find(l => l.lotNo === partia) ?? lots[lots.length - 1]
    cel.kg = r1(cel.kg + brak)
    brak = 0
  }
  return { lots, brakKg: brak, kg: net }
}

const tenSamRodzaj = (l: LotPick, partia: string) => bezSkory(l.lotNo) === bezSkory(partia)

/** Reszty partii, których ćwiartka jest już rozebrana. To one po cichu wchodziły
 *  w nową partię, więc muszą wejść w całości do najbliższego słupka. */
export function resztyStarych(wolne: readonly LotPick[], wRozbiorze: readonly string[], zwolnione: readonly string[] = []): LotPick[] {
  return wolne.filter(l => !wRozbiorze.includes(l.lotNo.replace(/-BS$/i, '')) && !zwolnione.includes(l.lotNo))
}

/** Reszta czeka, a mięsa starcza już na pełny słupek: pora go zrobić, zanim
 *  kolejny pracownik zważy mięso. Zwraca partię, która daje świeże mięso (JEDNA,
 *  najlepiej zaznaczona), albo '' gdy trzeba jeszcze czekać. */
export function partiaLaczonego(wolne: readonly LotPick[], reszty: readonly LotPick[], wybrana = ''): string {
  const stara = (l: LotPick) => reszty.some(r => r.lotNo === l.lotNo)
  for (const r of reszty) {
    const pula = wolne.filter(l => tenSamRodzaj(l, r.lotNo))
    const zReszt = pula.filter(stara).reduce((s, l) => s + l.kg, 0)
    const swieza = pula.filter(l => !stara(l) && r1(zReszt + l.kg) >= CEL_SLUPKA_KG)
      .sort((a, b) => Number(b.lotNo === wybrana) - Number(a.lotNo === wybrana) || b.kg - a.kg)[0]
    if (swieza) return swieza.lotNo
    if (r1(zReszt) >= CEL_SLUPKA_KG) return pula.filter(stara).slice(-1)[0].lotNo
  }
  return ''
}

/** Kolejność: reszty zakończonych partii, potem partia z ekranu. Partia, która ma
 *  jeszcze ćwiartkę w systemie, NIE dokłada się do cudzego słupka: jej końcówka
 *  czeka i wchodzi raz, w całości (właściciel 29.12.2026: jeden słupek łączony na
 *  przejściu, 28.12 zrobiły się cztery). Luz też wtedy nie działa, bo brakujące
 *  kilogramy przyszłyby z pojemników obok. Koniec zmiany zbiera wszystko. */
export function ulozSlupek(netKg: number, partia: string, wolne: readonly LotPick[], reszty: readonly LotPick[] = [], koniec = false): SkladSlupka | null {
  if (!partia || !(netKg > 0)) return null
  const jestReszta = (l: LotPick) => l.lotNo !== partia && reszty.some(r => r.lotNo === l.lotNo)
  const pula = wolne.filter(l => tenSamRodzaj(l, partia))
  const rownolegle = pula.filter(l => l.lotNo !== partia && !jestReszta(l))
  return zlicz(netKg, partia, [...pula.filter(jestReszta), ...pula.filter(l => l.lotNo === partia), ...(koniec ? rownolegle : [])],
    rownolegle.length && !koniec ? 0 : LUZ_PARTII_KG)
}

export type StanSlupka = 'pusto' | 'za-malo' | 'rowno' | 'za-duzo' | 'koncowka'

/** Co stoi na wadze wobec pełnego słupka. Mniej niż 200 kg dostaje etykietę tylko
 *  na koniec zmiany i tylko jako całe mięso, które zostało. */
export function stanSlupka(netKg: number, partia: string, wolne: readonly LotPick[], koniec = false): StanSlupka {
  const net = r1(netKg)
  if (!partia || net <= 0) return 'pusto'
  if (net === CEL_SLUPKA_KG) return 'rowno'
  if (net > CEL_SLUPKA_KG) return 'za-duzo'
  if (!koniec) return 'za-malo'
  const razem = r1(wolne.filter(l => tenSamRodzaj(l, partia)).reduce((s, l) => s + l.kg, 0))
  return razem > 0 && Math.abs(razem - net) <= LUZ_PARTII_KG + 1e-6 ? 'koncowka' : 'za-malo'
}


/** Popraw kilogramy końcówki; różnicę bierze partia z ekranu. Null = nie ma z czego. */
export function zmienKg(s: SkladSlupka, lotNo: string, o: number, partia: string, wolne: readonly LotPick[]): SkladSlupka | null {
  const ile = (nr: string) => s.lots.find(l => l.lotNo === nr)?.kg ?? 0
  const nowe = new Map([...s.lots.map(l => [l.lotNo, l.kg] as const), [lotNo, r1(ile(lotNo) + o)] as const,
    [partia, r1(ile(partia) - o)] as const])
  for (const [nr, kg] of nowe) {
    if (kg < 0 || kg > (wolne.find(l => l.lotNo === nr)?.kg ?? 0) + (nr === partia ? LUZ_PARTII_KG : 0) + 0.05) return null
  }
  const kolejnosc = [...wolne.map(l => l.lotNo).filter(n => n !== partia), partia]
  return { ...s, lots: kolejnosc.filter(n => (nowe.get(n) ?? 0) > 0.05).map(n => ({ lotNo: n, kg: nowe.get(n)! })) }
}
