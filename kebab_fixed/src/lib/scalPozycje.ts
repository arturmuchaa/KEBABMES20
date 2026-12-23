/**
 * Pozycje palety do pokazania: ten sam wyrób (kg, rodzaj, receptura, tuleja) w jednym wierszu.
 * Zamówienie bywa rozbite na „nasze” i „usługa” — na dokumentach to dwie pozycje,
 * ale na palecie leży 90 × 10 kg, a nie 45 + 45 (właściciel 23.12.2026).
 * Tylko widok: zapis palety zostaje z podziałem na pozycje zamówienia.
 */
export function scalPozycje<I extends { qty: number }, L>(
  items: I[], linia: (it: I) => L | undefined, klucz: (l: L) => string,
): Array<{ qty: number; linia: L | undefined; id: string }> {
  const out = new Map<string, { qty: number; linia: L | undefined; id: string }>()
  items.forEach((it, i) => {
    const l = linia(it)
    const id = l ? klucz(l) : `brak-${i}`
    const jest = out.get(id)
    if (jest) jest.qty += it.qty
    else out.set(id, { qty: it.qty, linia: l, id })
  })
  return [...out.values()]
}
