/** Porównanie dat do listy: wiersz bez daty stoi na końcu w obie strony, bo nie ma go z czym porównać. */
export const porownajDaty = (a: Date | undefined, b: Date | undefined, dir: 1 | -1) => (!a || !b ? Number(!a) - Number(!b) : dir * (a.getTime() - b.getTime()))
