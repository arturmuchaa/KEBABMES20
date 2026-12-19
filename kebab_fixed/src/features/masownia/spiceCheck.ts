/**
 * Bramka wagi przypraw.
 *
 * Odczyt musi zgadzać się z recepturą w tolerancji 1% (10–50 g, `tolerancjaPrzyprawy`) i dopiero wtedy
 * panel puszcza dalej — automatycznie, bez dotyku. Waga sprawdza operatora,
 * bo pomyłki w przyprawach nie widać już po zamknięciu pokrywy masownicy.
 */
import { tolerancjaPrzyprawy } from './machines'

export interface RecipeIngredient {
  ingredientId?: string
  ingredientName: string
  qtyPer100kg: number
  unit: string
}

export interface SpiceItem {
  seq: number
  /** Składnik magazynu — po nim ważalnia szuka dostaw (19.12.2026). */
  ingredientId?: string
  name: string
  unit: string
  qty: number
}

export function spiceVerdict(target: number, reading: number): 'low' | 'ok' | 'over' {
  const diff = Math.round((reading - target) * 1000) / 1000
  const tol = tolerancjaPrzyprawy(target)
  if (diff > tol + 1e-9) return 'over'
  if (diff < -tol - 1e-9) return 'low'
  return 'ok'
}

/** Składniki do odważenia na dany wsad, w kolejności receptury (`seq`).
 *
 *  Woda odpada: nie idzie przez wagę, dozuje ją DW-1C przy maszynie — a do
 *  pojemnika i tak nikt by jej nie nalał z wyprzedzeniem. */
export function scaleIngredients(recipe: RecipeIngredient[], kgBatch: number): SpiceItem[] {
  return recipe
    .filter(i => i.unit !== 'L')
    .map((i, seq) => ({
      seq,
      ...(i.ingredientId ? { ingredientId: i.ingredientId } : {}),
      name: i.ingredientName,
      unit: i.unit,
      qty: Math.round((i.qtyPer100kg * kgBatch) / 100 * 1000) / 1000,
    }))
}

/**
 * Ile mięsa wyjdzie z masownicy — mięso plus WSZYSTKO, co do niego wchodzi
 * (przyprawy i woda; litr wody to kilogram wsadu).
 *
 * Operator widzi tę liczbę przed startem, a przy odbiorze stoi obok tego, co
 * pokaże paleciak — rozjazd ponad kilogram znaczy, że coś poszło nie tak
 * z dawką albo z ważeniem (patrz [[kebab-przyprawione-uzgadnianie-teoria-fizyka]]).
 */
export function kgNaWyjsciu(kgMiesa: number, recipe: RecipeIngredient[]): number {
  // Liczą się TYLKO kilogramy i litry — reguła 1:1 z backendem
  // (`recipes_service.calc_kg_output`), który tak właśnie zapisuje `kg_output`.
  // Dodatek w gramach ważyłby tu tyle, co w kilogramach: 200 g transglutaminazy
  // urosłoby do 200 kg na 100 kg mięsa. Dziś żadna receptura nie ma gramów,
  // ale panel ma pokazywać tę samą liczbę co księgowanie, a nie podobną.
  const przyrost = (recipe ?? [])
    .filter(i => ['kg', 'l'].includes(String(i.unit || '').toLowerCase()))
    .reduce((s, i) => s + Number(i.qtyPer100kg || 0), 0)
  return Math.round(kgMiesa * (1 + przyrost / 100) * 10) / 10
}

/** Litry wody na wskazany wsad — zadawane dozownikiem przy maszynie. */
export function waterOf(recipe: RecipeIngredient[], kgBatch: number): number {
  const woda = recipe.filter(i => i.unit === 'L')
    .reduce((s, i) => s + (i.qtyPer100kg * kgBatch) / 100, 0)
  return Math.round(woda * 10) / 10
}
