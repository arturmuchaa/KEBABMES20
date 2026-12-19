/**
 * Stałe masowni potwierdzone przez halę (2026-08-27).
 */

/**
 * Masownice hali: `cap` to wsad STANDARDOWY, `max` to granica, powyżej której
 * maszyna już nie miesza.
 *
 * Na ekranie pokazujemy wyłącznie `cap`. Wypisany zapas zrobiłby z siebie
 * normę — operator widzi 200 i 600, a o granicy dowiaduje się dopiero wtedy,
 * gdy w nią uderzy, bo wtedy musi wiedzieć, ile zdjąć.
 */
export const MACHINES: { id: 1 | 2 | 3; cap: number; max: number }[] = [
  { id: 1, cap: 200, max: 250 },
  { id: 2, cap: 200, max: 250 },
  { id: 3, cap: 600, max: 700 },
]

export const maszyna = (id: number) => MACHINES.find(m => m.id === id) ?? null

/** O ile wolno przekroczyć dany wsad nominalny — `max` minus standard tej
 *  maszyny. Używane przy ważeniu przypraw, gdzie maszyny jeszcze nie ma. */
export function zapasNadNominalem(cap: number): number {
  const m = MACHINES.find(x => x.cap === cap)
  return m ? m.max - m.cap : 0
}

/** STANDARDOWE minuty masowania — tyle trwa cykl, jeśli receptura nie mówi
 *  inaczej. Blokada maszyny w MES liczy się od tego czasu. */
export const T_MIX_MIN = 50

/**
 * Ile minut masuje się TEN wsad.
 *
 * Czas mieszania jest cechą RECEPTURY (właściciel 18.09.2026: „standard to
 * 50 minut, ale YAPRAK masuje się pół godziny"), ale wsad niesie własną kopię
 * (`mix_minutes` zapisane przy załadunku). Dzięki temu receptura poprawiona
 * w biurze w trakcie cyklu nie przesuwa maszyny, która już chodzi — tak samo
 * jak zamrożony numer partii i wielkość wsadu.
 *
 * Zero albo wartość ujemna to błąd danych, nie „natychmiastowy odbiór":
 * wracamy wtedy do standardu, żeby panel nie wołał o odbiór pustej maszyny.
 */
export function minutyWsadu(charge?: { mix_minutes?: number | null } | null): number {
  const m = Number(charge?.mix_minutes ?? 0)
  return Number.isFinite(m) && m > 0 ? m : T_MIX_MIN
}

/** Działka wagi przypraw w ważalni. Właściciel 19.12.2026: waga jest
 *  dokładniejsza („10-50g”) — przyjęte 10 g. Stara waga 100 g (17.09.2026)
 *  już nie obowiązuje. Gdy hala zmieni wagę, zmienia się tylko ta liczba. */
export const DZIALKA_WAGI_KG = 0.01

/** Tolerancja przyprawy: 1% ilości, w granicach 10–50 g (właściciel 19.12.2026),
 *  ale nigdy węższa niż działka wagi — okno węższe od działki jest nieosiągalne,
 *  odczyt skacze co działkę i operator utknąłby na składniku. */
export function tolerancjaPrzyprawy(qtyKg: number, dzialkaKg: number = DZIALKA_WAGI_KG): number {
  const t = Math.min(Math.max(0.01 * Math.abs(qtyKg), 0.010), 0.050)
  return Math.round(Math.max(t, dzialkaKg) * 1000) / 1000
}

/** Czy wsad wejdzie do TEJ masownicy. Ponad `max` blokujemy — przepełniona
 *  masownica nie miesza równo, a operator zauważa to dopiero po 50 minutach. */
export function fitsMachine(kg: number, machineId: number): boolean {
  const m = maszyna(machineId)
  return m ? kg <= m.max + 1e-9 : false
}

/** Masownice, które wezmą wsad tej wielkości — pusta lista znaczy, że to nie
 *  jest JEDEN wsad i trzeba go rozbić.
 *
 *  Potrzebne przy niestandardowych ilościach z planu biura (507 kg fileta,
 *  440 kg z/s): standardowe kafelki 200/600 mówią „masownica 1 lub 2" / „3"
 *  z nominału, a przy reszcie zlecenia nominału nie ma — jest tylko granica. */
export function maszynyDla(kg: number): number[] {
  return MACHINES.filter(m => kg > 0 && kg <= m.max + 1e-9).map(m => m.id)
}

/** Dopuszczalny odchył dawki wody: pół litra, niezależnie od wielkości dawki.
 *
 *  Pierwotnie było ±3% „bo tyle wynosi dokładność DW-1C" — przy 112 L dawało
 *  to widełki 108,6–115,4 i hala słusznie powiedziała, że to nie jest dawka,
 *  tylko przedział. Woda wpływa na wsad wprost, więc zadane 112 znaczy 112.
 */
export const TOL_WODA_L = 0.5

export function waterWindow(targetL: number): { min: number; max: number } {
  return {
    min: Math.round((targetL - TOL_WODA_L) * 10) / 10,
    max: Math.round((targetL + TOL_WODA_L) * 10) / 10,
  }
}

/** Tożsamość partii przyprawionej, pokazywana operatorowi PRZED startem.
 *
 *  Jeden wsad surowca → partia nosi jego numer (511 zostaje 511). Dwa i więcej
 *  → partia jest mieszana, a numeru JESZCZE NIE MA: licznik PP jest wspólny dla
 *  całego MES, więc PP{n} nadaje backend dopiero przy odbiorze
 *  (`seasoned_batch_no_from_raw`). Panel wypisujący własne „PP3" pokazywałby
 *  numer, który po 50 minutach mógłby wyjść inny — dlatego zwraca pusty numer
 *  i listę partii. Reguła 1:1 z `masownia_service._batch_no_of`. */
export function batchNoFromLots(lotNos: string[]): { no: string; mixed: boolean; lots: string[] } {
  const rozne = [...new Set(lotNos.filter(Boolean))].sort()
  if (rozne.length === 1) return { no: rozne[0], mixed: false, lots: rozne }
  return { no: '', mixed: rozne.length > 1, lots: rozne }
}
